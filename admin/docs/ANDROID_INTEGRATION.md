# Android (Kotlin) integration

Emulator reaches your PC at `http://10.0.2.2:3000/api/`. For real devices deploy behind **HTTPS** (never ship cleartext HTTP).

## Rules the app must follow
1. **Memory only.** Never put resident data in Room, SharedPreferences, files or logs. Hold it in a ViewModel/`StateFlow`.
2. **Token in `EncryptedSharedPreferences`**; it already expires with the approved window.
3. **Any `401`/`403` with `code = ACCESS_EXPIRED | NOT_APPROVED`** → wipe memory, clear token, go to the "Waiting for admin" screen.
4. **Wipe on background/close** (`onStop` of the root activity) and when the countdown hits `accessExpiresAt`.
5. Add `window.setFlags(FLAG_SECURE, FLAG_SECURE)` to block screenshots, and `android:allowBackup="false"` in the manifest.

## Retrofit
```kotlin
data class LoginReq(val username: String, val password: String)
data class LoginRes(val token: String, val role: String, val name: String, val accessExpiresAt: Long?)
data class Resident(val id: Long, val fullName: String, val birthdate: String, val sex: String, val address: String,
    val purok: String?, val householdNo: String?, val contactNo: String?, val civilStatus: String?, val notes: String?)
data class FieldRes(val accessExpiresAt: Long, val serverTime: Long, val residents: List<Resident>)

interface RbiApi {
    @POST("auth/register") suspend fun register(@Body b: Map<String, String>): Response<Unit>   // username, fullName, password
    @POST("auth/login")    suspend fun login(@Body b: LoginReq): Response<LoginRes>
    @GET("field/residents") suspend fun residents(@Query("q") q: String? = null): Response<FieldRes>
}
```

## Interceptor + auto-wipe
```kotlin
object Session {
    @Volatile var token: String? = null
    val expired = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    fun wipe() { token = null; ResidentStore.clear(); expired.tryEmit(Unit) }
}

class AuthInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request().newBuilder().apply { Session.token?.let { header("Authorization", "Bearer $it") } }.build()
        val res = chain.proceed(req)
        if (res.code == 401 || (res.code == 403 && res.peekBody(512).string().contains("ACCESS_EXPIRED|NOT_APPROVED".toRegex())))
            Session.wipe()
        return res
    }
}

object ResidentStore {                       // in-memory only
    private val _data = MutableStateFlow<List<Resident>>(emptyList())
    val data = _data.asStateFlow()
    fun set(v: List<Resident>) { _data.value = v }
    fun clear() { _data.value = emptyList() }
}
```

## Countdown that wipes at expiry (use server clock to ignore phone-clock tampering)
```kotlin
fun startExpiryTimer(scope: CoroutineScope, expiresAt: Long, serverTime: Long) = scope.launch {
    val offset = serverTime - System.currentTimeMillis()
    while (System.currentTimeMillis() + offset < expiresAt) delay(1_000)
    Session.wipe()
}
```
Observe `Session.expired` in your root Activity and navigate to the login/"pending approval" screen.

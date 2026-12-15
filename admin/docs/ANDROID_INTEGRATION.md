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
    val purok: String?, val householdNo: String?, val contactNo: String?, val civilStatus: String?, val alias: String?,
    val isPwd: Boolean, val inSchool: Boolean, val medicalAid: Boolean, val financialAid: Boolean, val foodAid: Boolean)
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
        if (res.code == 401 || (res.code == 403 && res.peekBody(512).string().contains("ACCESS_EXPIRED|NOT_APPROVED|SESSION_ENDED".toRegex())))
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

## Admin "Log out now" — wipe the phone within seconds
When the admin logs a tracker out or blocks them, the server refuses the next request. To make the phone react quickly
(instead of waiting for the user to tap something), poll the heartbeat every 30 seconds while the app is open:

```kotlin
// RbiApi:  @GET("field/ping") suspend fun ping(): Response<Unit>
fun startHeartbeat(scope: CoroutineScope, api: RbiApi) = scope.launch {
    while (isActive) {
        delay(30_000)
        runCatching { api.ping() }   // AuthInterceptor wipes data on 401/403 (ACCESS_EXPIRED, NOT_APPROVED, SESSION_ENDED)
    }
}
```
The admin portal shows "● Active now" for trackers whose app pinged in the last 90 seconds.
Codes: `ACCESS_EXPIRED` = window ended or admin logged you out · `NOT_APPROVED` = blocked · `SESSION_ENDED` = old token after a re-issue (sign in again).

## Collecting data & requesting access again (v3)
**Field trackers now collect records and see ONLY their own.** The server enforces this (`collected_by`); the app cannot
list or edit anyone else's records. Admin sees everything and who collected each record. Trackers cannot delete.

```kotlin
// RbiApi additions
@POST("field/residents")      suspend fun addResident(@Body r: ResidentInput): Response<Map<String, Long>>
@PUT("field/residents/{id}")  suspend fun updateResident(@Path("id") id: Long, @Body r: ResidentInput): Response<Unit>   // own records only
@POST("auth/request-access")  suspend fun requestAccess(@Body b: LoginReq): Response<Map<String, String>>

data class ResidentInput(val fullName: String, val birthdate: String /*yyyy-MM-dd*/, val sex: String /*M|F*/, val address: String,
    val purok: String? = null, val householdNo: String? = null, val contactNo: String? = null,
    val civilStatus: String? = null /* Single | Married | Widow/Widower | Separated */, val alias: String? = null,
    val isPwd: Boolean = false, val inSchool: Boolean = false,
    val medicalAid: Boolean = false, val financialAid: Boolean = false, val foodAid: Boolean = false)
```

**"Request access again" button.** When login returns `403 ACCESS_EXPIRED` (window ended or admin logged you out), show a screen with
a *Request access again* button that calls `requestAccess(LoginReq(username, password))`. The request appears in the admin's
Pending queue (tagged "Access renewal request"). Once approved, the tracker signs in normally. A blocked/rejected account gets
`NOT_APPROVED` and cannot re-request.

Save new records straight to the server. If the phone is offline, queue them **in memory only** and warn the user: nothing may be
written to disk.

## Usernames are case-sensitive (v4)
`pedro` and `Pedro` are different when signing in, and `admin`/`Admin`/`ADMIN` are all rejected for the admin account. On the login screen use
`android:inputType="textNoSuggestions"` (and no auto-capitalize) so the keyboard doesn't change the case. Sign-in and request-access are limited to
10 failed attempts per 15 minutes per IP (`429`, "Too many failed attempts"). Show that message to the user.

## Dashboard fields (v6)
Each resident now carries `isPwd`, `inSchool`, `medicalAid`, `financialAid`, `foodAid` (all boolean, default `false` if the app doesn't send them).
Add a checkbox/switch for each to the app's "add resident" screen; the admin dashboard builds its pie charts from them.

## Form fields (v7)
`notes` was removed. New optional `alias` (nickname). `sex` is `"M"` or `"F"` (show a dropdown: Male / Female, no default).
`civilStatus` must be exactly one of `Single`, `Married`, `Widow/Widower`, `Separated` (or omitted); anything else returns `400`.

## Purok list (v8)
`purok` must be exactly one of: `Chrysanthemum`, `Jasmin`, `Ilang-Ilang`, `Sampaguita`, `Dama de Noche`, `Dahlia`, `Rosal` (or omitted).
Show it as a dropdown; any other value returns `400`.

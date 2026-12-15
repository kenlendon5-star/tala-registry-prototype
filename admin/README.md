# RBI Admin (VS Code project)

Admin backend + web portal for the Tala Registry of Barangay Inhabitants. The Kotlin/Android app is the field-tracker client.

## Run
```bash
npm install
cp .env.example .env      # then set JWT_SECRET and ADMIN_PASSWORD
npm run dev               # http://localhost:3000
```
Requires Node 20+. The admin account is created from `.env` on first start.

## Access model
| Who | Can do |
|---|---|
| Admin (web) | View / add / edit / delete residents, approve / reject / revoke trackers, view audit log |
| Field tracker (Android) | Register -> **pending**. After admin approval for **8 / 12 / 24 h**: read-only resident access |

- Access is checked against the database on **every request**; revoke or expiry takes effect immediately.
- The tracker token expires at the same moment as the approved window.
- After expiry the tracker must be re-approved by the admin. Master data stays safe on the server.
- On the phone the data lives in memory only and is wiped on expiry (see `docs/ANDROID_INTEGRATION.md`).

## Before going live
- Deploy behind HTTPS (Caddy / Nginx / Render / Railway). Never expose plain HTTP.
- Back up `data/rbi.db`. Move to PostgreSQL if more than one admin server is needed.
- Review obligations under the Philippine **Data Privacy Act (RA 10173)** with the barangay's data protection officer.

See `docs/PROJECT_RULES.md` for the agreed design and access rules.

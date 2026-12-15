# RBI Admin: project rules

Decisions agreed with the project owner. Follow them in every change so the admin, the API and the Android app stay consistent.

## Wording and layout
- Filter placeholders are singular: **All purok**, **All collector**, **All sex**. Panel titles follow the same style, e.g. **Resident by purok**.
- Sign-in page: the barangay seal sits on the blue side. The password box has a show/hide eye. There is no "case-sensitive" note.
- Sidebar: the seal sits beside **RBI Admin**. The bottom shows only a green dot and **Full access** (no name, no logo).
- The white top bar shows only the page title and the date/time (no admin name or role badge).
- **Log out all trackers** appears only on the **Field Trackers** page, as an outlined button styled like **Sign out**. No explanatory sentence above the tracker table.

## Security and access
- Usernames are case-sensitive: `admin` is not `Admin`. Reserved names (admin, root, ...) cannot be registered.
- Only the admin sees all data and can add, edit and delete residents.
- A field tracker registers, then waits for admin approval. The admin approves for 8, 12 or 24 hours.
- The admin can **Log out now**, **Block**, or log out everyone. Logout and expiry take effect on the next request.
- A tracker whose window ended can tap **Request access again**; it appears in the admin's Pending queue.
- Field trackers collect records and see **only the records they collected**. They cannot delete.
- On the phone, resident data stays in memory only and is wiped on expiry, logout or when the app closes.

## Resident form
- Full name plus optional **Alias / nickname**. No notes field.
- **Sex**: dropdown Male / Female with a "Select sex" prompt (required).
- **Civil status**: dropdown Single, Married, Widow/Widower, Separated.
- **Purok**: dropdown Chrysanthemum, Jasmin, Ilang-Ilang, Sampaguita, Dama de Noche, Dahlia, Rosal.
- Checkboxes: PWD, Currently in school, Medical assistance, Financial assistance, Food assistance.
- Dropdown lists live in `src/routes.ts` (server check) and `public/app.js` / `public/index.html` (UI). Change them together, and update `docs/ANDROID_INTEGRATION.md`.

## Dashboard
Pie charts: Age groups (minors, adults, seniors), PWD, School status, Assistance received, Resident by purok.

## Working agreement
- Every change is tested before it is sent, and updates arrive as a zip that is unzipped into `rbi-admin`.
- Push to GitHub by copying with `rsync` (excluding `node_modules`, `data`, `.env`, `.git`, `.DS_Store`) and checking that `git status` lists no secrets.
- Never commit `.env`. Generate a fresh `JWT_SECRET` for every real deployment.

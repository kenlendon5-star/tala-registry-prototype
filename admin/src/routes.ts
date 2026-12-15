import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { db, audit } from "./db.js";
import { config } from "./config.js";
import { activeGrant, requireAdmin, requireAuth, requireTrackerWithGrant, signToken, type AuthedRequest } from "./auth.js";

export const api = Router();
const me = (req: any) => (req as AuthedRequest).user;
const idParam = (v: string) => z.coerce.number().int().positive().parse(v);

/** Usernames are matched EXACTLY (case-sensitive): "Admin" is not "admin". COLLATE BINARY overrides the column's NOCASE. */
const findUserExact = (username: string) =>
  db.prepare("SELECT * FROM users WHERE username = ? COLLATE BINARY").get(username) as any;

/** Always runs a bcrypt compare, even for unknown users, so response time doesn't reveal which usernames exist. */
const DUMMY_HASH = bcrypt.hashSync("timing-equalizer-not-a-real-password", 12);
const passwordOk = (u: any, password: string) => bcrypt.compareSync(password, u?.password_hash ?? DUMMY_HASH) && !!u;

/** Names nobody may register, whatever the letter case (the admin account's own name is added below). */
const RESERVED = new Set(["admin", "administrator", "root", "superadmin", "system", "support", "staff"]);

// ---------- AUTH ----------
const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });
// Stricter for credential guessing: 10 FAILED attempts per 15 minutes per IP (successful sign-ins don't count).
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many failed attempts. Try again in 15 minutes." } });

api.post("/auth/register", authLimiter, (req, res) => {
  const b = z.object({
    username: z.string().trim().min(4).max(30).regex(/^[a-zA-Z0-9_.]+$/),
    fullName: z.string().trim().min(3).max(80),
    password: z.string().min(8).max(100),
  }).parse(req.body);
  const lower = b.username.toLowerCase();
  if (RESERVED.has(lower) || lower === config.adminUsername.toLowerCase()) return res.status(409).json({ error: "Username already taken" });
  try {
    const r = db.prepare("INSERT INTO users (username, full_name, role, password_hash, status, created_at, requested_at) VALUES (?,?,?,?,?,?,?)")
      .run(b.username, b.fullName, "tracker", bcrypt.hashSync(b.password, 12), "pending", Date.now(), Date.now());
    audit(Number(r.lastInsertRowid), b.username, "tracker.register");
    res.status(201).json({ message: "Registered. Wait for admin approval before you can access data." });
  } catch {
    res.status(409).json({ error: "Username already taken" });
  }
});

api.post("/auth/login", loginLimiter, (req, res) => {
  const b = z.object({ username: z.string(), password: z.string() }).parse(req.body);
  const u = findUserExact(b.username);
  if (!passwordOk(u, b.password)) {
    audit(null, b.username.slice(0, 60), "login.failed");
    return res.status(401).json({ error: "Invalid username or password" });
  }
  if (u.role === "admin") {
    audit(u.id, u.username, "admin.login");
    return res.json({ token: signToken(u.id, "admin", Date.now() + config.adminSessionHours * 3_600_000), role: "admin", name: u.full_name });
  }
  if (u.status === "pending") return res.status(403).json({ code: "PENDING_APPROVAL", error: "Waiting for admin approval" });
  if (u.status !== "approved") return res.status(403).json({ code: "NOT_APPROVED", error: `Account ${u.status}` });
  const grant = activeGrant(u.id);
  if (!grant) return res.status(403).json({ code: "ACCESS_EXPIRED", error: "Access window ended. Ask the admin to re-approve." });
  audit(u.id, u.username, "tracker.login");
  // Token lifetime == grant lifetime: it physically cannot outlive the approved window.
  res.json({ token: signToken(u.id, "tracker", grant.expires_at, grant.id), role: "tracker", name: u.full_name, accessExpiresAt: grant.expires_at });
});

// A tracker whose window ended (or who was logged out) asks the admin for a new window.
api.post("/auth/request-access", loginLimiter, (req, res) => {
  const b = z.object({ username: z.string(), password: z.string() }).parse(req.body);
  const u = findUserExact(b.username);
  if (!passwordOk(u, b.password) || u.role !== "tracker") return res.status(401).json({ error: "Invalid username or password" });
  if (u.status === "pending") return res.json({ message: "Your request is already waiting for the administrator." });
  if (u.status !== "approved") return res.status(403).json({ code: "NOT_APPROVED", error: `Account ${u.status === "revoked" ? "blocked" : u.status}. Please contact the administrator.` });
  if (activeGrant(u.id)) return res.status(409).json({ error: "You already have active access. Sign in." });
  db.prepare("UPDATE users SET status='pending', requested_at=? WHERE id=?").run(Date.now(), u.id);
  audit(u.id, u.username, "tracker.request_access");
  res.json({ message: "Request sent. You can sign in once the administrator approves it." });
});

api.get("/auth/me", requireAuth, (req, res) => {
  const u = me(req);
  res.json({ id: u.id, username: u.username, role: u.role, status: u.status, accessExpiresAt: activeGrant(u.id)?.expires_at ?? null });
});

// ---------- RESIDENT SCHEMA ----------
/** Official purok list. The admin form, filters and Android app must use these exact names. */
const PUROKS = ["Chrysanthemum", "Jasmin", "Ilang-Ilang", "Sampaguita", "Dama de Noche", "Dahlia", "Rosal"] as const;
const residentSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  birthdate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sex: z.enum(["M", "F"]),
  address: z.string().trim().min(2).max(200),
  purok: z.enum(PUROKS).optional().nullable(),
  householdNo: z.string().trim().max(50).optional().nullable(),
  contactNo: z.string().trim().max(30).optional().nullable(),
  civilStatus: z.enum(["Single", "Married", "Widow/Widower", "Separated"]).optional().nullable(),
  alias: z.string().trim().max(60).optional().nullable(),
  isPwd: z.boolean().default(false),
  inSchool: z.boolean().default(false),
  medicalAid: z.boolean().default(false),
  financialAid: z.boolean().default(false),
  foodAid: z.boolean().default(false),
});
const toDto = (r: any) => ({ id: r.id, fullName: r.full_name, birthdate: r.birthdate, sex: r.sex, address: r.address,
  purok: r.purok, householdNo: r.household_no, contactNo: r.contact_no, civilStatus: r.civil_status, alias: r.alias ?? null, updatedAt: r.updated_at,
  isPwd: !!r.is_pwd, inSchool: !!r.in_school, medicalAid: !!r.medical_aid, financialAid: !!r.financial_aid, foodAid: !!r.food_aid,
  collectedById: r.collected_by ?? null, collectedBy: r.collected_by ? r.collector : "Admin" });
/** collectorId set => only that tracker's own records (field trackers never get the full registry). */
const search = (q: unknown, collectorId?: number) => {
  const term = `%${String(q ?? "").trim()}%`;
  const own = collectorId ? " AND r.collected_by = ?" : "";
  const args: any[] = [term, term, term, term]; if (collectorId) args.push(collectorId);
  return db.prepare(`SELECT r.*, u.full_name AS collector FROM residents r LEFT JOIN users u ON u.id = r.collected_by
    WHERE (r.full_name LIKE ? OR r.alias LIKE ? OR r.address LIKE ? OR r.household_no LIKE ?)${own} ORDER BY r.full_name LIMIT 500`).all(...args).map(toDto);
};

// One place that writes residents, used by BOTH admin and field-tracker routes so the two can never drift apart.
const RESIDENT_COLS = "full_name,birthdate,sex,address,purok,household_no,contact_no,civil_status,is_pwd,in_school,medical_aid,financial_aid,food_aid,alias";
type ResidentInput = z.infer<typeof residentSchema>;
const residentValues = (b: ResidentInput) => [b.fullName, b.birthdate, b.sex, b.address, b.purok ?? null, b.householdNo ?? null, b.contactNo ?? null,
  b.civilStatus ?? null, Number(b.isPwd), Number(b.inSchool), Number(b.medicalAid), Number(b.financialAid), Number(b.foodAid), b.alias ?? null];
const insertResident = (b: ResidentInput, collectedBy: number | null) => {
  const now = Date.now();
  return db.prepare(`INSERT INTO residents (${RESIDENT_COLS},created_at,updated_at,collected_by) VALUES (${RESIDENT_COLS.split(",").map(() => "?").join(",")},?,?,?)`)
    .run(...residentValues(b), now, now, collectedBy);
};
/** collectorId set => the update only applies if that tracker collected the record. */
const updateResident = (id: number, b: ResidentInput, collectorId?: number) =>
  db.prepare(`UPDATE residents SET ${RESIDENT_COLS.split(",").map((c) => `${c}=?`).join(",")},updated_at=? WHERE id=?${collectorId ? " AND collected_by=?" : ""}`)
    .run(...residentValues(b), Date.now(), id, ...(collectorId ? [collectorId] : []));

// ---------- ADMIN ----------
const admin = Router();
admin.use(requireAuth, requireAdmin);

admin.get("/residents", (req, res) => res.json(search(req.query.q)));

admin.post("/residents", (req, res) => {
  const b = residentSchema.parse(req.body); const r = insertResident(b, null);
  audit(me(req).id, me(req).username, "resident.create", `#${r.lastInsertRowid} ${b.fullName}`);
  res.status(201).json({ id: r.lastInsertRowid });
});

admin.put("/residents/:id", (req, res) => {
  const id = idParam(req.params.id); const r = updateResident(id, residentSchema.parse(req.body));
  if (!r.changes) return res.status(404).json({ error: "Resident not found" });
  audit(me(req).id, me(req).username, "resident.update", `#${id}`);
  res.json({ ok: true });
});

admin.delete("/residents/:id", (req, res) => {
  const id = idParam(req.params.id);
  const r = db.prepare("DELETE FROM residents WHERE id = ?").run(id);
  if (!r.changes) return res.status(404).json({ error: "Resident not found" });
  audit(me(req).id, me(req).username, "resident.delete", `#${id}`);
  res.json({ ok: true });
});

const ONLINE_MS = 90_000; // "active now" = a request in the last 90 seconds
admin.get("/trackers", (_req, res) => {
  const rows = db.prepare("SELECT id, username, full_name, status, created_at, requested_at FROM users WHERE role='tracker' ORDER BY created_at DESC").all() as any[];
  res.json(rows.map(u => {
    const g = activeGrant(u.id);
    return { id: u.id, username: u.username, fullName: u.full_name, status: u.status, createdAt: u.created_at,
      requestedAt: u.requested_at ?? u.created_at, reRequest: !!db.prepare("SELECT 1 FROM access_grants WHERE user_id = ?").get(u.id),
      accessExpiresAt: g?.expires_at ?? null, lastSeenAt: g?.last_seen_at ?? null,
      online: !!g?.last_seen_at && Date.now() - g.last_seen_at < ONLINE_MS };
  }));
});

const setStatus = (id: number, status: string) => db.prepare("UPDATE users SET status=? WHERE id=? AND role='tracker'").run(status, id).changes;

admin.post("/trackers/:id/approve", (req, res) => {
  const id = idParam(req.params.id);
  const { hours } = z.object({ hours: z.number().refine(h => (config.allowedGrantHours as readonly number[]).includes(h), "hours must be 8, 12 or 24") }).parse(req.body);
  if (!setStatus(id, "approved")) return res.status(404).json({ error: "Tracker not found" });
  const now = Date.now();
  db.prepare("UPDATE access_grants SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").run(now, id); // one live grant at a time
  const exp = now + hours * 3_600_000;
  db.prepare("INSERT INTO access_grants (user_id, granted_by, granted_at, expires_at) VALUES (?,?,?,?)").run(id, me(req).id, now, exp);
  audit(me(req).id, me(req).username, "tracker.approve", `#${id} for ${hours}h`);
  res.json({ ok: true, accessExpiresAt: exp });
});

// Force log-out: ends the live session NOW. Account stays approved; the admin must grant a new window.
admin.post("/trackers/logout-all", (req, res) => {
  const r = db.prepare("UPDATE access_grants SET revoked_at=? WHERE revoked_at IS NULL AND expires_at > ?").run(Date.now(), Date.now());
  audit(me(req).id, me(req).username, "tracker.logout_all", `${r.changes} session(s)`);
  res.json({ ok: true, loggedOut: r.changes });
});
admin.post("/trackers/:id/logout", (req, res) => {
  const id = idParam(req.params.id);
  if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='tracker'").get(id)) return res.status(404).json({ error: "Tracker not found" });
  const r = db.prepare("UPDATE access_grants SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").run(Date.now(), id);
  audit(me(req).id, me(req).username, "tracker.logout", `#${id}`);
  res.json({ ok: true, loggedOut: r.changes });
});

for (const [path, status, action] of [["reject", "rejected", "tracker.reject"], ["revoke", "revoked", "tracker.revoke"]] as const) {
  admin.post(`/trackers/:id/${path}`, (req, res) => {
    const id = idParam(req.params.id);
    if (!setStatus(id, status)) return res.status(404).json({ error: "Tracker not found" });
    db.prepare("UPDATE access_grants SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").run(Date.now(), id);
    audit(me(req).id, me(req).username, action, `#${id}`);
    res.json({ ok: true });
  });
}

admin.get("/stats", (_req, res) => {
  const rs = db.prepare("SELECT birthdate, sex, purok, household_no, is_pwd, in_school, medical_aid, financial_aid, food_aid FROM residents").all() as any[];
  const now = new Date(); const ages = { minor: 0, adult: 0, senior: 0 };
  const puroks: Record<string, number> = {}; const households = new Set<string>();
  for (const r of rs) {
    const b = new Date(r.birthdate); let age = now.getFullYear() - b.getFullYear();
    if (now < new Date(now.getFullYear(), b.getMonth(), b.getDate())) age--;
    if (age < 18) ages.minor++; else if (age < 60) ages.adult++; else ages.senior++;
    const pk = r.purok || "Unassigned"; puroks[pk] = (puroks[pk] ?? 0) + 1;
    if (r.household_no) households.add(r.household_no);
  }
  const count = (sql: string, ...a: any[]) => (db.prepare(sql).get(...a) as any).n as number;
  res.json({
    residents: rs.length, male: rs.filter(r => r.sex === "M").length, female: rs.filter(r => r.sex === "F").length,
    households: households.size, ages, puroks,
    pwd: { yes: rs.filter(r => r.is_pwd).length, no: rs.filter(r => !r.is_pwd).length },
    school: { in: rs.filter(r => r.in_school).length, out: rs.filter(r => !r.in_school).length },
    aid: { medical: rs.filter(r => r.medical_aid).length, financial: rs.filter(r => r.financial_aid).length, food: rs.filter(r => r.food_aid).length },
    pendingTrackers: count("SELECT COUNT(*) n FROM users WHERE role='tracker' AND status='pending'"),
    activeTrackers: count("SELECT COUNT(DISTINCT user_id) n FROM access_grants WHERE revoked_at IS NULL AND expires_at > ?", Date.now()),
    recent: db.prepare("SELECT at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT 8").all(),
  });
});

admin.get("/audit", (_req, res) => res.json(db.prepare("SELECT at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT 300").all()));
api.use("/admin", admin);

// ---------- FIELD TRACKER (read-only, time-boxed) ----------
const field = Router();
field.use(requireAuth, requireTrackerWithGrant);
// Field trackers see and manage ONLY the records they collected themselves.
field.get("/residents", (req, res) => {
  const u = me(req);
  audit(u.id, u.username, "field.search", String(req.query.q ?? ""));
  res.set("Cache-Control", "no-store");
  res.json({ accessExpiresAt: (req as AuthedRequest).grant!.expires_at, serverTime: Date.now(), residents: search(req.query.q, u.id) });
});

field.post("/residents", (req, res) => {
  const u = me(req); const b = residentSchema.parse(req.body); const r = insertResident(b, u.id);
  audit(u.id, u.username, "field.create", `#${r.lastInsertRowid} ${b.fullName}`);
  res.status(201).json({ id: r.lastInsertRowid });
});

field.put("/residents/:id", (req, res) => {
  const u = me(req); const id = idParam(req.params.id); const r = updateResident(id, residentSchema.parse(req.body), u.id);
  if (!r.changes) return res.status(404).json({ error: "Record not found" }); // also hides other people's records
  audit(u.id, u.username, "field.update", `#${id}`);
  res.json({ ok: true });
});

// Lightweight heartbeat: the app calls this every ~30s so a forced log-out wipes the phone within seconds.
field.get("/ping", (req, res) => { res.set("Cache-Control", "no-store"); res.json({ ok: true, accessExpiresAt: (req as AuthedRequest).grant!.expires_at, serverTime: Date.now() }); });
api.use("/field", field);

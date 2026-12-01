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

// ---------- AUTH ----------
const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

api.post("/auth/register", authLimiter, (req, res) => {
  const b = z.object({
    username: z.string().trim().min(4).max(30).regex(/^[a-zA-Z0-9_.]+$/),
    fullName: z.string().trim().min(3).max(80),
    password: z.string().min(8).max(100),
  }).parse(req.body);
  try {
    const r = db.prepare("INSERT INTO users (username, full_name, role, password_hash, status, created_at) VALUES (?,?,?,?,?,?)")
      .run(b.username, b.fullName, "tracker", bcrypt.hashSync(b.password, 12), "pending", Date.now());
    audit(Number(r.lastInsertRowid), b.username, "tracker.register");
    res.status(201).json({ message: "Registered. Wait for admin approval before you can access data." });
  } catch {
    res.status(409).json({ error: "Username already taken" });
  }
});

api.post("/auth/login", authLimiter, (req, res) => {
  const b = z.object({ username: z.string(), password: z.string() }).parse(req.body);
  const u = db.prepare("SELECT * FROM users WHERE username = ?").get(b.username) as any;
  if (!u || !bcrypt.compareSync(b.password, u.password_hash)) {
    audit(null, b.username, "login.failed");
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
  res.json({ token: signToken(u.id, "tracker", grant.expires_at), role: "tracker", name: u.full_name, accessExpiresAt: grant.expires_at });
});

api.get("/auth/me", requireAuth, (req, res) => {
  const u = me(req);
  res.json({ id: u.id, username: u.username, role: u.role, status: u.status, accessExpiresAt: activeGrant(u.id)?.expires_at ?? null });
});

// ---------- RESIDENT SCHEMA ----------
const residentSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  birthdate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sex: z.enum(["M", "F"]),
  address: z.string().trim().min(2).max(200),
  purok: z.string().trim().max(50).optional().nullable(),
  householdNo: z.string().trim().max(50).optional().nullable(),
  contactNo: z.string().trim().max(30).optional().nullable(),
  civilStatus: z.string().trim().max(30).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});
const toDto = (r: any) => ({ id: r.id, fullName: r.full_name, birthdate: r.birthdate, sex: r.sex, address: r.address,
  purok: r.purok, householdNo: r.household_no, contactNo: r.contact_no, civilStatus: r.civil_status, notes: r.notes, updatedAt: r.updated_at });
const search = (q: unknown) => {
  const term = `%${String(q ?? "").trim()}%`;
  return db.prepare(`SELECT * FROM residents WHERE full_name LIKE ? OR address LIKE ? OR household_no LIKE ?
                     ORDER BY full_name LIMIT 500`).all(term, term, term).map(toDto);
};

// ---------- ADMIN ----------
const admin = Router();
admin.use(requireAuth, requireAdmin);

admin.get("/residents", (req, res) => res.json(search(req.query.q)));

admin.post("/residents", (req, res) => {
  const b = residentSchema.parse(req.body); const now = Date.now();
  const r = db.prepare(`INSERT INTO residents (full_name,birthdate,sex,address,purok,household_no,contact_no,civil_status,notes,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(b.fullName, b.birthdate, b.sex, b.address, b.purok ?? null, b.householdNo ?? null, b.contactNo ?? null, b.civilStatus ?? null, b.notes ?? null, now, now);
  audit(me(req).id, me(req).username, "resident.create", `#${r.lastInsertRowid} ${b.fullName}`);
  res.status(201).json({ id: r.lastInsertRowid });
});

admin.put("/residents/:id", (req, res) => {
  const id = idParam(req.params.id); const b = residentSchema.parse(req.body);
  const r = db.prepare(`UPDATE residents SET full_name=?,birthdate=?,sex=?,address=?,purok=?,household_no=?,contact_no=?,civil_status=?,notes=?,updated_at=? WHERE id=?`)
    .run(b.fullName, b.birthdate, b.sex, b.address, b.purok ?? null, b.householdNo ?? null, b.contactNo ?? null, b.civilStatus ?? null, b.notes ?? null, Date.now(), id);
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

admin.get("/trackers", (_req, res) => {
  const rows = db.prepare("SELECT id, username, full_name, status, created_at FROM users WHERE role='tracker' ORDER BY created_at DESC").all() as any[];
  res.json(rows.map(u => ({ id: u.id, username: u.username, fullName: u.full_name, status: u.status, createdAt: u.created_at,
    accessExpiresAt: activeGrant(u.id)?.expires_at ?? null })));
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
  const rs = db.prepare("SELECT birthdate, sex, purok, household_no FROM residents").all() as any[];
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
field.get("/residents", (req, res) => {
  const u = me(req);
  audit(u.id, u.username, "field.search", String(req.query.q ?? ""));
  res.set("Cache-Control", "no-store");
  res.json({ accessExpiresAt: (req as AuthedRequest).grant!.expires_at, serverTime: Date.now(), residents: search(req.query.q) });
});
api.use("/field", field);

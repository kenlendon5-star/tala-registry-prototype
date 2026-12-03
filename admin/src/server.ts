import express from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { config } from "./config.js";
import { audit, db, seedAdmin } from "./db.js";
import { api } from "./routes.js";

seedAdmin();
const app = express();
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: { directives: { "default-src": ["'self'"], "script-src": ["'self'"], "style-src": ["'self'"] } } }));
app.use(express.json({ limit: "100kb" }));
app.use("/api", api);
app.use(express.static("public", { etag: false, setHeaders: (res) => res.set("Cache-Control", "no-store") }));

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof ZodError) return res.status(400).json({ error: "Validation failed", issues: err.issues.map(i => `${i.path.join(".")}: ${i.message}`) });
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

// Sweep: record each access window the moment it lapses (access itself is enforced per-request, not by this job).
setInterval(() => {
  const rows = db.prepare(`SELECT g.id, u.id AS uid, u.username FROM access_grants g JOIN users u ON u.id = g.user_id
                           WHERE g.expires_at <= ? AND g.revoked_at IS NULL AND g.expiry_logged = 0`).all(Date.now()) as any[];
  for (const r of rows) {
    audit(r.uid, r.username, "grant.expired");
    db.prepare("UPDATE access_grants SET expiry_logged = 1 WHERE id = ?").run(r.id);
  }
}, 60_000).unref();

app.listen(config.port, () => console.log(`RBI Admin running on http://localhost:${config.port}`));

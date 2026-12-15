import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";
import { db } from "./db.js";

export interface AuthUser { id: number; username: string; role: "admin" | "tracker"; status: string; }
export interface Grant { id: number; expires_at: number; last_seen_at: number | null; }
export type AuthedRequest = Request & { user: AuthUser; grant?: Grant; gid?: number };

/** Tracker tokens carry the id of the grant they were issued under (gid). */
export const signToken = (userId: number, role: string, expiresAtMs: number, gid?: number) =>
  jwt.sign({ sub: userId, role, gid }, config.jwtSecret, { expiresIn: Math.max(1, Math.floor((expiresAtMs - Date.now()) / 1000)) });

export function activeGrant(userId: number): Grant | undefined {
  return db.prepare(
    `SELECT id, expires_at, last_seen_at FROM access_grants
     WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY expires_at DESC LIMIT 1`
  ).get(userId, Date.now()) as Grant | undefined;
}

/** Verifies JWT, then re-checks the DB on EVERY request so admin actions take effect instantly. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) return res.status(401).json({ code: "NO_TOKEN", error: "Authentication required" });
  try {
    const p = jwt.verify(token, config.jwtSecret) as unknown as { sub: number; gid?: number };
    const user = db.prepare("SELECT id, username, role, status FROM users WHERE id = ?").get(p.sub) as AuthUser | undefined;
    if (!user) return res.status(401).json({ code: "NO_USER", error: "Account not found" });
    (req as AuthedRequest).user = user;
    (req as AuthedRequest).gid = p.gid;
    next();
  } catch (e: any) {
    const expired = e?.name === "TokenExpiredError";
    res.status(401).json({ code: expired ? "ACCESS_EXPIRED" : "BAD_TOKEN", error: expired ? "Session expired" : "Invalid token" });
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if ((req as AuthedRequest).user.role !== "admin") return res.status(403).json({ code: "FORBIDDEN", error: "Admin only" });
  next();
}

export function requireTrackerWithGrant(req: Request, res: Response, next: NextFunction) {
  const r = req as AuthedRequest;
  if (r.user.role !== "tracker") return res.status(403).json({ code: "FORBIDDEN", error: "Field tracker only" });
  if (r.user.status !== "approved") return res.status(403).json({ code: "NOT_APPROVED", error: "Access was removed by the administrator." });
  const grant = activeGrant(r.user.id);
  if (!grant) return res.status(403).json({ code: "ACCESS_EXPIRED", error: "Access window ended or you were logged out by the admin." });
  // An old token must never work again, even if the admin later re-approves the same person.
  if (r.gid !== grant.id) return res.status(403).json({ code: "SESSION_ENDED", error: "Session ended. Please sign in again." });
  db.prepare("UPDATE access_grants SET last_seen_at = ? WHERE id = ?").run(Date.now(), grant.id);
  r.grant = grant;
  next();
}

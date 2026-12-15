import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import { mkdirSync } from "node:fs";
import { config } from "./config.js";

mkdirSync("data", { recursive: true });
export const db = new Database("data/rbi.db");
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name     TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','tracker')),
  password_hash TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','revoked')),
  created_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS residents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name    TEXT NOT NULL,
  birthdate    TEXT NOT NULL,
  sex          TEXT NOT NULL CHECK (sex IN ('M','F')),
  address      TEXT NOT NULL,
  purok        TEXT,
  household_no TEXT,
  contact_no   TEXT,
  civil_status TEXT,
  notes        TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_residents_name ON residents(full_name);
CREATE TABLE IF NOT EXISTS access_grants (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by    INTEGER NOT NULL REFERENCES users(id),
  granted_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  revoked_at    INTEGER,
  expiry_logged INTEGER NOT NULL DEFAULT 0,
  last_seen_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_grants_user ON access_grants(user_id, expires_at);
CREATE TABLE IF NOT EXISTS audit_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       INTEGER NOT NULL,
  actor_id INTEGER,
  actor    TEXT NOT NULL,
  action   TEXT NOT NULL,
  detail   TEXT
);
`);

// Migrations for databases created before these columns existed.
const addColumn = (table: string, column: string, def: string) => {
  if (!(db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((c) => c.name === column))
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
};
addColumn("access_grants", "last_seen_at", "INTEGER");
addColumn("users", "requested_at", "INTEGER");
addColumn("residents", "collected_by", "INTEGER REFERENCES users(id)");
addColumn("residents", "alias", "TEXT");
for (const col of ["is_pwd", "in_school", "medical_aid", "financial_aid", "food_aid"]) addColumn("residents", col, "INTEGER NOT NULL DEFAULT 0");
db.exec("CREATE INDEX IF NOT EXISTS idx_residents_collector ON residents(collected_by)");

export function audit(actorId: number | null, actor: string, action: string, detail?: string) {
  db.prepare("INSERT INTO audit_log (at, actor_id, actor, action, detail) VALUES (?,?,?,?,?)")
    .run(Date.now(), actorId, actor, action, detail ?? null);
}

/** The only admin account is seeded from .env. There is no public admin sign-up. */
export function seedAdmin() {
  const exists = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get();
  if (exists) return;
  db.prepare("INSERT INTO users (username, full_name, role, password_hash, status, created_at) VALUES (?,?,?,?,?,?)")
    .run(config.adminUsername, "Barangay Administrator", "admin", bcrypt.hashSync(config.adminPassword, 12), "approved", Date.now());
  console.log(`Seeded admin account "${config.adminUsername}"`);
}

import "dotenv/config";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  jwtSecret: process.env.JWT_SECRET ?? "",
  adminUsername: process.env.ADMIN_USERNAME ?? "admin",
  adminPassword: process.env.ADMIN_PASSWORD ?? "",
  adminSessionHours: 8,
  /** Access windows the admin may grant to a field tracker. */
  allowedGrantHours: [8, 12, 24] as const,
};

if (config.jwtSecret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters (see .env.example)");
if (config.adminPassword.length < 10) throw new Error("ADMIN_PASSWORD must be at least 10 characters");

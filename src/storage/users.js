import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { config } from "../config.js";

function runSqlite(args, input = "") {
  const result = spawnSync("sqlite3", args, {
    input,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr || `sqlite3 exited with status ${result.status}`);
  }
  return result.stdout || "";
}

function execSql(sqlText) {
  fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
  return runSqlite([config.databasePath], sqlText);
}

function query(sqlText) {
  fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
  const output = runSqlite(["-json", config.databasePath, sqlText]);
  return output.trim() ? JSON.parse(output) : [];
}

function sql(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
}

function nowIso() {
  return new Date().toISOString();
}

function ensureUserColumns() {
  const existing = new Set(query("PRAGMA table_info(users);").map((row) => row.name));
  if (!existing.has("credits")) {
    execSql("ALTER TABLE users ADD COLUMN credits INTEGER NOT NULL DEFAULT 5000;");
  }
  if (!existing.has("current_session_id")) {
    execSql("ALTER TABLE users ADD COLUMN current_session_id TEXT;");
  }
  if (!existing.has("current_session_created_at")) {
    execSql("ALTER TABLE users ADD COLUMN current_session_created_at TEXT;");
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, passwordHash = "") {
  const [scheme, salt, hash] = String(passwordHash).split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function initUsers() {
  initUsersTableOnly();

  if (config.auth.username && config.auth.password && !getUser(config.auth.username)) {
    createUser({
      username: config.auth.username,
      password: config.auth.password,
      displayName: config.auth.username,
      role: "admin"
    });
  }
}

export function getUser(username) {
  initUsersTableOnly();
  const user = query(`
SELECT username, display_name, role, status, credits, current_session_id, current_session_created_at, created_at, updated_at
FROM users
WHERE username = ${sql(username)}
LIMIT 1;
`)[0];
  return user || null;
}

export function listUsers() {
  initUsersTableOnly();
  return query(`
SELECT username, display_name, role, status, credits, created_at, updated_at
FROM users
ORDER BY role = 'admin' DESC, username ASC;
`);
}

export function createUser({ username, password, displayName, role = "student", credits = 5000 }) {
  const cleanUsername = String(username || "").trim();
  if (!cleanUsername) throw new Error("username is required");
  if (!String(password || "")) throw new Error("password is required");

  initUsersTableOnly();
  const existing = getUser(cleanUsername);
  const now = nowIso();
  const passwordHash = hashPassword(password);
  if (existing) {
    execSql(`
UPDATE users
SET password_hash = ${sql(passwordHash)},
    display_name = ${sql(displayName || existing.display_name || cleanUsername)},
    role = ${sql(role || existing.role || "student")},
    credits = ${Number.isFinite(Number(credits)) ? Math.max(0, Math.floor(Number(credits))) : Number(existing.credits || 5000)},
    status = 'active',
    updated_at = ${sql(now)}
WHERE username = ${sql(cleanUsername)};
`);
  } else {
    execSql(`
INSERT INTO users (username, password_hash, display_name, role, status, credits, created_at, updated_at)
VALUES (
  ${sql(cleanUsername)}, ${sql(passwordHash)}, ${sql(displayName || cleanUsername)}, ${sql(role)}, 'active',
  ${Number.isFinite(Number(credits)) ? Math.max(0, Math.floor(Number(credits))) : 5000},
  ${sql(now)}, ${sql(now)}
);
`);
  }

  return getUser(cleanUsername);
}

export function verifyUserCredentials(username, password) {
  initUsersTableOnly();
  const row = query(`
SELECT username, password_hash, display_name, role, status, credits, current_session_id, current_session_created_at, created_at, updated_at
FROM users
WHERE username = ${sql(username)}
LIMIT 1;
`)[0];
  if (!row || row.status !== "active") return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return {
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    status: row.status,
    credits: Number(row.credits || 0),
    current_session_id: row.current_session_id,
    current_session_created_at: row.current_session_created_at,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export function createLoginSession(username) {
  initUsersTableOnly();
  const sessionId = crypto.randomUUID();
  const now = nowIso();
  execSql(`
UPDATE users
SET current_session_id = ${sql(sessionId)},
    current_session_created_at = ${sql(now)},
    updated_at = ${sql(now)}
WHERE username = ${sql(username)} AND status = 'active';
`);
  return getUser(username);
}

export function updateUser({ username, password, displayName, role, status, credits }) {
  initUsersTableOnly();
  const existing = getUser(username);
  if (!existing) return null;
  const updates = [`updated_at = ${sql(nowIso())}`];
  if (typeof password === "string" && password) updates.push(`password_hash = ${sql(hashPassword(password))}`);
  if (typeof displayName === "string") updates.push(`display_name = ${sql(displayName.trim() || username)}`);
  if (typeof role === "string" && ["admin", "student"].includes(role)) updates.push(`role = ${sql(role)}`);
  if (typeof status === "string" && ["active", "disabled", "deleted"].includes(status)) updates.push(`status = ${sql(status)}`);
  if (credits !== undefined && Number.isFinite(Number(credits))) updates.push(`credits = ${Math.max(0, Math.floor(Number(credits)))}`);
  execSql(`UPDATE users SET ${updates.join(", ")} WHERE username = ${sql(username)};`);
  return getUser(username);
}

export function setUserCredits(username, credits) {
  return updateUser({ username, credits });
}

export function softDeleteUser(username) {
  return updateUser({ username, status: "deleted", credits: 0 });
}

export function ensureUserHasCredits(username) {
  const user = getUser(username);
  if (!user) return null;
  if (user.role === "admin") return user;
  if (Number(user.credits || 0) <= 0) {
    const error = new Error("积分不足，无法继续使用 AI 功能。");
    error.code = "INSUFFICIENT_CREDITS";
    error.credits = { username, credits: Number(user.credits || 0) };
    throw error;
  }
  return user;
}

export function chargeUserCredits(username, points, reason = "api_usage") {
  const user = getUser(username);
  if (!user) return null;
  const charge = Math.max(0, Math.ceil(Number(points || 0)));
  if (!charge) return user;
  const nextCredits = user.role === "admin" ? Number(user.credits || 0) : Math.max(0, Number(user.credits || 0) - charge);
  execSql(`
UPDATE users
SET credits = ${nextCredits}, updated_at = ${sql(nowIso())}
WHERE username = ${sql(username)};

CREATE TABLE IF NOT EXISTS credit_transactions (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  points INTEGER NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO credit_transactions (id, username, points, reason, created_at)
VALUES (${sql(crypto.randomUUID())}, ${sql(username)}, ${-charge}, ${sql(reason)}, ${sql(nowIso())});
`);
  return getUser(username);
}

function initUsersTableOnly() {
  execSql(`
CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'student',
  status TEXT NOT NULL DEFAULT 'active',
  credits INTEGER NOT NULL DEFAULT 5000,
  current_session_id TEXT,
  current_session_created_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);
  ensureUserColumns();
}

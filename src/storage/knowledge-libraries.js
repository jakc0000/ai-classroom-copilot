import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { config, projectRoot } from "../config.js";

const automotiveOwner = config.auth.username.trim().toLowerCase();
const automotiveSlug = "automotive_ev";

function runSqlite(args, input = "") {
  const result = spawnSync("sqlite3", args, {
    input,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024
  });

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `sqlite3 exited with status ${result.status}`);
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

function initKnowledgeLibraryTables() {
  execSql(`
CREATE TABLE IF NOT EXISTS knowledge_libraries (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  owner_username TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_knowledge_library_settings (
  username TEXT NOT NULL,
  library_slug TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (username, library_slug)
);
`);

  const now = nowIso();
  execSql(`
INSERT INTO knowledge_libraries (slug, title, owner_username, visibility, created_at, updated_at)
SELECT ${sql(automotiveSlug)}, 'Automotive EV', ${sql(automotiveOwner)}, 'private', ${sql(now)}, ${sql(now)}
WHERE NOT EXISTS (SELECT 1 FROM knowledge_libraries WHERE slug = ${sql(automotiveSlug)});

INSERT INTO user_knowledge_library_settings (username, library_slug, enabled, created_at, updated_at)
SELECT ${sql(automotiveOwner)}, ${sql(automotiveSlug)}, 1, ${sql(now)}, ${sql(now)}
WHERE NOT EXISTS (
  SELECT 1 FROM user_knowledge_library_settings
  WHERE username = ${sql(automotiveOwner)} AND library_slug = ${sql(automotiveSlug)}
);
`);
}

export function getAutomotiveLibraryOwner() {
  return automotiveOwner;
}

export function ownerAutomotiveKnowledgeExists() {
  return fs.existsSync(path.join(projectRoot, "knowledge", "automotive", "concepts.json"));
}

export function getAutomotiveLibrarySettings(username = "") {
  initKnowledgeLibraryTables();
  const cleanUsername = String(username || "").trim().toLowerCase();
  const row = query(`
SELECT slug, title, owner_username, visibility, created_at, updated_at
FROM knowledge_libraries
WHERE slug = ${sql(automotiveSlug)}
LIMIT 1;
`)[0] || null;
  const userSetting = query(`
SELECT enabled
FROM user_knowledge_library_settings
WHERE username = ${sql(cleanUsername)} AND library_slug = ${sql(automotiveSlug)}
LIMIT 1;
`)[0] || null;
  const hasSource = ownerAutomotiveKnowledgeExists();
  const isOwner = cleanUsername === automotiveOwner;
  const visibleToOthers = row?.visibility === "public";
  const hasUseRight = hasSource && (isOwner || visibleToOthers);
  const enabled = userSetting ? Boolean(Number(userSetting.enabled)) : true;

  return {
    slug: automotiveSlug,
    title: row?.title || "Automotive EV",
    owner_username: row?.owner_username || automotiveOwner,
    is_owner: isOwner,
    visibility: row?.visibility || "private",
    visible_to_others: visibleToOthers,
    has_source: hasSource,
    has_use_right: hasUseRight,
    enabled_for_user: enabled,
    available: hasUseRight && enabled,
    created_at: row?.created_at || null,
    updated_at: row?.updated_at || null
  };
}

export function updateAutomotiveLibrarySettings(username = "", updates = {}) {
  initKnowledgeLibraryTables();
  const cleanUsername = String(username || "").trim().toLowerCase();
  const now = nowIso();
  const current = getAutomotiveLibrarySettings(cleanUsername);

  if (current.is_owner && Object.prototype.hasOwnProperty.call(updates, "visible_to_others")) {
    const visibility = updates.visible_to_others ? "public" : "private";
    execSql(`
UPDATE knowledge_libraries
SET visibility = ${sql(visibility)}, updated_at = ${sql(now)}
WHERE slug = ${sql(automotiveSlug)};
`);
  }

  if (Object.prototype.hasOwnProperty.call(updates, "enabled_for_user")) {
    const enabled = updates.enabled_for_user ? 1 : 0;
    execSql(`
INSERT INTO user_knowledge_library_settings (username, library_slug, enabled, created_at, updated_at)
VALUES (${sql(cleanUsername)}, ${sql(automotiveSlug)}, ${enabled}, ${sql(now)}, ${sql(now)})
ON CONFLICT(username, library_slug) DO UPDATE SET
  enabled = excluded.enabled,
  updated_at = excluded.updated_at;
`);
  }

  return getAutomotiveLibrarySettings(cleanUsername);
}

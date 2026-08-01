import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";

const emptyDatabase = {
  lesson_sessions: [],
  transcript_chunks: [],
  translation_chunks: [],
  chat_messages: [],
  summaries: [],
  board_snapshots: []
};

const schema = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lesson_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  course TEXT,
  title TEXT,
  lesson_title TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  speakers_json TEXT NOT NULL DEFAULT '[]',
  concepts_detected_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  ended_at TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS transcript_chunks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  speaker_id TEXT,
  speaker_label TEXT,
  speaker_index INTEGER,
  text TEXT NOT NULL,
  concepts_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT,
  revised_at TEXT
);

CREATE TABLE IF NOT EXISTS translation_chunks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  transcript_chunk_id TEXT,
  text TEXT NOT NULL,
  created_at TEXT,
  revised_at TEXT
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS summaries (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  title TEXT,
  bullets_json TEXT NOT NULL DEFAULT '[]',
  concepts_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS board_snapshots (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  filename TEXT,
  mime_type TEXT,
  size INTEGER,
  image_path TEXT,
  analysis TEXT,
  created_at TEXT,
  deleted_at TEXT
);

`;

const indexes = `
CREATE INDEX IF NOT EXISTS idx_lesson_sessions_user_started ON lesson_sessions(user_id, started_at);
CREATE INDEX IF NOT EXISTS idx_transcript_chunks_session_created ON transcript_chunks(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_translation_chunks_transcript ON translation_chunks(transcript_chunk_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON chat_messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_summaries_session_created ON summaries(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_board_snapshots_session_created ON board_snapshots(session_id, created_at);
`;

const compatibilityColumns = {
  lesson_sessions: [
    ["user_id", "TEXT"],
    ["title", "TEXT"],
    ["lesson_title", "TEXT"],
    ["status", "TEXT NOT NULL DEFAULT 'active'"],
    ["speakers_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["concepts_detected_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["created_at", "TEXT"],
    ["updated_at", "TEXT"]
  ],
  transcript_chunks: [
    ["speaker_id", "TEXT"],
    ["speaker_label", "TEXT"],
    ["speaker_index", "INTEGER"],
    ["concepts_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["revised_at", "TEXT"]
  ],
  translation_chunks: [
    ["revised_at", "TEXT"]
  ],
  summaries: [
    ["title", "TEXT"],
    ["bullets_json", "TEXT NOT NULL DEFAULT '[]'"],
    ["concepts_json", "TEXT NOT NULL DEFAULT '[]'"]
  ],
  board_snapshots: [
    ["filename", "TEXT"],
    ["mime_type", "TEXT"],
    ["size", "INTEGER"],
    ["image_path", "TEXT"],
    ["analysis", "TEXT"],
    ["deleted_at", "TEXT"]
  ]
};

function runSqlite(args, input = "") {
  const result = spawnSync("sqlite3", args, {
    input,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr || `sqlite3 exited with status ${result.status}`);
  }
  return result.stdout || "";
}

function execSql(sql) {
  fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
  return runSqlite([config.databasePath], sql);
}

function query(sql) {
  fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
  const output = runSqlite(["-json", config.databasePath, sql]);
  if (!output.trim()) return [];
  return JSON.parse(output);
}

function sql(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sqlNumber(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "NULL";
  return String(Number(value));
}

function jsonText(value, fallback = []) {
  return JSON.stringify(value === undefined ? fallback : value);
}

function parseJson(value, fallback = []) {
  if (Array.isArray(value) || (value && typeof value === "object")) return value;
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function firstValue(sqlStatement, fallback = null) {
  const rows = query(sqlStatement);
  const row = rows[0];
  if (!row) return fallback;
  return Object.values(row)[0] ?? fallback;
}

function normalizeArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeDatabase(db = {}) {
  return {
    ...emptyDatabase,
    ...db,
    lesson_sessions: normalizeArray(db.lesson_sessions),
    transcript_chunks: normalizeArray(db.transcript_chunks),
    translation_chunks: normalizeArray(db.translation_chunks),
    chat_messages: normalizeArray(db.chat_messages),
    summaries: normalizeArray(db.summaries),
    board_snapshots: normalizeArray(db.board_snapshots)
  };
}

function ensureCompatibilityColumns() {
  for (const [table, columns] of Object.entries(compatibilityColumns)) {
    const existing = new Set(query(`PRAGMA table_info(${table});`).map((row) => row.name));
    for (const [name, definition] of columns) {
      if (!existing.has(name)) execSql(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition};`);
    }
  }
}

function setMetadata(key, value) {
  const now = new Date().toISOString();
  execSql(`
INSERT INTO app_metadata (key, value, updated_at)
VALUES (${sql(key)}, ${sql(value)}, ${sql(now)})
ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
`);
}

function getMetadata(key) {
  return firstValue(`SELECT value FROM app_metadata WHERE key = ${sql(key)} LIMIT 1;`);
}

function totalApplicationRows() {
  const tables = ["lesson_sessions", "transcript_chunks", "translation_chunks", "chat_messages", "summaries", "board_snapshots"];
  return tables.reduce((total, table) => total + Number(firstValue(`SELECT COUNT(*) FROM ${table};`, 0)), 0);
}

function insertLegacyRows(table, rows, mapper) {
  if (!rows.length) return "";
  return rows.map((row) => mapper(row)).join("\n");
}

function importLegacyJsonIfNeeded() {
  if (!config.legacyJsonDatabasePath || getMetadata("legacy_json_imported_at")) return;
  if (!fs.existsSync(config.legacyJsonDatabasePath)) return;

  if (totalApplicationRows() > 0) {
    setMetadata("legacy_json_import_skipped_existing_rows", new Date().toISOString());
    return;
  }

  const legacy = normalizeDatabase(JSON.parse(fs.readFileSync(config.legacyJsonDatabasePath, "utf8")));
  const statements = [];

  statements.push(insertLegacyRows("lesson_sessions", legacy.lesson_sessions, (row) => `
INSERT OR IGNORE INTO lesson_sessions (
  id, user_id, course, title, lesson_title, status, speakers_json, concepts_detected_json,
  started_at, ended_at, created_at, updated_at
) VALUES (
  ${sql(row.id)}, ${sql(row.user_id)}, ${sql(row.course)}, ${sql(row.title || row.lesson_title)},
  ${sql(row.lesson_title || row.title)}, ${sql(row.status || (row.ended_at ? "ended" : "active"))},
  ${sql(jsonText(row.speakers_json))}, ${sql(jsonText(row.concepts_detected_json))},
  ${sql(row.started_at)}, ${sql(row.ended_at)}, ${sql(row.created_at || row.started_at)}, ${sql(row.updated_at || row.ended_at || row.started_at)}
);`));

  statements.push(insertLegacyRows("transcript_chunks", legacy.transcript_chunks, (row) => `
INSERT OR IGNORE INTO transcript_chunks (
  id, session_id, speaker_id, speaker_label, speaker_index, text, concepts_json, created_at, revised_at
) VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.speaker_id || "speaker-1")},
  ${sql(row.speaker_label || "Speaker 1")}, ${sqlNumber(row.speaker_index || 1)},
  ${sql(row.text || "")}, ${sql(jsonText(row.concepts_json))}, ${sql(row.created_at)}, ${sql(row.revised_at)}
);`));

  statements.push(insertLegacyRows("translation_chunks", legacy.translation_chunks, (row) => `
INSERT OR IGNORE INTO translation_chunks (
  id, session_id, transcript_chunk_id, text, created_at, revised_at
) VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.transcript_chunk_id)},
  ${sql(row.text || "")}, ${sql(row.created_at)}, ${sql(row.revised_at)}
);`));

  statements.push(insertLegacyRows("chat_messages", legacy.chat_messages, (row) => `
INSERT OR IGNORE INTO chat_messages (id, session_id, role, content, created_at)
VALUES (${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.role)}, ${sql(row.content || "")}, ${sql(row.created_at)});
`));

  statements.push(insertLegacyRows("summaries", legacy.summaries, (row) => `
INSERT OR IGNORE INTO summaries (id, session_id, title, bullets_json, concepts_json, content, created_at)
VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.title || "课堂增量总结")},
  ${sql(jsonText(row.bullets_json))}, ${sql(jsonText(row.concepts_json))},
  ${sql(row.content || "")}, ${sql(row.created_at)}
);`));

  statements.push(insertLegacyRows("board_snapshots", legacy.board_snapshots, (row) => `
INSERT OR IGNORE INTO board_snapshots (
  id, session_id, filename, mime_type, size, image_path, analysis, created_at, deleted_at
) VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.filename)}, ${sql(row.mime_type)},
  ${sqlNumber(row.size)}, ${sql(row.image_path)}, ${sql(row.analysis)}, ${sql(row.created_at)}, ${sql(row.deleted_at)}
);`));

  execSql(`
BEGIN;
${statements.filter(Boolean).join("\n")}
COMMIT;
`);

  setMetadata("legacy_json_imported_at", new Date().toISOString());
  setMetadata("legacy_json_import_source", config.legacyJsonDatabasePath);
}

export function initDatabase() {
  execSql(schema);
  ensureCompatibilityColumns();
  execSql(indexes);
  execSql("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('001_sqlite_formalization', datetime('now'));");
  importLegacyJsonIfNeeded();
}

function sessionBelongsToUser(session, userId) {
  if (!session) return false;
  if (!userId) return true;
  return !session.user_id || session.user_id === userId;
}

function normalizeSession(row) {
  if (!row) return null;
  return {
    ...row,
    speakers_json: parseJson(row.speakers_json),
    concepts_detected_json: parseJson(row.concepts_detected_json)
  };
}

function normalizeTranscript(row) {
  if (!row) return null;
  return {
    ...row,
    speaker_index: Number(row.speaker_index || 1),
    concepts_json: parseJson(row.concepts_json)
  };
}

function normalizeSummary(row) {
  if (!row) return null;
  return {
    ...row,
    bullets_json: parseJson(row.bullets_json),
    concepts_json: parseJson(row.concepts_json)
  };
}

export function createLessonSession({ course, title, userId }) {
  const now = new Date().toISOString();
  const session = {
    id: randomUUID(),
    user_id: userId || null,
    course,
    title: title || null,
    lesson_title: title || null,
    status: "active",
    speakers_json: [],
    concepts_detected_json: [],
    started_at: now,
    ended_at: null,
    created_at: now,
    updated_at: now
  };

  execSql(`
INSERT INTO lesson_sessions (
  id, user_id, course, title, lesson_title, status, speakers_json, concepts_detected_json,
  started_at, ended_at, created_at, updated_at
) VALUES (
  ${sql(session.id)}, ${sql(session.user_id)}, ${sql(session.course)}, ${sql(session.title)}, ${sql(session.lesson_title)},
  ${sql(session.status)}, ${sql(jsonText(session.speakers_json))}, ${sql(jsonText(session.concepts_detected_json))},
  ${sql(session.started_at)}, ${sql(session.ended_at)}, ${sql(session.created_at)}, ${sql(session.updated_at)}
);
`);

  return session;
}

export function getLessonSession(sessionId) {
  return normalizeSession(query(`SELECT * FROM lesson_sessions WHERE id = ${sql(sessionId)} LIMIT 1;`)[0] || null);
}

export function getLessonSessionForUser(sessionId, userId) {
  const session = getLessonSession(sessionId);
  return sessionBelongsToUser(session, userId) ? session : null;
}

export function listLessonSessionsForUser(userId) {
  const where = userId ? `WHERE user_id IS NULL OR user_id = ${sql(userId)}` : "";
  return query(`SELECT * FROM lesson_sessions ${where} ORDER BY started_at DESC;`).map(normalizeSession);
}

export function endLessonSession(sessionId, { userId, speakers = [], conceptsDetected = [] } = {}) {
  const session = getLessonSession(sessionId);
  if (!sessionBelongsToUser(session, userId)) return null;

  const endedAt = new Date().toISOString();
  execSql(`
UPDATE lesson_sessions
SET status = 'ended',
    ended_at = ${sql(endedAt)},
    speakers_json = ${sql(jsonText(speakers))},
    concepts_detected_json = ${sql(jsonText(conceptsDetected))},
    updated_at = ${sql(endedAt)}
WHERE id = ${sql(sessionId)};
`);

  return getLessonSession(sessionId);
}

export function insertTranscriptChunk(sessionId, text, speaker = {}, concepts = []) {
  const row = {
    id: randomUUID(),
    session_id: sessionId,
    speaker_id: speaker.id || "speaker-1",
    speaker_label: speaker.label || "Speaker 1",
    speaker_index: speaker.index || 1,
    text,
    concepts_json: concepts,
    created_at: new Date().toISOString(),
    revised_at: null
  };

  execSql(`
INSERT INTO transcript_chunks (
  id, session_id, speaker_id, speaker_label, speaker_index, text, concepts_json, created_at, revised_at
) VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.speaker_id)}, ${sql(row.speaker_label)},
  ${sqlNumber(row.speaker_index)}, ${sql(row.text)}, ${sql(jsonText(row.concepts_json))}, ${sql(row.created_at)}, NULL
);
`);

  return row;
}

export function insertTranslationChunk(sessionId, transcriptChunkId, text) {
  const row = {
    id: randomUUID(),
    session_id: sessionId,
    transcript_chunk_id: transcriptChunkId,
    text,
    created_at: new Date().toISOString(),
    revised_at: null
  };

  execSql(`
INSERT INTO translation_chunks (id, session_id, transcript_chunk_id, text, created_at, revised_at)
VALUES (${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.transcript_chunk_id)}, ${sql(row.text)}, ${sql(row.created_at)}, NULL);
`);

  return row;
}

export function updateCaptionPair(sessionId, transcriptChunkId, { transcriptText, translationText } = {}) {
  const transcript = normalizeTranscript(query(`
SELECT * FROM transcript_chunks WHERE id = ${sql(transcriptChunkId)} AND session_id = ${sql(sessionId)} LIMIT 1;
`)[0] || null);
  if (!transcript) return null;

  const revisedAt = new Date().toISOString();
  if (typeof transcriptText === "string" && transcriptText.trim()) {
    execSql(`
UPDATE transcript_chunks
SET text = ${sql(transcriptText.trim())}, revised_at = ${sql(revisedAt)}
WHERE id = ${sql(transcriptChunkId)} AND session_id = ${sql(sessionId)};
`);
  }

  let translation = query(`
SELECT * FROM translation_chunks WHERE transcript_chunk_id = ${sql(transcriptChunkId)} AND session_id = ${sql(sessionId)} LIMIT 1;
`)[0] || null;
  if (translation && typeof translationText === "string" && translationText.trim()) {
    execSql(`
UPDATE translation_chunks
SET text = ${sql(translationText.trim())}, revised_at = ${sql(revisedAt)}
WHERE id = ${sql(translation.id)};
`);
    translation = query(`SELECT * FROM translation_chunks WHERE id = ${sql(translation.id)} LIMIT 1;`)[0] || null;
  }

  return {
    transcript: normalizeTranscript(query(`SELECT * FROM transcript_chunks WHERE id = ${sql(transcriptChunkId)} LIMIT 1;`)[0] || null),
    translation
  };
}

export function addChatMessage(sessionId, role, content) {
  const row = {
    id: randomUUID(),
    session_id: sessionId,
    role,
    content,
    created_at: new Date().toISOString()
  };

  execSql(`
INSERT INTO chat_messages (id, session_id, role, content, created_at)
VALUES (${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.role)}, ${sql(row.content)}, ${sql(row.created_at)});
`);

  return row;
}

export function createSummary(sessionId, summary = {}) {
  const content = typeof summary === "string" ? summary : summary.content;
  const row = {
    id: randomUUID(),
    session_id: sessionId,
    title: typeof summary === "object" && summary.title ? summary.title : "课堂增量总结",
    bullets_json: typeof summary === "object" && Array.isArray(summary.bullets) ? summary.bullets : [],
    concepts_json: typeof summary === "object" && Array.isArray(summary.concepts) ? summary.concepts : [],
    content: content || "",
    created_at: new Date().toISOString()
  };

  execSql(`
INSERT INTO summaries (id, session_id, title, bullets_json, concepts_json, content, created_at)
VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.title)}, ${sql(jsonText(row.bullets_json))},
  ${sql(jsonText(row.concepts_json))}, ${sql(row.content)}, ${sql(row.created_at)}
);
`);

  return row;
}

export function getLatestSummary(sessionId) {
  return normalizeSummary(query(`
SELECT * FROM summaries WHERE session_id = ${sql(sessionId)} ORDER BY created_at DESC LIMIT 1;
`)[0] || null);
}

export function getSessionSummaries(sessionId) {
  return query(`SELECT * FROM summaries WHERE session_id = ${sql(sessionId)} ORDER BY created_at ASC;`).map(normalizeSummary);
}

export function getSessionTimeline(sessionId) {
  return query(`
SELECT
  transcript_chunks.*,
  translation_chunks.text AS translation_text
FROM transcript_chunks
LEFT JOIN translation_chunks ON translation_chunks.transcript_chunk_id = transcript_chunks.id
WHERE transcript_chunks.session_id = ${sql(sessionId)}
ORDER BY transcript_chunks.created_at ASC;
`).map((row) => ({
    id: row.id,
    speaker_id: row.speaker_id || "speaker-1",
    speaker_label: row.speaker_label || "Speaker 1",
    speaker_index: Number(row.speaker_index || 1),
    transcript: row.text,
    translation: row.translation_text || "",
    concepts: parseJson(row.concepts_json),
    created_at: row.created_at
  }));
}

export function getSessionSpeakers(sessionId) {
  const speakers = new Map();
  for (const row of getSessionTimeline(sessionId)) {
    speakers.set(row.speaker_id, {
      id: row.speaker_id,
      label: row.speaker_label,
      index: row.speaker_index
    });
  }
  return [...speakers.values()].sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
}

export function getSessionConcepts(sessionId) {
  const concepts = new Set();
  for (const row of getSessionTimeline(sessionId)) {
    for (const concept of row.concepts || []) concepts.add(concept);
  }
  for (const summary of getSessionSummaries(sessionId)) {
    for (const concept of summary.concepts_json || []) concepts.add(concept);
  }
  return [...concepts].sort();
}

export function getRecentContext(sessionId, minutes) {
  const cutoff = Date.now() - Number(minutes) * 60 * 1000;
  return getSessionTimeline(sessionId)
    .filter((row) => new Date(row.created_at).getTime() >= cutoff)
    .slice(-200);
}

export function createBoardSnapshot({ sessionId, filename, mimeType, size, imagePath, analysis }) {
  const row = {
    id: randomUUID(),
    session_id: sessionId,
    filename,
    mime_type: mimeType,
    size,
    image_path: imagePath,
    analysis,
    created_at: new Date().toISOString(),
    deleted_at: null
  };

  execSql(`
INSERT INTO board_snapshots (
  id, session_id, filename, mime_type, size, image_path, analysis, created_at, deleted_at
) VALUES (
  ${sql(row.id)}, ${sql(row.session_id)}, ${sql(row.filename)}, ${sql(row.mime_type)}, ${sqlNumber(row.size)},
  ${sql(row.image_path)}, ${sql(row.analysis)}, ${sql(row.created_at)}, NULL
);
`);

  return row;
}

export function getSessionBoardSnapshots(sessionId) {
  return query(`SELECT * FROM board_snapshots WHERE session_id = ${sql(sessionId)} ORDER BY created_at ASC;`);
}

export function getRecentBoardSnapshots(sessionId, limit = 5) {
  return query(`
SELECT * FROM board_snapshots
WHERE session_id = ${sql(sessionId)}
ORDER BY created_at DESC
LIMIT ${Math.max(1, Number(limit) || 5)};
`).reverse();
}

export function markBoardSnapshotImagesDeleted(sessionId) {
  const deletedAt = new Date().toISOString();
  const snapshots = getSessionBoardSnapshots(sessionId).filter((snapshot) => snapshot.image_path);
  execSql(`
UPDATE board_snapshots
SET deleted_at = ${sql(deletedAt)}, image_path = NULL
WHERE session_id = ${sql(sessionId)} AND image_path IS NOT NULL;
`);
  return snapshots.length;
}

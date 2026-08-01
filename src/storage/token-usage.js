import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { config, projectRoot } from "../config.js";
import { chargeUserCredits, ensureUserHasCredits } from "./users.js";

const legacyUsagePath = path.resolve(projectRoot, "data/token-usage.json");
const pricingPath = path.resolve(projectRoot, "models/pricing.json");

const FEATURE_LABELS = {
  stt: "STT",
  translation: "Translation",
  chat: "Chat",
  summary: "Summary",
  image_analysis: "Image Analysis"
};
const DEFAULT_ADMIN_USAGE_USERNAME = "macbook13";

function nowIso() {
  return new Date().toISOString();
}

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

function sqlNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return String(number);
}

function parseJson(value, fallback = null) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function readPricing() {
  if (!fs.existsSync(pricingPath)) return { models: {}, defaults: {} };
  return parseJson(fs.readFileSync(pricingPath, "utf8"), { models: {}, defaults: {} });
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || "").length / 4));
}

export function inferUsageFeature(task = "unknown") {
  const key = String(task || "unknown");
  if (key === "stt" || key === "transcription") return "stt";
  if (key === "translation" || key === "caption_revision") return "translation";
  if (key === "lesson_summary") return "summary";
  if (key === "image_analysis" || key === "board_vision") return "image_analysis";
  return "chat";
}

function ensureUsageTable() {
  execSql(`
CREATE TABLE IF NOT EXISTS api_usage_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  username TEXT,
  session_id TEXT,
  course TEXT,
  feature TEXT NOT NULL,
  task TEXT NOT NULL,
  soul_id TEXT,
  model_tier TEXT,
  provider TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  audio_seconds REAL NOT NULL DEFAULT 0,
  image_count INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  cost_source TEXT,
  estimated INTEGER NOT NULL DEFAULT 1,
  raw_usage_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_api_usage_user_created ON api_usage_events(username, created_at);
CREATE INDEX IF NOT EXISTS idx_api_usage_session_created ON api_usage_events(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_api_usage_feature_created ON api_usage_events(feature, created_at);
`);
  importLegacyTokenJsonIfNeeded();
  ensureUsageColumns();
}

function ensureUsageColumns() {
  const existing = new Set(query("PRAGMA table_info(api_usage_events);").map((row) => row.name));
  if (!existing.has("credits_charged")) {
    execSql("ALTER TABLE api_usage_events ADD COLUMN credits_charged INTEGER NOT NULL DEFAULT 0;");
  }
}

function ensureBillingAccumulatorTable() {
  execSql(`
CREATE TABLE IF NOT EXISTS credit_billing_accumulators (
  username TEXT PRIMARY KEY,
  remainder_credits REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`);
}

function consumeUserCreditRemainder(username, rawCredits) {
  const value = Number(rawCredits || 0);
  if (!username || !Number.isFinite(value) || value <= 0) return 0;
  ensureBillingAccumulatorTable();
  const row = query(`
SELECT remainder_credits
FROM credit_billing_accumulators
WHERE username = ${sql(username)}
LIMIT 1;
`)[0];
  const previous = Number(row?.remainder_credits || 0);
  const total = previous + value;
  const charge = Math.floor(total + 1e-9);
  const remainder = total - charge;
  execSql(`
INSERT INTO credit_billing_accumulators (username, remainder_credits, updated_at)
VALUES (${sql(username)}, ${sqlNumber(remainder)}, ${sql(nowIso())})
ON CONFLICT(username) DO UPDATE SET
  remainder_credits = excluded.remainder_credits,
  updated_at = excluded.updated_at;
`);
  return charge;
}

function hasImportedLegacyUsage() {
  try {
    const rows = query("SELECT COUNT(*) AS count FROM api_usage_events WHERE cost_source = 'legacy_token_usage_json';");
    return Number(rows[0]?.count || 0) > 0;
  } catch {
    return false;
  }
}

function importLegacyTokenJsonIfNeeded() {
  if (!fs.existsSync(legacyUsagePath) || hasImportedLegacyUsage()) return;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(legacyUsagePath, "utf8"));
  } catch {
    return;
  }
  const events = Array.isArray(parsed?.events) ? parsed.events : [];
  if (!events.length) return;

  const statements = events.map((event) => {
    const inputTokens = Number(event.input_tokens || 0);
    const outputTokens = Number(event.output_tokens || 0);
    const totalTokens = Number(event.total_tokens || inputTokens + outputTokens);
    const task = event.task || "unknown";
    return `
INSERT OR IGNORE INTO api_usage_events (
  id, created_at, username, session_id, course, feature, task, soul_id, model_tier,
  provider, model, input_tokens, output_tokens, total_tokens, audio_seconds, image_count,
  cost_usd, cost_source, estimated, raw_usage_json
) VALUES (
  ${sql(event.id || crypto.randomUUID())}, ${sql(event.created_at || nowIso())}, ${sql(event.username)},
  ${sql(event.session_id)}, ${sql(event.course)}, ${sql(inferUsageFeature(task))}, ${sql(task)}, ${sql(event.soul_id)},
  ${sql(event.model_tier)}, ${sql(event.provider)}, ${sql(event.model)}, ${sqlNumber(inputTokens)},
  ${sqlNumber(outputTokens)}, ${sqlNumber(totalTokens)}, 0, 0, 0, 'legacy_token_usage_json', 1, '{}'
);`;
  }).join("\n");

  execSql(`BEGIN;\n${statements}\nCOMMIT;`);
}

export function normalizeOpenAIUsage(rawUsage = {}, fallback = {}) {
  const usage = rawUsage && typeof rawUsage === "object" ? rawUsage : {};
  const inputTokens = Number(
    usage.input_tokens ??
    usage.prompt_tokens ??
    usage.input_token_count ??
    fallback.input_tokens ??
    0
  );
  const outputTokens = Number(
    usage.output_tokens ??
    usage.completion_tokens ??
    usage.output_token_count ??
    fallback.output_tokens ??
    0
  );
  const totalTokens = Number(
    usage.total_tokens ??
    usage.total_token_count ??
    fallback.total_tokens ??
    inputTokens + outputTokens
  );
  const audioSeconds = Number(
    usage.seconds ??
    usage.duration ??
    usage.audio_seconds ??
    fallback.audio_seconds ??
    0
  );
  const imageCount = Number(fallback.image_count || usage.image_count || 0);
  return {
    input_tokens: Number.isFinite(inputTokens) ? inputTokens : 0,
    output_tokens: Number.isFinite(outputTokens) ? outputTokens : 0,
    total_tokens: Number.isFinite(totalTokens) ? totalTokens : 0,
    audio_seconds: Number.isFinite(audioSeconds) ? audioSeconds : 0,
    image_count: Number.isFinite(imageCount) ? imageCount : 0
  };
}

export function calculateUsageCost({ provider, model, feature, input_tokens = 0, output_tokens = 0, total_tokens = 0, audio_seconds = 0, image_count = 0 } = {}) {
  const pricing = readPricing();
  const modelPricing = pricing.models?.[model] || pricing.defaults?.[provider] || {};
  const inputPerMillion = Number(modelPricing.input_per_million_tokens_usd || 0);
  const outputPerMillion = Number(modelPricing.output_per_million_tokens_usd || 0);
  const totalPerMillion = Number(modelPricing.total_per_million_tokens_usd || 0);
  const characterPerMillion = Number(modelPricing.character_per_million_usd || 0);
  const audioMinute = Number(modelPricing.audio_per_minute_usd || 0);
  const imageUnit = Number(modelPricing.image_analysis_per_image_usd || 0);

  let cost = 0;
  if (inputPerMillion || outputPerMillion) {
    cost += (Number(input_tokens || 0) / 1_000_000) * inputPerMillion;
    cost += (Number(output_tokens || 0) / 1_000_000) * outputPerMillion;
  } else if (totalPerMillion) {
    cost += (Number(total_tokens || 0) / 1_000_000) * totalPerMillion;
  }
  if (characterPerMillion) cost += (Number(total_tokens || 0) / 1_000_000) * characterPerMillion;
  if (feature === "stt" && audioMinute) cost += (Number(audio_seconds || 0) / 60) * audioMinute;
  if (feature === "image_analysis" && imageUnit) cost += Number(image_count || 0) * imageUnit;

  return {
    cost_usd: Number(cost.toFixed(8)),
    cost_source: modelPricing.source || "pricing_config"
  };
}

function emptyBucket(label) {
  return {
    label,
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    audio_seconds: 0,
    image_count: 0,
    cost_usd: 0,
    credits_charged: 0,
    calls: 0
  };
}

function displayCreditsForEvent(event) {
  const cost = Number(event.cost_usd || 0);
  return cost > 0 ? cost * 1000 : 0;
}

function addToBucket(bucket, event) {
  bucket.input_tokens += Number(event.input_tokens || 0);
  bucket.output_tokens += Number(event.output_tokens || 0);
  bucket.total_tokens += Number(event.total_tokens || 0);
  bucket.audio_seconds += Number(event.audio_seconds || 0);
  bucket.image_count += Number(event.image_count || 0);
  bucket.cost_usd += Number(event.cost_usd || 0);
  bucket.credits_charged += displayCreditsForEvent(event);
  bucket.calls += 1;
}

function finalizeBucket(bucket) {
  bucket.cost_usd = Number(bucket.cost_usd.toFixed(8));
  bucket.credits_charged = bucket.cost_usd > 0 ? Math.round(bucket.cost_usd * 1000) : 0;
  return bucket;
}

const USAGE_DAY_TIME_ZONE = process.env.USAGE_DAY_TIME_ZONE || "America/Los_Angeles";

function dayKeyInUsageTimeZone(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: USAGE_DAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function startOfWeek(date) {
  const copy = new Date(date);
  const day = copy.getDay();
  const diff = day === 0 ? 6 : day - 1;
  copy.setHours(0, 0, 0, 0);
  copy.setDate(copy.getDate() - diff);
  return copy;
}

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function normalizeEvent(row) {
  return {
    ...row,
    input_tokens: Number(row.input_tokens || 0),
    output_tokens: Number(row.output_tokens || 0),
    total_tokens: Number(row.total_tokens || 0),
    audio_seconds: Number(row.audio_seconds || 0),
    image_count: Number(row.image_count || 0),
    cost_usd: Number(row.cost_usd || 0),
    credits_charged: Number(row.credits_charged || 0),
    estimated: Boolean(row.estimated),
    raw_usage: parseJson(row.raw_usage_json, {})
  };
}

function resolveUsageIdentity(event = {}) {
  const sessionId = event.session_id || null;
  if (event.username || !sessionId) {
    return {
      username: event.username || DEFAULT_ADMIN_USAGE_USERNAME,
      session_id: sessionId,
      course: event.course || null
    };
  }

  const session = query(`
SELECT user_id, course
FROM lesson_sessions
WHERE id = ${sql(sessionId)}
LIMIT 1;
`)[0];

  return {
    username: session?.user_id || null,
    session_id: sessionId,
    course: event.course || session?.course || null
  };
}

export function recordTokenUsage(event) {
  ensureUsageTable();
  ensureBillingAccumulatorTable();
  const identity = resolveUsageIdentity(event);
  const feature = event.feature || inferUsageFeature(event.task);
  const normalizedUsage = normalizeOpenAIUsage(event.raw_usage, event);
  const estimated = event.estimated === undefined ? !event.raw_usage : Boolean(event.estimated);
  const cost = calculateUsageCost({
    provider: event.provider,
    model: event.model,
    feature,
    ...normalizedUsage
  });
  const rawCredits = cost.cost_usd > 0 ? cost.cost_usd * 1000 : 0;
  const chargeCredits = identity.username && event.charge_credits !== false
    ? consumeUserCreditRemainder(identity.username, rawCredits)
    : Math.round(rawCredits);
  const record = {
    id: crypto.randomUUID(),
    created_at: nowIso(),
    username: identity.username,
    session_id: identity.session_id,
    course: identity.course,
    feature,
    task: event.task || "unknown",
    soul_id: event.soul_id || null,
    model_tier: event.model_tier || null,
    provider: event.provider || null,
    model: event.model || null,
    ...normalizedUsage,
    cost_usd: cost.cost_usd,
    credits_charged: chargeCredits,
    cost_source: cost.cost_source,
    estimated,
    raw_usage_json: JSON.stringify(event.raw_usage || {})
  };

  execSql(`
INSERT INTO api_usage_events (
  id, created_at, username, session_id, course, feature, task, soul_id, model_tier,
  provider, model, input_tokens, output_tokens, total_tokens, audio_seconds, image_count,
  cost_usd, cost_source, estimated, raw_usage_json, credits_charged
) VALUES (
  ${sql(record.id)}, ${sql(record.created_at)}, ${sql(record.username)}, ${sql(record.session_id)}, ${sql(record.course)},
  ${sql(record.feature)}, ${sql(record.task)}, ${sql(record.soul_id)}, ${sql(record.model_tier)}, ${sql(record.provider)},
  ${sql(record.model)}, ${sqlNumber(record.input_tokens)}, ${sqlNumber(record.output_tokens)}, ${sqlNumber(record.total_tokens)},
  ${sqlNumber(record.audio_seconds)}, ${sqlNumber(record.image_count)}, ${sqlNumber(record.cost_usd)}, ${sql(record.cost_source)},
  ${record.estimated ? 1 : 0}, ${sql(record.raw_usage_json)}, ${sqlNumber(record.credits_charged)}
);
`);

  if (record.username && record.credits_charged > 0 && event.charge_credits !== false) {
    chargeUserCredits(record.username, record.credits_charged, `${record.feature}:${record.task}`);
  }

  return { ...record, raw_usage: event.raw_usage || {} };
}

export function assertUsageCredits(usage = {}) {
  const identity = resolveUsageIdentity(usage);
  if (!identity.username) return null;
  return ensureUserHasCredits(identity.username);
}

function buildFeatureBreakdown(events) {
  const totalCredits = events.reduce((sum, event) => sum + displayCreditsForEvent(event), 0);
  const byFeature = new Map();
  for (const event of events) {
    const feature = event.feature || "chat";
    if (!byFeature.has(feature)) byFeature.set(feature, emptyBucket(feature));
    addToBucket(byFeature.get(feature), event);
  }
  return [...byFeature.entries()]
    .map(([feature, bucket]) => {
      finalizeBucket(bucket);
      return {
        feature,
        label: FEATURE_LABELS[feature] || feature,
        calls: bucket.calls,
        input_tokens: bucket.input_tokens,
        output_tokens: bucket.output_tokens,
        total_tokens: bucket.total_tokens,
        audio_seconds: bucket.audio_seconds,
        image_count: bucket.image_count,
        cost_usd: bucket.cost_usd,
        credits_charged: bucket.credits_charged,
        percent: totalCredits > 0 ? Number(((bucket.credits_charged / totalCredits) * 100).toFixed(1)) : 0
      };
    })
    .sort((a, b) => b.credits_charged - a.credits_charged);
}

export function getTokenUsageSummary({ username, session_id } = {}) {
  ensureUsageTable();
  const now = new Date();
  const todayKey = dayKeyInUsageTimeZone(now);
  const weekStart = startOfWeek(now);
  const monthStart = startOfMonth(now);
  const currentSession = emptyBucket("current_session");
  const today = emptyBucket("today");
  const week = emptyBucket("this_week");
  const month = emptyBucket("this_month");
  const allTime = emptyBucket("all_time");
  const where = username ? `WHERE username = ${sql(username)}` : "";
  const events = query(`SELECT * FROM api_usage_events ${where} ORDER BY created_at ASC;`).map(normalizeEvent);

  for (const event of events) {
    const createdAt = new Date(event.created_at);
    addToBucket(allTime, event);
    if (dayKeyInUsageTimeZone(createdAt) === todayKey) addToBucket(today, event);
    if (createdAt >= weekStart) addToBucket(week, event);
    if (createdAt >= monthStart) addToBucket(month, event);
    if (session_id && event.session_id === session_id) addToBucket(currentSession, event);
  }

  [currentSession, today, week, month, allTime].forEach(finalizeBucket);

  return {
    generated_at: nowIso(),
    estimated: events.some((event) => event.estimated),
    username: username || null,
    session_id: session_id || null,
    currency: "USD",
    buckets: {
      current_session: currentSession,
      today,
      this_week: week,
      this_month: month,
      all_time: allTime
    },
    feature_breakdown: buildFeatureBreakdown(events),
    recent_events: events.slice(-50).reverse().map((event) => ({
      ...event,
      credits_charged: displayCreditsForEvent(event)
    }))
  };
}

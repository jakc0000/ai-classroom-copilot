import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
export const projectRoot = path.resolve(path.dirname(__filename), "..");

function loadDotEnv() {
  const envPath = path.join(projectRoot, ".env");
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

loadDotEnv();

const configuredDatabasePath = path.resolve(projectRoot, process.env.DATABASE_PATH || "./data/classroom.sqlite");
const sqliteDatabasePath = configuredDatabasePath.endsWith(".json")
  ? configuredDatabasePath.replace(/\.json$/i, ".sqlite")
  : configuredDatabasePath;
const legacyJsonDatabasePath = configuredDatabasePath.endsWith(".json")
  ? configuredDatabasePath
  : configuredDatabasePath.replace(/\.sqlite(?:3|db)?$/i, ".json");

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "0.0.0.0",
  databasePath: sqliteDatabasePath,
  legacyJsonDatabasePath,
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  googleTranslateApiKey: process.env.GOOGLE_TRANSLATE_API_KEY || "",
  googleTranslateProjectId: process.env.GOOGLE_TRANSLATE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || "",
  googleSpeechApiKey: process.env.GOOGLE_SPEECH_API_KEY || "",
  geminiApiKey: process.env.GEMINI_API_KEY || "",
  translationProvider: process.env.TRANSLATION_PROVIDER || "openai",
  secondPassProvider: process.env.SECOND_PASS_PROVIDER || "openai",
  googleModeLevel: ["full", "lite"].includes(process.env.GOOGLE_MODE_LEVEL) ? process.env.GOOGLE_MODE_LEVEL : "full",
  textModel: process.env.OPENAI_TEXT_MODEL || "gpt-4.1-mini",
  transcribeModel: process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-4o-mini-transcribe",
  defaultCourse: process.env.DEFAULT_COURSE || "AUTO 131",
  contextWindowMinutes: Number(process.env.CONTEXT_WINDOW_MINUTES || 15),
  auth: {
    username: process.env.AUTH_USERNAME || "admin",
    password: process.env.AUTH_PASSWORD || "change-me",
    sessionSecret: process.env.AUTH_SESSION_SECRET || "dev-session-secret-change-me",
    sessionDays: Number(process.env.AUTH_SESSION_DAYS || 7)
  }
};

export function isDemoMode() {
  return !config.openaiApiKey;
}

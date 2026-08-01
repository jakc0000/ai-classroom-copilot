import fs from "node:fs";
import path from "node:path";
import { projectRoot } from "../config.js";

const settingsPath = path.resolve(projectRoot, "data/user-settings.json");

const DEFAULT_SETTINGS = {
  schema_version: "user-settings-v1",
  language: "zh",
  ai_soul: "auto106_beginner_coach",
  model_tier: "budget",
  auto_explain_mode: "manual",
  caption_density: "compact",
  explanation_style: "concise",
  pace: "normal",
  confidence: "medium",
  upload_mode: "local",
  last_course: "free",
  source_language: "en",
  target_language: "zh"
};

function nowIso() {
  return new Date().toISOString();
}

function ensureStore() {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  if (!fs.existsSync(settingsPath)) {
    fs.writeFileSync(settingsPath, JSON.stringify({ users: {} }, null, 2) + "\n");
  }
}

function readStore() {
  ensureStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    return parsed && typeof parsed === "object" && parsed.users ? parsed : { users: {} };
  } catch {
    return { users: {} };
  }
}

function writeStore(store) {
  fs.writeFileSync(settingsPath, JSON.stringify(store, null, 2) + "\n");
}

function normalizeSettings(settings, username) {
  return {
    ...DEFAULT_SETTINGS,
    ...(settings || {}),
    username,
    updated_at: settings?.updated_at || nowIso(),
    created_at: settings?.created_at || nowIso()
  };
}

function getOrCreateSettings(store, username) {
  if (!store.users[username]) {
    store.users[username] = normalizeSettings({}, username);
  }
  store.users[username] = normalizeSettings(store.users[username], username);
  return store.users[username];
}

function pickString(patch, key, fallback, limit = 80) {
  if (typeof patch[key] !== "string") return fallback;
  const value = patch[key].trim();
  return value ? value.slice(0, limit) : fallback;
}

export function getUserSettings(username) {
  const store = readStore();
  const settings = getOrCreateSettings(store, username);
  writeStore(store);
  return settings;
}

export function updateUserSettings(username, patch = {}) {
  const store = readStore();
  const settings = getOrCreateSettings(store, username);

  settings.language = pickString(patch, "language", settings.language, 20);
  settings.ai_soul = pickString(patch, "ai_soul", pickString(patch, "aiSoul", settings.ai_soul), 80);
  settings.model_tier = pickString(patch, "model_tier", pickString(patch, "modelTier", settings.model_tier), 40);
  settings.auto_explain_mode = pickString(patch, "auto_explain_mode", pickString(patch, "autoExplainMode", settings.auto_explain_mode), 40);
  settings.caption_density = pickString(patch, "caption_density", pickString(patch, "captionDensity", settings.caption_density), 40);
  settings.explanation_style = pickString(patch, "explanation_style", settings.explanation_style, 40);
  settings.pace = pickString(patch, "pace", settings.pace, 40);
  settings.confidence = pickString(patch, "confidence", settings.confidence, 40);
  settings.upload_mode = pickString(patch, "upload_mode", pickString(patch, "uploadMode", settings.upload_mode), 40);
  settings.last_course = pickString(patch, "last_course", pickString(patch, "lastCourse", settings.last_course), 40);
  settings.source_language = pickString(patch, "source_language", pickString(patch, "sourceLanguage", settings.source_language), 20);
  settings.target_language = pickString(patch, "target_language", pickString(patch, "targetLanguage", settings.target_language), 20);
  settings.updated_at = nowIso();

  writeStore(store);
  return settings;
}

export function formatUserSettingsForPrompt(settings = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  return [
    `Language: ${merged.language}`,
    `AI soul: ${merged.ai_soul}`,
    `Model tier: ${merged.model_tier}`,
    `Auto explain mode: ${merged.auto_explain_mode}`,
    `Caption density: ${merged.caption_density}`,
    `Explanation style: ${merged.explanation_style}`,
    `Pace: ${merged.pace}`,
    `Confidence: ${merged.confidence}`,
    `Last course: ${merged.last_course}`,
    `Source language: ${merged.source_language}`,
    `Target language: ${merged.target_language}`
  ].join("\n");
}

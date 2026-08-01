import { config, isDemoMode } from "../config.js";
import { assertUsageCredits, estimateTokens, recordTokenUsage } from "../storage/token-usage.js";

const LANGUAGE_NAMES = {
  en: "English",
  zh: "Chinese",
  es: "Spanish",
  ja: "Japanese",
  ko: "Korean",
  fr: "French",
  de: "German"
};

const SENTENCE_BOUNDARY_RE = /[.!?。！？]+(?:\s|$)/g;
const TERMINAL_BOUNDARY_RE = /[.!?。！？]\s*$/;
const DISCOURSE_BOUNDARY_RE = /(?:^|\s)(okay|ok|so|now|next|question|for example)[,.\s]/i;
const GOOGLE_DRAFT_MIN_MS = 650;
const MATERIAL_DELTA_CHARS = 12;

function languageName(code, fallback = "English") {
  return LANGUAGE_NAMES[String(code || "").toLowerCase()] || fallback;
}

export function shouldRunGoogleDraftTranslation({ text = "", previousText = "", now = Date.now(), lastCallAt = 0 }) {
  return shouldRunGoogleDraftTranslationWithPolicy({ text, previousText, now, lastCallAt });
}

export function shouldRunGoogleDraftTranslationWithPolicy({
  text = "",
  previousText = "",
  now = Date.now(),
  lastCallAt = 0,
  minIntervalMs = GOOGLE_DRAFT_MIN_MS,
  minDeltaChars = MATERIAL_DELTA_CHARS
} = {}) {
  const cleanText = String(text || "").trim();
  const cleanPrevious = String(previousText || "").trim();
  if (!cleanText || cleanText === cleanPrevious) return false;
  if (now - lastCallAt < minIntervalMs) return false;
  const delta = Math.abs(cleanText.length - cleanPrevious.length);
  const boundaryChanged = TERMINAL_BOUNDARY_RE.test(cleanText) !== TERMINAL_BOUNDARY_RE.test(cleanPrevious)
    || (cleanText.match(SENTENCE_BOUNDARY_RE) || []).length !== (cleanPrevious.match(SENTENCE_BOUNDARY_RE) || []).length;
  return delta >= minDeltaChars || boundaryChanged;
}

export function normalizeTranslationCacheKey(text = "") {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[“”"']/g, "")
    .trim();
}

export function shouldRefineGoogleSegment({
  sourceText = "",
  draftTranslation = "",
  mode = "full",
  concepts = []
} = {}) {
  if (mode !== "lite") return true;
  const source = String(sourceText || "").trim();
  const draft = String(draftTranslation || "").trim();
  if (!source) return false;
  if (/^(okay|ok|all right|let'?s continue|any questions|right|yes|no)\W*$/i.test(source)) return false;
  const technical = /\b(voltage|current|resistance|ohm|fuse|relay|circuit|ground|short|open|battery|starter|motor|amp|wiring|gauge|multimeter)\b/i.test(source);
  const lowConfidence = !draft || /翻译暂不可用|机器翻译|[?？]{2,}/.test(draft);
  return source.length > 120 || technical || Boolean(concepts?.length) || lowConfidence;
}

export function shouldFinalizeGoogleSegment({
  text = "",
  startedAt = Date.now(),
  lastTextAt = Date.now(),
  now = Date.now(),
  sentenceTarget = 4,
  maxElapsedMs = 22000,
  maxChars = 650,
  silenceMs = 1500
} = {}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) return { finalize: false, reason: "" };

  const sentenceCount = (cleanText.match(SENTENCE_BOUNDARY_RE) || []).length;
  if (sentenceCount >= sentenceTarget) return { finalize: true, reason: "sentence-boundary" };
  if (now - startedAt >= maxElapsedMs) return { finalize: true, reason: "elapsed" };
  if (cleanText.length >= maxChars) return { finalize: true, reason: "source-length" };
  if (now - lastTextAt >= silenceMs && cleanText.length >= 16) return { finalize: true, reason: "silence" };
  if (sentenceCount > 0 && DISCOURSE_BOUNDARY_RE.test(cleanText.split(/\s+/).slice(-12).join(" "))) {
    return { finalize: true, reason: "discourse-boundary" };
  }
  return { finalize: false, reason: "" };
}

function normalizeTargetLanguage(code = "zh") {
  const clean = String(code || "zh").toLowerCase();
  return clean === "zh-cn" ? "zh-CN" : clean;
}

async function callGoogleTranslateV3(text, sourceLanguage, targetLanguage) {
  const parent = `projects/${config.googleTranslateProjectId}/locations/global`;
  const response = await fetch(`https://translation.googleapis.com/v3/${parent}:translateText?key=${encodeURIComponent(config.googleTranslateApiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [text],
      mimeType: "text/plain",
      sourceLanguageCode: sourceLanguage,
      targetLanguageCode: normalizeTargetLanguage(targetLanguage),
      model: `${parent}/models/general/nmt`
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Google Translation v3 failed: ${response.status} ${detail}`);
  }
  const data = await response.json();
  return data.translations?.[0]?.translatedText || "";
}

async function callGoogleTranslateV2(text, sourceLanguage, targetLanguage) {
  const response = await fetch(`https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(config.googleTranslateApiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      q: text,
      source: sourceLanguage,
      target: normalizeTargetLanguage(targetLanguage),
      format: "text",
      model: "nmt"
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Google Translation failed: ${response.status} ${detail}`);
  }
  const data = await response.json();
  return data.data?.translations?.[0]?.translatedText || "";
}

export async function googleFirstPassTranslate(text, {
  sourceLanguage = "en",
  targetLanguage = "zh",
  usage = {}
} = {}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) return "";
  if (isDemoMode()) return "这是谷歌模式草稿翻译。";
  if (!config.googleTranslateApiKey) throw new Error("GOOGLE_TRANSLATE_API_KEY is not configured");
  assertUsageCredits(usage);

  const translated = config.googleTranslateProjectId
    ? await callGoogleTranslateV3(cleanText, sourceLanguage, targetLanguage)
    : await callGoogleTranslateV2(cleanText, sourceLanguage, targetLanguage);

  recordTokenUsage({
    ...usage,
    feature: "translation",
    task: usage.task || "google_first_pass_translation",
    provider: "google",
    model: config.googleTranslateProjectId ? "cloud-translation-v3-general-nmt" : "cloud-translation-v2-nmt",
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: cleanText.length,
    estimated: true
  });
  return translated.trim();
}

function extractGeminiText(data = {}) {
  return data.candidates
    ?.flatMap((candidate) => candidate.content?.parts || [])
    ?.map((part) => part.text || "")
    ?.join("")
    ?.trim() || "";
}

export async function geminiSecondPassTranslate({
  sourceText = "",
  draftTranslation = "",
  recentContext = "",
  course = "",
  sourceLanguage = "en",
  targetLanguage = "zh",
  usage = {}
} = {}) {
  const cleanSource = String(sourceText || "").trim();
  const cleanDraft = String(draftTranslation || "").trim();
  if (!cleanSource && !cleanDraft) return "";
  if (isDemoMode()) return cleanDraft || "这是稳定后的中文翻译。";
  if (!config.geminiApiKey) throw new Error("GEMINI_API_KEY is not configured");
  assertUsageCredits(usage);

  const sourceName = languageName(sourceLanguage);
  const targetName = languageName(targetLanguage, "Chinese");
  const input = [
    `Course: ${course || "unknown"}`,
    `Source language: ${sourceName}`,
    `Target language: ${targetName}`,
    "Recent finalized context:",
    recentContext || "(none)",
    "Current source segment:",
    cleanSource,
    "Google machine translation draft:",
    cleanDraft || "(unavailable)"
  ].join("\n\n");

  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 700
      },
      contents: [{
        role: "user",
        parts: [{
          text: [
            "You are the second-pass translator for live classroom captions.",
            `Preserve the meaning of the ${sourceName} teacher speech exactly.`,
            `Improve the Google draft into natural, concise ${targetName}.`,
            "Fix machine-translation artifacts, sentence boundaries, and obvious automotive/ASE technical terminology.",
            "Use recent context only to resolve pronouns and technical terms.",
            "Do not add explanations, summaries, examples, teaching comments, or information the teacher did not say.",
            "Keep professional automotive terms, formulas, labels, and part names when translating them would be unclear.",
            `Output only the final ${targetName} text.`
          ].join("\n") + "\n\n" + input
        }]
      }]
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Gemini second-pass translation failed: ${response.status} ${detail}`);
  }

  const data = await response.json();
  const text = extractGeminiText(data);
  recordTokenUsage({
    ...usage,
    feature: "translation",
    task: usage.task || "gemini_second_pass_translation",
    provider: "gemini",
    model: "gemini-2.5-flash",
    input_tokens: estimateTokens(input),
    output_tokens: estimateTokens(text),
    raw_usage: data.usageMetadata || null,
    estimated: !data.usageMetadata
  });
  return text;
}

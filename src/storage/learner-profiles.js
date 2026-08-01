import fs from "node:fs";
import path from "node:path";
import { projectRoot } from "../config.js";

const profilePath = path.resolve(projectRoot, "data/learner-profiles.json");
const conceptsPath = path.resolve(projectRoot, "knowledge/automotive/concepts.json");

const EVENT_RULES = {
  question_asked: { delta: -2, evidence: "asked_question" },
  quiz_answered_correct: { delta: 8, evidence: "quiz_correct" },
  quiz_answered_wrong: { delta: -10, evidence: "quiz_wrong" },
  flashcard_reviewed_easy: { delta: 5, evidence: "flashcard_seen" },
  flashcard_reviewed_hard: { delta: -3, evidence: "flashcard_seen" },
  class_session_started: { delta: 1, evidence: "class_session_started" },
  classroom_mention: { delta: 2, evidence: "classroom_mention" }
};

const DEFAULT_PROFILE = {
  schema_version: "learner-profile-v2",
  language_preference: "zh",
  explanation_style: "practical",
  pace: "step_by_step",
  confidence: "new",
  goals: ["understand class in Chinese", "build automotive English vocabulary"],
  strengths: [],
  weak_concepts: [],
  memory_notes: [],
  concept_mastery: {},
  stats: {
    chat_questions: 0,
    sessions_started: 0,
    mastery_events: 0,
    last_course: null,
    last_active_at: null
  },
  recent_questions: []
};

function nowIso() {
  return new Date().toISOString();
}

function clampScore(score) {
  return Math.max(0, Math.min(100, Math.round(score)));
}

function confidenceFor(score, evidenceTotal) {
  if (evidenceTotal < 2) return "low";
  if (score >= 75 && evidenceTotal >= 4) return "high";
  if (score >= 45 && evidenceTotal >= 3) return "medium";
  return "low";
}

function ensureStore() {
  fs.mkdirSync(path.dirname(profilePath), { recursive: true });
  if (!fs.existsSync(profilePath)) {
    fs.writeFileSync(profilePath, JSON.stringify({ users: {} }, null, 2) + "\n");
  }
}

function readStore() {
  ensureStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    return parsed && typeof parsed === "object" && parsed.users ? parsed : { users: {} };
  } catch {
    return { users: {} };
  }
}

function writeStore(store) {
  fs.writeFileSync(profilePath, JSON.stringify(store, null, 2) + "\n");
}

function readConcepts() {
  try {
    const parsed = JSON.parse(fs.readFileSync(conceptsPath, "utf8"));
    return Array.isArray(parsed.concepts) ? parsed.concepts : [];
  } catch {
    return [];
  }
}

function conceptTitleMap() {
  return new Map(readConcepts().map((concept) => [concept.concept_id, concept.title]));
}

function cloneDefaultProfile(username) {
  return {
    ...DEFAULT_PROFILE,
    username,
    created_at: nowIso(),
    updated_at: nowIso(),
    stats: { ...DEFAULT_PROFILE.stats },
    goals: [...DEFAULT_PROFILE.goals],
    strengths: [],
    weak_concepts: [],
    memory_notes: [],
    concept_mastery: {},
    recent_questions: []
  };
}

function normalizeStringList(value, limit = 12) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .slice(0, limit);
}

function migrateProfile(profile) {
  profile.schema_version = "learner-profile-v2";
  profile.goals = Array.isArray(profile.goals) ? profile.goals : [...DEFAULT_PROFILE.goals];
  profile.strengths = Array.isArray(profile.strengths) ? profile.strengths : [];
  profile.weak_concepts = Array.isArray(profile.weak_concepts) ? profile.weak_concepts : [];
  profile.memory_notes = Array.isArray(profile.memory_notes) ? profile.memory_notes : [];
  profile.recent_questions = Array.isArray(profile.recent_questions) ? profile.recent_questions : [];
  profile.concept_mastery = profile.concept_mastery && typeof profile.concept_mastery === "object" ? profile.concept_mastery : {};
  profile.stats = {
    ...DEFAULT_PROFILE.stats,
    ...(profile.stats || {})
  };
  return profile;
}

function getOrCreateProfile(store, username) {
  if (!store.users[username]) store.users[username] = cloneDefaultProfile(username);
  return migrateProfile(store.users[username]);
}

function emptyMastery(conceptId, title) {
  return {
    concept_id: conceptId,
    title: title || conceptId,
    score: 40,
    confidence: "low",
    evidence_counts: {
      quiz_correct: 0,
      quiz_wrong: 0,
      flashcard_seen: 0,
      asked_question: 0,
      classroom_mention: 0,
      class_session_started: 0
    },
    last_seen_at: null,
    history: []
  };
}

function getMastery(profile, conceptId, title) {
  if (!profile.concept_mastery[conceptId]) {
    profile.concept_mastery[conceptId] = emptyMastery(conceptId, title);
  }
  return profile.concept_mastery[conceptId];
}

function summarizeMastery(profile) {
  const values = Object.values(profile.concept_mastery || {});
  const sortByScore = (items, direction = 1) => items
    .slice()
    .sort((a, b) => (a.score - b.score) * direction)
    .slice(0, 8)
    .map(({ concept_id, title, score, confidence, last_seen_at }) => ({ concept_id, title, score, confidence, last_seen_at }));

  return {
    weak: sortByScore(values.filter((item) => item.score < 50), 1),
    improving: sortByScore(values.filter((item) => item.score >= 50 && item.score < 75), -1),
    strong: sortByScore(values.filter((item) => item.score >= 75), -1)
  };
}

function normalizeEvent(rawEvent = {}) {
  const type = String(rawEvent.type || "").trim();
  const result = String(rawEvent.result || "").trim();
  let ruleKey = type;

  if (type === "quiz_answered") ruleKey = result === "correct" || rawEvent.correct === true ? "quiz_answered_correct" : "quiz_answered_wrong";
  if (type === "flashcard_reviewed") ruleKey = result === "easy" || result === "known" ? "flashcard_reviewed_easy" : "flashcard_reviewed_hard";

  const rule = EVENT_RULES[ruleKey];
  if (!rule) throw new Error("Unsupported learner event type");

  return {
    ...rawEvent,
    type,
    ruleKey,
    delta: Number(rawEvent.delta ?? rule.delta),
    evidence: rule.evidence
  };
}

function resolveConceptIds(event) {
  if (Array.isArray(event.concept_ids)) return event.concept_ids.map(String).filter(Boolean);
  if (typeof event.concept_id === "string" && event.concept_id.trim()) return [event.concept_id.trim()];
  return [];
}

function refreshDerivedLists(profile) {
  const values = Object.values(profile.concept_mastery || {});
  profile.weak_concepts = values
    .filter((item) => item.score < 50)
    .sort((a, b) => a.score - b.score)
    .slice(0, 12)
    .map((item) => item.title);
  profile.strengths = values
    .filter((item) => item.score >= 75)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((item) => item.title);
}

export function getLearnerProfile(username) {
  const store = readStore();
  const profile = getOrCreateProfile(store, username);
  profile.mastery_summary = summarizeMastery(profile);
  writeStore(store);
  return profile;
}

export function updateLearnerProfile(username, patch = {}) {
  const store = readStore();
  const profile = getOrCreateProfile(store, username);

  if (typeof patch.language_preference === "string") profile.language_preference = patch.language_preference.slice(0, 20);
  if (typeof patch.explanation_style === "string") profile.explanation_style = patch.explanation_style.slice(0, 40);
  if (typeof patch.pace === "string") profile.pace = patch.pace.slice(0, 40);
  if (typeof patch.confidence === "string") profile.confidence = patch.confidence.slice(0, 40);
  if (Array.isArray(patch.goals)) profile.goals = normalizeStringList(patch.goals, 8);
  if (Array.isArray(patch.memory_notes)) profile.memory_notes = normalizeStringList(patch.memory_notes, 12);

  profile.updated_at = nowIso();
  profile.mastery_summary = summarizeMastery(profile);
  writeStore(store);
  return profile;
}

export function recordLearnerEvent(username, rawEvent = {}) {
  const event = normalizeEvent(rawEvent);
  const conceptIds = resolveConceptIds(event);
  if (!conceptIds.length) throw new Error("concept_id or concept_ids is required");

  const store = readStore();
  const profile = getOrCreateProfile(store, username);
  const titles = conceptTitleMap();
  const timestamp = nowIso();
  const changed = [];

  for (const conceptId of conceptIds) {
    const mastery = getMastery(profile, conceptId, titles.get(conceptId));
    mastery.score = clampScore(mastery.score + event.delta);
    mastery.evidence_counts[event.evidence] = (mastery.evidence_counts[event.evidence] || 0) + 1;
    const evidenceTotal = Object.values(mastery.evidence_counts).reduce((sum, count) => sum + Number(count || 0), 0);
    mastery.confidence = confidenceFor(mastery.score, evidenceTotal);
    mastery.last_seen_at = timestamp;
    mastery.history.unshift({
      type: event.type,
      evidence: event.evidence,
      delta: event.delta,
      note: String(event.note || "").slice(0, 180),
      created_at: timestamp
    });
    mastery.history = mastery.history.slice(0, 20);
    changed.push(mastery);
  }

  profile.stats.mastery_events += 1;
  profile.stats.last_course = event.course || profile.stats.last_course;
  profile.stats.last_active_at = timestamp;
  profile.updated_at = timestamp;
  refreshDerivedLists(profile);
  profile.mastery_summary = summarizeMastery(profile);
  writeStore(store);

  return { profile, changed };
}

export function recordLessonStarted(username, { course, concept_ids = [] }) {
  const store = readStore();
  const profile = getOrCreateProfile(store, username);
  profile.stats.sessions_started += 1;
  profile.stats.last_course = course || profile.stats.last_course;
  profile.stats.last_active_at = nowIso();
  profile.updated_at = nowIso();
  writeStore(store);

  if (concept_ids.length) {
    return recordLearnerEvent(username, { type: "class_session_started", course, concept_ids }).profile;
  }
  return profile;
}

export function recordChatInteraction(username, { course, question, answer, concept_ids = [] }) {
  const store = readStore();
  const profile = getOrCreateProfile(store, username);
  const askedAt = nowIso();

  profile.stats.chat_questions += 1;
  profile.stats.last_course = course || profile.stats.last_course;
  profile.stats.last_active_at = askedAt;
  profile.recent_questions.unshift({
    course: course || null,
    question: String(question || "").slice(0, 240),
    answer_preview: String(answer || "").slice(0, 240),
    asked_at: askedAt
  });
  profile.recent_questions = profile.recent_questions.slice(0, 12);
  profile.updated_at = askedAt;
  writeStore(store);

  if (concept_ids.length) {
    return recordLearnerEvent(username, {
      type: "question_asked",
      course,
      concept_ids,
      note: String(question || "").slice(0, 180)
    }).profile;
  }
  return profile;
}

export function findConceptIdsForText(text, limit = 3) {
  const lower = String(text || "").toLowerCase();
  if (!lower) return [];
  return readConcepts()
    .map((concept) => {
      const title = concept.title.toLowerCase();
      const summary = concept.summary.toLowerCase();
      let score = 0;
      for (const word of title.split(/[^a-z0-9]+/).filter((item) => item.length > 4)) {
        if (lower.includes(word)) score += 3;
      }
      for (const word of summary.split(/[^a-z0-9]+/).filter((item) => item.length > 6).slice(0, 8)) {
        if (lower.includes(word)) score += 1;
      }
      return { concept_id: concept.concept_id, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.concept_id);
}

export function formatLearnerProfileForPrompt(profile) {
  if (!profile) return "(No learner profile available.)";
  const summary = profile.mastery_summary || summarizeMastery(profile);
  return [
    `Username: ${profile.username}`,
    `Language preference: ${profile.language_preference}`,
    `Explanation style: ${profile.explanation_style}`,
    `Pace: ${profile.pace}`,
    `Confidence: ${profile.confidence}`,
    `Goals: ${profile.goals?.join("; ") || "(none)"}`,
    `Strong concepts: ${summary.strong.map((item) => `${item.title} (${item.score})`).join("; ") || "(none yet)"}`,
    `Weak concepts: ${summary.weak.map((item) => `${item.title} (${item.score})`).join("; ") || "(none yet)"}`,
    `Improving concepts: ${summary.improving.map((item) => `${item.title} (${item.score})`).join("; ") || "(none yet)"}`,
    `Memory notes: ${profile.memory_notes?.join("; ") || "(none yet)"}`,
    `Chat questions so far: ${profile.stats?.chat_questions || 0}`
  ].join("\n");
}

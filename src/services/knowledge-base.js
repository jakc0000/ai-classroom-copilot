import fs from "node:fs";
import path from "node:path";
import { projectRoot } from "../config.js";
import { getAutomotiveLibraryOwner, getAutomotiveLibrarySettings } from "../storage/knowledge-libraries.js";

const automotiveDir = path.join(projectRoot, "knowledge", "automotive");

const STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "because", "been", "but", "can", "class", "course", "does",
  "for", "from", "have", "how", "into", "lesson", "not", "the", "then", "there", "this", "that", "what",
  "when", "where", "which", "with", "would", "your", "speaker"
]);

const cache = new Map();

export const COURSE_MODES = [
  {
    id: "free",
    label: "Free",
    displayName: "自由",
    usesKnowledgeBase: false
  },
  {
    id: "automotive_ev",
    label: "Automotive EV",
    displayName: "Automotive EV",
    usesKnowledgeBase: true
  }
];

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function automotivePathsForUser() {
  return {
    dir: automotiveDir,
    conceptsPath: path.join(automotiveDir, "concepts.json"),
    learningPathsPath: path.join(automotiveDir, "learning-paths.json")
  };
}

function normalizeCourse(course = "") {
  return String(course).trim().replace(/\s+/g, "").toUpperCase();
}

export function normalizeCourseSelection(course = "") {
  const normalized = normalizeCourse(course);
  if (["FREE", "自由", "GENERAL", "OPEN"].includes(normalized)) {
    return COURSE_MODES[0];
  }
  if (["AUTOMOTIVEEV", "AUTOEV", "EV", "AUTOMOTIVE"].includes(normalized)) {
    return COURSE_MODES[1];
  }
  return COURSE_MODES[1];
}

export function shouldUseAutomotiveKnowledge(course = "") {
  return normalizeCourseSelection(course).usesKnowledgeBase;
}

export function userHasAutomotiveKnowledge(username = "") {
  return getAutomotiveLibrarySettings(username).available;
}

export function getCourseModesForUser(username = "") {
  const library = getAutomotiveLibrarySettings(username);
  return COURSE_MODES.map((mode) => ({
    ...mode,
    available: !mode.usesKnowledgeBase || library.available,
    enabled_for_user: !mode.usesKnowledgeBase || library.enabled_for_user,
    has_use_right: !mode.usesKnowledgeBase || library.has_use_right,
    visibility: mode.usesKnowledgeBase ? library.visibility : "public",
    owner: mode.usesKnowledgeBase ? library.owner_username : null
  }));
}

export function normalizeCourseSelectionForUser(course = "", username = "") {
  const selected = normalizeCourseSelection(course);
  if (selected.usesKnowledgeBase && !userHasAutomotiveKnowledge(username)) return COURSE_MODES[0];
  return selected;
}

function tokenize(text = "") {
  const words = String(text).toLowerCase().match(/[a-z0-9][a-z0-9'/-]{1,}/g) || [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

function conceptText(concept) {
  return [
    concept.title,
    concept.summary,
    concept.category,
    ...(concept.related_courses || []),
    ...(concept.flashcards || []).flatMap((card) => [card.front, card.back]),
    ...(concept.quiz_items || []).flatMap((item) => [item.question, item.answer, item.explanation])
  ].filter(Boolean).join(" ");
}

export function loadAutomotiveKnowledgeBase(username = "") {
  const settings = getAutomotiveLibrarySettings(username);
  const key = settings.has_use_right ? settings.owner_username : "automotive";
  if (cache.has(key)) return cache.get(key);

  const { conceptsPath, learningPathsPath } = automotivePathsForUser();
  const conceptsData = readJson(conceptsPath, { concepts: [], sources: {} });
  const learningPathsData = readJson(learningPathsPath, { learning_paths: [] });
  const concepts = conceptsData.concepts || [];
  const conceptById = new Map(concepts.map((concept) => [concept.concept_id, concept]));
  const paths = new Map((learningPathsData.learning_paths || []).map((item) => [normalizeCourse(item.course), item]));

  const loadedCache = {
    title: conceptsData.title || "Automotive Knowledge Base",
    schemaVersion: conceptsData.schema_version,
    concepts,
    sources: conceptsData.sources || {},
    learningPaths: learningPathsData.learning_paths || [],
    conceptById,
    paths,
    loaded: concepts.length > 0
  };

  cache.set(key, loadedCache);
  return loadedCache;
}

export function getKnowledgeBaseStatus(username = "") {
  const kb = loadAutomotiveKnowledgeBase(username);
  const categories = new Set(kb.concepts.map((concept) => concept.category).filter(Boolean));
  const library = getAutomotiveLibrarySettings(username);
  const hasAutomotiveAccess = library.available;
  return {
    loaded: kb.loaded && hasAutomotiveAccess,
    title: kb.title,
    schema_version: kb.schemaVersion,
    owner: getAutomotiveLibraryOwner(),
    visibility: library.visibility,
    access: hasAutomotiveAccess,
    library,
    concepts: hasAutomotiveAccess ? kb.concepts.length : 0,
    categories: hasAutomotiveAccess ? categories.size : 0,
    course_modes: getCourseModesForUser(username),
    learning_paths: hasAutomotiveAccess ? kb.learningPaths.map((pathItem) => ({
      course: pathItem.course,
      title: pathItem.title,
      concepts: pathItem.concept_ids?.length || 0,
      needs_review: pathItem.needs_review || null
    })) : []
  };
}

export function retrieveAutomotiveContext({ course, question = "", transcript = "", limit = 5, username = "" }) {
  const kb = loadAutomotiveKnowledgeBase(username);
  if (!kb.loaded) return { course: normalizeCourse(course), concepts: [], matchedLearningPath: null };

  const normalizedCourse = normalizeCourse(course);
  const learningPath = kb.paths.get(normalizedCourse) || null;
  const pathConceptIds = new Set(learningPath?.concept_ids || []);
  const isAutomotiveEv = normalizeCourseSelection(course).id === "automotive_ev";
  const queryTokens = tokenize([
    isAutomotiveEv ? "automotive electrical electric vehicle EV voltage battery charging diagnostics high voltage" : course,
    question,
    transcript
  ].filter(Boolean).join(" "));

  const ranked = kb.concepts.map((concept) => {
    const tokens = tokenize(conceptText(concept));
    const relatedCourses = (concept.related_courses || []).map(normalizeCourse);
    let score = 0;
    for (const token of queryTokens) if (tokens.has(token)) score += 3;
    if (relatedCourses.includes(normalizedCourse)) score += 8;
    if (isAutomotiveEv && relatedCourses.some((item) => item.startsWith("AUTO"))) score += 4;
    if (pathConceptIds.has(concept.concept_id)) score += 12;
    if (!learningPath && normalizedCourse && (concept.related_courses || []).length) score += 1;
    return { concept, score };
  })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((item) => item.concept);

  return {
    course: normalizedCourse,
    matchedLearningPath: learningPath ? {
      course: learningPath.course,
      title: learningPath.title,
      focus: learningPath.focus,
      needs_review: learningPath.needs_review || null
    } : null,
    concepts: ranked
  };
}

export function formatAutomotiveContext(context) {
  if (!context?.concepts?.length) return "No matching automotive knowledge-base concepts were found.";

  const lines = [];
  if (context.matchedLearningPath) {
    lines.push(`Learning path: ${context.matchedLearningPath.course} - ${context.matchedLearningPath.title}`);
    lines.push(`Focus: ${context.matchedLearningPath.focus}`);
    if (context.matchedLearningPath.needs_review) lines.push(`Path note: ${context.matchedLearningPath.needs_review}`);
  } else if (context.course) {
    lines.push(`Course ${context.course} does not have a dedicated learning path yet; using closest automotive concepts.`);
  }

  context.concepts.forEach((concept, index) => {
    const firstCard = concept.flashcards?.[0];
    const firstQuiz = concept.quiz_items?.[0];
    const sources = (concept.source_links || []).map((source) => source.title || source.source_id).filter(Boolean).slice(0, 2).join("; ");
    lines.push([
      `${index + 1}. ${concept.title} (${concept.category})`,
      `Summary: ${concept.summary}`,
      firstCard ? `Flashcard: ${firstCard.front} -> ${firstCard.back}` : null,
      firstQuiz ? `Quiz anchor: ${firstQuiz.question} Answer: ${firstQuiz.answer}` : null,
      sources ? `Sources: ${sources}` : null
    ].filter(Boolean).join("\n"));
  });

  return lines.join("\n\n");
}

function addGlossaryTerm(terms, value = "") {
  const clean = String(value || "")
    .replace(/\s+/g, " ")
    .replace(/[。！？,;:()[\]{}"]/g, " ")
    .trim();
  if (!clean) return;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length > 7) return;
  if (clean.length < 3 || clean.length > 80) return;
  terms.add(clean);
}

export function automotiveTranscriptionHint({ course, transcript = "", limit = 8, username = "" } = {}) {
  if (!shouldUseAutomotiveKnowledge(course)) return "";
  const context = retrieveAutomotiveContext({
    course,
    question: transcript,
    transcript,
    limit,
    username
  });
  const terms = new Set([
    "battery",
    "voltage",
    "voltage drop",
    "current",
    "resistance",
    "Ohm's Law",
    "ground",
    "ground point",
    "relay",
    "relay coil",
    "control path",
    "load path",
    "fuse",
    "fuse rating",
    "fuse element",
    "fuse link",
    "fused jumper wire",
    "fuse block",
    "short to ground",
    "open circuit",
    "wire gauge",
    "gauge wire",
    "rated for 10 amps",
    "rated for 15 amps",
    "rated for 20 amps",
    "rated for 30 amps",
    "amp rating",
    "connector",
    "splice",
    "load",
    "multimeter",
    "circuit",
    "wiring diagram",
    "brake light switch",
    "stop lamp circuit",
    "rear combination lamp",
    "high-mounted stop lamp",
    "PCM",
    "Powertrain Control Module",
    "starter motor",
    "alternator",
    "charging system"
  ]);

  for (const concept of context.concepts || []) {
    addGlossaryTerm(terms, concept.title);
    for (const phrase of String(concept.summary || "").match(/\b[A-Z][A-Za-z0-9/-]*(?:\s+[A-Z]?[A-Za-z0-9/-]+){0,3}\b/g) || []) {
      addGlossaryTerm(terms, phrase);
    }
  }

  const selected = [...terms].slice(0, 48);
  if (!selected.length) return "";
  return `Glossary: ${selected.join(", ")}.`;
}

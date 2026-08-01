import { config, isDemoMode } from "../config.js";
import { formatLearnerProfileForPrompt } from "../storage/learner-profiles.js";
import { formatUserSettingsForPrompt } from "../storage/user-settings.js";
import { automotiveTranscriptionHint, formatAutomotiveContext, retrieveAutomotiveContext, shouldUseAutomotiveKnowledge } from "./knowledge-base.js";
import { runLLMTask } from "./llm-gateway.js";
import { assertUsageCredits, estimateTokens, recordTokenUsage } from "../storage/token-usage.js";

const TERMS = "Voltage Drop, Ohm's Law, Load, Ground, Short to Ground, Fuse, Fuse Rating, Fuse Element, Fuse Link, Wire Gauge, Relay, Relay Coil, Control Path, Load Path, Circuit, Current, Resistance, Multimeter, Rated for Amps";
const LANGUAGE_NAMES = {
  en: "English",
  zh: "Chinese",
  es: "Spanish",
  ja: "Japanese",
  ko: "Korean",
  fr: "French",
  de: "German"
};

function languageName(code, fallback = "English") {
  return LANGUAGE_NAMES[String(code || "").toLowerCase()] || fallback;
}

function wrongLanguageGuard(sourceLanguage) {
  const code = String(sourceLanguage || "en").toLowerCase();
  const sourceName = languageName(code);
  const otherLanguages = Object.entries(LANGUAGE_NAMES)
    .filter(([languageCode]) => languageCode !== code)
    .map(([, name]) => name)
    .join(", ");
  return [
    `Only accept ${sourceName} as the source language for this audio chunk.`,
    `Do not misclassify, transcribe, or translate the audio as ${otherLanguages}.`,
    `If the audio sounds like one of those other languages instead of ${sourceName}, return an empty transcript.`
  ].join(" ");
}

function sanitizeTranscriptText(text = "") {
  let clean = String(text || "").trim();
  if (!clean) return "";
  const leakPatterns = [
    /Only accept English as the source language/i,
    /Do not misclassify/i,
    /If the audio sounds like/i,
    /Automotive classroom vocabulary/i,
    /Use these only to improve recognition/i,
    /Transcribe English classroom speech only/i,
    /Do not guess missing words/i,
    /Do not invent classroom content/i,
    /Glossary:/i
  ];
  const firstLeakIndex = leakPatterns
    .map((pattern) => {
      const match = clean.match(pattern);
      return match?.index ?? -1;
    })
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0];
  if (firstLeakIndex === 0) return "";
  if (firstLeakIndex > 0) clean = clean.slice(0, firstLeakIndex).trim();
  return clean;
}

function formatBoardContext(boardContext = []) {
  if (!boardContext.length) return "No board images have been uploaded for this lesson yet.";
  return boardContext.map((snapshot, index) => {
    return [
      String(index + 1) + ". " + (snapshot.filename || "board image") + " at " + snapshot.created_at,
      snapshot.analysis || "No analysis available."
    ].join("\n");
  }).join("\n\n");
}

async function callPlainResponses({ instructions, input, temperature = 0, usage = {}, task = "translation" }) {
  if (isDemoMode()) return "电池基本上就是电源。";

  assertUsageCredits(usage);

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${config.openaiApiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: config.textModel,
      instructions,
      input,
      temperature,
      max_output_tokens: 500
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI text request failed: ${response.status} ${detail}`);
  }

  const data = await response.json();
  const text = data.output_text ? data.output_text.trim() : data.output
    ?.flatMap((item) => item.content || [])
    ?.map((part) => part.text || "")
    ?.join("")
    ?.trim() || "";

  recordTokenUsage({
    ...usage,
    feature: "translation",
    task,
    provider: "openai",
    model: config.textModel,
    input_tokens: estimateTokens(`${instructions}\n\n${input}`),
    output_tokens: estimateTokens(text),
    raw_usage: data.usage || null,
    estimated: !data.usage
  });

  return text;
}

async function callTextTask({ instructions, input, temperature = 0.2, soul_id, task, model_tier, usage }) {
  const result = await runLLMTask({
    soul_id,
    task,
    model_tier,
    instructions,
    input,
    temperature,
    usage
  });
  return result.text;
}

function parseJsonArray(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function courseKnowledgeContext({ course, question = "", transcript = "", limit = 5, username = "" }) {
  if (!shouldUseAutomotiveKnowledge(course)) {
    return [
      "Course mode: Free.",
      "Server Automotive Knowledge Base is disabled for this session.",
      "Use only the general model knowledge, learner profile, classroom transcript, and uploaded board context."
    ].join("\n");
  }

  return formatAutomotiveContext(retrieveAutomotiveContext({
    course,
    question,
    transcript,
    limit,
    username
  }));
}

export async function transcribeAudio({ buffer, mimeType, sourceLanguage = "en", audioSeconds = 0, course = "", recentContext = "", username = "", usage = {} }) {
  if (isDemoMode()) {
    return "Today we are going to talk about voltage drop and how to test a circuit with a multimeter.";
  }

  assertUsageCredits(usage);

  const form = new FormData();
  const extension = mimeType.includes("ogg") ? "ogg" : "webm";
  const sourceName = languageName(sourceLanguage);
  const transcriptionHint = automotiveTranscriptionHint({
    course: course || usage.course,
    transcript: recentContext,
    username: username || usage.username
  });
  form.append("model", config.transcribeModel);
  form.append("language", String(sourceLanguage || "en").toLowerCase());
  form.append("prompt", [
    `${sourceName} automotive electrical classroom audio.`,
    "Likely terms: fuse rating, fuse element, fuse link, wire gauge, short to ground, open circuit, relay coil, control path, load path, rated for amps.",
    transcriptionHint
  ].filter(Boolean).join(" "));
  form.append("file", new Blob([buffer], { type: mimeType || "audio/webm" }), `classroom-chunk.${extension}`);

  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${config.openaiApiKey}` },
    body: form
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI transcription failed: ${response.status} ${detail}`);
  }

  const data = await response.json();
  recordTokenUsage({
    ...usage,
    feature: "stt",
    task: "stt",
    provider: "openai",
    model: config.transcribeModel,
    audio_seconds: audioSeconds || usage.audio_seconds || 0,
    raw_usage: data.usage || null,
    estimated: !data.usage
  });
  return sanitizeTranscriptText(data.text);
}

export async function translateCaptionFaithfully(text, context = {}) {
  const sourceText = String(text || "").trim();
  if (!sourceText) return "";

  const sourceName = languageName(context.sourceLanguage || "en");
  const targetName = languageName(context.targetLanguage || "zh", "Chinese");

  return callPlainResponses({
    temperature: 0,
    usage: context.usage || {},
    task: "translation",
    instructions: [
      "You are only a faithful classroom caption translator.",
      `Translate the teacher's ${sourceName} speech into concise natural ${targetName}.`,
      `Preserve the ${sourceName} source meaning exactly.`,
      "Do not add facts, examples, definitions, explanations, summaries, teaching comments, or background knowledge.",
      "You may make tiny terminology-level corrections when the source contains an obvious speech-recognition error in an automotive electrical phrase.",
      "Examples of allowed tiny corrections: guide -> gauge when discussing wire size; fuse gap -> fuse rating/fuse element when discussing fuse behavior; weak enough for 15 amps -> rated for 15 amps when discussing fuse ratings.",
      "Only make these corrections when strongly supported by the immediate sentence. If uncertain, translate the source conservatively.",
      "Do not use uploaded board context or automotive knowledge to expand the sentence.",
      `If the source is a short sentence, return one short ${targetName} sentence.`,
      "Keep key technical terms in the source language only when the teacher actually said them or when a direct translation would be unclear.",
      `Useful glossary only for direct translation, not explanation: ${TERMS}.`,
      `Return only the ${targetName} translation.`
    ].join("\n"),
    input: [
      `Course: ${context.course || "unknown"}`,
      `${sourceName} caption:`,
      sourceText
    ].join("\n\n")
  });
}

export const translateTranscript = translateCaptionFaithfully;

const TERMINAL_PUNCTUATION_RE = /[.!?。！？]$/;
const SOFT_BOUNDARY_RE = /[,;:，；：—-]$/;
const CONTINUATION_START_RE = /^(and|or|but|so|then|because|when|while|if|that|which|who|where|with|without|for|to|from|by|in|on|at|as|of|the|a|an|is|are|was|were|be|being|been|it|they|this|that|these|those|what|how)\b/i;
const STRICT_CONTINUATION_START_RE = /^(and|or|but|so|then|because|when|while|if|that|which|who|where|with|without|for|to|from|by|in|on|at|as|of)\b/i;
const CONTINUATION_END_RE = /\b(and|or|but|so|because|when|while|if|that|which|who|where|with|without|for|to|from|by|in|on|at|as|of|the|a|an|is|are|was|were|be|being|been|basically|just|like|means|called|called a|called an)$/i;
const TOPIC_RESET_RE = /^(okay|ok|all right|alright|now|next|anyway|moving on|question|example)\b/i;

function wordCount(text = "") {
  return String(text).trim().split(/\s+/).filter(Boolean).length;
}

function joinSourceCaptions(parts = []) {
  const joined = parts
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return joined.replace(/([a-z])\s+([A-Z][a-z])/g, "$1 $2");
}

function hasCjk(text = "") {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(text));
}

function joinTargetCaptions(parts = []) {
  const cleanParts = parts
    .map((part) => String(part || "").trim())
    .filter(Boolean);
  const separator = cleanParts.some(hasCjk) ? "" : " ";
  return cleanParts
    .join(separator)
    .replace(/([。！？])([。！？])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function shouldMergeAdjacentCaptions(previous, next) {
  const first = String(previous?.english || "").trim();
  const second = String(next?.english || "").trim();
  if (!first || !second) return false;
  if (TOPIC_RESET_RE.test(second)) return false;

  const firstWords = wordCount(first);
  const secondWords = wordCount(second);
  const combinedWords = firstWords + secondWords;
  if (combinedWords > 32) return false;

  const firstHasTerminal = TERMINAL_PUNCTUATION_RE.test(first);
  if (!firstHasTerminal && firstWords <= 5 && combinedWords <= 24) return true;
  if (!firstHasTerminal) return true;
  if (SOFT_BOUNDARY_RE.test(first)) return true;
  if (CONTINUATION_END_RE.test(first.replace(/[.!?。！？]+$/, ""))) return true;
  if (STRICT_CONTINUATION_START_RE.test(second) && combinedWords <= 32) return true;
  return false;
}

export function buildContextMergeUpdates(segments = []) {
  const updates = [];
  let index = 0;
  while (index < segments.length - 1) {
    const group = [segments[index]];
    let cursor = index;
    while (cursor < segments.length - 1 && group.length < 3 && shouldMergeAdjacentCaptions(group[group.length - 1], segments[cursor + 1])) {
      group.push(segments[cursor + 1]);
      cursor += 1;
    }

    if (group.length > 1) {
      updates.push({
        chunk_ids: group.map((segment) => segment.chunk_id),
        english: joinSourceCaptions(group.map((segment) => segment.english)),
        chinese: joinTargetCaptions(group.map((segment) => segment.chinese))
      });
      index = cursor + 1;
    } else {
      index += 1;
    }
  }
  return updates;
}

export async function reviseCaptionWindow({ segments = [], targetChunkIds = [], session = {}, userSettings = {}, soul_id, model_tier, usage = {} }) {
  const sourceName = languageName(userSettings.source_language || "en");
  const targetName = languageName(userSettings.target_language || "zh", "Chinese");
  const cleanSegments = segments
    .map((segment) => ({
      chunk_id: String(segment.chunk_id || segment.transcript_id || ""),
      english: String(segment.english || segment.transcript || "").trim(),
      chinese: String(segment.chinese || segment.translation || "").trim()
    }))
    .filter((segment) => segment.chunk_id && segment.english);

  if (cleanSegments.length < 1) return [];
  if (isDemoMode()) return cleanSegments.map((segment) => ({ chunk_ids: [segment.chunk_id], english: segment.english, chinese: segment.chinese }));
  const allowedTargetIds = new Set((Array.isArray(targetChunkIds) ? targetChunkIds : []).map(String).filter(Boolean));
  const limitToTargetOnly = allowedTargetIds.size > 0;
  const contextMergeUpdates = limitToTargetOnly ? [] : buildContextMergeUpdates(cleanSegments);
  const revisionSourceText = cleanSegments.map((segment) => segment.english).join("\n");
  const knowledgeContext = courseKnowledgeContext({
    course: session.course,
    question: revisionSourceText,
    transcript: revisionSourceText,
    limit: 6,
    username: session.user_id
  });

  const raw = await callTextTask({
    soul_id,
    model_tier,
    task: "caption_revision",
    usage,
    temperature: 0,
    instructions: [
      "You revise live classroom captions for accuracy only.",
      "Return one JSON object and no prose.",
      "Return only chunks that actually need correction. If nothing needs correction, return {\"updates\":[]}.",
      "Each update must use chunk_ids, english, and chinese.",
      limitToTargetOnly ? `Only revise these target chunk_ids: ${[...allowedTargetIds].join(", ")}.` : "",
      limitToTargetOnly ? "Use other chunks only as context. Do not revise, merge, hide, or rewrite any non-target chunk." : "",
      limitToTargetOnly ? "Do not merge chunks in this targeted revision pass; return exactly one chunk_id per update." : "",
      "Prefer one chunk_id per update for ordinary corrections.",
      "Be proactive about merging adjacent chunks when they form one continuous sentence, clause, list item, or conversational turn split by live audio chunking.",
      "A short chunk followed by a continuation is usually a split sentence; merge it unless there is a clear topic reset.",
      "Only merge chunks when the combined wording is directly supported by the provided chunks and nearby context.",
      "Do not merge separate thoughts, separate speakers, topic changes, or uncertain fragments.",
      `Revise the english field first: fix punctuation, sentence boundaries, obvious ${sourceName} recognition errors, and likely automotive technical terms.`,
      "Be especially alert to automotive electrical misrecognitions: guide may be gauge when discussing wire size; fuse gap may be fuse rating, fuse element, or fuse link when discussing fuses; weak enough for 15 amps may be rated for 15 amps when discussing fuse ratings.",
      `Then translate the revised english into concise faithful ${targetName} in the chinese field.`,
      "Use Course knowledge context only as a glossary for likely technical terms, not as extra teaching content.",
      "Do not add facts, examples, definitions, explanations, summaries, teaching comments, or background knowledge.",
      "Do not introduce content that the teacher did not say.",
      `The chinese field must be concise faithful ${targetName}. Keep source-language terms only for professional terms, labels, formulas, part names, or quoted words.`,
      "If a chunk is incomplete or uncertain, keep it conservative instead of inventing missing content.",
      "Schema: {\"updates\":[{\"chunk_ids\":[\"one or more original chunk ids\"],\"english\":\"revised or merged source caption\",\"chinese\":\"faithful target-language translation\"}]}"
    ].join("\n"),
    input: [
      `Course: ${session.course || "unknown"}`,
      `Lesson title: ${session.title || "Untitled"}`,
      "User settings, for product context only; do not change translation style beyond faithfulness:",
      formatUserSettingsForPrompt(userSettings),
      "Course knowledge context for terminology correction only:",
      knowledgeContext,
      limitToTargetOnly ? `Allowed revision target chunk_ids: ${[...allowedTargetIds].join(", ")}` : "",
      "Recent live caption chunks as JSON:",
      JSON.stringify(cleanSegments, null, 2)
    ].join("\n\n")
  });

  const rawText = String(raw || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  let parsed;
  try {
    const start = rawText.indexOf("{");
    const end = rawText.lastIndexOf("}");
    parsed = start >= 0 && end > start ? JSON.parse(rawText.slice(start, end + 1)) : { updates: [] };
  } catch {
    parsed = { updates: [] };
  }

  const byId = new Map(cleanSegments.map((segment) => [segment.chunk_id, segment]));
  const seenUpdateKeys = new Set();
  return [...(Array.isArray(parsed.updates) ? parsed.updates : []), ...contextMergeUpdates]
    .map((item) => {
      const chunkIds = Array.isArray(item?.chunk_ids) ? item.chunk_ids.map(String).filter((id) => byId.has(id)) : [];
      if (!chunkIds.length) return null;
      if (limitToTargetOnly && (chunkIds.length !== 1 || !allowedTargetIds.has(chunkIds[0]))) return null;
      const updateKey = chunkIds.join("|");
      if (seenUpdateKeys.has(updateKey)) return null;
      seenUpdateKeys.add(updateKey);
      const original = byId.get(chunkIds[0]);
      const english = String(item?.english || "").trim();
      const chinese = String(item?.chinese || "").trim();
      if (!english && !chinese) return null;
      if (english === original.english && chinese === original.chinese) return null;
      return {
        chunk_ids: chunkIds,
        english: english || original.english,
        chinese: chinese || original.chinese
      };
    })
    .filter(Boolean);
}

export async function generateTutorExplanation({
  captionSegment,
  session,
  learnerProfile,
  userSettings,
  boardContext = [],
  soul_id = "auto106_beginner_coach",
  model_tier,
  usage = {}
}) {
  const captionText = typeof captionSegment === "string" ? captionSegment : captionSegment?.text || captionSegment?.transcript || "";
  if (!captionText.trim()) return "";

  const boardText = formatBoardContext(boardContext);
  const knowledgeContext = courseKnowledgeContext({
    course: session.course,
    question: captionText,
    transcript: [captionText, boardText].join("\n\n"),
    limit: 4,
    username: session.user_id
  });

  const explanation = await callTextTask({
    soul_id,
    model_tier,
    task: "simple_explanation",
    usage,
    instructions: [
      "You are the TutorPanel / Learner Soul, not the teacher transcript.",
      "Generate an AI explanation based on one current classroom caption segment.",
      "Use Chinese for all explanation text. Keep English only for professional automotive/electrical terms, labels, formulas, part names, or quoted source text.",
      "Do not provide bilingual duplicate sentences.",
      "Use the learner profile to adapt the explanation.",
      "Use Automotive Knowledge Base only when the course mode context says it is enabled.",
      "Do not repeat labels like AI explanation or not teacher words; the UI already separates this panel.",
      "Do not rewrite the caption as if it were the teacher's original sentence.",
      "Adapt to the learner profile fields for explanation style, pace, confidence, and goals.",
      "Default to 2-4 short Chinese sentences.",
      "Explain only the immediate point needed to follow the lesson.",
      "Do not include quizzes, long examples, step lists, or broad background unless the learner explicitly asks for more detail.",
      "If the learner asks only '?' or '？', infer the likely confusion from recent captions and explain the current situation briefly."
    ].join("\n"),
    input: [
      `Course: ${session.course}`,
      `Lesson title: ${session.title || "Untitled"}`,
      "Learner profile:",
      formatLearnerProfileForPrompt(learnerProfile),
      "User product settings:",
      formatUserSettingsForPrompt(userSettings),
      "Teacher caption segment:",
      captionText,
      "Uploaded board-image context:",
      boardText,
      "Course knowledge context:",
      knowledgeContext
    ].join("\n\n"),
    temperature: 0.2,
    usage
  });

  return explanation;
}

export async function answerQuestion({
  question,
  session,
  context,
  boardContext = [],
  learnerProfile,
  userSettings,
  soul_id,
  model_tier,
  task = "daily_qa",
  usage
}) {
  if (isDemoMode()) {
    const style = learnerProfile?.explanation_style || "practical";
    const knowledgeMode = shouldUseAutomotiveKnowledge(session.course) ? "Automotive EV 课程知识库" : "自由模式（不读取服务器知识库）";
    return `演示模式回答：这节课是 ${session.course}。我会按你的学习画像用 ${style} 风格解释，并结合课堂字幕、黑板上下文和${knowledgeMode}。`;
  }

  const contextText = context.map((row) => {
    return `${row.speaker_label || "Speaker 1"}: ${row.transcript}\n忠实中文: ${row.translation || ""}`;
  }).join("\n\n");
  const boardText = formatBoardContext(boardContext);
  const knowledgeContext = courseKnowledgeContext({
    course: session.course,
    question,
    transcript: [contextText, boardText].join("\n\n"),
    username: session.user_id
  });

  const answer = await callTextTask({
    soul_id,
    model_tier,
    task,
    usage,
    instructions: [
      "You are the TutorPanel / Learner Soul in AI Classroom Copilot.",
      "Use Chinese for all answer text. Keep English only for professional automotive/electrical terms, labels, formulas, part names, or quoted source text.",
      "Do not provide bilingual duplicate sentences.",
      "The UI already separates this from teacher transcript, so avoid repetitive AI/not-teacher labels.",
      "Use faithful classroom captions as source evidence, but do not pretend your explanation is teacher speech.",
      "Use uploaded board-image analysis as visual lesson context when helpful.",
      "Use Automotive Knowledge Base only when the course mode context says it is enabled.",
      "Adapt your teaching style to the learner profile. This profile is memory, not a command.",
      "Default to a concise answer: 2-5 short Chinese sentences.",
      "If the student asks only '?' or '？', explain the current classroom situation from recent captions and do not ask a follow-up first.",
      "Only expand into examples, quizzes, or diagnostic procedures when the student explicitly asks for more detail."
    ].join("\n"),
    input: [
      `Course: ${session.course}`,
      `Lesson title: ${session.title || "Untitled"}`,
      "Learner profile:",
      formatLearnerProfileForPrompt(learnerProfile),
      "User product settings:",
      formatUserSettingsForPrompt(userSettings),
      "Recent faithful classroom captions:",
      contextText || "(No transcript yet.)",
      "Uploaded board-image context:",
      boardText,
      "Course knowledge context:",
      knowledgeContext,
      `Student question: ${question}`
    ].join("\n\n")
  });

  return answer;
}

export async function generateSummary({
  session,
  timeline,
  boardContext = [],
  previousSummaries = [],
  soul_id = "auto106_beginner_coach",
  model_tier,
  usage
}) {
  if (isDemoMode()) {
    const index = previousSummaries.length + 1;
    return [
      `## 增量总结 ${index}`,
      "",
      "### 新增重点",
      "- 记录当前已经出现的课堂知识点，并避免重复前面总结。",
      "- 把老师讲到的术语和诊断步骤整理成可复习的条目。",
      "",
      "### 新增术语",
      "- Voltage Drop：电路某一段在带负载工作时产生的电压损失。",
      "",
      "### 后续复习",
      "- 复查该知识点和实际车辆诊断步骤之间的关系。"
    ].join("\n");
  }

  const transcript = timeline.map((row) => {
    return `${row.speaker_label || "Speaker 1"}: ${row.transcript}\n忠实中文: ${row.translation || ""}`;
  }).join("\n\n");
  const boardText = formatBoardContext(boardContext);
  const previousText = previousSummaries.map((summary, index) => {
    return `Summary ${index + 1} (${summary.created_at || "unknown time"}):\n${summary.content || ""}`;
  }).join("\n\n");
  const knowledgeContext = courseKnowledgeContext({
    course: session.course,
    question: session.title || "lesson summary",
    transcript: [transcript, boardText].join("\n\n"),
    limit: 8,
    username: session.user_id
  });

  return callTextTask({
    task: "lesson_summary",
    soul_id,
    model_tier,
    usage,
    instructions: [
      "Generate a Chinese incremental lesson summary entry for a student.",
      "The transcript below contains only captions after the previous summary. Do not summarize older transcript again.",
      "Use existing summary history only as memory for merging, not as source material for repeated new points.",
      "Base the new section on faithful captions since the last summary, uploaded board-image analysis, and course knowledge context.",
      "Use Automotive Knowledge Base only when the course mode context says it is enabled.",
      "Output sections: 本次新增, 新增术语, 易错点, 建议复习问题, 合并后的累计总结.",
      "Use Chinese for the summary text. Keep English only for professional technical terms, formulas, part names, or labels when useful.",
      "Do not provide bilingual duplicate sentences.",
      "Be concise, specific, and useful for review.",
      "Do not claim details that are not supported by transcript, board context, or knowledge-base matches."
    ].join("\n"),
    input: [
      `Course: ${session.course}`,
      `Lesson title: ${session.title || "Untitled"}`,
      "Existing summary history:",
      previousText || "(No previous summaries.)",
      "New faithful classroom captions and translations since the last summary:",
      transcript || "(No transcript was captured.)",
      "Uploaded board-image context:",
      boardText,
      "Course knowledge context:",
      knowledgeContext
    ].join("\n\n")
  });
}

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { config, isDemoMode, projectRoot } from "./config.js";
import {
  addChatMessage,
  createBoardSnapshot,
  createLessonSession,
  createSummary,
  endLessonSession,
  getLatestSummary,
  getLessonSession,
  getLessonSessionForUser,
  getSessionConcepts,
  getSessionBoardSnapshots,
  getSessionSpeakers,
  getSessionSummaries,
  initDatabase,
  insertTranscriptChunk,
  insertTranslationChunk,
  listLessonSessionsForUser,
  updateCaptionPair,
  markBoardSnapshotImagesDeleted
} from "./storage/database.js";
import { answerQuestion, generateSummary, generateTutorExplanation, reviseCaptionWindow, transcribeAudio, translateTranscript } from "./services/openai.js";
import {
  googleFirstPassTranslate,
  normalizeTranslationCacheKey,
  shouldRefineGoogleSegment,
  shouldFinalizeGoogleSegment,
  shouldRunGoogleDraftTranslationWithPolicy
} from "./services/google-translation.js";
import { createGoogleStreamingSpeechSession, googleSpeechRecognizePcm16, sliceNewPcmAudio } from "./services/google-speech.js";
import { analyzeBoardImage } from "./services/board-vision.js";
import { getFullBoardContext, getFullLessonContext, getLiveBoardContext, getLiveContext } from "./services/context-engine.js";
import {
  automotiveTranscriptionHint,
  getKnowledgeBaseStatus,
  normalizeCourseSelectionForUser,
  shouldUseAutomotiveKnowledge
} from "./services/knowledge-base.js";
import { getAutomotiveLibrarySettings, updateAutomotiveLibrarySettings } from "./storage/knowledge-libraries.js";
import { listModelTiers, listSouls, runLLMTask } from "./services/llm-gateway.js";
import { getTokenUsageSummary } from "./storage/token-usage.js";
import { getUserSettings, updateUserSettings } from "./storage/user-settings.js";
import { createLoginSession, createUser, getUser, initUsers, listUsers, softDeleteUser, updateUser, verifyUserCredentials } from "./storage/users.js";
import {
  findConceptIdsForText,
  getLearnerProfile,
  recordChatInteraction,
  recordLearnerEvent,
  recordLessonStarted,
  updateLearnerProfile
} from "./storage/learner-profiles.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, "../public");
const uploadRoot = path.resolve(projectRoot, "data/uploads");
const maxUploadBytes = 10 * 1024 * 1024;
const activeSocketsByUser = new Map();

function sanitizeFilename(name = "board-image") {
  const clean = path.basename(String(name)).replace(/[^a-zA-Z0-9._-]/g, "_");
  return clean || "board-image";
}

async function readBuffer(req, limit = maxUploadBytes + 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error("Upload is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function splitBuffer(buffer, separator) {
  const chunks = [];
  let start = 0;
  let index = buffer.indexOf(separator, start);
  while (index !== -1) {
    chunks.push(buffer.subarray(start, index));
    start = index + separator.length;
    index = buffer.indexOf(separator, start);
  }
  chunks.push(buffer.subarray(start));
  return chunks;
}

function parseMultipartImage(buffer, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:(?:\")([^\"]+)(?:\")|([^;]+))/i);
  if (!boundaryMatch) throw new Error("Missing multipart boundary");
  const boundary = Buffer.from("--" + (boundaryMatch[1] || boundaryMatch[2]));
  const parts = splitBuffer(buffer, boundary).slice(1, -1);

  for (const rawPart of parts) {
    let part = rawPart;
    if (part.subarray(0, 2).toString() === "\r\n") part = part.subarray(2);
    if (part.subarray(-2).toString() === "\r\n") part = part.subarray(0, -2);
    const separator = Buffer.from("\r\n\r\n");
    const splitIndex = part.indexOf(separator);
    if (splitIndex === -1) continue;

    const rawHeaders = part.subarray(0, splitIndex).toString("utf8");
    const content = part.subarray(splitIndex + separator.length);
    const fieldName = rawHeaders.match(/(?:^|;)\s*name=\"([^\"]+)\"/i)?.[1];
    if (fieldName !== "image") continue;
    const uploadedName = rawHeaders.match(/(?:^|;)\s*filename=\"([^\"]*)\"/i)?.[1];

    const mimeType = rawHeaders.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim() || "application/octet-stream";
    const filename = sanitizeFilename(uploadedName || "board-image");
    return { filename, mimeType, buffer: content };
  }

  throw new Error("Image file is required");
}

function extensionForMimeType(mimeType) {
  if (mimeType === "image/png") return ".png";
  if (mimeType === "image/webp") return ".webp";
  if (mimeType === "image/gif") return ".gif";
  return ".jpg";
}

function deleteSessionUploadFiles(sessionId) {
  const snapshots = getSessionBoardSnapshots(sessionId).filter((snapshot) => snapshot.image_path);
  for (const snapshot of snapshots) {
    const imagePath = path.resolve(projectRoot, snapshot.image_path);
    if (!imagePath.startsWith(uploadRoot)) continue;
    if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
  }
  markBoardSnapshotImagesDeleted(sessionId);
  const sessionDir = path.join(uploadRoot, sessionId);
  try { fs.rmdirSync(sessionDir); } catch {}
  return snapshots.length;
}

initDatabase();
initUsers();

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function timingSafeEqualText(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function parseCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return index === -1 ? [part, ""] : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      })
  );
}

function signSession(payload) {
  return crypto.createHmac("sha256", config.auth.sessionSecret).update(payload).digest("base64url");
}

function createSessionCookie(username, sessionId) {
  const maxAge = Math.max(1, config.auth.sessionDays) * 24 * 60 * 60;
  const payload = Buffer.from(JSON.stringify({ username, session_id: sessionId, exp: Date.now() + maxAge * 1000 })).toString("base64url");
  const token = payload + "." + signSession(payload);
  return "classroom_session=" + encodeURIComponent(token) + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAge;
}

function clearSessionCookie() {
  return "classroom_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
}

function getAuthenticatedUser(req) {
  const token = parseCookies(req).classroom_session;
  if (!token) return null;

  const [payload, signature] = token.split(".");
  if (!payload || !signature || !timingSafeEqualText(signature, signSession(payload))) return null;

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (session.exp < Date.now()) return null;
    const user = getUser(session.username);
    if (!user || !session.session_id || user.current_session_id !== session.session_id) return null;
    return { ...user, auth_session_id: session.session_id };
  } catch {
    return null;
  }
}

function registerUserSocket(user, socket) {
  if (!user?.username) return;
  if (!activeSocketsByUser.has(user.username)) activeSocketsByUser.set(user.username, new Set());
  activeSocketsByUser.get(user.username).add(socket);
}

function unregisterUserSocket(user, socket) {
  const sockets = activeSocketsByUser.get(user?.username);
  if (!sockets) return;
  sockets.delete(socket);
  if (!sockets.size) activeSocketsByUser.delete(user.username);
}

function kickExistingUserSockets(username) {
  const sockets = activeSocketsByUser.get(username);
  if (!sockets) return 0;
  let kicked = 0;
  for (const socket of [...sockets]) {
    try {
      sendWs(socket, { type: "session-replaced", message: "This account signed in from another location." });
      socket.end();
      kicked += 1;
    } catch {
      socket.destroy();
    }
  }
  activeSocketsByUser.delete(username);
  return kicked;
}

function publicUser(user) {
  if (!user) return null;
  return {
    username: user.username,
    display_name: user.display_name,
    role: user.role,
    status: user.status,
    credits: Number(user.credits || 0),
    created_at: user.created_at,
    updated_at: user.updated_at
  };
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function requireAuthenticatedUser(req, res) {
  const user = getAuthenticatedUser(req);
  if (!user) {
    sendJson(res, 401, { error: "Authentication required" });
    return null;
  }
  return user;
}

function requireAdminUser(req, res) {
  const user = requireAuthenticatedUser(req, res);
  if (!user) return null;
  if (user.role !== "admin") {
    sendJson(res, 403, { error: "Admin access required" });
    return null;
  }
  return user;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function toSummaryEntry(content, session, concepts = []) {
  const lines = String(content || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const title = lines.find((line) => line.startsWith("#"))?.replace(/^#+\s*/, "") || "课堂增量总结";
  const bullets = lines
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, ""))
    .slice(0, 20);

  return {
    title,
    bullets,
    concepts,
    content,
    course: session.course,
    lesson_title: session.lesson_title || session.title || null
  };
}

async function createLessonSummaryEntry({ session, user, modelOptions = {} }) {
  const timeline = getFullLessonContext(session.id);
  const previousSummaries = getSessionSummaries(session.id);
  const content = await generateSummary({
    session,
    timeline,
    boardContext: getFullBoardContext(session.id),
    previousSummaries,
    usage: user ? { username: user.username, session_id: session.id, course: session.course } : {},
    ...modelOptions
  });
  const concepts = shouldUseAutomotiveKnowledge(session.course)
    ? findConceptIdsForText([
      session.course,
      session.title,
      session.lesson_title,
      content,
      timeline.map((row) => [row.transcript, row.translation].filter(Boolean).join(" ")).join(" ")
    ].filter(Boolean).join("\n"))
    : [];
  return createSummary(session.id, toSummaryEntry(content, session, concepts));
}

function serveStatic(req, res) {
  const urlPath = new URL(req.url, `http://${req.headers.host}`).pathname;
  const safePath = urlPath === "/" ? "/index.html" : urlPath;
  const filePath = path.normalize(path.join(publicDir, safePath));
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const ext = path.extname(filePath);
  const type = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".json": "application/json"
  }[ext] || "application/octet-stream";

  res.writeHead(200, {
    "Content-Type": type,
    "Cache-Control": "no-store, max-age=0"
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    if (req.method === "POST" && url.pathname === "/api/login") {
      const body = await readJson(req);
      const user = verifyUserCredentials(body.username || "", body.password || "");
      if (!user) return sendJson(res, 401, { error: "Invalid username or password" });
      kickExistingUserSockets(user.username);
      const sessionUser = createLoginSession(user.username);
      return sendJson(res, 200, { ok: true, user: { username: sessionUser.username } }, {
        "Set-Cookie": createSessionCookie(sessionUser.username, sessionUser.current_session_id)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/logout") {
      return sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    }

    if (req.method === "GET" && url.pathname === "/api/me") {
      const user = getAuthenticatedUser(req);
      if (!user) return sendJson(res, 401, { error: "Authentication required" });
      return sendJson(res, 200, { user: publicUser(user) });
    }

    if (req.method === "GET" && url.pathname === "/api/admin/users") {
      const admin = requireAdminUser(req, res);
      if (!admin) return;
      return sendJson(res, 200, { users: listUsers().map(publicUser) });
    }

    if (req.method === "POST" && url.pathname === "/api/admin/users") {
      const admin = requireAdminUser(req, res);
      if (!admin) return;
      const body = await readJson(req);
      const user = createUser({
        username: body.username,
        password: body.password,
        displayName: body.display_name || body.displayName || body.username,
        role: body.role || "student",
        credits: body.credits ?? 5000
      });
      return sendJson(res, 201, { user: publicUser(user) });
    }

    if (parts[0] === "api" && parts[1] === "admin" && parts[2] === "users" && parts[3]) {
      const admin = requireAdminUser(req, res);
      if (!admin) return;
      const username = decodeURIComponent(parts[3]);
      if (req.method === "PATCH") {
        const body = await readJson(req);
        const user = updateUser({
          username,
          password: body.password,
          displayName: body.display_name || body.displayName,
          role: body.role,
          status: body.status,
          credits: body.credits
        });
        if (!user) return sendJson(res, 404, { error: "User not found" });
        return sendJson(res, 200, { user: publicUser(user) });
      }
      if (req.method === "DELETE") {
        if (username === admin.username) return sendJson(res, 400, { error: "Cannot delete the current admin account" });
        const user = softDeleteUser(username);
        if (!user) return sendJson(res, 404, { error: "User not found" });
        return sendJson(res, 200, { user: publicUser(user) });
      }
    }

    if (req.method === "GET" && url.pathname === "/api/learner-profile") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      return sendJson(res, 200, { profile: getLearnerProfile(user.username) });
    }

    if (req.method === "PATCH" && url.pathname === "/api/learner-profile") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const body = await readJson(req);
      return sendJson(res, 200, { profile: updateLearnerProfile(user.username, body.profile || body) });
    }

    if (req.method === "GET" && url.pathname === "/api/user-settings") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      return sendJson(res, 200, { settings: getUserSettings(user.username) });
    }

    if (req.method === "PATCH" && url.pathname === "/api/user-settings") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const body = await readJson(req);
      return sendJson(res, 200, { settings: updateUserSettings(user.username, body.settings || body) });
    }

    if (req.method === "POST" && url.pathname === "/api/learner-profile/events") {
      const user = getAuthenticatedUser(req);
      const body = await readJson(req);
      const result = recordLearnerEvent(user.username, body.event || body);
      return sendJson(res, 201, result);
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        demoMode: isDemoMode(),
        database: path.relative(projectRoot, config.databasePath)
      });
    }

    if (req.method === "GET" && url.pathname === "/api/knowledge/status") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      return sendJson(res, 200, { automotive: getKnowledgeBaseStatus(user.username) });
    }

    if (req.method === "GET" && url.pathname === "/api/knowledge/libraries") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const automotiveLibrary = getAutomotiveLibrarySettings(user.username);
      const libraries = automotiveLibrary.is_owner || automotiveLibrary.has_use_right ? [automotiveLibrary] : [];
      return sendJson(res, 200, { libraries });
    }

    if (req.method === "POST" && url.pathname === "/api/knowledge/libraries/automotive_ev") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const body = await readJson(req);
      return sendJson(res, 200, { library: updateAutomotiveLibrarySettings(user.username, body) });
    }

    if (req.method === "GET" && url.pathname === "/api/ai/options") {
      return sendJson(res, 200, {
        souls: listSouls().map(({ id, name, tone, teaching_style, allowed_courses, preferred_model_tier }) => ({
          id,
          name,
          tone,
          teaching_style,
          allowed_courses,
          preferred_model_tier
        })),
        model_tiers: listModelTiers()
      });
    }

    if (req.method === "GET" && url.pathname === "/api/usage/tokens") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const requestedUsername = url.searchParams.get("username") || null;
      const requestedSessionId = url.searchParams.get("session_id") || null;
      if (user.role !== "admin") {
        if (requestedUsername && requestedUsername !== user.username) return sendJson(res, 403, { error: "Admin access required" });
        if (requestedSessionId) return sendJson(res, 403, { error: "Admin access required" });
      }
      return sendJson(res, 200, getTokenUsageSummary({
        username: user.role === "admin" ? requestedUsername : user.username,
        session_id: user.role === "admin" ? requestedSessionId : null
      }));
    }

    if (req.method === "POST" && url.pathname === "/api/ai/chat") {
      const user = getAuthenticatedUser(req);
      const body = await readJson(req);
      const question = String(body.question || body.message || "").trim();
      if (!question) return sendJson(res, 400, { error: "question is required" });

      const course = normalizeCourseSelectionForUser(body.course || "free", user.username).label;
      const learnerProfile = getLearnerProfile(user.username);
      const userSettings = getUserSettings(user.username);
      const conceptIds = shouldUseAutomotiveKnowledge(course) ? findConceptIdsForText(question) : [];
      const result = await runLLMTask({
        soul_id: body.soul || body.soul_id || userSettings.ai_soul,
        task: body.task || "daily_qa",
        model_tier: body.model_tier || userSettings.model_tier,
        instructions: [
          "You are the selected AI Soul inside AI Classroom Copilot.",
          "Use Chinese for all answer text. Keep English only for professional automotive/electrical terms, labels, formulas, part names, or quoted source text.",
          "Do not provide bilingual duplicate sentences.",
          "Use learner profile and mastery state to adapt difficulty.",
          "Keep important automotive English terms when useful."
        ].join("\n"),
        input: [
          `Course: ${course}`,
          "Learner profile:",
          JSON.stringify(learnerProfile.mastery_summary || {}, null, 2),
          `Student question: ${question}`
        ].join("\n\n"),
        usage: {
          username: user.username,
          session_id: body.session_id || null,
          course
        }
      });

      recordChatInteraction(user.username, {
        course,
        question,
        answer: result.text,
        concept_ids: conceptIds
      });

      return sendJson(res, 200, {
        message: {
          role: "assistant",
          content: result.text
        },
        soul: result.soul,
        model_tier: result.model_tier,
        provider: result.provider,
        demoMode: result.demoMode
      });
    }

    if (req.method === "POST" && url.pathname === "/api/sessions") {
      const body = await readJson(req);
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const course = normalizeCourseSelectionForUser(body.course || "free", user.username).label;
      const session = createLessonSession({
        course,
        title: body.title || "Live Lesson",
        userId: user.username
      });
      recordLessonStarted(user.username, { course: session.course });
      return sendJson(res, 201, { session });
    }

    if (req.method === "GET" && url.pathname === "/api/lesson-sessions") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      return sendJson(res, 200, { sessions: listLessonSessionsForUser(user.username) });
    }

    if (req.method === "GET" && parts[0] === "api" && parts[1] === "sessions" && parts.length === 3) {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const session = getLessonSessionForUser(parts[2], user.username);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      return sendJson(res, 200, {
        session,
        timeline: getFullLessonContext(session.id),
        summaries: getSessionSummaries(session.id)
      });
    }

    if (req.method === "GET" && parts[0] === "api" && parts[1] === "lesson-sessions" && parts.length === 3) {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const session = getLessonSessionForUser(parts[2], user.username);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      return sendJson(res, 200, {
        session,
        transcript: getFullLessonContext(session.id),
        summaries: getSessionSummaries(session.id)
      });
    }

    if (req.method === "POST" && parts[0] === "api" && parts[1] === "sessions" && parts[3] === "end") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const existingSession = getLessonSessionForUser(parts[2], user.username);
      if (!existingSession) return sendJson(res, 404, { error: "Session not found" });
      const session = endLessonSession(parts[2], {
        userId: user.username,
        speakers: getSessionSpeakers(parts[2]),
        conceptsDetected: getSessionConcepts(parts[2])
      });
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      const deletedUploads = deleteSessionUploadFiles(session.id);
      return sendJson(res, 200, {
        session,
        transcript: getFullLessonContext(session.id),
        summaries: getSessionSummaries(session.id),
        deletedUploads
      });
    }

    if (req.method === "POST" && url.pathname === "/api/lesson-sessions/end") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const body = await readJson(req);
      const sessionId = String(body.session_id || "");
      const existingSession = getLessonSessionForUser(sessionId, user.username);
      if (!existingSession) return sendJson(res, 404, { error: "Session not found" });
      const session = endLessonSession(sessionId, {
        userId: user.username,
        speakers: getSessionSpeakers(sessionId),
        conceptsDetected: getSessionConcepts(sessionId)
      });
      const deletedUploads = deleteSessionUploadFiles(session.id);
      return sendJson(res, 200, {
        session,
        transcript: getFullLessonContext(session.id),
        summaries: getSessionSummaries(session.id),
        deletedUploads
      });
    }

    if (req.method === "GET" && parts[0] === "api" && parts[1] === "sessions" && parts[3] === "summary") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const session = getLessonSessionForUser(parts[2], user.username);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      return sendJson(res, 200, {
        summary: getLatestSummary(session.id),
        summaries: getSessionSummaries(session.id)
      });
    }

    if (req.method === "POST" && parts[0] === "api" && parts[1] === "sessions" && parts[3] === "summary") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const session = getLessonSessionForUser(parts[2], user.username);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      const userSettings = getUserSettings(user.username);
      const summary = await createLessonSummaryEntry({ session, user, modelOptions: { model_tier: userSettings.model_tier } });
      return sendJson(res, 201, {
        summary,
        summaries: getSessionSummaries(session.id)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/lesson-summary") {
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const body = await readJson(req);
      const session = getLessonSessionForUser(body.session_id, user.username);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      const userSettings = getUserSettings(user.username);
      const summary = await createLessonSummaryEntry({ session, user, modelOptions: { model_tier: userSettings.model_tier } });
      return sendJson(res, 201, {
        summary,
        summaries: getSessionSummaries(session.id)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readJson(req);
      const user = requireAuthenticatedUser(req, res);
      if (!user) return;
      const session = getLessonSessionForUser(body.session_id, user.username);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      if (!body.question?.trim()) return sendJson(res, 400, { error: "Question is required" });

      addChatMessage(session.id, "user", body.question.trim());
      const learnerProfile = user ? getLearnerProfile(user.username) : null;
      const userSettings = user ? getUserSettings(user.username) : null;
      const conceptIds = shouldUseAutomotiveKnowledge(session.course) ? findConceptIdsForText(body.question.trim()) : [];
      const answer = await answerQuestion({
        question: body.question.trim(),
        session,
        context: getLiveContext(session.id),
        boardContext: getLiveBoardContext(session.id),
        learnerProfile,
        userSettings,
        soul_id: body.soul || body.soul_id || userSettings?.ai_soul,
        model_tier: body.model_tier || userSettings?.model_tier,
        task: body.task || "daily_qa",
        usage: user ? { username: user.username, session_id: session.id, course: session.course } : {}
      });
      if (user) recordChatInteraction(user.username, {
        course: session.course,
        question: body.question.trim(),
        answer,
        concept_ids: conceptIds
      });
      const assistantMessage = addChatMessage(session.id, "assistant", answer);
      return sendJson(res, 200, { message: assistantMessage });
    }

    if (req.method === "POST" && parts[0] === "api" && parts[1] === "sessions" && parts[3] === "explain") {
      const session = getLessonSession(parts[2]);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      const body = await readJson(req);
      const chunkId = String(body.chunk_id || "");
      const timeline = getFullLessonContext(session.id);
      const segment = timeline.find((row) => row.id === chunkId);
      if (!segment) return sendJson(res, 404, { error: "Caption segment not found" });

      const user = getAuthenticatedUser(req);
      const learnerProfile = user ? getLearnerProfile(user.username) : null;
      const userSettings = user ? getUserSettings(user.username) : null;
      const explanation = await generateTutorExplanation({
        captionSegment: segment,
        session,
        learnerProfile,
        userSettings,
        boardContext: getLiveBoardContext(session.id),
        soul_id: body.soul || body.soul_id || userSettings?.ai_soul,
        model_tier: body.model_tier || userSettings?.model_tier,
        usage: user ? { username: user.username, session_id: session.id, course: session.course } : {}
      });

      return sendJson(res, 200, {
        explanation: {
          role: "assistant",
          content: explanation,
          chunk_id: segment.id,
          source: "ai-explanation"
        }
      });
    }
    if (req.method === "POST" && parts[0] === "api" && parts[1] === "sessions" && parts[3] === "uploads") {
      const session = getLessonSession(parts[2]);
      if (!session) return sendJson(res, 404, { error: "Session not found" });
      if (session.status !== "active") return sendJson(res, 400, { error: "Lesson has already ended" });

      const uploadMode = url.searchParams.get("mode") || "local";
      if (uploadMode !== "local") return sendJson(res, 400, { error: "Only local upload is supported for now" });

      const bodyBuffer = await readBuffer(req);
      const image = parseMultipartImage(bodyBuffer, req.headers["content-type"] || "");
      if (!image.mimeType.startsWith("image/")) return sendJson(res, 400, { error: "Only image uploads are supported" });
      if (image.buffer.length > maxUploadBytes) return sendJson(res, 413, { error: "Image is too large" });

      const sessionDir = path.join(uploadRoot, session.id);
      fs.mkdirSync(sessionDir, { recursive: true });
      const storedName = crypto.randomUUID() + extensionForMimeType(image.mimeType);
      const storedPath = path.join(sessionDir, storedName);
      fs.writeFileSync(storedPath, image.buffer);

      try {
        const user = getAuthenticatedUser(req);
        const analysis = await analyzeBoardImage({
          buffer: image.buffer,
          mimeType: image.mimeType,
          session,
          usage: user ? { username: user.username, session_id: session.id, course: session.course } : { session_id: session.id, course: session.course }
        });
        const snapshot = createBoardSnapshot({
          sessionId: session.id,
          filename: image.filename,
          mimeType: image.mimeType,
          size: image.buffer.length,
          imagePath: path.relative(projectRoot, storedPath),
          analysis
        });

        return sendJson(res, 201, { ok: true, upload: snapshot });
      } catch (error) {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        try { fs.rmdirSync(sessionDir); } catch {}
        throw error;
      }
    }

    return sendJson(res, 404, { error: "Route not found" });
  } catch (error) {
    console.error(error);
    if (error.code === "API_BUDGET_EXCEEDED") {
      return sendJson(res, 402, { error: error.message, budget: error.budget });
    }
    if (error.code === "INSUFFICIENT_CREDITS") {
      return sendJson(res, 402, { error: error.message, credits: error.credits });
    }
    return sendJson(res, 500, { error: error.message || "Server error" });
  }
}

function encodeFrame(payload) {
  const body = Buffer.from(JSON.stringify(payload));
  if (body.length < 126) return Buffer.concat([Buffer.from([0x81, body.length]), body]);
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

function sendWs(socket, payload) {
  socket.write(encodeFrame(payload));
}

function acceptWebSocket(req, socket) {
  const accept = crypto
    .createHash("sha1")
    .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");

  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "\r\n"
  ].join("\r\n"));
}

function looksLikeTranscript(text = "") {
  const source = String(text || "").trim();
  if (!source) return false;
  return /[\p{L}\p{N}]/u.test(source);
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
    /Transcribe automotive electrical classroom speech/i,
    /Prefer automotive electrical terms/i,
    /Important likely terms/i,
    /Do not confuse wire gauge/i,
    /Do not invent missing words/i,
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

function extractRealtimeTranscript(event = {}) {
  const candidates = [
    event.transcript,
    event.text,
    event.delta,
    event.item?.transcript,
    ...(Array.isArray(event.item?.content) ? event.item.content.map((item) => item.transcript || item.text) : []),
    ...(Array.isArray(event.content) ? event.content.map((item) => item.transcript || item.text) : [])
  ];
  return candidates.map(sanitizeTranscriptText).find((value) => looksLikeTranscript(value)) || "";
}

function isRealtimeFinalEvent(event = {}) {
  const type = String(event.type || "");
  return type.includes("completed") || type.includes("committed") || type.endsWith(".done");
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) === 0x80;
    let length = second & 0x7f;
    let cursor = offset + 2;

    if (length === 126) {
      if (cursor + 2 > buffer.length) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (cursor + 8 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    if (!masked || cursor + 4 + length > buffer.length) break;
    const mask = buffer.subarray(cursor, cursor + 4);
    cursor += 4;

    const payload = Buffer.alloc(length);
    for (let i = 0; i < length; i += 1) payload[i] = buffer[cursor + i] ^ mask[i % 4];
    cursor += length;
    frames.push({ opcode, payload });
    offset = cursor;
  }

  return { frames, rest: buffer.subarray(offset) };
}

async function processAudioChunk({ sessionId, socket, payload, mimeType, chunkId, speaker, audioSeconds = 0, recentContext = "", session, user }) {
  try {
    sendWs(socket, { type: "audio-status", state: "processing", chunk_id: chunkId, speaker });

    const userSettings = user ? getUserSettings(user.username) : {};
    const sourceLanguage = userSettings.source_language || "en";
    const targetLanguage = userSettings.target_language || "zh";
    const usageContext = user
      ? { username: user.username, session_id: session.id, course: session.course, audio_seconds: audioSeconds }
      : { session_id: sessionId, course: session?.course, audio_seconds: audioSeconds };
    const transcriptText = await transcribeAudio({
      buffer: payload,
      mimeType,
      sourceLanguage,
      audioSeconds,
      course: session?.course,
      recentContext,
      username: user?.username,
      usage: usageContext
    });
    if (!looksLikeTranscript(transcriptText)) {
      sendWs(socket, { type: "audio-status", state: "empty", chunk_id: chunkId });
      return null;
    }

    const processed = await processTranscriptText({
      sessionId,
      socket,
      transcriptText,
      chunkId,
      speaker,
      session,
      sourceLanguage,
      targetLanguage,
      usageContext
    });
    sendWs(socket, { type: "audio-status", state: "complete", chunk_id: chunkId });
    return processed;
  } catch (error) {
    console.error(error);
    sendWs(socket, {
      type: "error",
      chunk_id: chunkId,
      retryable: true,
      message: error.message || "Audio processing failed"
    });
    return null;
  }
}

async function processTranscriptText({ sessionId, socket, transcriptText, chunkId, speaker, session, sourceLanguage = "en", targetLanguage = "zh", usageContext = {} }) {
  const conceptIds = shouldUseAutomotiveKnowledge(session?.course) ? findConceptIdsForText(transcriptText) : [];
  const transcript = insertTranscriptChunk(sessionId, transcriptText, speaker, conceptIds);
  sendWs(socket, {
    type: "transcript",
    session_id: sessionId,
    chunk_id: chunkId,
    speaker_id: transcript.speaker_id,
    speaker_label: transcript.speaker_label,
    speaker_index: transcript.speaker_index,
    text: transcript.text,
    timestamp: transcript.created_at
  });

  const translationText = await translateTranscript(transcriptText, {
    course: session?.course,
    sourceLanguage,
    targetLanguage,
    usage: usageContext
  });
  const translation = insertTranslationChunk(sessionId, transcript.id, translationText);
  sendWs(socket, {
    type: "translation",
    session_id: sessionId,
    chunk_id: chunkId,
    speaker_id: transcript.speaker_id,
    speaker_label: transcript.speaker_label,
    speaker_index: transcript.speaker_index,
    text: translation.text,
    timestamp: translation.created_at
  });

  return {
    chunk_id: chunkId,
    transcript_id: transcript.id,
    english: transcript.text,
    chinese: translation.text,
    created_at: transcript.created_at
  };
}

function createCaptionRevisionController({ sessionId, socket, session, user, closedRef }) {
  const revisionWindow = [];
  const revisionWindowMs = 20000;
  let revisionTimer = null;
  let revisionInFlight = false;
  let lastRevisionNewestId = null;

  function isClosed() {
    return Boolean(closedRef?.());
  }

  function recentContext() {
    return revisionWindow
      .slice(-5)
      .map((segment) => [segment.english, segment.chinese].filter(Boolean).join(" / "))
      .filter(Boolean)
      .join("\n");
  }

  function rememberCaptionSegment(segment) {
    if (!segment) return;
    revisionWindow.push(segment);
    const cutoff = Date.now() - revisionWindowMs;
    while (revisionWindow.length && new Date(revisionWindow[0].created_at).getTime() < cutoff) revisionWindow.shift();
    while (revisionWindow.length > 8) revisionWindow.shift();
    scheduleCaptionRevision();
  }

  function scheduleCaptionRevision() {
    if (isClosed() || revisionWindow.length < 2) return;
    if (revisionTimer) clearTimeout(revisionTimer);
    revisionTimer = setTimeout(() => {
      revisionTimer = null;
      runCaptionRevision().catch((error) => console.warn("Caption revision failed:", error));
    }, 4000);
  }

  async function runCaptionRevision() {
    if (isClosed() || revisionInFlight || revisionWindow.length < 2) return;
    const cutoff = Date.now() - revisionWindowMs;
    const window = revisionWindow.filter((segment) => new Date(segment.created_at).getTime() >= cutoff).slice(-6);
    if (window.length < 2) return;
    const newestId = window[window.length - 1]?.transcript_id;
    if (!newestId || newestId === lastRevisionNewestId) return;
    const targetSegment = window[window.length - 2];
    if (!targetSegment?.chunk_id) return;

    revisionInFlight = true;
    try {
      const userSettings = getUserSettings(user?.username);
      const revisions = await reviseCaptionWindow({
        segments: window,
        targetChunkIds: [targetSegment.chunk_id],
        session,
        userSettings,
        soul_id: userSettings?.ai_soul,
        model_tier: userSettings?.model_tier,
        usage: user ? { username: user.username, session_id: session.id, course: session.course } : {}
      });
      const applied = [];
      for (const revision of revisions) {
        const chunkIds = Array.isArray(revision.chunk_ids) ? revision.chunk_ids : [revision.chunk_id];
        const firstChunkId = String(chunkIds[0] || "");
        if (chunkIds.length !== 1 || firstChunkId !== String(targetSegment.chunk_id)) continue;
        const original = window.find((segment) => String(segment.chunk_id) === firstChunkId);
        if (!original) continue;
        const ageMs = Date.now() - new Date(original.created_at).getTime();
        if (ageMs > revisionWindowMs) continue;
        const updated = updateCaptionPair(sessionId, original.transcript_id, {
          transcriptText: revision.english,
          translationText: revision.chinese
        });
        if (!updated) continue;
        original.english = updated.transcript.text;
        original.chinese = updated.translation?.text || original.chinese;
        applied.push({
          chunk_ids: chunkIds.map(String),
          chunk_id: original.chunk_id,
          english: original.english,
          chinese: original.chinese,
          revised_at: updated.transcript.revised_at
        });
      }
      lastRevisionNewestId = newestId;
      if (applied.length) sendWs(socket, { type: "caption-revision", session_id: sessionId, revisions: applied });
    } finally {
      revisionInFlight = false;
    }
  }

  function close() {
    if (revisionTimer) clearTimeout(revisionTimer);
    revisionTimer = null;
  }

  return { rememberCaptionSegment, recentContext, close };
}

function handleUpgrade(req, socket) {
  const user = getAuthenticatedUser(req);
  if (!user) return socket.destroy();

  const url = new URL(req.url, `http://${req.headers.host}`);
  const realtimeMatch = url.pathname.match(/^\/ws\/session\/([^/]+)\/realtime-audio$/);
  if (realtimeMatch) return handleRealtimeAudioUpgrade(req, socket, user, realtimeMatch[1]);
  const googleMatch = url.pathname.match(/^\/ws\/session\/([^/]+)\/google-audio$/);
  if (googleMatch) return handleGoogleAudioUpgrade(req, socket, user, googleMatch[1]);

  const match = url.pathname.match(/^\/ws\/session\/([^/]+)\/audio$/);
  if (!match) return socket.destroy();

  const sessionId = match[1];
  const session = getLessonSession(sessionId);
  if (!session) return socket.destroy();

  acceptWebSocket(req, socket);

  sendWs(socket, { type: "ready", session_id: sessionId, demoMode: isDemoMode() });
  registerUserSocket(user, socket);

  let rest = Buffer.alloc(0);
  let mimeType = "audio/webm";
  let nextChunkId = 1;
  let processing = false;
  let closed = false;
  const audioQueue = [];
  const maxQueuedChunks = 8;
  const defaultSpeaker = { id: "speaker-1", label: "Speaker 1", index: 1, confidence: "disabled" };
  let nextAudioMeta = {};
  const revisionController = createCaptionRevisionController({ sessionId, socket, session, user, closedRef: () => closed });

  async function drainAudioQueue() {
    if (processing || closed) return;
    const next = audioQueue.shift();
    if (!next) {
      sendWs(socket, { type: "audio-status", state: "idle", queued: 0 });
      return;
    }

    processing = true;
    sendWs(socket, { type: "audio-status", state: "queued", queued: audioQueue.length });
    const recentContext = revisionController.recentContext();
    const processed = await processAudioChunk({ sessionId, socket, session, user, recentContext, ...next });
    revisionController.rememberCaptionSegment(processed);
    processing = false;
    drainAudioQueue();
  }

  function enqueueAudio(payload) {
    const chunkId = nextChunkId;
    const speaker = defaultSpeaker;
    const audioSeconds = Number(nextAudioMeta.duration || nextAudioMeta.audio_seconds || 0);
    nextAudioMeta = {};
    nextChunkId += 1;

    if (audioQueue.length >= maxQueuedChunks) {
      const dropped = audioQueue.shift();
      sendWs(socket, {
        type: "audio-status",
        state: "dropped",
        chunk_id: dropped?.chunkId || null,
        queued: audioQueue.length,
        message: "Audio processing is behind; skipped an older chunk."
      });
    }

    audioQueue.push({ payload, mimeType, chunkId, speaker, audioSeconds });
    sendWs(socket, { type: "audio-status", state: "received", chunk_id: chunkId, queued: audioQueue.length, speaker });
    drainAudioQueue();
  }

  socket.on("data", (chunk) => {
    const decoded = decodeFrames(Buffer.concat([rest, chunk]));
    rest = decoded.rest;

    for (const frame of decoded.frames) {
      if (frame.opcode === 0x8) return socket.end();
      if (frame.opcode === 0x1) {
        try {
          const message = JSON.parse(frame.payload.toString("utf8"));
          if (message.type === "audio-meta" && message.mimeType) mimeType = message.mimeType;
          if (message.type === "audio-chunk-meta") nextAudioMeta = message;
          if (message.type === "ping") sendWs(socket, { type: "pong", timestamp: Date.now() });
        } catch {
          sendWs(socket, { type: "error", message: "Invalid WebSocket message" });
        }
      }
      if (frame.opcode === 0x2) enqueueAudio(frame.payload);
    }
  });

  socket.on("close", () => {
    closed = true;
    audioQueue.length = 0;
    revisionController.close();
    unregisterUserSocket(user, socket);
  });

  socket.on("error", () => {
    closed = true;
    audioQueue.length = 0;
    revisionController.close();
    unregisterUserSocket(user, socket);
  });
}

function handleRealtimeAudioUpgrade(req, socket, user, sessionId) {
  const session = getLessonSession(sessionId);
  if (!session) return socket.destroy();

  acceptWebSocket(req, socket);
  registerUserSocket(user, socket);
  sendWs(socket, { type: "ready", mode: "realtime", session_id: sessionId, demoMode: isDemoMode() });

  const userSettings = user ? getUserSettings(user.username) : {};
  const sourceLanguage = userSettings.source_language || "en";
  const targetLanguage = userSettings.target_language || "zh";
  const defaultSpeaker = { id: "speaker-1", label: "Speaker 1", index: 1, confidence: "disabled" };
  const usageContext = user ? { username: user.username, session_id: session.id, course: session.course } : { session_id: sessionId, course: session?.course };
  const revisionController = createCaptionRevisionController({ sessionId, socket, session, user, closedRef: () => closed });
  const realtimeTranscriptionPrompt = [
    "Automotive electrical classroom audio.",
    "Likely terms: fuse rating, fuse element, fuse link, wire gauge, short to ground, open circuit, relay coil, control path, load path, rated for 10 amps, rated for 15 amps, rated for 20 amps, Ohm's Law, current, voltage, resistance.",
    automotiveTranscriptionHint({
      course: session?.course,
      transcript: revisionController.recentContext(),
      username: user?.username
    })
  ].filter(Boolean).join(" ");
  const openaiUrl = process.env.OPENAI_REALTIME_TRANSCRIBE_URL || "wss://api.openai.com/v1/realtime?model=gpt-realtime-whisper";
  const upstream = new WebSocket(openaiUrl, {
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      "OpenAI-Beta": "realtime=v1",
      "OpenAI-Safety-Identifier": user?.username || "anonymous"
    }
  });

  let rest = Buffer.alloc(0);
  let closed = false;
  let upstreamReady = false;
  let nextChunkId = 1;
  let lastCommitAt = 0;
  const realtimeCommitMs = 900;
  const realtimeDraftTranslateMs = 700;
  let draftTranslateTimer = null;
  let draftTranslateInFlight = false;
  let lastDraftTranslateAt = 0;
  let latestDraftText = "";
  let latestDraftChinese = "";
  let draftSeq = 0;
  let draftTranslationEnabled = true;

  function closeRealtime() {
    if (closed) return;
    closed = true;
    if (draftTranslateTimer) clearTimeout(draftTranslateTimer);
    draftTranslateTimer = null;
    revisionController.close();
    unregisterUserSocket(user, socket);
    try { upstream.close(); } catch {}
  }

  function commitRealtimeBuffer() {
    if (!upstreamReady || upstream.readyState !== WebSocket.OPEN) return;
    upstream.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    lastCommitAt = Date.now();
  }

  function emitRealtimeDraft(text, chinese = latestDraftChinese) {
    const cleanText = String(text || "").trim();
    if (!looksLikeTranscript(cleanText)) return;
    sendWs(socket, {
      type: "realtime-draft",
      session_id: sessionId,
      text: cleanText,
      english: cleanText,
      chinese: chinese || "",
      draft: true
    });
  }

  async function translateRealtimeDraft(text, seq) {
    const cleanText = String(text || "").trim();
    if (!looksLikeTranscript(cleanText) || closed || !draftTranslationEnabled) return;
    draftTranslateInFlight = true;
    lastDraftTranslateAt = Date.now();
    try {
      const chinese = await translateTranscript(cleanText, {
        course: session?.course,
        sourceLanguage,
        targetLanguage,
        usage: {
          ...usageContext,
          task: "realtime-draft-translation"
        }
      });
      if (closed || !draftTranslationEnabled || seq !== draftSeq || cleanText !== latestDraftText) return;
      latestDraftChinese = chinese;
      emitRealtimeDraft(cleanText, chinese);
    } catch (error) {
      console.warn("Realtime draft translation failed:", error.message || error);
    } finally {
      draftTranslateInFlight = false;
      if (!closed && latestDraftText && latestDraftText !== cleanText) {
        const pendingText = latestDraftText;
        const pendingSeq = draftSeq;
        const waitMs = Math.max(0, realtimeDraftTranslateMs - (Date.now() - lastDraftTranslateAt));
        draftTranslateTimer = setTimeout(() => {
          draftTranslateTimer = null;
          translateRealtimeDraft(pendingText, pendingSeq);
        }, waitMs);
      }
    }
  }

  function scheduleRealtimeDraftTranslation(text) {
    const cleanText = String(text || "").trim();
    if (!looksLikeTranscript(cleanText) || cleanText === latestDraftText) return;

    latestDraftText = cleanText;
    latestDraftChinese = "";
    draftSeq += 1;
    const seq = draftSeq;
    emitRealtimeDraft(cleanText, "");

    if (!draftTranslationEnabled) return;

    if (draftTranslateInFlight) return;
    if (draftTranslateTimer) clearTimeout(draftTranslateTimer);
    const waitMs = Math.max(0, realtimeDraftTranslateMs - (Date.now() - lastDraftTranslateAt));
    draftTranslateTimer = setTimeout(() => {
      draftTranslateTimer = null;
      translateRealtimeDraft(cleanText, seq);
    }, waitMs);
  }

  upstream.on("open", () => {
    upstreamReady = true;
    upstream.send(JSON.stringify({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            transcription: {
              model: process.env.OPENAI_REALTIME_TRANSCRIBE_MODEL || "gpt-realtime-whisper",
              language: sourceLanguage,
              prompt: realtimeTranscriptionPrompt
            },
            turn_detection: null
          }
        }
      }
    }));
    sendWs(socket, { type: "realtime-status", state: "listening" });
  });

  upstream.on("message", (data) => {
    let event;
    try {
      event = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (event.type === "error") {
      sendWs(socket, { type: "realtime-status", state: "error", message: event.error?.message || "Realtime transcription error" });
      return;
    }

    const transcriptText = extractRealtimeTranscript(event);
    if (!looksLikeTranscript(transcriptText)) return;
    if (!isRealtimeFinalEvent(event)) {
      scheduleRealtimeDraftTranslation(transcriptText);
      return;
    }

    if (draftTranslateTimer) clearTimeout(draftTranslateTimer);
    draftTranslateTimer = null;
    latestDraftText = "";
    latestDraftChinese = "";
    draftSeq += 1;
    const chunkId = nextChunkId;
    nextChunkId += 1;
    processTranscriptText({
      sessionId,
      socket,
      transcriptText,
      chunkId,
      speaker: defaultSpeaker,
      session,
      sourceLanguage,
      targetLanguage,
      usageContext
    })
      .then((segment) => {
        revisionController.rememberCaptionSegment(segment);
        sendWs(socket, { type: "realtime-status", state: "complete", chunk_id: chunkId });
      })
      .catch((error) => {
        console.error(error);
        sendWs(socket, { type: "error", chunk_id: chunkId, retryable: true, message: error.message || "Realtime processing failed" });
      });
  });

  upstream.on("close", () => {
    upstreamReady = false;
    if (!closed) sendWs(socket, { type: "realtime-status", state: "closed", message: "Realtime socket closed" });
  });

  upstream.on("error", (error) => {
    upstreamReady = false;
    if (!closed) sendWs(socket, { type: "realtime-status", state: "error", message: error.message || "Realtime socket failed" });
  });

  socket.on("data", (chunk) => {
    const decoded = decodeFrames(Buffer.concat([rest, chunk]));
    rest = decoded.rest;

    for (const frame of decoded.frames) {
      if (frame.opcode === 0x8) {
        closeRealtime();
        return socket.end();
      }
      if (frame.opcode === 0x1) {
        try {
          const message = JSON.parse(frame.payload.toString("utf8"));
          if (message.type === "ping") sendWs(socket, { type: "pong", timestamp: Date.now() });
          if (message.type === "realtime-commit") commitRealtimeBuffer();
          if (message.type === "realtime-config") {
            draftTranslationEnabled = message.draftTranslation !== false;
            if (!draftTranslationEnabled && draftTranslateTimer) {
              clearTimeout(draftTranslateTimer);
              draftTranslateTimer = null;
              latestDraftChinese = "";
              draftSeq += 1;
            }
            if (draftTranslationEnabled && latestDraftText && !latestDraftChinese && !draftTranslateInFlight && !draftTranslateTimer) {
              const pendingText = latestDraftText;
              const pendingSeq = draftSeq;
              const waitMs = Math.max(0, realtimeDraftTranslateMs - (Date.now() - lastDraftTranslateAt));
              draftTranslateTimer = setTimeout(() => {
                draftTranslateTimer = null;
                translateRealtimeDraft(pendingText, pendingSeq);
              }, waitMs);
            }
          }
        } catch {
          sendWs(socket, { type: "error", message: "Invalid WebSocket message" });
        }
      }
      if (frame.opcode === 0x2 && upstreamReady && upstream.readyState === WebSocket.OPEN) {
        upstream.send(JSON.stringify({ type: "input_audio_buffer.append", audio: frame.payload.toString("base64") }));
        if (Date.now() - lastCommitAt > realtimeCommitMs) commitRealtimeBuffer();
      }
    }
  });

  socket.on("close", closeRealtime);
  socket.on("error", closeRealtime);
}

function pcm16Rms(buffer) {
  if (!buffer?.length) return 0;
  let sum = 0;
  let count = 0;
  for (let index = 0; index + 1 < buffer.length; index += 2) {
    const sample = buffer.readInt16LE(index) / 32768;
    sum += sample * sample;
    count += 1;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

function handleGoogleAudioUpgrade(req, socket, user, sessionId) {
  const session = getLessonSession(sessionId);
  if (!session) return socket.destroy();

  acceptWebSocket(req, socket);
  registerUserSocket(user, socket);
  sendWs(socket, { type: "ready", mode: "google", session_id: sessionId, demoMode: isDemoMode() });

  const userSettings = user ? getUserSettings(user.username) : {};
  const sourceLanguage = userSettings.source_language || "en";
  const targetLanguage = userSettings.target_language || "zh";
  const defaultSpeaker = { id: "speaker-1", label: "Speaker 1", index: 1, confidence: "disabled" };
  const usageContext = user ? { username: user.username, session_id: session.id, course: session.course } : { session_id: sessionId, course: session?.course };
  let googleModeLevel = config.googleModeLevel || "full";

  let rest = Buffer.alloc(0);
  let closed = false;
  let nextChunkId = 1;
  let activeStartedAt = Date.now();
  let activeFinalText = "";
  let activePartialText = "";
  let activeDraftChinese = "";
  let activeSegmentToken = 1;
  let activeLastPartialText = "";
  let activeLastTranslatedPartialText = "";
  let activeDraftChineseParts = [];
  let lastTextAt = Date.now();
  let lastGoogleCallAt = 0;
  let googleInFlight = false;
  let googleTimer = null;
  let queuedDraftDelta = "";
  let finalizeInFlight = false;
  let polishTimer = null;
  let speechTimer = null;
  let speechInFlight = false;
  let lastSpeechSourceBytes = 0;
  let liteSpeechCursorBytes = 0;
  let streamingSpeechSession = null;
  let streamingReconnectAt = 0;
  let streamingErrorCount = 0;
  let streamingUnavailable = false;
  let streamingLastNoticeAt = 0;
  let lastFinalizedSourceText = "";
  let lastFinalizedAt = 0;
  let pcmChunks = [];
  let pcmBytes = 0;
  let finalizeTimer = null;
  const finalizedContext = [];
  const polishBatchBuffer = [];
  const polishedSegmentIds = new Set();
  const translationCache = new Map();
  const costStats = {
    startedAt: Date.now(),
    speechSeconds: 0,
    translationChars: 0,
    finalCalls: 0
  };
  const sampleRateHertz = 24000;
  const silenceRmsThreshold = 0.008;

  function googleModePolicy() {
    if (googleModeLevel === "lite") {
      return {
        level: "lite",
        speechTransport: "streaming",
        translateIntervalMs: 6000,
        translateDeltaChars: 120,
        speechProvider: "google_streaming",
        speechModel: "speech-to-text-v1-streaming-recognize",
        appendSpeechText: true
      };
    }
    return {
      level: "full",
      speechTransport: "streaming",
      translateIntervalMs: 2500,
      translateDeltaChars: 60,
      speechProvider: "google_streaming",
      speechModel: "speech-to-text-v1-streaming-recognize",
      appendSpeechText: true
    };
  }

  function emitGoogleCostStats() {
    const elapsedSeconds = Math.max(1, (Date.now() - costStats.startedAt) / 1000);
    const observedCost = (costStats.speechSeconds / 60) * 0.016 + (costStats.translationChars / 1_000_000) * 20;
    const estimatedHourlyCost = observedCost * (3600 / elapsedSeconds);
    sendWs(socket, {
      type: "google-cost",
      mode_level: googleModeLevel,
      speech_seconds: Number(costStats.speechSeconds.toFixed(3)),
      speech_minutes: Number((costStats.speechSeconds / 60).toFixed(2)),
      translation_chars: costStats.translationChars,
      final_calls: costStats.finalCalls,
      estimated_cost_hour: Number(estimatedHourlyCost.toFixed(4)),
      full_estimated_cost_hour: googleModeLevel === "full" ? Number(estimatedHourlyCost.toFixed(4)) : null,
      lite_estimated_cost_hour: googleModeLevel === "lite" ? Number(estimatedHourlyCost.toFixed(4)) : null
    });
  }

  function recentContext() {
    return finalizedContext
      .slice(-5)
      .map((segment) => [segment.english, segment.chinese].filter(Boolean).join(" / "))
      .filter(Boolean)
      .join("\n");
  }

  function activeText() {
    return [activeFinalText, activePartialText]
      .map((part) => String(part || "").trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function resetActiveSegment() {
    activeSegmentToken += 1;
    if (googleTimer) clearTimeout(googleTimer);
    googleTimer = null;
    activeStartedAt = Date.now();
    activeFinalText = "";
    activePartialText = "";
    activeDraftChinese = "";
    activeLastPartialText = "";
    activeLastTranslatedPartialText = "";
    activeDraftChineseParts = [];
    lastTextAt = Date.now();
    queuedDraftDelta = "";
    pcmChunks = [];
    pcmBytes = 0;
    lastSpeechSourceBytes = 0;
    liteSpeechCursorBytes = 0;
  }

  function isGoogleStreamingAuthError(error) {
    const message = String(error?.message || error || "");
    return /PERMISSION_DENIED|insufficient authentication scopes|API key not valid|permission/i.test(message);
  }

  function isUsageCreditError(error) {
    return error?.code === "INSUFFICIENT_CREDITS" || /积分不足|insufficient credits/i.test(String(error?.message || error || ""));
  }

  function clearStreamingSpeechSession() {
    try { streamingSpeechSession?.close(); } catch {}
    streamingSpeechSession = null;
  }

  function normalizeStreamingText(text = "") {
    return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function isRecentFinalizedDuplicate(text = "") {
    const current = normalizeStreamingText(text);
    const previous = normalizeStreamingText(lastFinalizedSourceText);
    if (!current || !previous || Date.now() - lastFinalizedAt > 12000) return false;
    return current === previous || previous.includes(current) || current.includes(previous);
  }

  function closeGoogleMode() {
    if (closed) return;
    closed = true;
    if (googleTimer) clearTimeout(googleTimer);
    if (polishTimer) clearTimeout(polishTimer);
    if (speechTimer) clearTimeout(speechTimer);
    if (finalizeTimer) clearInterval(finalizeTimer);
    googleTimer = null;
    polishTimer = null;
    speechTimer = null;
    finalizeTimer = null;
    clearStreamingSpeechSession();
    unregisterUserSocket(user, socket);
  }

  function emitGoogleDraft(sourceText = activeText(), chinese = activeDraftChinese) {
    const cleanText = String(sourceText || "").trim();
    if (!looksLikeTranscript(cleanText)) return;
    sendWs(socket, {
      type: "realtime-draft",
      session_id: sessionId,
      text: cleanText,
      english: cleanText,
      chinese: chinese || "翻译中...",
      draft: true,
      provider: "google",
      label: "live"
    });
  }

  function commonPrefixLength(left = "", right = "") {
    let index = 0;
    while (index < left.length && index < right.length && left[index] === right[index]) index += 1;
    return index;
  }

  function appendedDelta(previous = "", current = "") {
    const cleanPrevious = String(previous || "").trim();
    const cleanCurrent = String(current || "").trim();
    if (!cleanCurrent || cleanCurrent === cleanPrevious) return "";
    if (cleanPrevious && cleanCurrent.startsWith(cleanPrevious)) return cleanCurrent.slice(cleanPrevious.length).trim();
    const prefix = commonPrefixLength(cleanPrevious, cleanCurrent);
    if (prefix >= Math.min(cleanPrevious.length, cleanCurrent.length) * 0.75) return cleanCurrent.slice(prefix).trim();
    return "";
  }

  function scheduleGoogleDraftTranslation(deltaText = "") {
    const cleanDelta = String(deltaText || "").trim();
    if (!looksLikeTranscript(cleanDelta)) {
      emitGoogleDraft(activeText(), activeDraftChinese);
      return;
    }
    queuedDraftDelta = [queuedDraftDelta, cleanDelta].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    const now = Date.now();
    const policy = googleModePolicy();
    const boundaryChanged = /[.!?。！？]\s*$/.test(queuedDraftDelta);
    if (now - lastGoogleCallAt < policy.translateIntervalMs || (queuedDraftDelta.length < policy.translateDeltaChars && !boundaryChanged)) {
      emitGoogleDraft(activeText(), activeDraftChinese);
      return;
    }
    if (googleInFlight) return;
    if (googleTimer) clearTimeout(googleTimer);
    const waitMs = Math.max(0, policy.translateIntervalMs - (now - lastGoogleCallAt));
    const segmentToken = activeSegmentToken;
    googleTimer = setTimeout(() => {
      googleTimer = null;
      runGoogleDraftTranslation(queuedDraftDelta, segmentToken).catch((error) => console.warn("Google draft translation failed:", error.message || error));
    }, waitMs);
  }

  function activePcmBuffer() {
    return Buffer.concat(pcmChunks, pcmBytes);
  }

  function liteIncrementalPcmBuffer() {
    const buffer = activePcmBuffer();
    return sliceNewPcmAudio(buffer, liteSpeechCursorBytes);
  }

  function activeAudioSeconds() {
    return pcmBytes / 2 / sampleRateHertz;
  }

  function scheduleSpeechRecognition(waitMs = googleModePolicy().speechIntervalMs) {
    if (googleModePolicy().speechTransport === "streaming") return;
    if (closed || speechInFlight || speechTimer) return;
    speechTimer = setTimeout(() => {
      speechTimer = null;
      runSpeechRecognition().catch((error) => {
        console.warn("Google speech recognition failed:", error.message || error);
        sendWs(socket, { type: "realtime-status", state: "error", message: error.message || "Google Speech-to-Text failed" });
      });
    }, waitMs);
  }

  async function runSpeechRecognition() {
    if (closed || speechInFlight) return;
    const policy = googleModePolicy();
    if (policy.speechTransport === "streaming") return;
    if (activeAudioSeconds() < policy.minSpeechAudioMs / 1000) {
      scheduleSpeechRecognition(300);
      return;
    }
    const buffer = policy.speechTransport === "streaming" ? liteIncrementalPcmBuffer() : activePcmBuffer();
    const sourceBytes = policy.speechTransport === "streaming" ? pcmBytes - liteSpeechCursorBytes : pcmBytes;
    if (sourceBytes <= 0 || pcmBytes === lastSpeechSourceBytes) {
      scheduleSpeechRecognition();
      return;
    }

    speechInFlight = true;
    lastSpeechSourceBytes = pcmBytes;
    try {
      const audioSeconds = buffer.length / 2 / sampleRateHertz;
      const transcriptText = await googleSpeechRecognizePcm16({
        pcmBuffer: buffer,
        sampleRateHertz,
        languageCode: sourceLanguage,
        audioSeconds,
        provider: policy.speechProvider,
        model: policy.speechModel,
        usage: {
          ...usageContext,
          task: "google_live_speech_recognition"
        }
      });
      costStats.speechSeconds += audioSeconds;
      emitGoogleCostStats();
      if (policy.speechTransport === "streaming") liteSpeechCursorBytes = pcmBytes;
      if (!closed && looksLikeTranscript(transcriptText)) {
        if (policy.appendSpeechText) {
          activeFinalText = [activeFinalText, transcriptText].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
          activePartialText = "";
        } else {
          activePartialText = transcriptText;
        }
        lastTextAt = Date.now();
        emitGoogleDraft(activeText(), activeDraftChinese);
        scheduleGoogleDraftTranslation();
        checkSegmentFinalization();
      }
    } finally {
      speechInFlight = false;
      if (!closed) scheduleSpeechRecognition();
    }
  }

  function handleStreamingTranscript({ transcript, isFinal }) {
    if (closed || !looksLikeTranscript(transcript)) return;
    if (isRecentFinalizedDuplicate(transcript)) return;
    streamingErrorCount = 0;
    streamingReconnectAt = 0;
    lastTextAt = Date.now();
    if (isFinal) {
      const finalPiece = appendedDelta(activeFinalText, transcript) || transcript;
      activeFinalText = [activeFinalText, finalPiece].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
      activePartialText = "";
      activeLastPartialText = "";
      activeLastTranslatedPartialText = "";
      emitGoogleDraft(activeText(), activeDraftChinese);
      checkSegmentFinalization();
      return;
    } else {
      const delta = appendedDelta(activeLastPartialText, transcript);
      activePartialText = transcript;
      activeLastPartialText = transcript;
      if (delta) scheduleGoogleDraftTranslation(delta);
    }
    emitGoogleDraft(activeText(), activeDraftChinese);
    checkSegmentFinalization();
  }

  function ensureStreamingSpeechSession() {
    const policy = googleModePolicy();
    if (policy.speechTransport !== "streaming" || streamingUnavailable) return null;
    if (streamingSpeechSession?.isClosed?.()) streamingSpeechSession = null;
    if (streamingSpeechSession) return streamingSpeechSession;
    if (Date.now() < streamingReconnectAt) return null;
    try {
      streamingSpeechSession = createGoogleStreamingSpeechSession({
        sampleRateHertz,
        languageCode: sourceLanguage,
        usage: {
          ...usageContext,
          task: "google_streaming_speech_recognition"
        },
        provider: policy.speechProvider,
        model: policy.speechModel,
        onTranscript: handleStreamingTranscript,
        onError: (error) => {
          const message = error.message || String(error);
          console.warn("Google streaming speech failed:", message);
          streamingSpeechSession = null;
          if (isGoogleStreamingAuthError(error)) {
            streamingUnavailable = true;
            streamingReconnectAt = Infinity;
            sendWs(socket, {
              type: "realtime-status",
              state: "error",
              provider: "google",
              message: "Google streaming Speech-to-Text is unavailable."
            });
            return;
          }

          streamingErrorCount += 1;
          const backoffMs = Math.min(8000, 1500 * 2 ** Math.min(streamingErrorCount - 1, 3));
          streamingReconnectAt = Date.now() + backoffMs;
          if (Date.now() - streamingLastNoticeAt > 2000) {
            streamingLastNoticeAt = Date.now();
            sendWs(socket, {
              type: "realtime-status",
              state: "reconnecting",
              provider: "google",
              message: "Google streaming reconnecting..."
            });
          }
        }
      });
    } catch (error) {
      const message = error.message || String(error);
      console.warn("Google streaming speech setup failed:", message);
      streamingSpeechSession = null;
      if (isUsageCreditError(error)) {
        streamingUnavailable = true;
        streamingReconnectAt = Infinity;
        sendWs(socket, {
          type: "realtime-status",
          state: "error",
          provider: "google",
          message
        });
        sendWs(socket, { type: "error", retryable: false, message });
        return null;
      }
      throw error;
    }
    return streamingSpeechSession;
  }

  async function runGoogleDraftTranslation(sourceText, segmentToken = activeSegmentToken) {
    const cleanSource = String(sourceText || "").trim();
    if (!looksLikeTranscript(cleanSource) || closed || segmentToken !== activeSegmentToken) return;
    googleInFlight = true;
    lastGoogleCallAt = Date.now();
    queuedDraftDelta = "";
    try {
      const cacheKey = normalizeTranslationCacheKey(cleanSource);
      let translated = translationCache.get(cacheKey);
      if (!translated) {
        translated = await googleFirstPassTranslate(cleanSource, {
        sourceLanguage,
        targetLanguage,
        usage: {
          ...usageContext,
          task: "google_live_draft_translation"
        }
        });
        translationCache.set(cacheKey, translated);
        costStats.translationChars += cleanSource.length;
        emitGoogleCostStats();
      }
      if (closed || segmentToken !== activeSegmentToken) return;
      activeDraftChineseParts.push(translated);
      activeDraftChinese = activeDraftChineseParts.join("").replace(/\s+/g, " ").trim();
      activeLastTranslatedPartialText = activeLastPartialText || activeText();
      emitGoogleDraft(activeText(), activeDraftChinese);
    } catch (error) {
      console.warn("Google live draft failed:", error.message || error);
      emitGoogleDraft(activeText(), activeDraftChinese || "翻译暂不可用");
    } finally {
      googleInFlight = false;
      if (!closed && segmentToken === activeSegmentToken && queuedDraftDelta) scheduleGoogleDraftTranslation(queuedDraftDelta);
    }
  }

  function scheduleBatchPolish() {
    if (closed || polishTimer || polishBatchBuffer.length <= 0) return;
    const waitMs = polishBatchBuffer.length >= 3 ? 500 : 20000;
    polishTimer = setTimeout(() => {
      polishTimer = null;
      runBatchPolish().catch((error) => console.warn("Google batch polish failed:", error.message || error));
    }, waitMs);
  }

  async function runBatchPolish() {
    if (closed || polishBatchBuffer.length <= 0) return;
    const batch = polishBatchBuffer.splice(0, 5).filter((segment) => !polishedSegmentIds.has(segment.chunk_id));
    if (!batch.length) return;
    batch.forEach((segment) => polishedSegmentIds.add(segment.chunk_id));
    const revisions = await reviseCaptionWindow({
      segments: batch.map((segment) => ({
        chunk_id: segment.chunk_id,
        english: segment.english,
        chinese: segment.chinese
      })),
      targetChunkIds: batch.map((segment) => segment.chunk_id),
      session,
      userSettings,
      usage: {
        ...usageContext,
        task: googleModeLevel === "lite" ? "openai_lite_batch_polish_translation" : "openai_batch_polish_translation"
      }
    });
    const applied = [];
    for (const revision of revisions) {
      const chunkIds = Array.isArray(revision.chunk_ids) ? revision.chunk_ids.map(String) : [String(revision.chunk_id || "")].filter(Boolean);
      if (chunkIds.length !== 1) continue;
      const original = batch.find((segment) => segment.chunk_id === chunkIds[0]);
      if (!original) continue;
      const updated = updateCaptionPair(sessionId, original.transcript_id, {
        transcriptText: revision.english || original.english,
        translationText: revision.chinese || original.chinese
      });
      applied.push({
        chunk_ids: chunkIds,
        chunk_id: chunkIds[0],
        english: updated?.transcript?.text || revision.english || original.english,
        chinese: updated?.translation?.text || revision.chinese || original.chinese,
        provider: "polish",
        final: true
      });
    }
    if (applied.length) {
      costStats.finalCalls += 1;
      emitGoogleCostStats();
      sendWs(socket, { type: "caption-revision", session_id: sessionId, revisions: applied });
    }
    if (polishBatchBuffer.length) scheduleBatchPolish();
  }

  async function finalizeActiveSegment(reason = "manual") {
    if (finalizeInFlight) return;
    const sourceText = activeText();
    if (!looksLikeTranscript(sourceText)) return;
    if (isRecentFinalizedDuplicate(sourceText)) {
      resetActiveSegment();
      return;
    }
    finalizeInFlight = true;
    activeFinalText = sourceText;
    activePartialText = "";
    const chunkId = nextChunkId;
    nextChunkId += 1;
    const draftChinese = activeDraftChinese || "";
    lastFinalizedSourceText = sourceText;
    lastFinalizedAt = Date.now();
    if (googleModePolicy().speechTransport === "streaming") {
      clearStreamingSpeechSession();
      streamingReconnectAt = 0;
    }
    resetActiveSegment();

    const conceptIds = shouldUseAutomotiveKnowledge(session?.course) ? findConceptIdsForText(sourceText) : [];
    const transcript = insertTranscriptChunk(sessionId, sourceText, defaultSpeaker, conceptIds);
    sendWs(socket, {
      type: "transcript",
      session_id: sessionId,
      chunk_id: chunkId,
      speaker_id: transcript.speaker_id,
      speaker_label: transcript.speaker_label,
      speaker_index: transcript.speaker_index,
      text: transcript.text,
      translation: draftChinese || "翻译暂不可用",
      timestamp: transcript.created_at,
      provider: "google",
      draft: true,
      reason
    });

    const initialTranslationText = draftChinese || "翻译暂不可用";
    insertTranslationChunk(sessionId, transcript.id, initialTranslationText);
    sendWs(socket, {
      type: "translation",
      session_id: sessionId,
      chunk_id: chunkId,
      speaker_id: transcript.speaker_id,
      speaker_label: transcript.speaker_label,
      speaker_index: transcript.speaker_index,
      text: initialTranslationText,
      timestamp: new Date().toISOString(),
      provider: draftChinese ? "google" : "unavailable",
      draft: true
    });

    try {
      const finalChinese = await googleFirstPassTranslate(sourceText, {
        sourceLanguage,
        targetLanguage,
        usage: {
          ...usageContext,
          task: "google_final_confirmation_translation"
        }
      });
      costStats.translationChars += sourceText.length;
      emitGoogleCostStats();
      const stableChinese = finalChinese || draftChinese || initialTranslationText;
      const updated = updateCaptionPair(sessionId, transcript.id, {
        transcriptText: sourceText,
        translationText: stableChinese
      });
      finalizedContext.push({ english: sourceText, chinese: stableChinese, created_at: transcript.created_at });
      while (finalizedContext.length > 8) finalizedContext.shift();
      sendWs(socket, {
        type: "caption-revision",
        session_id: sessionId,
        revisions: [{
          chunk_ids: [String(chunkId)],
          chunk_id: String(chunkId),
          english: updated?.transcript?.text || sourceText,
          chinese: updated?.translation?.text || stableChinese,
          provider: "google-final",
          final: true
        }]
      });
      polishBatchBuffer.push({
        chunk_id: String(chunkId),
        transcript_id: transcript.id,
        english: updated?.transcript?.text || sourceText,
        chinese: updated?.translation?.text || stableChinese
      });
      scheduleBatchPolish();
      sendWs(socket, { type: "realtime-status", state: "complete", chunk_id: chunkId, provider: "google", second_pass: "queued-polish" });
    } catch (error) {
      console.warn("Google final confirmation failed:", error.message || error);
      const fallbackChinese = draftChinese ? `${draftChinese}（机器翻译）` : "翻译暂不可用";
      updateCaptionPair(sessionId, transcript.id, {
        transcriptText: sourceText,
        translationText: fallbackChinese
      });
      finalizedContext.push({ english: sourceText, chinese: fallbackChinese, created_at: transcript.created_at });
      while (finalizedContext.length > 8) finalizedContext.shift();
      sendWs(socket, {
        type: "caption-revision",
        session_id: sessionId,
        revisions: [{
          chunk_ids: [String(chunkId)],
          chunk_id: String(chunkId),
          english: sourceText,
          chinese: fallbackChinese,
          provider: draftChinese ? "google-fallback" : "unavailable",
          final: true
        }]
      });
    } finally {
      finalizeInFlight = false;
    }
  }

  function checkSegmentFinalization() {
    if (closed || !activeText()) return;
    const decision = shouldFinalizeGoogleSegment({
      text: activeText(),
      startedAt: activeStartedAt,
      lastTextAt,
      now: Date.now()
    });
    if (!decision.finalize) return;
    finalizeActiveSegment(decision.reason).catch((error) => {
      console.error(error);
      sendWs(socket, { type: "error", retryable: true, message: error.message || "Google mode finalization failed" });
    });
  }

  finalizeTimer = setInterval(checkSegmentFinalization, 400);
  scheduleSpeechRecognition(300);
  sendWs(socket, { type: "realtime-status", state: "listening", provider: "google" });

  socket.on("data", (chunk) => {
    const decoded = decodeFrames(Buffer.concat([rest, chunk]));
    rest = decoded.rest;

    for (const frame of decoded.frames) {
      if (frame.opcode === 0x8) {
        closeGoogleMode();
        return socket.end();
      }
      if (frame.opcode === 0x1) {
        try {
          const message = JSON.parse(frame.payload.toString("utf8"));
          if (message.type === "ping") sendWs(socket, { type: "pong", timestamp: Date.now() });
          if (message.type === "realtime-config" && ["full", "lite"].includes(message.googleModeLevel)) {
            googleModeLevel = message.googleModeLevel;
            streamingUnavailable = false;
            streamingReconnectAt = 0;
            streamingErrorCount = 0;
            clearStreamingSpeechSession();
            if (speechTimer) {
              clearTimeout(speechTimer);
              speechTimer = null;
            }
            emitGoogleCostStats();
          }
        } catch {
          sendWs(socket, { type: "error", message: "Invalid WebSocket message" });
        }
      }
      if (frame.opcode === 0x2) {
        pcmChunks.push(frame.payload);
        pcmBytes += frame.payload.length;
        if (pcm16Rms(frame.payload) > silenceRmsThreshold) lastTextAt = Date.now();
        if (googleModePolicy().speechTransport === "streaming") {
          const stream = ensureStreamingSpeechSession();
          if (stream?.write(frame.payload)) {
            costStats.speechSeconds += frame.payload.length / 2 / sampleRateHertz;
            emitGoogleCostStats();
          }
        } else {
          scheduleSpeechRecognition();
        }
      }
    }
  });

  socket.on("close", () => {
    finalizeActiveSegment("socket-close").catch(() => {});
    closeGoogleMode();
  });
  socket.on("error", closeGoogleMode);
}


const publicPaths = new Set(["/login.html", "/login.js", "/styles.css"]);
const adminOnlyPaths = new Set(["/admin.html", "/admin.js"]);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const user = getAuthenticatedUser(req);

  if (req.url.startsWith("/api/")) {
    if (!user && !["/api/login", "/api/health"].includes(url.pathname)) {
      return sendJson(res, 401, { error: "Authentication required" });
    }
    return handleApi(req, res);
  }

  if (!user && !publicPaths.has(url.pathname)) return redirect(res, "/login.html");
  if (user && url.pathname === "/login.html") return redirect(res, "/");
  if (user && user.role !== "admin" && adminOnlyPaths.has(url.pathname)) return redirect(res, "/");
  return serveStatic(req, res);
});

server.on("upgrade", handleUpgrade);

server.listen(config.port, config.host, () => {
  console.log(`AI Classroom Copilot running on http://${config.host}:${config.port}`);
  if (isDemoMode()) console.log("Demo mode: set OPENAI_API_KEY in .env to enable real AI calls.");
});

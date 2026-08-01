import { config } from "../config.js";
import { getRecentBoardSnapshots, getRecentContext, getSessionBoardSnapshots, getSessionTimeline } from "../storage/database.js";

export function getLiveContext(sessionId) {
  return getRecentContext(sessionId, config.contextWindowMinutes);
}

export function getFullLessonContext(sessionId) {
  return getSessionTimeline(sessionId);
}

export function getLiveBoardContext(sessionId) {
  return getRecentBoardSnapshots(sessionId, 5);
}

export function getFullBoardContext(sessionId) {
  return getSessionBoardSnapshots(sessionId);
}

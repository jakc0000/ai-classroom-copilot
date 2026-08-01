function initialCaptureMode() {
  const saved = localStorage.getItem("audioMode");
  if (["chunk", "realtime", "google"].includes(saved)) return saved;
  return localStorage.getItem("realtimeMode") === "1" ? "realtime" : "chunk";
}

function initialGoogleModeLevel() {
  const saved = localStorage.getItem("googleModeLevel");
  return saved === "lite" ? "lite" : "full";
}

const state = {
  session: null,
  socket: null,
  captureMode: initialCaptureMode(),
  googleModeLevel: initialGoogleModeLevel(),
  realtimeDraftTranslation: localStorage.getItem("realtimeDraftTranslation") !== "0",
  realtimeSocket: null,
  realtimeAudioContext: null,
  realtimeSource: null,
  realtimeProcessor: null,
  realtimeGain: null,
  realtimeCommitTimer: null,
  realtimeFallbackInProgress: false,
  realtimeDraftCaption: null,
  audioMode: null,
  mediaRecorder: null,
  mediaStream: null,
  segmentTimer: null,
  segmentChunks: [],
  segmentStopPromise: null,
  segmentCheckTimer: null,
  segmentStartedAt: 0,
  silenceStartedAt: 0,
  audioContext: null,
  segmentMs: 3500,
  minSegmentMs: 1500,
  sentenceSensitivityValue: Math.min(1000, Math.max(100, Number(localStorage.getItem("sentenceSensitivityValue") || localStorage.getItem("speechSpeedValue") || 400))),
  pauseSegmentMs: 700,
  maxSegmentMs: 8000,
  audioAnalyser: null,
  audioAnalyserSource: null,
  audioAnalyserData: null,
  pendingCaption: null,
  micOn: false,
  socketReady: false,
  reconnectAttempts: 0,
  reconnectTimer: null,
  heartbeatTimer: null,
  audioStatusKey: "audioIdle",
  audioStatusValues: {},
  summaries: [],
  currentUser: null,
  lang: localStorage.getItem("uiLang") || "zh",
  statusText: "Not started"
};

const els = {
  status: document.querySelector("#status"),
  languageToggle: document.querySelector("#languageToggle"),
  logoutBtn: document.querySelector("#logoutBtn"),
  userPill: document.querySelector("#userPill"),
  currentUserName: document.querySelector("#currentUserName"),
  currentCredits: document.querySelector("#currentCredits"),
  adminOnly: document.querySelectorAll(".admin-only"),
  courseInput: document.querySelector("#courseInput"),
  sourceLanguageInput: document.querySelector("#sourceLanguageInput"),
  targetLanguageInput: document.querySelector("#targetLanguageInput"),
  titleInput: document.querySelector("#titleInput"),
  startLessonBtn: document.querySelector("#startLessonBtn"),
  micBtn: document.querySelector("#micBtn"),
  endLessonBtn: document.querySelector("#endLessonBtn"),
  audioModeInput: document.querySelector("#audioModeInput"),
  draftTranslationInput: document.querySelector("#draftTranslationInput"),
  draftTranslationToggle: document.querySelector(".draft-translation-toggle"),
  sliceControl: document.querySelector(".slice-control"),
  googleModeNote: document.querySelector(".google-mode-note"),
  googleModeLevelInput: document.querySelector("#googleModeLevelInput"),
  googleLevelToggle: document.querySelector(".google-level-toggle"),
  googleCostNote: document.querySelector("#googleCostNote"),
  audioHealth: document.querySelector("#audioHealth"),
  captionList: document.querySelector("#captionList"),
  sessionLabel: document.querySelector("#sessionLabel"),
  chatList: document.querySelector("#chatList"),
  chatForm: document.querySelector("#chatForm"),
  questionInput: document.querySelector("#questionInput"),
  sendBtn: document.querySelector("#sendBtn"),
  imageInput: document.querySelector("#imageInput"),
  uploadModeSelect: document.querySelector("#uploadModeSelect"),
  summaryBtn: document.querySelector("#summaryBtn"),
  summaryOutput: document.querySelector("#summaryOutput"),
  summaryHistory: document.querySelector("#summaryHistory"),
  slicePauseInput: document.querySelector("#slicePauseInput"),
  explanationStyleInput: document.querySelector("#explanationStyleInput"),
  paceInput: document.querySelector("#paceInput"),
  confidenceInput: document.querySelector("#confidenceInput"),
  learningGoalInput: document.querySelector("#learningGoalInput"),
  saveTutorSettingsBtn: document.querySelector("#saveTutorSettingsBtn"),
  tutorSettingsStatus: document.querySelector("#tutorSettingsStatus")
};

const translations = {
  en: {
    appTitle: "AI Classroom Copilot",
    appSubtitle: "Live classroom translation and study assistant",
    tabClassroom: "Classroom",
    tabTokenUsage: "Points Usage",
    tabLibraries: "Libraries",
    tabAdmin: "Admin",
    courseLabel: "Course",
    courseFree: "Free",
    courseAutomotiveEv: "Automotive EV",
    lessonTitleLabel: "Lesson title",
    sourceLanguageLabel: "From",
    targetLanguageLabel: "To",
    langEnglish: "English",
    langChinese: "Chinese",
    langSpanish: "Spanish",
    langJapanese: "Japanese",
    langKorean: "Korean",
    langFrench: "French",
    langGerman: "German",
    startLesson: "Start Lesson",
    startMic: "Start Mic",
    stopMic: "Stop Mic",
    endLesson: "End Lesson",
    audioModeLabel: "Mode",
    audioModeChunk: "Chunk",
    audioModeRealtime: "Realtime",
    audioModeGoogle: "Google",
    audioModeHint: "Choose the classroom audio/translation mode.",
    googleModeNote: "Google Speech + Google Translate live draft + OpenAI final",
    googleLevelLite: "Lite / Economy",
    googleLevelFull: "Full / Quality",
    googleCostWaiting: "Waiting for Google cost data",
    realtimeModeLabel: "Realtime Beta",
    realtimeModeHint: "Experimental transcript-first mode. Normal chunk mode is still faster for translation.",
    draftTranslationLabel: "Draft Chinese",
    draftTranslationHint: "Show temporary Chinese drafts during Realtime.",
    liveCaptions: "Live Captions",
    emptyCaptions: "Start a lesson, then start the microphone.",
    aiChat: "Tutor / Learner Soul",
    tutorSettings: "Settings",
    explanationStyle: "Style",
    learningPace: "Pace",
    confidenceLevel: "Confidence",
    learningGoal: "Goal",
    styleConcise: "Concise",
    styleDetailed: "Detailed",
    styleAnalogy: "Analogy",
    paceSlow: "Slow",
    paceNormal: "Normal",
    paceFast: "Fast",
    confidenceLow: "Low",
    confidenceMedium: "Medium",
    confidenceHigh: "High",
    goalLecture: "Follow class",
    goalExam: "Exam review",
    goalDiagnosis: "Repair diagnosis",
    goalTesla: "Tesla START",
    saveTutorSettings: "Save",
    settingsSaved: "Saved",
    explain: "Explain",
    explaining: "Explaining...",
    questionPlaceholder: "Ask about this lesson...",
    send: "Send",
    screenshotOcr: "Upload image",
    uploadMethod: "Upload method",
    localUpload: "Local upload",
    sentenceSensitivityLabel: "Sentence sensitivity",
    sentenceSensitivityStable: "Stable",
    sentenceSensitivityResponsive: "Responsive",
    sentenceSensitivityHint: "More responsive shows captions faster; more stable keeps sentences fuller.",
    uploadingImage: "Analyzing board image...",
    uploadComplete: "Board image analyzed and added to lesson context.",
    generateSummary: "Summary",
    lessonSummary: "Lesson Summary",
    noSummary: "No summary yet.",
    summaryHistory: "Summary History",
    noSummaryHistory: "No summaries yet.",
    generatingSummary: "Generating summary...",
    teacher: "Teacher",
    chinese: "Chinese",
    translating: "Translating...",
    languageToggle: "中文",
    logout: "Logout",
    currentUser: "User",
    credits: "Credits",
    audioIdle: "Audio idle",
    audioConnecting: "Connecting audio...",
    audioReady: "Audio ready",
    audioListening: "Listening and streaming",
    audioProcessing: "Processing speech...",
    audioQueued: "Audio queue: {count}",
    audioBehind: "Audio is behind; skipped an older chunk.",
    audioRecovered: "Audio caught up",
    audioReconnecting: "Reconnecting audio...",
    audioStopped: "Audio stopped",
    audioDropped: "Network busy; skipped one audio chunk.",
    realtimeConnecting: "Realtime connecting...",
    realtimeListening: "Realtime listening",
    realtimeFallback: "Realtime failed; using normal mode.",
    realtimeClosed: "Realtime closed",
    googleModePending: "Google mode is not available.",
    sessionReplaced: "Signed in elsewhere. Microphone stopped.",
    uploadReserved: "Upload endpoint reserved for OCR and course-file indexing in phase 2."
  },
  zh: {
    appTitle: "AI 课堂助手",
    appSubtitle: "课堂实时翻译与学习辅助",
    tabClassroom: "课堂",
    tabTokenUsage: "积分用量",
    tabLibraries: "资料库",
    tabAdmin: "管理员",
    courseLabel: "课程",
    courseFree: "自由",
    courseAutomotiveEv: "Automotive EV",
    lessonTitleLabel: "课堂标题",
    sourceLanguageLabel: "源语言",
    targetLanguageLabel: "目标语言",
    langEnglish: "英语",
    langChinese: "中文",
    langSpanish: "西班牙语",
    langJapanese: "日语",
    langKorean: "韩语",
    langFrench: "法语",
    langGerman: "德语",
    startLesson: "开始课堂",
    startMic: "开启麦克风",
    stopMic: "停止麦克风",
    endLesson: "结束课堂",
    audioModeLabel: "模式",
    audioModeChunk: "普通切片",
    audioModeRealtime: "Realtime",
    audioModeGoogle: "谷歌模式",
    audioModeHint: "选择当前课堂音频/翻译模式。",
    googleModeNote: "Google 语音识别 + Google 实时草稿翻译 + OpenAI 最终修正",
    googleLevelLite: "Lite / 省钱",
    googleLevelFull: "Full / 质量",
    googleCostWaiting: "等待 Google 成本数据",
    realtimeModeLabel: "实时转写 Beta",
    realtimeModeHint: "实验转写优先模式；翻译速度仍以普通切片模式更稳。",
    draftTranslationLabel: "Draft 中文翻译",
    draftTranslationHint: "开启后，Realtime 会先显示临时中文草稿。",
    liveCaptions: "实时字幕",
    emptyCaptions: "先开始课堂，然后开启麦克风。",
    aiChat: "AI 解释 / Learner Soul",
    tutorSettings: "设置",
    explanationStyle: "解释风格",
    learningPace: "速度",
    confidenceLevel: "信心",
    learningGoal: "目标",
    styleConcise: "简洁",
    styleDetailed: "详细",
    styleAnalogy: "类比",
    paceSlow: "慢",
    paceNormal: "正常",
    paceFast: "快",
    confidenceLow: "低",
    confidenceMedium: "中",
    confidenceHigh: "高",
    goalLecture: "课堂跟听",
    goalExam: "考试复习",
    goalDiagnosis: "维修诊断",
    goalTesla: "Tesla START",
    saveTutorSettings: "保存",
    settingsSaved: "已保存",
    explain: "解释",
    explaining: "解释中...",
    questionPlaceholder: "问一个关于这节课的问题...",
    send: "发送",
    screenshotOcr: "上传图片",
    uploadMethod: "上传方式",
    localUpload: "本地上传",
    sentenceSensitivityLabel: "断句灵敏度",
    sentenceSensitivityStable: "稳定",
    sentenceSensitivityResponsive: "灵敏",
    sentenceSensitivityHint: "越灵敏字幕更快，越稳定句子更完整。",
    uploadingImage: "正在分析黑板图片...",
    uploadComplete: "黑板图片已分析，并加入本节课上下文。",
    generateSummary: "总结",
    lessonSummary: "课堂总结",
    noSummary: "还没有总结。",
    summaryHistory: "总结历史",
    noSummaryHistory: "还没有总结。",
    generatingSummary: "正在生成总结...",
    teacher: "老师",
    chinese: "中文",
    translating: "翻译中...",
    languageToggle: "English",
    logout: "退出登录",
    currentUser: "用户",
    credits: "积分",
    audioIdle: "音频空闲",
    audioConnecting: "正在连接音频...",
    audioReady: "音频已就绪",
    audioListening: "正在听课并上传音频",
    audioProcessing: "正在处理语音...",
    audioQueued: "音频队列：{count}",
    audioBehind: "音频处理落后，已跳过较旧片段。",
    audioRecovered: "音频已追上",
    audioReconnecting: "正在重连音频...",
    audioStopped: "音频已停止",
    audioDropped: "网络繁忙，已跳过一个音频片段。",
    realtimeConnecting: "正在连接实时转写...",
    realtimeListening: "实时转写中",
    realtimeFallback: "实时转写失败，已使用普通模式。",
    realtimeClosed: "实时转写已关闭",
    googleModePending: "谷歌模式暂不可用。",
    sessionReplaced: "账号已在别处登录，麦克风已关闭。",
    uploadReserved: "上传功能预留给第二阶段的 OCR 和课程资料索引。"
  }
};

const statusTranslations = {
  zh: {
    "Not started": "未开始",
    "Session ready": "课堂已就绪",
    "Demo mode ready": "演示模式已就绪",
    "AI ready": "AI 已就绪",
    "Audio error": "音频错误",
    "Audio socket closed": "音频连接已关闭",
    "Listening": "正在听课",
    "Mic stopped": "麦克风已停止",
    "Generating summary": "正在生成总结",
    "Lesson ended": "课堂已结束",
    "Start failed": "启动失败",
    "Mic failed": "麦克风启动失败"
  }
};

function t(key) {
  return translations[state.lang]?.[key] || translations.en[key] || key;
}

function translateStatus(text) {
  return state.lang === "zh" ? statusTranslations.zh[text] || text : text;
}

function setStatus(text) {
  state.statusText = text;
  els.status.textContent = translateStatus(text);
}

function formatText(template, values = {}) {
  return template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? "");
}

function setAudioHealth(key, values = {}) {
  state.audioStatusKey = key;
  state.audioStatusValues = values;
  if (els.audioHealth) els.audioHealth.textContent = formatText(t(key), values);
}

function clampSentenceSensitivity(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 400;
  return Math.min(1000, Math.max(100, Math.round(numeric / 50) * 50));
}

function updateSentenceSensitivityControl() {
  state.sentenceSensitivityValue = clampSentenceSensitivity(state.sentenceSensitivityValue);
  state.pauseSegmentMs = 1100 - state.sentenceSensitivityValue;
  if (els.slicePauseInput) els.slicePauseInput.value = String(state.sentenceSensitivityValue);
}

function sendRealtimeConfig() {
  if (state.realtimeSocket?.readyState !== WebSocket.OPEN) return;
  state.realtimeSocket.send(JSON.stringify({
    type: "realtime-config",
    draftTranslation: state.realtimeDraftTranslation,
    googleModeLevel: state.googleModeLevel
  }));
}

function updateModeSpecificControls() {
  if (els.audioModeInput) els.audioModeInput.value = state.captureMode;
  if (els.draftTranslationInput) els.draftTranslationInput.checked = state.realtimeDraftTranslation;
  if (els.sliceControl) els.sliceControl.hidden = state.captureMode !== "chunk";
  if (els.draftTranslationToggle) els.draftTranslationToggle.hidden = state.captureMode !== "realtime";
  if (els.googleModeNote) els.googleModeNote.hidden = state.captureMode !== "google";
  if (els.googleLevelToggle) els.googleLevelToggle.hidden = state.captureMode !== "google";
  if (els.googleCostNote) els.googleCostNote.hidden = state.captureMode !== "google";
  if (els.googleModeLevelInput) els.googleModeLevelInput.value = state.googleModeLevel === "lite" ? "0" : "1";
}

function renderGoogleCostStats(message = {}) {
  if (!els.googleCostNote) return;
  const level = message.mode_level === "lite" ? "Lite" : "Full";
  const speechMinutes = Number(message.speech_minutes || 0).toFixed(2);
  const chars = Number(message.translation_chars || 0).toLocaleString();
  const finalCalls = Number(message.final_calls || 0).toLocaleString();
  const hourly = Number(message.estimated_cost_hour || 0).toFixed(2);
  els.googleCostNote.textContent = state.lang === "zh"
    ? `${level}：语音 ${speechMinutes} 分钟 · 翻译 ${chars} 字符 · 最终修正 ${finalCalls} 次 · 估算 $${hourly}/小时`
    : `${level}: speech ${speechMinutes} min · translation ${chars} chars · final ${finalCalls} calls · est. $${hourly}/hr`;
}

function renderAdminTabs() {
  const isAdmin = state.currentUser?.role === "admin";
  els.adminOnly?.forEach((node) => {
    node.hidden = !isAdmin;
  });
}

function setAutomotiveCourseAvailable(available) {
  if (!els.courseInput) return;
  const option = els.courseInput.querySelector('option[value="automotive_ev"]');
  if (!option) return;
  option.hidden = !available;
  option.disabled = !available;
  if (!available && els.courseInput.value === "automotive_ev") {
    els.courseInput.value = "free";
    saveCourseSetting();
  }
}

async function loadCourseAccess() {
  try {
    const body = await api("/api/knowledge/status");
    const modes = body.automotive?.course_modes || [];
    const automotiveMode = modes.find((mode) => mode.id === "automotive_ev");
    setAutomotiveCourseAvailable(Boolean(automotiveMode?.available));
  } catch {
    setAutomotiveCourseAvailable(false);
  }
}

function applyLanguage() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  });
  els.languageToggle.textContent = t("languageToggle");
  els.micBtn.textContent = state.micOn ? t("stopMic") : t("startMic");
  setStatus(state.statusText);
  setAudioHealth(state.audioStatusKey, state.audioStatusValues);
  updateSentenceSensitivityControl();
  updateModeSpecificControls();
  renderAdminTabs();
}

function setLessonEnabled(enabled) {
  els.micBtn.disabled = !enabled;
  els.endLessonBtn.disabled = !enabled;
  els.questionInput.disabled = !enabled;
  els.sendBtn.disabled = !enabled;
  els.summaryBtn.disabled = !enabled;
  els.imageInput.disabled = !enabled;
  if (els.uploadModeSelect) els.uploadModeSelect.disabled = !enabled;
}

async function loadCurrentUser() {
  if (!els.userPill || !els.currentUserName) return;
  try {
    const body = await api("/api/me");
    const user = body.user || {};
    state.currentUser = user;
    els.currentUserName.textContent = user.username || "";
    if (els.currentCredits) els.currentCredits.textContent = Number(user.credits || 0).toLocaleString();
    renderAdminTabs();
    loadCourseAccess();
    els.userPill.hidden = !els.currentUserName.textContent;
  } catch {
    state.currentUser = null;
    renderAdminTabs();
    setAutomotiveCourseAvailable(false);
    els.userPill.hidden = true;
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed");
  return body;
}

function findCaptionItem(chunkId) {
  return Array.from(els.captionList.querySelectorAll(".caption-item")).find((item) => item.dataset.chunkId === String(chunkId));
}

function visibleCaptionItems() {
  return Array.from(els.captionList.querySelectorAll(".caption-item"))
    .filter((item) => !item.hidden && item.dataset.captionStatus !== "merged");
}

function updateCaptionSizeRoles() {
  if (!els.captionList) return;
  const items = visibleCaptionItems();
  els.captionList.classList.toggle("empty", items.length === 0);
  items.forEach((item, index) => {
    const distanceFromLatest = items.length - 1 - index;
    const role = distanceFromLatest === 0 ? "current" : distanceFromLatest === 1 ? "previous" : "history";
    item.dataset.captionRole = role;
  });
}

function addCaptionShell(message, options = {}) {
  els.captionList.classList.remove("empty");
  if (els.captionList.textContent.includes("Start a lesson") || els.captionList.textContent.includes("先开始课堂")) {
    els.captionList.textContent = "";
  }

  const speakerIndex = Number(message.speaker_index || 1);
  const item = document.createElement("article");
  item.className = "caption-item speaker-" + (((speakerIndex - 1) % 6) + 1);
  item.dataset.chunkId = message.chunk_id || "";
  const timestamp = message.timestamp || message.created_at || new Date().toISOString();
  const ageMs = Date.now() - new Date(timestamp).getTime();
  item.dataset.captionStatus = options.final || ageMs >= 20000 ? "final" : "draft";
  if (item.dataset.captionStatus !== "final") {
    item.finalizeTimer = setTimeout(() => {
      item.dataset.captionStatus = "final";
    }, Math.max(0, 20000 - ageMs));
  }
  const time = new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  item.innerHTML = [
    '<div class="caption-meta">',
    '<span class="speaker-dot" aria-hidden="true"></span>',
    '<time></time>',
    '<span class="revision-badge" hidden>Revised</span>',
    '</div>',
    '<div class="teacher"></div>',
    '<div class="chinese"></div>'
  ].join("");
  item.querySelector("time").textContent = time;
  item.querySelector(".teacher").textContent = message.text;
  item.querySelector(".chinese").textContent = message.translation || t("translating");
  els.captionList.appendChild(item);
  els.captionList.scrollTop = els.captionList.scrollHeight;
  updateCaptionSizeRoles();
  if (!options.final) state.pendingCaption = item;
  return item;
}

function fillTranslation(text, chunkId = null) {
  const target = chunkId ? findCaptionItem(chunkId) : (state.pendingCaption || els.captionList.lastElementChild);
  if (!target) return;
  target.querySelector(".chinese").textContent = text;
  target.dataset.captionStatus = "draft";
  els.captionList.scrollTop = els.captionList.scrollHeight;
  updateCaptionSizeRoles();
  if (!chunkId || state.pendingCaption === target) state.pendingCaption = null;
}

function clearRealtimeDraftCaption() {
  if (!state.realtimeDraftCaption) return;
  clearTimeout(state.realtimeDraftCaption.finalizeTimer);
  state.realtimeDraftCaption.remove();
  state.realtimeDraftCaption = null;
  updateCaptionSizeRoles();
}

function updateRealtimeDraftCaption({ english = "", chinese = "" } = {}) {
  const cleanEnglish = String(english || "").trim();
  const cleanChinese = String(chinese || "").trim();
  if (!cleanEnglish && !cleanChinese) return;

  if (!state.realtimeDraftCaption || !state.realtimeDraftCaption.isConnected) {
    state.realtimeDraftCaption = addCaptionShell({
      chunk_id: "realtime-draft",
      speaker_index: 1,
      text: cleanEnglish,
      translation: cleanChinese || t("translating"),
      timestamp: new Date().toISOString()
    }, { final: true });
    state.realtimeDraftCaption.classList.add("realtime-draft");
    state.realtimeDraftCaption.dataset.captionStatus = "draft";
    const badge = state.realtimeDraftCaption.querySelector(".revision-badge");
    if (badge) {
      badge.textContent = "Live";
      badge.hidden = false;
    }
  } else {
    setCaptionText(
      state.realtimeDraftCaption,
      cleanEnglish || state.realtimeDraftCaption.querySelector(".teacher")?.textContent || "",
      cleanChinese || state.realtimeDraftCaption.querySelector(".chinese")?.textContent || t("translating"),
      false
    );
  }

  els.captionList.scrollTop = els.captionList.scrollHeight;
  updateCaptionSizeRoles();
}


function showRevisionBadge(card) {
  const badge = card.querySelector(".revision-badge");
  if (!badge) return;
  badge.hidden = false;
  clearTimeout(card.revisionBadgeTimer);
  card.revisionBadgeTimer = setTimeout(() => {
    badge.hidden = true;
  }, 1000);
}

function tokenizeCaption(text) {
  const source = String(text || "");
  if (!source.trim()) return [];
  if (/\s/.test(source)) return source.match(/\s+|[^\s]+/g) || [];
  return Array.from(source);
}

function renderInlineRevision(element, oldText, newText, animate) {
  if (!element || !newText) return;
  if (!animate || oldText === newText) {
    element.textContent = newText;
    return;
  }

  const oldTokens = tokenizeCaption(oldText);
  const newTokens = tokenizeCaption(newText);
  let prefix = 0;
  while (prefix < oldTokens.length && prefix < newTokens.length && oldTokens[prefix] === newTokens[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix + prefix < oldTokens.length &&
    suffix + prefix < newTokens.length &&
    oldTokens[oldTokens.length - 1 - suffix] === newTokens[newTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const changed = newTokens.slice(prefix, newTokens.length - suffix).join("");
  if (!changed.trim()) {
    element.textContent = newText;
    return;
  }

  element.textContent = "";
  element.append(document.createTextNode(newTokens.slice(0, prefix).join("")));
  const insert = document.createElement("span");
  insert.className = "caption-diff-insert";
  insert.textContent = changed;
  element.append(insert);
  element.append(document.createTextNode(newTokens.slice(newTokens.length - suffix).join("")));
}

function setCaptionText(card, english, chinese, animate = false) {
  const teacher = card.querySelector(".teacher");
  const chineseEl = card.querySelector(".chinese");
  if (teacher && english) renderInlineRevision(teacher, teacher.textContent, english, animate);
  if (chineseEl && chinese) renderInlineRevision(chineseEl, chineseEl.textContent, chinese, animate);
}

function replaceCaptionText(card, english, chinese, options = {}) {
  if (card.dataset.captionStatus === "final" && !options.allowFinalReplace) return;
  const shouldAnimate = card.dataset.captionStatus === "draft" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  clearTimeout(card.revisionUpdatedTimer);

  card.classList.remove("updated");
  setCaptionText(card, english, chinese, shouldAnimate);
  card.classList.add("updated");
  card.dataset.captionStatus = options.final ? "final" : "revised";
  showRevisionBadge(card);
  updateCaptionSizeRoles();
  card.revisionUpdatedTimer = setTimeout(() => card.classList.remove("updated"), 900);
}

function hideMergedCaption(card, targetChunkId) {
  if (!card) return;
  clearTimeout(card.finalizeTimer);
  clearTimeout(card.revisionBadgeTimer);
  clearTimeout(card.revisionUpdatedTimer);
  card.dataset.captionStatus = "merged";
  card.dataset.mergedInto = String(targetChunkId || "");
  card.hidden = true;
  if (state.pendingCaption === card) state.pendingCaption = null;
  updateCaptionSizeRoles();
}

function applyCaptionRevision(revisions = []) {
  for (const revision of revisions) {
    const chunkIds = Array.isArray(revision.chunk_ids) ? revision.chunk_ids : [revision.chunk_id];
    const target = findCaptionItem(chunkIds[0]);
    if (!target) continue;
    replaceCaptionText(target, revision.english, revision.chinese, {
      allowFinalReplace: revision.provider === "polish",
      final: Boolean(revision.final)
    });
    if (chunkIds.length > 1) {
      chunkIds.slice(1).forEach((chunkId) => hideMergedCaption(findCaptionItem(chunkId), chunkIds[0]));
    }
  }
}

function addChat(role, text) {
  const item = document.createElement("div");
  item.className = `message ${role}`;
  item.textContent = text;
  els.chatList.appendChild(item);
  els.chatList.scrollTop = els.chatList.scrollHeight;
}

function summaryTitle(summary, index) {
  return summary.title || (state.lang === "zh" ? `总结 ${index + 1}` : `Summary ${index + 1}`);
}

function selectSummary(summaryId) {
  const summary = state.summaries.find((item) => item.id === summaryId) || state.summaries[state.summaries.length - 1];
  if (!summary) {
    els.summaryOutput.textContent = t("noSummary");
    return;
  }
  els.summaryOutput.textContent = summary.content || "";
  els.summaryHistory?.querySelectorAll(".summary-history-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.summaryId === summary.id);
  });
}

function renderSummaryHistory(summaries = [], selectedId = null) {
  state.summaries = summaries;
  if (!els.summaryHistory) return;
  els.summaryHistory.innerHTML = "";
  els.summaryHistory.classList.toggle("empty", !summaries.length);
  if (!summaries.length) {
    els.summaryHistory.textContent = t("noSummaryHistory");
    els.summaryOutput.textContent = t("noSummary");
    return;
  }

  summaries.forEach((summary, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "summary-history-item";
    button.dataset.summaryId = summary.id;
    const time = summary.created_at ? new Date(summary.created_at).toLocaleTimeString() : "";
    button.innerHTML = `
      <span>${summaryTitle(summary, index)}</span>
      <small>${time}</small>
    `;
    button.addEventListener("click", () => selectSummary(summary.id));
    els.summaryHistory.appendChild(button);
  });

  selectSummary(selectedId || summaries[summaries.length - 1]?.id);
}

function websocketUrl(sessionId) {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws/session/${sessionId}/audio`;
}

function realtimeWebsocketUrl(sessionId) {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const endpoint = state.captureMode === "google" ? "google-audio" : "realtime-audio";
  return `${protocol}//${window.location.host}/ws/session/${sessionId}/${endpoint}`;
}

function clearHeartbeat() {
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = null;
}

function startHeartbeat() {
  clearHeartbeat();
  state.heartbeatTimer = setInterval(() => {
    if (state.socket?.readyState === WebSocket.OPEN) {
      state.socket.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
    }
  }, 25000);
}

function handleSessionReplaced() {
  state.reconnectAttempts = 3;
  state.session = null;
  localStorage.removeItem("currentSessionId");
  setLessonEnabled(false);
  clearHeartbeat();
  setAudioHealth("audioStopped");
  setStatus(t("sessionReplaced"));
  stopCurrentMic({ updateStatus: false })
    .catch(() => {})
    .finally(() => {
      try { state.socket?.close(); } catch {}
      window.location.href = "/login.html?reason=session-replaced";
    });
}

function scheduleReconnect() {
  if (!state.session || state.session.status !== "active" || state.reconnectTimer) return;
  if (state.reconnectAttempts >= 3) {
    setStatus("Audio socket closed");
    setAudioHealth("audioStopped");
    return;
  }

  state.reconnectAttempts += 1;
  setAudioHealth("audioReconnecting");
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectSocket().catch(() => scheduleReconnect());
  }, 1000 * state.reconnectAttempts);
}

function connectSocket() {
  if (state.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
  if (state.socket && state.socket.readyState === WebSocket.CONNECTING) {
    return new Promise((resolve, reject) => {
      state.socket.addEventListener("open", () => resolve(), { once: true });
      state.socket.addEventListener("error", () => reject(new Error("Audio socket failed")), { once: true });
    });
  }

  setAudioHealth("audioConnecting");
  state.socketReady = false;
  state.socket = new WebSocket(websocketUrl(state.session.id));
  state.socket.binaryType = "arraybuffer";

  return new Promise((resolve, reject) => {
    const openTimeout = setTimeout(() => reject(new Error("Audio socket timed out")), 8000);

    state.socket.addEventListener("open", () => {
      clearTimeout(openTimeout);
      state.socketReady = true;
      state.reconnectAttempts = 0;
      setStatus("Session ready");
      setAudioHealth("audioReady");
      startHeartbeat();
      resolve();
    }, { once: true });

    state.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "ready") setStatus(message.demoMode ? "Demo mode ready" : "AI ready");
      if (message.type === "session-replaced") {
        handleSessionReplaced();
        return;
      }
      if (message.type === "transcript") addCaptionShell(message);
      if (message.type === "translation") fillTranslation(message.text, message.chunk_id);
      if (message.type === "caption-revision") applyCaptionRevision(message.revisions || []);
      if (message.type === "audio-status") {
        if (message.state === "processing") setAudioHealth("audioProcessing");
        if (message.state === "queued" || message.state === "received") setAudioHealth("audioQueued", { count: message.queued || 0 });
        if (message.state === "dropped") setAudioHealth("audioBehind");
        if (message.state === "idle" || message.state === "complete" || message.state === "empty") {
          setAudioHealth(state.micOn ? "audioListening" : "audioRecovered");
        }
      }
      if (message.type === "error") {
        setStatus("Audio error");
        setAudioHealth("audioStopped");
        console.warn("Audio processing error:", message.message);
      }
    });

    state.socket.addEventListener("close", () => {
      clearTimeout(openTimeout);
      clearHeartbeat();
      state.socketReady = false;
      if (state.session?.status === "active") {
        setStatus("Audio socket closed");
        scheduleReconnect();
      }
    });

    state.socket.addEventListener("error", () => {
      clearTimeout(openTimeout);
      state.socketReady = false;
      reject(new Error("Audio socket failed"));
    }, { once: true });
  });
}


function renderTimeline(timeline = []) {
  els.captionList.textContent = "";
  els.captionList.classList.toggle("empty", !timeline.length);
  if (!timeline.length) {
    const empty = document.createElement("span");
    empty.dataset.i18n = "emptyCaptions";
    empty.textContent = t("emptyCaptions");
    els.captionList.appendChild(empty);
    return;
  }

  for (const row of timeline) {
    addCaptionShell({
      chunk_id: row.id,
      speaker_index: row.speaker_index || 1,
      text: row.transcript || row.text || "",
      translation: row.translation || "",
      timestamp: row.created_at
    }, { final: true });
  }
  state.pendingCaption = null;
}

async function restoreCurrentSession() {
  const sessionId = localStorage.getItem("currentSessionId");
  if (!sessionId) return;
  try {
    const body = await api("/api/sessions/" + encodeURIComponent(sessionId));
    if (!body.session || body.session.status !== "active") {
      localStorage.removeItem("currentSessionId");
      return;
    }
    state.session = body.session;
    state.summaries = body.summaries || [];
    const automotiveOption = els.courseInput.querySelector('option[value="automotive_ev"]');
    els.courseInput.value = state.session.course === "Free" || automotiveOption?.disabled ? "free" : "automotive_ev";
    els.titleInput.value = state.session.title || state.session.lesson_title || "Live Lesson";
    els.sessionLabel.textContent = state.session.id.slice(0, 8);
    renderTimeline(body.timeline || []);
    renderSummaryHistory(state.summaries);
    setLessonEnabled(true);
    els.startLessonBtn.disabled = false;
    setStatus("Session restored");
    setAudioHealth("audioStopped");
    await connectSocket();
  } catch (error) {
    console.warn("Unable to restore session:", error);
    localStorage.removeItem("currentSessionId");
  }
}

async function startLesson() {
  const body = await api("/api/sessions", {
    method: "POST",
    body: JSON.stringify({
      course: els.courseInput.value || "free",
      title: els.titleInput.value.trim() || "Live Lesson"
    })
  });

  state.session = body.session;
  state.summaries = [];
  saveCourseSetting();
  saveLanguageDirectionSetting();
  localStorage.setItem("currentSessionId", state.session.id);
  els.sessionLabel.textContent = state.session.id.slice(0, 8);
  renderSummaryHistory([]);
  setLessonEnabled(true);
  await connectSocket();
}



async function getAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!state.audioContext) state.audioContext = new AudioContextClass();
  if (state.audioContext.state === "suspended") await state.audioContext.resume();
  return state.audioContext;
}

async function setupLiveAudioAnalyser(stream) {
  try {
    const audioContext = await getAudioContext();
    if (!audioContext) return;
    if (state.audioAnalyserSource) state.audioAnalyserSource.disconnect();
    state.audioAnalyser = audioContext.createAnalyser();
    state.audioAnalyser.fftSize = 1024;
    state.audioAnalyserData = new Uint8Array(state.audioAnalyser.fftSize);
    state.audioAnalyserSource = audioContext.createMediaStreamSource(stream);
    state.audioAnalyserSource.connect(state.audioAnalyser);
  } catch (error) {
    console.warn("Unable to set up live audio analyser:", error);
  }
}

function liveAudioLevel() {
  if (!state.audioAnalyser || !state.audioAnalyserData) return null;
  state.audioAnalyser.getByteTimeDomainData(state.audioAnalyserData);
  let sumSquares = 0;
  let peak = 0;
  for (const value of state.audioAnalyserData) {
    const normalized = (value - 128) / 128;
    const abs = Math.abs(normalized);
    sumSquares += normalized * normalized;
    if (abs > peak) peak = abs;
  }
  return {
    rms: Math.sqrt(sumSquares / Math.max(1, state.audioAnalyserData.length)),
    peak
  };
}

function isLivePause(level) {
  if (!level) return false;
  return level.rms < 0.008 && level.peak < 0.04;
}

async function measureAudioLevel(arrayBuffer) {
  try {
    const audioContext = await getAudioContext();
    if (!audioContext) return null;
    const decoded = await audioContext.decodeAudioData(arrayBuffer.slice(0));
    const samples = decoded.getChannelData(0);
    const step = Math.max(1, Math.floor(samples.length / 16000));
    let sumSquares = 0;
    let peak = 0;
    let count = 0;

    for (let index = 0; index < samples.length; index += step) {
      const value = samples[index];
      const abs = Math.abs(value);
      sumSquares += value * value;
      if (abs > peak) peak = abs;
      count += 1;
    }

    return {
      duration: decoded.duration,
      rms: Math.sqrt(sumSquares / Math.max(1, count)),
      peak
    };
  } catch (error) {
    console.warn("Unable to measure audio level:", error);
    return null;
  }
}

function isSilentAudio(level) {
  if (!level || level.duration < 0.5) return false;
  return level.rms < 0.006 && level.peak < 0.035;
}

async function sendAudioBlob(blob) {
  if (!blob.size) return;
  if (state.socket?.readyState !== WebSocket.OPEN) {
    setAudioHealth("audioReconnecting");
    return;
  }
  if (state.socket.bufferedAmount > 2_000_000) {
    setAudioHealth("audioDropped");
    return;
  }
  const data = await blob.arrayBuffer();
  const level = await measureAudioLevel(data);
  if (isSilentAudio(level)) {
    setAudioHealth(state.micOn ? "audioListening" : "audioStopped");
    return;
  }
  state.socket.send(JSON.stringify({
    type: "audio-chunk-meta",
    duration: level?.duration || state.segmentMs / 1000
  }));
  state.socket.send(data);
}

function startRecordingSegment(mimeType) {
  if (!state.micOn || !state.mediaStream) return;

  state.segmentChunks = [];
  const recorder = new MediaRecorder(state.mediaStream, mimeType ? { mimeType } : undefined);
  state.mediaRecorder = recorder;
  state.segmentStartedAt = Date.now();
  state.silenceStartedAt = 0;

  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size) state.segmentChunks.push(event.data);
  });

  recorder.addEventListener("error", (event) => {
    setStatus("Audio error");
    setAudioHealth("audioStopped");
    console.warn("Recorder error:", event.error?.message || "Unable to capture microphone audio");
  });

  state.segmentStopPromise = new Promise((resolve) => {
    recorder.addEventListener("stop", async () => {
      if (state.segmentCheckTimer) clearInterval(state.segmentCheckTimer);
      state.segmentCheckTimer = null;
      if (state.segmentTimer) clearTimeout(state.segmentTimer);
      state.segmentTimer = null;
      const blob = new Blob(state.segmentChunks, { type: recorder.mimeType || "audio/webm" });
      state.segmentChunks = [];
      await sendAudioBlob(blob);
      resolve();
      if (state.micOn) startRecordingSegment(mimeType);
    }, { once: true });
  });

  recorder.start(500);
  state.segmentCheckTimer = setInterval(() => {
    if (recorder.state !== "recording") return;
    const elapsed = Date.now() - state.segmentStartedAt;
    const level = liveAudioLevel();
    if (elapsed >= state.maxSegmentMs) {
      recorder.stop();
      return;
    }
    if (elapsed < state.minSegmentMs) return;
    if (isLivePause(level)) {
      if (!state.silenceStartedAt) state.silenceStartedAt = Date.now();
      if (Date.now() - state.silenceStartedAt >= state.pauseSegmentMs) recorder.stop();
    } else {
      state.silenceStartedAt = 0;
    }
  }, 250);
  state.segmentTimer = setTimeout(() => {
    if (recorder.state === "recording") recorder.stop();
  }, state.maxSegmentMs + 250);
}

function downsampleToPcm16(input, inputRate, outputRate = 24000) {
  const ratio = inputRate / outputRate;
  const outputLength = inputRate === outputRate ? input.length : Math.max(1, Math.floor(input.length / ratio));
  const buffer = new ArrayBuffer(outputLength * 2);
  const view = new DataView(buffer);

  for (let i = 0; i < outputLength; i += 1) {
    let sample = 0;
    if (inputRate === outputRate) {
      sample = input[i] || 0;
    } else {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j += 1) {
        sum += input[j];
        count += 1;
      }
      sample = count ? sum / count : input[start] || 0;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  return buffer;
}

function fallbackFromRealtime() {
  if (state.realtimeFallbackInProgress || state.audioMode !== "realtime") return;
  state.realtimeFallbackInProgress = true;
  stopRealtimeMic({ updateStatus: false })
    .then(() => {
      setAudioHealth("realtimeFallback");
      return startMic();
    })
    .catch((error) => {
      setStatus("Audio error");
      console.warn("Realtime fallback failed:", error);
    })
    .finally(() => {
      state.realtimeFallbackInProgress = false;
    });
}

function handleRealtimeMessage(message) {
  if (message.type === "ready") setAudioHealth("realtimeListening");
  if (message.type === "session-replaced") {
    handleSessionReplaced();
    return;
  }
  if (message.type === "realtime-draft") updateRealtimeDraftCaption(message);
  if (message.type === "realtime-partial") updateRealtimeDraftCaption({ english: message.text });
  if (message.type === "transcript") {
    clearRealtimeDraftCaption();
    addCaptionShell(message);
  }
  if (message.type === "translation") fillTranslation(message.text, message.chunk_id);
  if (message.type === "caption-revision") applyCaptionRevision(message.revisions || []);
  if (message.type === "google-cost") renderGoogleCostStats(message);
  if (message.type === "realtime-status") {
    if (message.state === "listening") setAudioHealth("realtimeListening");
    if (message.state === "closed") setAudioHealth("realtimeClosed");
    if (message.state === "error") {
      setAudioHealth("realtimeFallback");
      console.warn("Realtime error:", message.message);
      if (state.audioMode === "realtime") fallbackFromRealtime();
    }
  }
  if (message.type === "error") {
    setStatus("Audio error");
    console.warn("Realtime processing error:", message.message);
  }
}

function connectRealtimeSocket() {
  if (state.realtimeSocket?.readyState === WebSocket.OPEN) return Promise.resolve();

  setAudioHealth("realtimeConnecting");
  state.realtimeSocket = new WebSocket(realtimeWebsocketUrl(state.session.id));
  state.realtimeSocket.binaryType = "arraybuffer";

  return new Promise((resolve, reject) => {
    const openTimeout = setTimeout(() => reject(new Error("Realtime socket timed out")), 8000);

    state.realtimeSocket.addEventListener("open", () => {
      clearTimeout(openTimeout);
      sendRealtimeConfig();
      resolve();
    }, { once: true });

    state.realtimeSocket.addEventListener("message", (event) => {
      try {
        handleRealtimeMessage(JSON.parse(event.data));
      } catch (error) {
        console.warn("Invalid realtime message:", error);
      }
    });

    state.realtimeSocket.addEventListener("close", () => {
      clearTimeout(openTimeout);
      if (state.audioMode === "realtime") setAudioHealth("realtimeClosed");
    });

    state.realtimeSocket.addEventListener("error", () => {
      clearTimeout(openTimeout);
      reject(new Error("Realtime socket failed"));
    }, { once: true });
  });
}

async function startMic() {
  if (!state.session) return;
  await connectSocket();

  state.mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true }
  });
  await setupLiveAudioAnalyser(state.mediaStream);
  const preferred = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"];
  const mimeType = preferred.find((type) => MediaRecorder.isTypeSupported(type)) || "";

  state.socket.send(JSON.stringify({ type: "audio-meta", mimeType: mimeType || "audio/webm" }));
  state.micOn = true;
  state.audioMode = "chunk";
  startRecordingSegment(mimeType);
  els.micBtn.textContent = t("stopMic");
  setStatus("Listening");
  setAudioHealth("audioListening");
}

async function startRealtimeMic() {
  if (!state.session) return;
  await connectRealtimeSocket();

  state.mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true }
  });
  state.realtimeAudioContext = new (window.AudioContext || window.webkitAudioContext)();
  state.realtimeSource = state.realtimeAudioContext.createMediaStreamSource(state.mediaStream);
  state.realtimeProcessor = state.realtimeAudioContext.createScriptProcessor(4096, 1, 1);
  state.realtimeGain = state.realtimeAudioContext.createGain();
  state.realtimeGain.gain.value = 0;

  state.realtimeProcessor.onaudioprocess = (event) => {
    if (!state.micOn || !["realtime", "google"].includes(state.audioMode)) return;
    if (state.realtimeSocket?.readyState !== WebSocket.OPEN) return;
    const pcm = downsampleToPcm16(event.inputBuffer.getChannelData(0), state.realtimeAudioContext.sampleRate, 24000);
    state.realtimeSocket.send(pcm);
  };

  state.realtimeSource.connect(state.realtimeProcessor);
  state.realtimeProcessor.connect(state.realtimeGain);
  state.realtimeGain.connect(state.realtimeAudioContext.destination);

  state.micOn = true;
  state.audioMode = state.captureMode === "google" ? "google" : "realtime";
  els.micBtn.textContent = t("stopMic");
  setStatus("Listening");
  setAudioHealth("realtimeListening");
}

async function stopMic({ updateStatus = true } = {}) {
  state.micOn = false;
  if (state.audioMode === "chunk") state.audioMode = null;
  if (state.segmentTimer) clearTimeout(state.segmentTimer);
  state.segmentTimer = null;
  if (state.segmentCheckTimer) clearInterval(state.segmentCheckTimer);
  state.segmentCheckTimer = null;

  const stopPromise = state.segmentStopPromise;
  if (state.mediaRecorder && state.mediaRecorder.state === "recording") state.mediaRecorder.stop();
  if (stopPromise) await stopPromise;

  state.mediaRecorder = null;
  state.segmentStopPromise = null;
  if (state.mediaStream) state.mediaStream.getTracks().forEach((track) => track.stop());
  state.mediaStream = null;
  if (state.audioAnalyserSource) state.audioAnalyserSource.disconnect();
  state.audioAnalyserSource = null;
  state.audioAnalyser = null;
  state.audioAnalyserData = null;
  state.segmentChunks = [];
  els.micBtn.textContent = t("startMic");
  setAudioHealth("audioStopped");
  if (updateStatus) setStatus("Mic stopped");
}

async function stopRealtimeMic({ updateStatus = true } = {}) {
  state.micOn = false;
  state.audioMode = null;
  clearRealtimeDraftCaption();
  if (state.realtimeCommitTimer) clearInterval(state.realtimeCommitTimer);
  state.realtimeCommitTimer = null;
  if (state.realtimeProcessor) state.realtimeProcessor.disconnect();
  if (state.realtimeSource) state.realtimeSource.disconnect();
  if (state.realtimeGain) state.realtimeGain.disconnect();
  state.realtimeProcessor = null;
  state.realtimeSource = null;
  state.realtimeGain = null;
  if (state.realtimeAudioContext) await state.realtimeAudioContext.close().catch(() => {});
  state.realtimeAudioContext = null;
  if (state.mediaStream) state.mediaStream.getTracks().forEach((track) => track.stop());
  state.mediaStream = null;
  try { state.realtimeSocket?.close(); } catch {}
  state.realtimeSocket = null;
  els.micBtn.textContent = t("startMic");
  setAudioHealth("audioStopped");
  if (updateStatus) setStatus("Mic stopped");
}

async function stopCurrentMic(options = {}) {
  if (["realtime", "google"].includes(state.audioMode)) return stopRealtimeMic(options);
  return stopMic(options);
}

async function startSelectedMicMode() {
  if (!["realtime", "google"].includes(state.captureMode)) return startMic();
  try {
    return await startRealtimeMic();
  } catch (error) {
    console.warn(`${state.captureMode} mode failed; falling back to normal mode:`, error);
    await stopRealtimeMic({ updateStatus: false }).catch(() => {});
    setAudioHealth("realtimeFallback");
    return startMic();
  }
}

async function endLesson() {
  await stopCurrentMic();
  setStatus("Lesson ended");
  const body = await api(`/api/sessions/${state.session.id}/end`, { method: "POST" });
  state.session = body.session;
  localStorage.removeItem("currentSessionId");
  renderSummaryHistory(body.summaries || state.summaries);
  setLessonEnabled(false);
  els.startLessonBtn.disabled = false;
  state.socket?.close();
  clearHeartbeat();
  setAudioHealth("audioIdle");
  setStatus("Lesson ended");
}

async function askQuestion(event) {
  event.preventDefault();
  const question = els.questionInput.value.trim();
  if (!question || !state.session) return;

  addChat("user", question);
  els.questionInput.value = "";
  els.sendBtn.disabled = true;

  try {
    const body = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ session_id: state.session.id, question })
    });
    addChat("assistant", body.message.content);
    loadCurrentUser();
  } catch (error) {
    addChat("assistant", `Error: ${error.message}`);
  } finally {
    els.sendBtn.disabled = false;
  }
}

function applyCourseSetting(settings = {}) {
  if (!state.session && els.courseInput) {
    const savedCourse = settings.last_course || "free";
    const option = els.courseInput.querySelector(`option[value="${CSS.escape(savedCourse)}"]`);
    els.courseInput.value = option && !option.disabled ? savedCourse : "free";
  }
}

function applyLanguageDirectionSetting(settings = {}) {
  if (els.sourceLanguageInput) els.sourceLanguageInput.value = settings.source_language || "en";
  if (els.targetLanguageInput) els.targetLanguageInput.value = settings.target_language || "zh";
}

function saveCourseSetting() {
  api("/api/user-settings", {
    method: "PATCH",
    body: JSON.stringify({ last_course: els.courseInput.value || "free" })
  }).catch(() => {});
}

function saveLanguageDirectionSetting() {
  api("/api/user-settings", {
    method: "PATCH",
    body: JSON.stringify({
      source_language: els.sourceLanguageInput?.value || "en",
      target_language: els.targetLanguageInput?.value || "zh"
    })
  }).catch(() => {});
}

async function loadTutorSettings() {
  if (!els.explanationStyleInput) return;
  try {
    const [settingsBody, profileBody] = await Promise.all([
      api("/api/user-settings"),
      api("/api/learner-profile")
    ]);
    const settings = settingsBody.settings || {};
    const profile = profileBody.profile || {};
    applyCourseSetting(settings);
    applyLanguageDirectionSetting(settings);
    els.explanationStyleInput.value = settings.explanation_style || "concise";
    els.paceInput.value = settings.pace || "normal";
    els.confidenceInput.value = settings.confidence || "medium";
    const goals = Array.isArray(profile.goals) ? profile.goals : [];
    els.learningGoalInput.value = goals[0] || "lecture_following";

    if (settings.language && settings.language !== state.lang && !localStorage.getItem("uiLang")) {
      state.lang = settings.language;
      applyLanguage();
    }
  } catch {}
}

async function saveTutorSettings() {
  if (!els.explanationStyleInput) return;
  const [settingsBody, profileBody] = await Promise.all([
    api("/api/user-settings", {
      method: "PATCH",
      body: JSON.stringify({
        language: state.lang,
        explanation_style: els.explanationStyleInput.value,
        pace: els.paceInput.value,
        confidence: els.confidenceInput.value,
        auto_explain_mode: "manual",
        caption_density: "compact"
      })
    }),
    api("/api/learner-profile", {
      method: "PATCH",
      body: JSON.stringify({
        goals: [els.learningGoalInput.value]
      })
    })
  ]);
  if (els.tutorSettingsStatus) els.tutorSettingsStatus.textContent = t("settingsSaved");
  return { settings: settingsBody.settings, profile: profileBody.profile };
}

function saveLanguageSetting() {
  api("/api/user-settings", {
    method: "PATCH",
    body: JSON.stringify({ language: state.lang })
  }).catch(() => {});
}

async function loadSummary() {
  if (!state.session) return;
  els.summaryBtn.disabled = true;
  els.summaryBtn.textContent = t("generatingSummary");
  try {
    const body = await api(`/api/sessions/${state.session.id}/summary`, { method: "POST" });
    renderSummaryHistory(body.summaries || [], body.summary?.id);
    loadCurrentUser();
  } finally {
    els.summaryBtn.disabled = !state.session || state.session.status !== "active";
    els.summaryBtn.textContent = t("generateSummary");
  }
}


async function uploadBoardImage() {
  if (!state.session || !els.imageInput.files.length) return;
  const file = els.imageInput.files[0];
  const mode = els.uploadModeSelect?.value || "local";
  const form = new FormData();
  form.append("image", file);

  els.imageInput.disabled = true;
  if (els.uploadModeSelect) els.uploadModeSelect.disabled = true;
  addChat("assistant", `${file.name}: ${t("uploadingImage")}`);

  try {
    const response = await fetch(`/api/sessions/${state.session.id}/uploads?mode=${encodeURIComponent(mode)}`, {
      method: "POST",
      body: form
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Upload failed");
    addChat("assistant", [`${file.name}: ${t("uploadComplete")}`, body.upload.analysis].join("\n\n"));
    loadCurrentUser();
  } catch (error) {
    addChat("assistant", `Upload error: ${error.message}`);
  } finally {
    els.imageInput.value = "";
    els.imageInput.disabled = !state.session || state.session.status !== "active";
    if (els.uploadModeSelect) els.uploadModeSelect.disabled = els.imageInput.disabled;
  }
}

els.languageToggle.addEventListener("click", () => {
  state.lang = state.lang === "zh" ? "en" : "zh";
  localStorage.setItem("uiLang", state.lang);
  applyLanguage();
  saveLanguageSetting();
  loadTutorSettings();
});

els.logoutBtn.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  window.location.href = "/login.html";
});

applyLanguage();
loadCurrentUser();
loadTutorSettings();
restoreCurrentSession();

els.startLessonBtn.addEventListener("click", async () => {
  els.startLessonBtn.disabled = true;
  try {
    await startLesson();
  } catch (error) {
    els.startLessonBtn.disabled = false;
    setStatus("Start failed");
    alert(error.message);
  }
});

els.micBtn.addEventListener("click", () => {
  if (state.micOn) stopCurrentMic().catch((error) => {
    setStatus("Audio error");
    alert(error.message);
  });
  else startSelectedMicMode().catch((error) => {
    setStatus("Mic failed");
    alert(error.message);
  });
});

els.audioModeInput?.addEventListener("change", () => {
  state.captureMode = ["chunk", "realtime", "google"].includes(els.audioModeInput.value) ? els.audioModeInput.value : "chunk";
  localStorage.setItem("audioMode", state.captureMode);
  localStorage.setItem("realtimeMode", state.captureMode === "realtime" ? "1" : "0");
  updateModeSpecificControls();
  sendRealtimeConfig();
});
els.draftTranslationInput?.addEventListener("change", () => {
  state.realtimeDraftTranslation = Boolean(els.draftTranslationInput.checked);
  localStorage.setItem("realtimeDraftTranslation", state.realtimeDraftTranslation ? "1" : "0");
  updateModeSpecificControls();
  sendRealtimeConfig();
});
els.googleModeLevelInput?.addEventListener("input", () => {
  state.googleModeLevel = els.googleModeLevelInput.value === "0" ? "lite" : "full";
  localStorage.setItem("googleModeLevel", state.googleModeLevel);
  updateModeSpecificControls();
  sendRealtimeConfig();
});
els.sourceLanguageInput?.addEventListener("change", saveLanguageDirectionSetting);
els.targetLanguageInput?.addEventListener("change", saveLanguageDirectionSetting);
els.slicePauseInput?.addEventListener("input", () => {
  state.sentenceSensitivityValue = clampSentenceSensitivity(els.slicePauseInput.value);
  localStorage.setItem("sentenceSensitivityValue", String(state.sentenceSensitivityValue));
  localStorage.removeItem("speechSpeedValue");
  updateSentenceSensitivityControl();
});
els.endLessonBtn.addEventListener("click", () => endLesson().catch((error) => alert(error.message)));
els.summaryBtn.addEventListener("click", () => loadSummary().catch((error) => alert(error.message)));
els.chatForm.addEventListener("submit", askQuestion);
if (els.saveTutorSettingsBtn) els.saveTutorSettingsBtn.addEventListener("click", () => saveTutorSettings().catch((error) => alert(error.message)));
els.imageInput.addEventListener("change", () => uploadBoardImage());

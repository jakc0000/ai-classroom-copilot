const state = {
  lang: localStorage.getItem("uiLang") || "zh",
  lastBody: null,
  loadFailed: false
};

const els = {
  status: document.querySelector("#usageStatus"),
  languageToggle: document.querySelector("#languageToggle"),
  logoutBtn: document.querySelector("#logoutBtn"),
  adminOnly: document.querySelectorAll(".admin-only"),
  userPill: document.querySelector("#userPill"),
  currentUserName: document.querySelector("#currentUserName"),
  lessonCredits: document.querySelector("#lessonCredits"),
  lessonCalls: document.querySelector("#lessonCalls"),
  weekCredits: document.querySelector("#weekCredits"),
  weekCalls: document.querySelector("#weekCalls"),
  monthCredits: document.querySelector("#monthCredits"),
  monthCalls: document.querySelector("#monthCalls"),
  allCredits: document.querySelector("#allCredits"),
  allCalls: document.querySelector("#allCalls"),
  todayCredits: document.querySelector("#todayCredits"),
  todayCalls: document.querySelector("#todayCalls"),
  breakdownRows: document.querySelector("#breakdownRows"),
  usageRows: document.querySelector("#usageRows")
};

const translations = {
  en: {
    usageTitle: "Points Usage",
    usageSubtitle: "View points spent for this lesson, today, this week, this month, and all history.",
    tabClassroom: "Classroom",
    tabPointsUsage: "Points Usage",
    tabLibraries: "Libraries",
    tabAdmin: "Admin",
    logout: "Logout",
    currentUser: "User",
    loading: "Loading...",
    pointsUsage: "Points usage",
    loadFailed: "Load failed",
    calls: "calls",
    noUsage: "No points usage recorded yet.",
    pointsUnit: "points",
    thisLesson: "This Lesson",
    today: "Today",
    thisWeek: "This Week",
    thisMonth: "This Month",
    allHistory: "All History",
    recentPointEvents: "Recent Point Events",
    pointsBreakdown: "Points Breakdown",
    feature: "Feature",
    points: "Points",
    percent: "Percent",
    callsLabel: "Calls",
    time: "Time",
    task: "Task",
    soul: "Soul",
    tier: "Tier",
    languageToggle: "中文"
  },
  zh: {
    usageTitle: "积分用量",
    usageSubtitle: "查看本节课、今天、本周、本月和历史总计的积分消耗。",
    tabClassroom: "课堂",
    tabPointsUsage: "积分用量",
    tabLibraries: "资料库",
    tabAdmin: "管理员",
    logout: "退出登录",
    currentUser: "用户",
    loading: "加载中...",
    pointsUsage: "积分用量",
    loadFailed: "加载失败",
    calls: "次调用",
    noUsage: "还没有积分用量记录。",
    pointsUnit: "积分",
    thisLesson: "本节课",
    today: "今天",
    thisWeek: "本周",
    thisMonth: "本月",
    allHistory: "历史总计",
    recentPointEvents: "最近积分记录",
    pointsBreakdown: "功能积分拆分",
    feature: "功能",
    points: "积分",
    percent: "占比",
    callsLabel: "调用",
    time: "时间",
    task: "任务",
    soul: "Soul",
    tier: "档位",
    languageToggle: "English"
  }
};

function t(key) {
  return translations[state.lang]?.[key] || translations.en[key] || key;
}

function applyLanguage() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  if (els.languageToggle) els.languageToggle.textContent = t("languageToggle");
  if (state.lastBody) renderUsage(state.lastBody);
  else if (state.loadFailed) els.status.textContent = t("loadFailed");
}

function renderAdminLinks(user) {
  const isAdmin = user?.role === "admin";
  els.adminOnly?.forEach((node) => {
    node.hidden = !isAdmin;
  });
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString();
}

function renderBucket(prefix, bucket) {
  els[prefix + "Credits"].textContent = formatNumber(bucket.credits_charged);
  els[prefix + "Calls"].textContent = formatNumber(bucket.calls) + " " + t("calls");
}

function renderBreakdown(rows) {
  els.breakdownRows.innerHTML = "";
  if (!rows.length) {
    const row = document.createElement("tr");
    row.innerHTML = '<td colspan="4">' + t("noUsage") + '</td>';
    els.breakdownRows.appendChild(row);
    return;
  }

  for (const item of rows) {
    const row = document.createElement("tr");
    row.innerHTML = [
      "<td>" + (item.label || item.feature || "") + "</td>",
      "<td>" + formatNumber(item.credits_charged) + "</td>",
      "<td>" + Number(item.percent || 0).toFixed(1) + "%</td>",
      "<td>" + formatNumber(item.calls) + "</td>"
    ].join("");
    els.breakdownRows.appendChild(row);
  }
}

function renderRows(events) {
  els.usageRows.innerHTML = "";
  if (!events.length) {
    const row = document.createElement("tr");
    row.innerHTML = '<td colspan="6">' + t("noUsage") + '</td>';
    els.usageRows.appendChild(row);
    return;
  }

  for (const event of events) {
    const row = document.createElement("tr");
    row.innerHTML = [
      "<td>" + new Date(event.created_at).toLocaleString() + "</td>",
      "<td>" + (event.feature || "") + "</td>",
      "<td>" + (event.task || "") + "</td>",
      "<td>" + (event.soul_id || "") + "</td>",
      "<td>" + (event.model_tier || "") + "</td>",
      "<td>" + formatNumber(event.credits_charged) + "</td>"
    ].join("");
    els.usageRows.appendChild(row);
  }
}

async function loadCurrentUser() {
  if (!els.userPill || !els.currentUserName) return;
  try {
    const response = await fetch("/api/me");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Unable to load user");
    els.currentUserName.textContent = body.user?.username || "";
    renderAdminLinks(body.user);
    els.userPill.hidden = !els.currentUserName.textContent;
  } catch {
    renderAdminLinks(null);
    els.userPill.hidden = true;
  }
}

function renderUsage(body) {
  renderBucket("lesson", body.buckets.current_session);
  renderBucket("today", body.buckets.today);
  renderBucket("week", body.buckets.this_week);
  renderBucket("month", body.buckets.this_month);
  renderBucket("all", body.buckets.all_time);
  renderBreakdown(body.feature_breakdown || []);
  renderRows(body.recent_events || []);
  els.status.textContent = t("pointsUsage");
}

async function loadUsage() {
  const response = await fetch("/api/usage/tokens");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Unable to load usage");

  state.lastBody = body;
  state.loadFailed = false;
  renderUsage(body);
}

els.languageToggle?.addEventListener("click", () => {
  state.lang = state.lang === "zh" ? "en" : "zh";
  localStorage.setItem("uiLang", state.lang);
  applyLanguage();
});

els.logoutBtn.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  window.location.href = "/login.html";
});

applyLanguage();
loadCurrentUser();
loadUsage().catch((error) => {
  state.loadFailed = true;
  els.status.textContent = t("loadFailed");
  els.usageRows.innerHTML = '<tr><td colspan="6">' + error.message + '</td></tr>';
});

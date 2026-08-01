const form = document.querySelector("#loginForm");
const usernameInput = document.querySelector("#usernameInput");
const passwordInput = document.querySelector("#passwordInput");
const loginBtn = document.querySelector("#loginBtn");
const loginError = document.querySelector("#loginError");
const languageToggle = document.querySelector("#languageToggle");

const translations = {
  en: {
    loginTitle: "Sign in",
    loginCopy: "Use the classroom account to open the live assistant.",
    username: "Username",
    password: "Password",
    loginButton: "Login",
    languageToggle: "中文",
    loginFailed: "Login failed"
  },
  zh: {
    loginTitle: "登录",
    loginCopy: "使用课堂账号打开实时助手。",
    username: "用户名",
    password: "密码",
    loginButton: "登录",
    languageToggle: "English",
    loginFailed: "登录失败"
  }
};

const state = {
  lang: localStorage.getItem("uiLang") || "zh"
};

function t(key) {
  return translations[state.lang]?.[key] || translations.zh[key] || key;
}

function applyLanguage() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  if (languageToggle) languageToggle.textContent = t("languageToggle");
  document.title = state.lang === "zh" ? "登录 · AI Classroom Copilot" : "Login · AI Classroom Copilot";
}

languageToggle?.addEventListener("click", () => {
  state.lang = state.lang === "zh" ? "en" : "zh";
  localStorage.setItem("uiLang", state.lang);
  applyLanguage();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  loginBtn.disabled = true;

  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: usernameInput.value.trim(),
        password: passwordInput.value
      })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || t("loginFailed"));
    window.location.href = "/";
  } catch (error) {
    loginError.textContent = error.message;
    passwordInput.focus();
  } finally {
    loginBtn.disabled = false;
  }
});

applyLanguage();

const els = {
  logoutBtn: document.querySelector("#logoutBtn"),
  adminOnly: document.querySelectorAll(".admin-only"),
  status: document.querySelector("#libraryStatus"),
  list: document.querySelector("#libraryList")
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    credentials: "same-origin",
    ...options
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Request failed");
  return body;
}

function renderAdminLinks(user) {
  const isAdmin = user?.role === "admin";
  els.adminOnly.forEach((node) => {
    node.hidden = !isAdmin;
  });
}

function renderLibraries(libraries) {
  els.list.innerHTML = "";
  if (!libraries.length) {
    els.status.textContent = "暂无可用资料库。";
    return;
  }

  els.status.textContent = "已加载";
  libraries.forEach((library) => {
    const card = document.createElement("article");
    card.className = "library-item";
    const visibilityText = library.visibility === "public" ? "已开放给其他用户" : "仅所有者可见";
    const accessText = library.has_use_right ? "可使用" : "无使用权";
    const sourceText = library.has_source ? "资料已存在" : "资料未上传";
    const ownerControls = library.is_owner
      ? `<label class="library-setting-row"><span>对他人可见</span><input type="checkbox" data-action="visibility" ${library.visible_to_others ? "checked" : ""} /></label>`
      : `<div class="library-owner-note">所有者：${library.owner_username}。你只有使用权，不能修改开放范围。</div>`;

    card.innerHTML = `
      <div class="library-header">
        <div class="library-title-block">
          <h3>${library.title}</h3>
          <p>${accessText} · ${sourceText} · ${visibilityText}</p>
        </div>
        <span class="library-badge">${library.is_owner ? "所有者" : "使用者"}</span>
      </div>
      <div class="library-settings">
        <label class="library-setting-row">
          <span>应用到课堂</span>
          <input type="checkbox" data-action="enabled" ${library.enabled_for_user ? "checked" : ""} ${library.has_use_right ? "" : "disabled"} />
        </label>
        ${ownerControls}
      </div>
    `;

    card.querySelectorAll("input[type='checkbox']").forEach((input) => {
      input.addEventListener("change", async () => {
        const payload = {};
        if (input.dataset.action === "enabled") payload.enabled_for_user = input.checked;
        if (input.dataset.action === "visibility") payload.visible_to_others = input.checked;
        try {
          const body = await api("/api/knowledge/libraries/automotive_ev", {
            method: "POST",
            body: JSON.stringify(payload)
          });
          renderLibraries(body.library?.is_owner || body.library?.has_use_right ? [body.library] : []);
        } catch (error) {
          els.status.textContent = error.message;
          input.checked = !input.checked;
        }
      });
    });

    els.list.appendChild(card);
  });
}

async function init() {
  try {
    const me = await api("/api/me");
    renderAdminLinks(me.user);
    const body = await api("/api/knowledge/libraries");
    renderLibraries(body.libraries || []);
  } catch (error) {
    if (error.message === "Authentication required") window.location.href = "/login.html";
    else els.status.textContent = error.message;
  }
}

els.logoutBtn?.addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  window.location.href = "/login.html";
});

init();

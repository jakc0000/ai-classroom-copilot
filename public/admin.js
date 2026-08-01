const els = {
  status: document.querySelector("#adminStatus"),
  logoutBtn: document.querySelector("#logoutBtn"),
  userPill: document.querySelector("#userPill"),
  currentUserName: document.querySelector("#currentUserName"),
  createUserForm: document.querySelector("#createUserForm"),
  newUsername: document.querySelector("#newUsername"),
  newPassword: document.querySelector("#newPassword"),
  newRole: document.querySelector("#newRole"),
  newCredits: document.querySelector("#newCredits"),
  userRows: document.querySelector("#userRows")
};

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

function setStatus(text) {
  els.status.textContent = text;
}

async function loadMe() {
  const body = await api("/api/me");
  if (body.user?.role !== "admin") {
    window.location.href = "/";
    return;
  }
  els.currentUserName.textContent = body.user.username;
  els.userPill.hidden = false;
}

function renderUsers(users = []) {
  els.userRows.innerHTML = "";
  for (const user of users) {
    const row = document.createElement("tr");
    row.innerHTML = [
      `<td>${user.username}</td>`,
      `<td><select class="role"><option value="student">普通用户</option><option value="admin">管理员</option></select></td>`,
      `<td><select class="status"><option value="active">active</option><option value="disabled">disabled</option><option value="deleted">deleted</option></select></td>`,
      `<td><input class="credits" type="number" min="0" step="1" value="${Number(user.credits || 0)}" /></td>`,
      `<td><input class="password" type="password" placeholder="留空不修改" /></td>`,
      `<td><div class="admin-actions"><button class="save" type="button">保存</button><button class="delete danger-button" type="button">删除</button></div></td>`
    ].join("");
    row.querySelector(".role").value = user.role || "student";
    row.querySelector(".status").value = user.status || "active";
    row.querySelector(".save").addEventListener("click", async () => {
      const patch = {
        role: row.querySelector(".role").value,
        status: row.querySelector(".status").value,
        credits: Number(row.querySelector(".credits").value || 0)
      };
      const password = row.querySelector(".password").value;
      if (password) patch.password = password;
      await api(`/api/admin/users/${encodeURIComponent(user.username)}`, {
        method: "PATCH",
        body: JSON.stringify(patch)
      });
      setStatus("已保存");
      await loadUsers();
    });
    row.querySelector(".delete").addEventListener("click", async () => {
      if (!window.confirm(`确认删除用户 ${user.username}？该操作会停用账号，但不会删除历史记录。`)) return;
      await api(`/api/admin/users/${encodeURIComponent(user.username)}`, { method: "DELETE" });
      setStatus("已删除");
      await loadUsers();
    });
    els.userRows.appendChild(row);
  }
}

async function loadUsers() {
  const body = await api("/api/admin/users");
  renderUsers(body.users || []);
  setStatus("就绪");
}

els.createUserForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await api("/api/admin/users", {
    method: "POST",
    body: JSON.stringify({
      username: els.newUsername.value.trim(),
      password: els.newPassword.value,
      role: els.newRole.value,
      credits: Number(els.newCredits.value || 5000)
    })
  });
  els.createUserForm.reset();
  els.newCredits.value = 5000;
  setStatus("用户已创建");
  await loadUsers();
});

els.logoutBtn.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  window.location.href = "/login.html";
});

loadMe().then(loadUsers).catch((error) => {
  setStatus(error.message);
});

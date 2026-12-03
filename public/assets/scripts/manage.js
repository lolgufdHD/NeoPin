// Dialogs for the account menu: your own devices and profile, and for the admin all accounts with their role.
const modal = document.getElementById("modal");
const modalTitle = document.getElementById("modalTitle");
const modalBody = document.getElementById("modalBody");
let modalOpener = null;
// Set by a dialog that has to hear about it when it is closed without its own buttons.
let modalCleanup = null;

function openModal(title) {
  modalCleanup = null;
  modalTitle.textContent = title;
  modalBody.replaceChildren();
  modalOpener = document.activeElement;
  modal.hidden = false;
  document.getElementById("modalClose").focus();
}

function closeModal() {
  const cleanup = modalCleanup;
  modalCleanup = null;
  cleanup?.();
  modal.hidden = true;
  modalBody.replaceChildren();
  modalOpener?.focus?.();
}

document.getElementById("modalClose").addEventListener("click", closeModal);
modal.addEventListener("click", (event) => {
  if (event.target === modal) closeModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !modal.hidden) closeModal();
});

async function call(url, options) {
  const response = await fetch(url, options);
  if (response.status === 401) {
    window.location.href = "/login";
    throw new Error("signed-out");
  }
  if (response.ok) return response.status === 204 ? null : response.json();
  let text = "Die Anfrage ist fehlgeschlagen.";
  try {
    const body = await response.json();
    text = body.detail || body.message || text;
  } catch {
    // keep the generic text
  }
  throw new Error(text);
}

function note(html) {
  modalBody.innerHTML = `<div class="tl-note">${html}</div>`;
}

// A row's remove button asks again in place before it does anything.
function confirmRemove(button, label, action) {
  const row = button.closest(".row");
  const bar = document.createElement("div");
  bar.className = "row__confirm";
  bar.innerHTML = `<span>${esc(label)}</span><button class="btn btn--small btn--ghost" type="button" data-no>Abbrechen</button><button class="btn btn--small btn--danger" type="button" data-yes>Bestätigen</button>`;
  button.hidden = true;
  row.append(bar);
  bar.querySelector("[data-no]").addEventListener("click", () => {
    bar.remove();
    button.hidden = false;
  });
  bar.querySelector("[data-yes]").addEventListener("click", async (event) => {
    event.currentTarget.disabled = true;
    try {
      await action();
    } catch (error) {
      if (error.message === "signed-out") return;
      toast(error.message);
      bar.remove();
      button.hidden = false;
    }
  });
}

// My devices

function statusText(device) {
  if (device.status === "online") return "Gerade online";
  return device.lastPing ? `Zuletzt ${timeAgo(device.lastPing)}` : "Noch nie eine Position gesendet";
}

async function showDevices() {
  openModal("Meine Geräte");
  note('<div class="spinner"></div>');
  try {
    const list = await call("/api/devices");
    if (list.length === 0) {
      note(
        '<span class="empty__icon"><svg class="icon"><use href="#i-phone" /></svg></span><strong>Keine Geräte verknüpft</strong>Die Regie braucht kein Handy. Jäger und Gejagte melden sich in der NeoPin-App mit ihrem eigenen Konto an.'
      );
      return;
    }
    const items = list
      .map(
        (device) => `
        <li class="row" data-id="${esc(device.deviceId)}">
          <span class="row__dot" data-state="${device.status === "online" ? "online" : "offline"}"></span>
          <span class="row__text">
            <strong>${typeIcon(device)}${esc(device.deviceId)}</strong>
            <span>${esc(statusText(device))} · verknüpft am ${esc(new Date(device.linkedAt).toLocaleDateString("de-DE"))}</span>
          </span>
          <button class="btn btn--small btn--ghost" type="button" data-unlink>Trennen</button>
        </li>`
      )
      .join("");
    modalBody.innerHTML = `<ul class="rows">${items}</ul>`;
    modalBody.querySelectorAll("[data-unlink]").forEach((button) => {
      const row = button.closest(".row");
      button.addEventListener("click", () =>
        confirmRemove(button, "Dieses Gerät trennen?", async () => {
          await call(`/api/devices/${encodeURIComponent(row.dataset.id)}`, { method: "DELETE" });
          toast("Gerät getrennt.");
          showDevices();
        })
      );
    });
  } catch (error) {
    if (error.message !== "signed-out") note(`<strong>Geräte konnten nicht geladen werden</strong>${esc(error.message)}`);
  }
}

// Accounts and roles (admin)

const ROLE_CHOICES = [
  ["hunter", "Jäger"],
  ["hunted", "Gejagt"],
  ["crew", "Crew (Dashboard)"],
];

function roleSelectHtml(selected = "hunter", locked = false) {
  const options = ROLE_CHOICES.map(([value, label]) => `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`).join("");
  return `<label class="field-label">Rolle<select class="select" name="role"${locked ? " disabled" : ""}>${options}</select></label>`;
}

function accountRoleTag(user) {
  const caught = user.role === "hunted" && user.caughtAt != null;
  const text = caught ? "Gefasst" : ROLE_LABELS[user.role] ?? "Crew";
  return `<span class="role-tag role-tag--${caught ? "caught" : user.role}">${esc(text)}</span>`;
}

async function showAccounts() {
  openModal("Konten & Rollen");
  note('<div class="spinner"></div>');
  try {
    const users = await call("/api/users");
    users.sort(
      (a, b) =>
        (ROLE_ORDER[a.role] ?? 3) - (ROLE_ORDER[b.role] ?? 3) ||
        (a.displayName || a.username).localeCompare(b.displayName || b.username, "de", { sensitivity: "base" })
    );
    const items = users
      .map(
        (user) => `
        <li class="row" data-id="${user.id}">
          ${accountAvatarHtml(user, "sm")}
          <span class="row__text">
            <strong>${esc(user.displayName || user.username)} ${accountRoleTag(user)}${user.isAdmin ? ' <span class="badge">Admin</span>' : ""}</strong>
            <span>@${esc(user.username)} · ${user.devices} ${user.devices === 1 ? "Gerät" : "Geräte"}</span>
          </span>
          <span class="row__actions">
            <button class="btn btn--small btn--ghost" type="button" data-edit>Bearbeiten</button>
            ${user.id === me?.id ? "" : '<button class="btn btn--small btn--ghost" type="button" data-remove>Löschen</button>'}
          </span>
        </li>`
      )
      .join("");
    modalBody.innerHTML = `
      <ul class="rows">${items}</ul>
      <form class="new-account" id="newAccount" novalidate>
        <strong>Neues Konto</strong>
        <input class="select" name="username" placeholder="Benutzername" autocomplete="off" autocapitalize="none" spellcheck="false" required />
        <input class="select" name="displayName" placeholder="Anzeigename (optional, z. B. Lena)" autocomplete="off" maxlength="64" />
        <input class="select" name="password" type="password" placeholder="Passwort (mind. 8 Zeichen)" autocomplete="new-password" required />
        ${roleSelectHtml("hunter")}
        <p class="hint">Jäger und Gejagte melden sich nur in der App an und sehen dort nur sich selbst. Die Crew nutzt dieses Dashboard.</p>
        <p class="form-error" id="newAccountError" role="alert"></p>
        <button class="btn" type="submit">Konto anlegen</button>
      </form>`;
    modalBody.querySelectorAll("[data-remove]").forEach((button) => {
      const row = button.closest(".row");
      button.addEventListener("click", () =>
        confirmRemove(button, "Konto und seine Geräte löschen?", async () => {
          await call(`/api/users/${row.dataset.id}`, { method: "DELETE" });
          toast("Konto gelöscht.");
          showAccounts();
        })
      );
    });
    modalBody.querySelectorAll("[data-edit]").forEach((button) => {
      const row = button.closest(".row");
      button.addEventListener("click", () => editAccountRow(row, users.find((u) => String(u.id) === row.dataset.id)));
    });
    const form = document.getElementById("newAccount");
    const error = document.getElementById("newAccountError");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const submit = form.querySelector("button[type=submit]");
      submit.disabled = true;
      error.textContent = "";
      try {
        await call("/api/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: data.username.trim(),
            password: data.password,
            role: data.role,
            ...(data.displayName.trim() && { displayName: data.displayName.trim() }),
          }),
        });
        toast("Konto angelegt.");
        showAccounts();
      } catch (failure) {
        if (failure.message !== "signed-out") error.textContent = failure.message;
        submit.disabled = false;
      }
    });
  } catch (error) {
    if (error.message !== "signed-out") note(`<strong>Konten konnten nicht geladen werden</strong>${esc(error.message)}`);
  }
}

document.getElementById("openDevices").addEventListener("click", () => {
  setMenu(false);
  showDevices();
});
document.getElementById("openAccounts").addEventListener("click", () => {
  setMenu(false);
  showAccounts();
});

// Change password

function showPassword() {
  openModal("Passwort ändern");
  modalBody.innerHTML = `
    <form class="new-account" id="passwordForm" novalidate>
      <input class="select" name="current" type="password" placeholder="Aktuelles Passwort" autocomplete="current-password" required />
      <input class="select" name="next" type="password" placeholder="Neues Passwort (mind. 8 Zeichen)" autocomplete="new-password" required />
      <input class="select" name="again" type="password" placeholder="Neues Passwort wiederholen" autocomplete="new-password" required />
      <p class="form-error" id="passwordError" role="alert"></p>
      <button class="btn" type="submit">Passwort ändern</button>
    </form>`;
  const form = document.getElementById("passwordForm");
  const error = document.getElementById("passwordError");
  form.current.focus();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.current.value) return (error.textContent = "Gib dein aktuelles Passwort ein.");
    if (form.next.value.length < 8) return (error.textContent = "Das neue Passwort braucht mindestens 8 Zeichen.");
    if (form.next.value !== form.again.value) return (error.textContent = "Die neuen Passwörter stimmen nicht überein.");
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    error.textContent = "";
    try {
      const response = await fetch("/api/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: form.current.value, newPassword: form.next.value }),
      });
      if (!response.ok) {
        let text = response.status === 401 ? "Das aktuelle Passwort stimmt nicht." : "Das Passwort konnte nicht geändert werden.";
        if (response.status === 400) text = (await response.json().catch(() => ({}))).detail || text;
        error.textContent = text;
        submit.disabled = false;
        return;
      }
      me.mustChangePassword = false;
      renderAccount();
      closeModal();
      toast("Passwort geändert.");
    } catch {
      error.textContent = "Der Server ist nicht erreichbar.";
      submit.disabled = false;
    }
  });
}

document.getElementById("openPassword").addEventListener("click", () => {
  setMenu(false);
  showPassword();
});
document.getElementById("pwBannerButton").addEventListener("click", showPassword);

// Account editing for the admin: an inline form in the account's row.

function editAccountRow(row, user) {
  if (row.querySelector(".row__edit")) return;
  const form = document.createElement("form");
  form.className = "row__edit";
  form.noValidate = true;
  // The admin stays crew, or nobody could open the dashboard any more.
  const locked = user.isAdmin;
  form.innerHTML = `
    <input class="select" name="displayName" placeholder="Anzeigename" value="${esc(user.displayName)}" maxlength="64" />
    <input class="select" name="username" placeholder="Benutzername" value="${esc(user.username)}" autocomplete="off" autocapitalize="none" spellcheck="false" />
    ${roleSelectHtml(user.role, locked)}
    <input class="select" name="password" type="password" placeholder="Neues Passwort setzen (optional)" autocomplete="new-password" />
    <p class="hint">Ein neues Passwort meldet die Geräte dieses Kontos ab.</p>
    <p class="form-error" role="alert"></p>
    <div class="row__edit-actions">
      <button class="btn btn--small btn--ghost" type="button" data-cancel>Abbrechen</button>
      <button class="btn btn--small" type="submit">Speichern</button>
    </div>`;
  row.append(form);
  form.displayName.focus();
  form.querySelector("[data-cancel]").addEventListener("click", () => form.remove());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector(".form-error");
    const body = {};
    if (form.displayName.value.trim() !== user.displayName) body.displayName = form.displayName.value.trim();
    if (form.username.value.trim() !== user.username) body.username = form.username.value.trim();
    if (!locked && form.role.value !== user.role) body.role = form.role.value;
    if (form.password.value) body.password = form.password.value;
    if (Object.keys(body).length === 0) return form.remove();
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    error.textContent = "";
    try {
      const updated = await call(`/api/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (user.id === me?.id) applyOwnProfile(updated);
      toast("Konto gespeichert.");
      showAccounts();
    } catch (failure) {
      if (failure.message !== "signed-out") error.textContent = failure.message;
      submit.disabled = false;
    }
  });
}

// Edit profile

function applyOwnProfile(user) {
  me = { ...me, ...user };
  renderAccount();
  render();
}

function showProfile() {
  openModal("Profil bearbeiten");
  modalBody.innerHTML = `
    <form class="new-account" id="profileForm" novalidate>
      <label class="field-label">Anzeigename<input class="select" name="displayName" value="${esc(me.displayName)}" maxlength="64" autocomplete="nickname" /></label>
      <label class="field-label">Benutzername<input class="select" name="username" value="${esc(me.username)}" autocomplete="username" autocapitalize="none" spellcheck="false" /></label>
      <p class="hint">Mit dem Benutzernamen meldest du dich an. Buchstaben, Ziffern, Punkt, Bindestrich und Unterstrich.</p>
      <p class="form-error" id="profileError" role="alert"></p>
      <button class="btn" type="submit">Speichern</button>
    </form>`;
  const form = document.getElementById("profileForm");
  const error = document.getElementById("profileError");
  form.displayName.focus();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = {};
    if (form.displayName.value.trim() !== me.displayName) body.displayName = form.displayName.value.trim();
    if (form.username.value.trim() !== me.username) body.username = form.username.value.trim();
    if (Object.keys(body).length === 0) return closeModal();
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    error.textContent = "";
    try {
      applyOwnProfile(
        await call("/api/me", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      );
      closeModal();
      toast("Profil gespeichert.");
    } catch (failure) {
      if (failure.message !== "signed-out") error.textContent = failure.message;
      submit.disabled = false;
    }
  });
}

document.getElementById("openProfile").addEventListener("click", () => {
  setMenu(false);
  showProfile();
});

// The Regie's side of the game: role filter, "frei" count, proximity warnings with lines on the
// map and a warning tone, the event log, messages to the phones, game settings and the export.
// dashboard.js forwards the socket's game messages as "neopin:<type>" events.

const roleChipsEl = document.getElementById("roleChips");
const freeCountEl = document.getElementById("freeCount");
const huntedCountEl = document.getElementById("huntedCount");
const alarmEl = document.getElementById("alarm");
const bellButton = document.getElementById("bellButton");
const bellBadge = document.getElementById("bellBadge");
const eventsPanel = document.getElementById("eventsPanel");
const eventsBody = document.getElementById("eventsBody");
const soundButton = document.getElementById("soundButton");

let proximityPairs = [];
let gameConfig = { proximityM: 200 };
// Newest first, as the server sends them.
let gameEvents = [];
let unseenEvents = 0;

// One entry per person from the live list, with the device that stands for them.
function peopleNow() {
  const byUser = new Map();
  for (const device of allDevices) {
    if (!byUser.has(device.userId)) byUser.set(device.userId, []);
    byUser.get(device.userId).push(device);
  }
  return [...byUser.values()].map((list) => {
    list.sort(comparePrimary);
    return list[0];
  });
}

// Where a person is now: the freshest located device, as the server's proximity check does.
function positionOfUser(userId) {
  let best = null;
  for (const device of allDevices) {
    if (device.userId !== userId || !device.position) continue;
    const at = Date.parse(device.lastPing) || 0;
    if (!best || at > best.at) best = { at, device };
  }
  return best?.device.position ?? null;
}

function nameOfUser(userId) {
  const device = allDevices.find((d) => d.userId === userId);
  return device ? ownerName(device) : `#${userId}`;
}

function distanceText(m) {
  if (m == null) return "";
  return m >= 1000 ? `${(m / 1000).toFixed(1).replace(".", ",")} km` : `${Math.round(m)} m`;
}

// Role chips and the "frei" count

const CHIP_ROLES = [
  [null, "Alle"],
  ["hunted", "Gejagt"],
  ["hunter", "Jäger"],
  ["crew", "Crew"],
];

function renderChips() {
  const people = peopleNow();
  const count = (role) => (role === null ? people.length : people.filter((d) => roleOf(d) === role).length);
  roleChipsEl.innerHTML = CHIP_ROLES.map(
    ([role, label]) =>
      `<button class="chip chip--role" type="button" data-role-chip="${role ?? "all"}" data-role="${role ?? "all"}" aria-pressed="${roleFilter === role}">${label} <span class="chip__count">${count(role)}</span></button>`
  ).join("");
}

roleChipsEl.addEventListener("click", (event) => {
  const chip = event.target.closest("[data-role-chip]");
  if (!chip) return;
  const role = chip.dataset.roleChip === "all" ? null : chip.dataset.roleChip;
  setRoleFilter(roleFilter === role ? null : role);
});

function renderFreeCount() {
  const hunted = peopleNow().filter((d) => roleOf(d) === "hunted");
  huntedCountEl.textContent = hunted.length;
  freeCountEl.textContent = hunted.filter((d) => !isCaught(d)).length;
}

// Proximity: lines on the map

const PROXIMITY_SOURCE = "proximity";

function proximityGeoJson() {
  const features = [];
  for (const pair of proximityPairs) {
    const a = positionOfUser(pair.hunterId);
    const b = positionOfUser(pair.huntedId);
    if (!a || !b) continue;
    features.push({
      type: "Feature",
      properties: { label: distanceText(pair.distanceM), close: pair.distanceM <= gameConfig.proximityM / 2 },
      geometry: { type: "LineString", coordinates: [[a.longitude, a.latitude], [b.longitude, b.latitude]] },
    });
  }
  return { type: "FeatureCollection", features };
}

// The style swap (light and dark) drops every source, style.load puts the layers back.
function addProximityLayers() {
  if (map.getSource(PROXIMITY_SOURCE)) return;
  map.addSource(PROXIMITY_SOURCE, { type: "geojson", data: proximityGeoJson() });
  map.addLayer({
    id: "proximity-glow",
    type: "line",
    source: PROXIMITY_SOURCE,
    layout: { "line-cap": "round" },
    paint: { "line-color": "#f59e0b", "line-width": 10, "line-opacity": 0.25, "line-blur": 4 },
  });
  map.addLayer({
    id: "proximity-line",
    type: "line",
    source: PROXIMITY_SOURCE,
    layout: { "line-cap": "round" },
    paint: {
      "line-color": ["case", ["get", "close"], "#dc2626", "#f59e0b"],
      "line-width": 3,
      "line-dasharray": [2, 1.5],
    },
  });
  map.addLayer({
    id: "proximity-label",
    type: "symbol",
    source: PROXIMITY_SOURCE,
    layout: {
      "symbol-placement": "line-center",
      "text-field": ["get", "label"],
      "text-font": ["Noto Sans Bold"],
      "text-size": 13,
      "text-allow-overlap": true,
    },
    paint: { "text-color": "#ffffff", "text-halo-color": ["case", ["get", "close"], "#dc2626", "#d97706"], "text-halo-width": 2.5 },
  });
}

function drawProximity() {
  const source = map.getSource(PROXIMITY_SOURCE);
  if (source) source.setData(proximityGeoJson());
}

map.on("style.load", () => {
  try {
    addProximityLayers();
  } catch {
    // The style is still settling; the next style.load tries again.
  }
});
if (map.isStyleLoaded()) addProximityLayers();

// Proximity: the warning banner

function renderAlarm() {
  if (proximityPairs.length === 0) {
    alarmEl.hidden = true;
    alarmEl.innerHTML = "";
    document.body.classList.remove("has-alarm");
    return;
  }
  const rows = [...proximityPairs]
    .sort((a, b) => a.distanceM - b.distanceM)
    .map(
      (pair) => `
      <button class="alarm__row" type="button" data-pair="${pair.hunterId}:${pair.huntedId}">
        <svg class="icon"><use href="#i-target" /></svg>
        <span><strong>${esc(nameOfUser(pair.hunterId))}</strong> nah an <strong>${esc(nameOfUser(pair.huntedId))}</strong></span>
        <span class="alarm__dist">${esc(distanceText(pair.distanceM))}</span>
        <span class="alarm__since">seit ${esc(sinceText(pair.since))}</span>
      </button>`
    )
    .join("");
  alarmEl.innerHTML = `<div class="alarm__title"><svg class="icon"><use href="#i-alert" /></svg>Abstand unter ${esc(distanceText(gameConfig.proximityM))}</div>${rows}`;
  alarmEl.hidden = false;
  document.body.classList.add("has-alarm");
}

function sinceText(since) {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

// A click on a warning shows both people on the map.
alarmEl.addEventListener("click", (event) => {
  const row = event.target.closest("[data-pair]");
  if (!row) return;
  const [hunterId, huntedId] = row.dataset.pair.split(":").map(Number);
  showPeople([hunterId, huntedId]);
});

function showPeople(userIds) {
  const points = userIds.map(positionOfUser).filter(Boolean);
  if (points.length === 0) return toast("Keine aktuelle Position.");
  if (points.length === 1) {
    map.flyTo({ center: [points[0].longitude, points[0].latitude], zoom: Math.max(map.getZoom(), 16), padding: mapPadding() });
    return;
  }
  const bounds = new maplibregl.LngLatBounds();
  for (const p of points) bounds.extend([p.longitude, p.latitude]);
  map.fitBounds(bounds, { padding: mapPadding(), maxZoom: 18, duration: 800 });
}

function flashAlarm() {
  alarmEl.classList.remove("is-flashing");
  // Restart the animation.
  void alarmEl.offsetWidth;
  alarmEl.classList.add("is-flashing");
}

// Warning tone: a short two-tone beep from WebAudio. Browsers only allow sound after a click
// on the page, so the context is made on the first one.

let soundOn = (() => {
  try {
    return localStorage.getItem("neopin.sound") !== "off";
  } catch {
    return true;
  }
})();
let audioContext = null;

function ensureAudio() {
  if (!audioContext) {
    try {
      audioContext = new AudioContext();
    } catch {
      return null;
    }
  }
  if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
  return audioContext;
}

document.addEventListener("pointerdown", ensureAudio, { once: true });

function beep(kind = "warn") {
  if (!soundOn) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  const notes = kind === "warn" ? [880, 660, 880] : [660, 990];
  let at = ctx.currentTime + 0.02;
  for (const frequency of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.18);
    at += 0.2;
  }
}

function renderSound() {
  soundButton.setAttribute("aria-pressed", String(soundOn));
  soundButton.classList.toggle("is-muted", !soundOn);
  soundButton.title = soundOn ? "Warnton an" : "Warnton aus";
}

soundButton.addEventListener("click", () => {
  soundOn = !soundOn;
  try {
    localStorage.setItem("neopin.sound", soundOn ? "on" : "off");
  } catch {
    // not stored, it still switches for now
  }
  renderSound();
  if (soundOn) beep("info");
});

// The event log

const EVENT_ICONS = { caught: "i-handcuff", released: "i-user", proximity: "i-target", message: "i-message" };

function eventTitle(event) {
  switch (event.type) {
    case "caught":
      return `<strong>${esc(event.userName ?? "?")}</strong> gefasst`;
    case "released":
      return `<strong>${esc(event.userName ?? "?")}</strong> wieder frei`;
    case "proximity":
      return `<strong>${esc(event.otherName ?? "?")}</strong> ${esc(distanceText(event.distanceM))} von <strong>${esc(event.userName ?? "?")}</strong>`;
    case "message":
      return `Nachricht${event.userName ? ` an <strong>${esc(event.userName)}</strong>` : ""}: ${esc(event.text ?? "")}`;
    default:
      return esc(event.text ?? event.type);
  }
}

// "4/5 gesehen · fehlt: Lena" for anything that went to the phones as a big alert.
function deliveryHtml(alert) {
  if (!alert) return "";
  const done = alert.seen >= alert.total;
  const parts = [`${alert.seen}/${alert.total} gesehen`];
  if (alert.received > alert.seen) parts.push(`${alert.received - alert.seen} angezeigt`);
  if (alert.pending.length) parts.push(`fehlt: ${alert.pending.join(", ")}`);
  return `<span class="event__delivery${done ? " is-done" : ""}">${esc(parts.join(" · "))}</span>`;
}

function eventHtml(event) {
  const time = new Date(event.ts).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const by = event.createdBy && event.type !== "proximity" ? ` · ${esc(event.createdBy)}` : "";
  const people = [event.userId, event.otherId].filter((id) => id != null).join(",");
  return `
    <li class="event event--${esc(event.type)}" data-event="${event.id}"${people ? ` data-people="${people}"` : ""}>
      <span class="event__icon"><svg class="icon"><use href="#${EVENT_ICONS[event.type] ?? "i-bell"}" /></svg></span>
      <span class="event__text">
        <span class="event__title">${eventTitle(event)}</span>
        <span class="event__meta">${time}${by}</span>
        ${deliveryHtml(event.alert)}
      </span>
    </li>`;
}

function renderEvents() {
  if (gameEvents.length === 0) {
    eventsBody.innerHTML = '<div class="tl-note"><strong>Noch nichts passiert</strong>Gefasst, Abstandswarnungen und Nachrichten erscheinen hier.</div>';
  } else {
    eventsBody.innerHTML = `<ul class="events__list" role="list">${gameEvents.map(eventHtml).join("")}</ul>`;
  }
}

function renderBell() {
  bellBadge.hidden = unseenEvents === 0;
  bellBadge.textContent = unseenEvents > 99 ? "99+" : String(unseenEvents);
}

function setEventsOpen(open) {
  eventsPanel.hidden = !open;
  bellButton.setAttribute("aria-pressed", String(open));
  if (open) {
    unseenEvents = 0;
    renderBell();
    renderEvents();
  }
}

bellButton.addEventListener("click", () => setEventsOpen(eventsPanel.hidden));
document.getElementById("eventsClose").addEventListener("click", () => setEventsOpen(false));
eventsBody.addEventListener("click", (event) => {
  const row = event.target.closest("[data-people]");
  if (row) showPeople(row.dataset.people.split(",").map(Number));
});

async function loadEvents() {
  try {
    const response = await fetch("/api/events?limit=300");
    if (!response.ok) return;
    gameEvents = await response.json();
    if (!eventsPanel.hidden) renderEvents();
  } catch {
    // The socket's next open tries again.
  }
}

// Socket messages

document.addEventListener("neopin:open", loadEvents);

document.addEventListener("neopin:settings", (event) => {
  gameConfig = { ...gameConfig, ...event.detail.settings };
  renderAlarm();
});

document.addEventListener("neopin:proximity", (event) => {
  proximityPairs = event.detail.pairs || [];
  renderAlarm();
  drawProximity();
});

document.addEventListener("neopin:event", (event) => {
  const { event: item, alert } = event.detail;
  if (!item) return;
  gameEvents = [item, ...gameEvents.filter((e) => e.id !== item.id)].slice(0, 500);
  if (eventsPanel.hidden) {
    unseenEvents += 1;
    renderBell();
  } else renderEvents();
  if (alert) {
    beep("warn");
    flashAlarm();
    toast(`Achtung: ${item.otherName ?? "Jäger"} ist ${distanceText(item.distanceM)} von ${item.userName ?? "Gejagt"} entfernt.`);
  } else if (item.type === "caught") beep("info");
});

document.addEventListener("neopin:alertStatus", (event) => {
  const { eventId, alert } = event.detail;
  const item = gameEvents.find((e) => e.id === eventId);
  if (!item) return;
  item.alert = alert;
  if (!eventsPanel.hidden) {
    const row = eventsBody.querySelector(`[data-event="${eventId}"]`);
    if (row) row.outerHTML = eventHtml(item);
  }
});

document.addEventListener("neopin:eventsCleared", () => {
  gameEvents = [];
  unseenEvents = 0;
  renderBell();
  if (!eventsPanel.hidden) renderEvents();
});

document.addEventListener("neopin:render", () => {
  renderChips();
  renderFreeCount();
  drawProximity();
});

// Times in the banner move on without new data.
setInterval(() => {
  if (proximityPairs.length) renderAlarm();
}, 5000);

// Messages to the phones

const MESSAGE_PRESETS = ["Runde startet jetzt!", "Pause, bitte stehen bleiben.", "Runde beendet, zurück zur Basis.", "Bitte bei der Regie melden."];

function showMessage(preset = {}) {
  openModal("Nachricht an die Handys");
  const players = peopleNow()
    .sort((a, b) => ownerName(a).localeCompare(ownerName(b), "de", { sensitivity: "base" }))
    .map((d) => `<option value="${d.userId}"${preset.userId === d.userId ? " selected" : ""}>${esc(ownerName(d))} (${esc(isCaught(d) ? "Gefasst" : ROLE_LABELS[roleOf(d)])})</option>`)
    .join("");
  modalBody.innerHTML = `
    <form class="new-account" id="messageForm" novalidate>
      <label class="field-label">An
        <select class="select" name="target">
          <option value="players">Alle Spieler (Jäger und Gejagte)</option>
          <option value="hunters">Nur Jäger</option>
          <option value="hunted">Nur Gejagte</option>
          <option value="all">Alle, auch Crew</option>
          <option value="crew">Nur Crew</option>
          <option value="user"${preset.userId ? " selected" : ""}>Eine Person…</option>
        </select>
      </label>
      <label class="field-label" data-person${preset.userId ? "" : " hidden"}>Person
        <select class="select" name="userId">${players}</select>
      </label>
      <label class="field-label">Überschrift (optional)
        <input class="select" name="title" maxlength="80" placeholder="Nachricht der Regie" autocomplete="off" />
      </label>
      <label class="field-label">Text
        <textarea class="select textarea" name="text" maxlength="500" rows="3" required placeholder="Was soll auf den Handys erscheinen?"></textarea>
      </label>
      <div class="chips chips--wrap chips--presets">${MESSAGE_PRESETS.map((p) => `<button class="chip" type="button" data-preset="${esc(p)}">${esc(p)}</button>`).join("")}</div>
      <p class="hint">Erscheint auf den Handys als großes Pop-up, auch im Hintergrund. Im Ereignis-Protokoll siehst du, wer es gesehen hat.</p>
      <p class="form-error" role="alert"></p>
      <button class="btn" type="submit"><svg class="icon"><use href="#i-message" /></svg>Senden</button>
    </form>`;
  const form = document.getElementById("messageForm");
  const error = form.querySelector(".form-error");
  const person = form.querySelector("[data-person]");
  form.target.addEventListener("change", () => (person.hidden = form.target.value !== "user"));
  form.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-preset]");
    if (!chip) return;
    form.text.value = chip.dataset.preset;
    form.text.focus();
  });
  form.text.focus();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = form.text.value.trim();
    if (!text) return (error.textContent = "Schreib einen Text.");
    const body = { target: form.target.value, text };
    if (body.target === "user") body.userId = Number(form.userId.value);
    if (form.title.value.trim()) body.title = form.title.value.trim();
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    error.textContent = "";
    try {
      await call("/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      closeModal();
      toast("Nachricht gesendet.");
    } catch (failure) {
      if (failure.message !== "signed-out") error.textContent = failure.message;
      submit.disabled = false;
    }
  });
}

document.getElementById("messageButton").addEventListener("click", () => showMessage());

// Game & proximity settings

function showGame() {
  openModal("Spiel & Abstand");
  const hunted = peopleNow().filter((d) => roleOf(d) === "hunted");
  const caught = hunted.filter(isCaught).length;
  modalBody.innerHTML = `
    <form class="new-account" id="gameForm" novalidate>
      <label class="field-label">Warnung, wenn ein Jäger näher als … an einem freien Gejagten ist
        <span class="input-unit"><input class="select" name="proximityM" type="number" min="10" max="5000" step="5" value="${gameConfig.proximityM}" required /><span>Meter</span></span>
      </label>
      <p class="hint">Die Warnung erscheint nur hier im Dashboard, mit Linie auf der Karte und Warnton. Sie endet, wenn die beiden wieder deutlich weiter auseinander sind. Positionen älter als 2 Minuten zählen nicht.</p>
      <p class="form-error" role="alert"></p>
      <button class="btn" type="submit">Speichern</button>
    </form>
    <h3 class="gsection">Runde</h3>
    <ul class="rows">
      <li class="row">
        <span class="row__text"><strong>Neue Runde</strong><span>${caught} von ${hunted.length} Gejagten gefasst. Setzt alle wieder auf frei, das Protokoll bleibt.</span></span>
        <button class="btn btn--small btn--ghost" type="button" data-reset>Neue Runde</button>
      </li>
      ${
        me?.isAdmin
          ? `<li class="row">
        <span class="row__text"><strong>Protokoll leeren</strong><span>Löscht alle Ereignisse. Die Positionen für den Export bleiben.</span></span>
        <button class="btn btn--small btn--ghost" type="button" data-clear>Leeren</button>
      </li>`
          : ""
      }
    </ul>`;
  const form = document.getElementById("gameForm");
  const error = form.querySelector(".form-error");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const value = Math.round(Number(form.proximityM.value));
    if (!(value >= 10 && value <= 5000)) return (error.textContent = "Zwischen 10 und 5000 Metern.");
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    error.textContent = "";
    try {
      gameConfig = await call("/api/game/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proximityM: value }),
      });
      renderAlarm();
      toast(`Warnabstand: ${distanceText(value)}`);
    } catch (failure) {
      if (failure.message !== "signed-out") error.textContent = failure.message;
    } finally {
      submit.disabled = false;
    }
  });
  const reset = modalBody.querySelector("[data-reset]");
  reset.addEventListener("click", () =>
    confirmRemove(reset, "Alle Gejagten wieder auf frei setzen?", async () => {
      await call("/api/game/reset", { method: "POST" });
      toast("Neue Runde: alle sind wieder frei.");
      showGame();
    })
  );
  const clear = modalBody.querySelector("[data-clear]");
  clear?.addEventListener("click", () =>
    confirmRemove(clear, "Alle Ereignisse löschen?", async () => {
      await call("/api/events", { method: "DELETE" });
      toast("Protokoll geleert.");
      showGame();
    })
  );
}

document.getElementById("openGame").addEventListener("click", () => {
  setMenu(false);
  showGame();
});

// Export for After Effects and others

const EXPORT_CHOICES = [
  ["jsx", "After Effects-Skript (.jsx)", "In AE: Datei › Skripte › Skriptdatei ausführen. Baut eine Komposition mit einem animierten Punkt, Pfad und Namen pro Person."],
  ["json", "JSON (Rohdaten)", "Alle Punkte mit Zeit, Koordinaten und Genauigkeit, dazu die Ereignisse. Für eigene Skripte und Plug-ins."],
  ["csv", "CSV (Tabelle)", "Eine Zeile pro Punkt, Semikolon getrennt, für Excel oder Numbers."],
  ["gpx", "GPX (GPS-Tracks)", "Für Google Earth, GPS-Programme und viele Karten-Plug-ins."],
  ["geojson", "GeoJSON", "Für QGIS, Mapbox, Kepler.gl und ähnliche Werkzeuge."],
];

// "2026-12-03T14:05" in local time, as datetime-local wants it.
function toLocalInput(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function showExport() {
  openModal("Export");
  note('<div class="spinner"></div>');
  let range;
  let users;
  try {
    [range, users] = await Promise.all([call("/api/export/range"), call("/api/users")]);
  } catch (error) {
    if (error.message !== "signed-out") note(`<strong>Export nicht möglich</strong>${esc(error.message)}`);
    return;
  }
  if (range.first == null) {
    note('<span class="empty__icon"><svg class="icon"><use href="#i-download" /></svg></span><strong>Noch keine Positionen</strong>Sobald Handys senden, lässt sich ihr Weg hier exportieren.');
    return;
  }
  users.sort((a, b) => (ROLE_ORDER[a.role] ?? 3) - (ROLE_ORDER[b.role] ?? 3) || (a.displayName || a.username).localeCompare(b.displayName || b.username, "de"));
  const people = users
    .map(
      (u) => `
      <label class="check">
        <input type="checkbox" name="user" value="${u.id}"${u.role === "crew" ? "" : " checked"} />
        <span>${esc(u.displayName || u.username)}</span>
        <span class="role-tag role-tag--${u.role === "hunted" && u.caughtAt != null ? "caught" : u.role}">${esc(ROLE_LABELS[u.role] ?? "Crew")}</span>
      </label>`
    )
    .join("");
  const end = Math.min(Date.now(), range.last + 60_000);
  const start = Math.max(range.first, end - 60 * 60_000);
  modalBody.innerHTML = `
    <form class="new-account export" id="exportForm" novalidate>
      <div class="export__range">
        <label class="field-label">Von<input class="select" name="from" type="datetime-local" value="${toLocalInput(start)}" /></label>
        <label class="field-label">Bis<input class="select" name="to" type="datetime-local" value="${toLocalInput(end + 60_000)}" /></label>
      </div>
      <div class="chips chips--wrap chips--presets">
        <button class="chip" type="button" data-span="15">Letzte 15 min</button>
        <button class="chip" type="button" data-span="60">Letzte Stunde</button>
        <button class="chip" type="button" data-span="today">Heute</button>
        <button class="chip" type="button" data-span="all">Alles</button>
      </div>
      <div class="field-label">Personen<div class="checks">${people}</div></div>
      <label class="field-label">Format
        <select class="select" name="format">${EXPORT_CHOICES.map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select>
      </label>
      <p class="hint" data-format-hint></p>
      <label class="field-label" data-map>Karte im Hintergrund
        <select class="select" name="map">
          <option value="none">Keine</option>
          <option value="light"${window.neopinTheme.get() === "light" ? " selected" : ""}>Hell</option>
          <option value="dark"${window.neopinTheme.get() === "dark" ? " selected" : ""}>Dunkel</option>
        </select>
      </label>
      <label class="field-label" data-map-resolution>Auflösung der Karte
        <select class="select" name="resolution">
          <option value="4k">4K (3840 × 2160)</option>
          <option value="8k">8K (7680 × 4320), schärfer beim Reinzoomen</option>
        </select>
      </label>
      <p class="hint" data-map-hint>Lädt eine ZIP mit dem Skript und dem Kartenbild. Punkte, Namen und Wege sind Formebenen und bleiben bei jedem Zoom scharf, die Karte ist ein Bild: Für starkes Reinzoomen 8K wählen. Entpacken, dann das Skript in After Effects ausführen: Die Karte liegt als unterste Ebene „Karte“ genau unter den Wegen. Das Bild von Hand in eine 16:9-Komposition gezogen? Mit Strg+Alt+F (An Komposition anpassen) passt es genau.</p>
      <div class="export__range">
        <label class="field-label">Punkt alle
          <span class="input-unit"><input class="select" name="interval" type="number" min="0" max="600" step="1" value="0" /><span>s</span></span>
        </label>
        <label class="field-label" data-scale>Zeitraffer
          <span class="input-unit"><input class="select" name="scale" type="number" min="0.01" max="3600" step="any" value="1" /><span>×</span></span>
        </label>
      </div>
      <p class="hint">„Punkt alle“ 0 nimmt jeden gespeicherten Punkt, z. B. 5 dünnt auf einen Punkt alle 5 s aus. Zeitraffer 10 heißt: 10 Sekunden echte Zeit sind 1 Sekunde in der Komposition.</p>
      <p class="form-error" role="alert"></p>
      <button class="btn" type="submit"><svg class="icon"><use href="#i-download" /></svg>Herunterladen</button>
    </form>`;
  const form = document.getElementById("exportForm");
  const error = form.querySelector(".form-error");
  const hint = form.querySelector("[data-format-hint]");
  const scaleField = form.querySelector("[data-scale]");
  const mapField = form.querySelector("[data-map]");
  const mapHint = form.querySelector("[data-map-hint]");
  const resolutionField = form.querySelector("[data-map-resolution]");
  const syncFormat = () => {
    const jsx = form.format.value === "jsx";
    hint.textContent = EXPORT_CHOICES.find(([value]) => value === form.format.value)?.[2] ?? "";
    scaleField.hidden = !jsx;
    mapField.hidden = !jsx;
    mapHint.hidden = !jsx || form.map.value === "none";
    resolutionField.hidden = mapHint.hidden;
  };
  form.format.addEventListener("change", syncFormat);
  form.map.addEventListener("change", syncFormat);
  syncFormat();
  form.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-span]");
    if (!chip) return;
    const now = Date.now();
    const span = chip.dataset.span;
    let from;
    if (span === "all") from = range.first;
    else if (span === "today") from = new Date().setHours(0, 0, 0, 0);
    else from = now - Number(span) * 60_000;
    form.from.value = toLocalInput(Math.max(from, range.first - 60_000));
    form.to.value = toLocalInput(now + 60_000);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const from = new Date(form.from.value).getTime();
    const to = new Date(form.to.value).getTime();
    if (!Number.isFinite(from) || !Number.isFinite(to)) return (error.textContent = "Wähle Anfang und Ende.");
    if (to <= from) return (error.textContent = "Das Ende muss nach dem Anfang liegen.");
    const ids = [...form.querySelectorAll("input[name=user]:checked")].map((input) => input.value);
    if (ids.length === 0) return (error.textContent = "Wähle mindestens eine Person.");
    const params = new URLSearchParams({ format: form.format.value, from: String(from), to: String(to), users: ids.join(",") });
    const interval = Number(form.interval.value);
    if (interval > 0) params.set("interval", String(interval));
    const scale = Number(form.scale.value);
    if (form.format.value === "jsx" && scale > 0 && scale !== 1) params.set("scale", String(scale));
    const submit = form.querySelector("[type=submit]");
    const label = submit.innerHTML;
    const busy = (text) => (submit.innerHTML = `<span class="spinner spinner--small"></span>${esc(text)}`);
    submit.disabled = true;
    error.textContent = "";
    try {
      const theme = form.format.value === "jsx" ? form.map.value : "none";
      if (theme === "none") {
        const { blob, name } = await fetchExport(params, `neopin.${form.format.value}`);
        saveBlob(blob, name);
        toast(`${name} heruntergeladen.`);
        return;
      }
      // With the map: the area of the composition from the JSON, rendered by the dashboard's map,
      // then the script that places the image, both in one ZIP.
      busy("Karte wird gezeichnet…");
      const jsonParams = new URLSearchParams(params);
      jsonParams.set("format", "json");
      jsonParams.delete("scale");
      const { blob: jsonBlob } = await fetchExport(jsonParams, "neopin.json");
      const { frame } = JSON.parse(await jsonBlob.text());
      if (!frame) throw new Error("In diesem Zeitraum gibt es keine Positionen.");
      const image = await renderAeMap(frame, theme, form.resolution.value);
      busy("ZIP wird gepackt…");
      const mapFile = `karte-${theme === "dark" ? "dunkel" : "hell"}.png`;
      params.set("mapFile", mapFile);
      params.set("mapTheme", theme);
      params.set("mapWest", String(image.west));
      params.set("mapEast", String(image.east));
      params.set("mapNorth", String(image.north));
      params.set("mapSouth", String(image.south));
      const script = await fetchExport(params, "neopin.jsx");
      const zip = aeZip([
        { name: script.name, bytes: new Uint8Array(await script.blob.arrayBuffer()) },
        { name: mapFile, bytes: new Uint8Array(await image.blob.arrayBuffer()) },
      ]);
      const name = script.name.replace(/\.jsx$/, "") + ".zip";
      saveBlob(zip, name);
      toast(`${name} heruntergeladen. Erst entpacken, dann das Skript ausführen.`);
    } catch (failure) {
      if (failure.message !== "signed-out") error.textContent = failure.message;
    } finally {
      submit.innerHTML = label;
      submit.disabled = false;
    }
  });
}

// One export file from the server, with the name it gives it.
async function fetchExport(params, fallbackName) {
  const response = await fetch(`/api/export?${params}`);
  if (response.status === 401) {
    window.location.href = "/login";
    throw new Error("signed-out");
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "Der Export ist fehlgeschlagen.");
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  return { blob: await response.blob(), name };
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

document.getElementById("openExport").addEventListener("click", () => {
  setMenu(false);
  showExport();
});

renderSound();
renderBell();
renderChips();
renderFreeCount();

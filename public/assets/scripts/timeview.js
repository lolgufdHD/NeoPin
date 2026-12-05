// Time view: the paths of the chosen devices over a time range, and where each of them was at the
// moment the slider points to. The live pins, popups and proximity lines step aside meanwhile.

const TV_SOURCE = "timeview";
const TV_LAYERS = ["timeview-full", "timeview-done"];
const TV_LIVE_LAYERS = ["proximity-glow", "proximity-line", "proximity-label"];
// Fixes further apart than this are not joined by a guess: the device stays where it was last seen.
const TV_GAP_MS = 2 * 60_000;
// Seen longer ago than this, a device shows dimmed with the time it was last seen.
const TV_STALE_MS = 2 * 60_000;
const TV_SPEEDS = [1, 10, 60, 300, 1200];
const TV_RANGES = [
  ["15m", "Letzte 15 Minuten"],
  ["1h", "Letzte Stunde"],
  ["3h", "Letzte 3 Stunden"],
  ["today", "Heute"],
  ["yesterday", "Gestern"],
  ["24h", "Letzte 24 Stunden"],
  ["custom", "Eigener Zeitraum"],
];

const tvPanel = document.getElementById("timeview");
const tvButton = document.getElementById("timeButton");
const tvPickerButton = document.getElementById("tvPickerButton");
const tvPickerMenu = document.getElementById("tvPickerMenu");
const tvPickerText = document.getElementById("tvPickerText");
const tvPickerDots = document.getElementById("tvPickerDots");
const tvRange = document.getElementById("tvRange");
const tvCustom = document.getElementById("tvCustom");
const tvFrom = document.getElementById("tvFrom");
const tvTo = document.getElementById("tvTo");
const tvSlider = document.getElementById("tvSlider");
const tvTime = document.getElementById("tvTime");
const tvStart = document.getElementById("tvStart");
const tvEnd = document.getElementById("tvEnd");
const tvPlay = document.getElementById("tvPlay");
const tvSpeed = document.getElementById("tvSpeed");
const tvNote = document.getElementById("tvNote");

const tv = {
  open: false,
  // The range asked for, and the part of it with fixes in it, which the slider spans.
  from: 0,
  to: 0,
  start: 0,
  end: 0,
  // What /api/timeline/devices gave for the range, players first.
  devices: [],
  // Keys of the chosen devices. Null until the first range loaded, which then chooses the players.
  chosen: null,
  // key -> [[ms, lat, lon, accuracy], ...], for the current range.
  tracks: new Map(),
  time: 0,
  markers: new Map(),
  playing: false,
  speed: 60,
  frame: 0,
  lastTick: 0,
  // Only the newest load may draw, an older answer arriving late is dropped.
  loads: 0,
};

const tvKey = (d) => `${d.userId}:${d.deviceId}`;

tvRange.innerHTML = TV_RANGES.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
tvRange.value = "today";
tvSpeed.innerHTML = TV_SPEEDS.map((s) => `<option value="${s}">${s}×</option>`).join("");
tvSpeed.value = String(tv.speed);

// Times

const tvPad = (n) => String(n).padStart(2, "0");
const tvClock = (ms) => {
  const d = new Date(ms);
  return `${tvPad(d.getHours())}:${tvPad(d.getMinutes())}:${tvPad(d.getSeconds())}`;
};
const tvDay = (ms) => new Date(ms).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
const tvSameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
// With the date where the range covers more than one day or is not today.
const tvStamp = (ms) => (tvSameDay(tv.start, tv.end) && tvSameDay(ms, Date.now()) ? tvClock(ms) : `${tvDay(ms)} ${tvClock(ms)}`);

function tvLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${tvPad(d.getMonth() + 1)}-${tvPad(d.getDate())}T${tvPad(d.getHours())}:${tvPad(d.getMinutes())}`;
}

// [from, to] in ms for the chosen range, null for a custom one that is not filled in right.
function tvRangeTimes() {
  const now = Date.now();
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  switch (tvRange.value) {
    case "15m":
      return [now - 15 * 60_000, now];
    case "1h":
      return [now - 60 * 60_000, now];
    case "3h":
      return [now - 3 * 60 * 60_000, now];
    case "24h":
      return [now - 24 * 60 * 60_000, now];
    case "yesterday": {
      const start = new Date(midnight);
      start.setDate(start.getDate() - 1);
      return [start.getTime(), midnight.getTime()];
    }
    case "custom": {
      const from = new Date(tvFrom.value).getTime();
      const to = new Date(tvTo.value).getTime();
      return Number.isFinite(from) && Number.isFinite(to) && to > from ? [from, to] : null;
    }
    default:
      return [midnight.getTime(), now];
  }
}

// Where a device was at time t: between two close fixes the way between them, after a gap or
// after the last fix the spot it was last seen at. Null before its first fix.
function tvPositionAt(points, t) {
  if (!points?.length || t < points[0][0]) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  const p = points[lo];
  const n = points[lo + 1];
  if (n && n[0] - p[0] <= TV_GAP_MS) {
    const f = (t - p[0]) / (n[0] - p[0]);
    return { index: lo, lat: p[1] + (n[1] - p[1]) * f, lng: p[2] + (n[2] - p[2]) * f, seen: t, stale: false };
  }
  return { index: lo, lat: p[1], lng: p[2], seen: p[0], stale: t - p[0] > TV_STALE_MS };
}

// The map

function tvChosenDevices() {
  return tv.devices.filter((d) => tv.chosen?.has(tvKey(d)));
}

function tvGeoJson() {
  const features = [];
  if (!tv.open) return { type: "FeatureCollection", features };
  for (const device of tvChosenDevices()) {
    const points = tv.tracks.get(tvKey(device));
    if (!points?.length) continue;
    const line = points.map((p) => [p[2], p[1]]);
    if (line.length > 1) {
      features.push({ type: "Feature", properties: { color: device.color, part: "full" }, geometry: { type: "LineString", coordinates: line } });
    }
    const at = tvPositionAt(points, tv.time);
    if (!at) continue;
    const done = line.slice(0, at.index + 1);
    if (!at.stale && at.seen !== points[at.index][0]) done.push([at.lng, at.lat]);
    if (done.length > 1) {
      features.push({ type: "Feature", properties: { color: device.color, part: "done" }, geometry: { type: "LineString", coordinates: done } });
    }
  }
  return { type: "FeatureCollection", features };
}

// The style swap (light and dark) drops every source, style.load puts the layers back.
function tvAddLayers() {
  if (map.getSource(TV_SOURCE)) return;
  map.addSource(TV_SOURCE, { type: "geojson", data: tvGeoJson() });
  map.addLayer({
    id: "timeview-full",
    type: "line",
    source: TV_SOURCE,
    filter: ["==", ["get", "part"], "full"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 3, "line-opacity": 0.28 },
  });
  map.addLayer({
    id: "timeview-done",
    type: "line",
    source: TV_SOURCE,
    filter: ["==", ["get", "part"], "done"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 4.5, "line-opacity": 0.95 },
  });
}

function tvShowLiveLayers(visible) {
  for (const id of TV_LIVE_LAYERS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  }
}

map.on("style.load", () => {
  try {
    tvAddLayers();
    if (tv.open) tvShowLiveLayers(false);
  } catch {
    // The style is still settling; the next style.load tries again.
  }
});
if (map.isStyleLoaded()) tvAddLayers();

function tvMarkerHtml(device, at) {
  const live = allDevices.find((d) => keyOf(d) === tvKey(device));
  const face = live?.avatarUrl ? `<img src="${esc(live.avatarUrl)}" alt="" decoding="async" />` : esc(initials(device.name));
  const when = at.stale ? `zuletzt ${tvStamp(at.seen)}` : device.deviceId;
  return `<span class="tv-pin__dot">${face}</span><span class="tv-pin__label"><strong>${esc(device.name)}</strong><span>${esc(when)}</span></span>`;
}

function tvDraw() {
  map.getSource(TV_SOURCE)?.setData(tvGeoJson());
  const seen = new Set();
  if (tv.open) {
    for (const device of tvChosenDevices()) {
      const key = tvKey(device);
      const at = tvPositionAt(tv.tracks.get(key), tv.time);
      if (!at) continue;
      seen.add(key);
      let entry = tv.markers.get(key);
      if (!entry) {
        const el = document.createElement("div");
        el.className = "tv-pin";
        el.style.setProperty("--tv-color", device.color);
        entry = { el, html: "", marker: new maplibregl.Marker({ element: el, anchor: "left", offset: [-14, 0], ...UPRIGHT }).setLngLat([at.lng, at.lat]).addTo(map) };
        tv.markers.set(key, entry);
      }
      entry.marker.setLngLat([at.lng, at.lat]);
      entry.el.classList.toggle("is-stale", at.stale);
      const html = tvMarkerHtml(device, at);
      if (html !== entry.html) {
        entry.el.innerHTML = html;
        entry.html = html;
      }
    }
  }
  for (const [key, entry] of tv.markers) {
    if (!seen.has(key)) {
      entry.marker.remove();
      tv.markers.delete(key);
    }
  }
}

function tvFit() {
  const points = tvChosenDevices().flatMap((d) => tv.tracks.get(tvKey(d)) ?? []);
  if (points.length === 0) return;
  const bounds = points.reduce((b, p) => b.extend([p[2], p[1]]), new maplibregl.LngLatBounds([points[0][2], points[0][1]], [points[0][2], points[0][1]]));
  const bottom = tvPanel.offsetHeight + 50;
  fitBoundsTo(bounds, { top: 110, bottom, left: 60, right: 90 }, 700, 17);
}

// The slider and its clock

function tvRenderSlider() {
  const empty = tv.end <= tv.start;
  tvSlider.disabled = empty;
  tvPlay.disabled = empty;
  tvSlider.min = String(tv.start);
  tvSlider.max = String(tv.end);
  tvSlider.value = String(tv.time);
  tvStart.textContent = empty ? "" : tvStamp(tv.start);
  tvEnd.textContent = empty ? "" : tvStamp(tv.end);
  tvRenderTime();
}

// The time rides above the thumb. The thumb's own width (18 px) keeps it from the track's ends.
function tvRenderTime() {
  const span = tv.end - tv.start;
  const share = span > 0 ? (tv.time - tv.start) / span : 0;
  tvTime.textContent = span > 0 ? tvStamp(tv.time) : "–";
  tvTime.style.left = `calc(${share * 100}% + ${(0.5 - share) * 18}px)`;
}

function tvSetTime(time) {
  tv.time = Math.min(tv.end, Math.max(tv.start, time));
  tvSlider.value = String(tv.time);
  tvRenderTime();
  tvDraw();
}

tvSlider.addEventListener("input", () => {
  tvSetTime(Number(tvSlider.value));
});

// Playing

function tvSetPlaying(playing) {
  tv.playing = playing;
  tvPlay.dataset.playing = String(playing);
  tvPlay.setAttribute("aria-label", playing ? "Anhalten" : "Abspielen");
  tvPlay.title = playing ? "Anhalten" : "Abspielen";
  cancelAnimationFrame(tv.frame);
  if (!playing) return;
  if (tv.time >= tv.end) tvSetTime(tv.start);
  tv.lastTick = performance.now();
  const tick = (now) => {
    tvSetTime(tv.time + (now - tv.lastTick) * tv.speed);
    tv.lastTick = now;
    if (tv.time >= tv.end) return tvSetPlaying(false);
    tv.frame = requestAnimationFrame(tick);
  };
  tv.frame = requestAnimationFrame(tick);
}

tvPlay.addEventListener("click", () => tvSetPlaying(!tv.playing));
tvSpeed.addEventListener("change", () => (tv.speed = Number(tvSpeed.value)));

// The device picker

function tvRenderPicker() {
  const chosen = tvChosenDevices();
  tvPickerText.textContent =
    tv.devices.length === 0
      ? "Keine Geräte im Zeitraum"
      : chosen.length === 0
        ? "Geräte wählen"
        : chosen.length === 1
          ? `${chosen[0].name} · ${chosen[0].deviceId}`
          : `${chosen.length} Geräte`;
  tvPickerDots.innerHTML = chosen
    .slice(0, 5)
    .map((d) => `<span style="background:${esc(d.color)}"></span>`)
    .join("");

  if (tv.devices.length === 0) {
    tvPickerMenu.innerHTML = `<p class="tv-picker__empty">In diesem Zeitraum hat kein Gerät eine Position gesendet.</p>`;
    return;
  }
  const rows = tv.devices
    .map((d) => {
      const role = d.role === "hunted" && d.caughtAt != null ? "caught" : d.role;
      return `
      <label class="check tv-picker__row">
        <input type="checkbox" value="${esc(tvKey(d))}"${tv.chosen?.has(tvKey(d)) ? " checked" : ""} />
        <span class="tv-picker__swatch" style="background:${esc(d.color)}"></span>
        <span class="tv-picker__name"><strong>${esc(d.name)}</strong><small>${esc(d.deviceId)} · ${d.count} Punkte</small></span>
        <span class="role-tag role-tag--${role}">${esc(d.roleLabel)}</span>
      </label>`;
    })
    .join("");
  tvPickerMenu.innerHTML = `
    <div class="tv-picker__all">
      <button class="chip" type="button" data-pick="all">Alle</button>
      <button class="chip" type="button" data-pick="players">Nur Spieler</button>
      <button class="chip" type="button" data-pick="none">Keine</button>
    </div>
    <div class="checks tv-picker__list">${rows}</div>`;
}

function tvSetMenu(open) {
  tvPickerMenu.hidden = !open;
  tvPickerButton.setAttribute("aria-expanded", String(open));
}

tvPickerButton.addEventListener("click", () => tvSetMenu(tvPickerMenu.hidden));

tvPickerMenu.addEventListener("change", (event) => {
  const box = event.target.closest("input[type=checkbox]");
  if (!box) return;
  if (box.checked) tv.chosen.add(box.value);
  else tv.chosen.delete(box.value);
  tvChosenChanged();
});

tvPickerMenu.addEventListener("click", (event) => {
  const pick = event.target.closest("[data-pick]")?.dataset.pick;
  if (!pick) return;
  const keys = tv.devices.filter((d) => pick === "all" || (pick === "players" && d.role !== "crew")).map(tvKey);
  tv.chosen = new Set(keys);
  tvRenderPicker();
  tvChosenChanged();
});

document.addEventListener("click", (event) => {
  if (!tvPickerMenu.hidden && !event.target.closest("#tvPicker")) tvSetMenu(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !tvPickerMenu.hidden) {
    tvSetMenu(false);
    tvPickerButton.focus();
  }
});

async function tvChosenChanged() {
  tvRenderPicker();
  const fitAfter = [...tv.chosen].some((key) => !tv.tracks.has(key));
  await tvLoadTracks();
  if (fitAfter) tvFit();
}

// Loading

function tvSetNote(text) {
  tvNote.textContent = text ?? "";
  tvNote.hidden = !text;
}

// The paths of the chosen devices that are not loaded yet.
async function tvLoadTracks() {
  const load = tv.loads;
  const missing = tvChosenDevices().filter((d) => !tv.tracks.has(tvKey(d)));
  if (missing.length) {
    try {
      const tracks = await call("/api/timeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: tv.from, to: tv.to, devices: missing.map(({ userId, deviceId }) => ({ userId, deviceId })) }),
      });
      if (load !== tv.loads) return;
      for (const track of tracks) tv.tracks.set(tvKey(track), track.points);
    } catch (error) {
      if (error.message !== "signed-out") tvSetNote(error.message);
      return;
    }
  }
  tvDraw();
}

async function tvLoadRange({ keepTime = false } = {}) {
  const times = tvRangeTimes();
  if (!times) return tvSetNote("Wähle Anfang und Ende, das Ende nach dem Anfang.");
  const load = ++tv.loads;
  tvSetPlaying(false);
  tvSetNote("");
  const [from, to] = times;
  let devices;
  try {
    devices = await call(`/api/timeline/devices?from=${Math.floor(from)}&to=${Math.ceil(to)}`);
  } catch (error) {
    if (error.message !== "signed-out" && load === tv.loads) tvSetNote(error.message);
    return;
  }
  if (load !== tv.loads) return;
  const wasAt = tv.time;
  tv.from = from;
  tv.to = to;
  // The slider leaves out the empty hours: from a minute before the first fix of anyone in the
  // range to a minute after the last one.
  tv.start = devices.length ? Math.max(from, Math.min(...devices.map((d) => d.first)) - 60_000) : from;
  tv.end = devices.length ? Math.min(to, Math.max(...devices.map((d) => d.last)) + 60_000) : from;
  tv.devices = devices;
  tv.tracks = new Map();
  const known = new Set(devices.map(tvKey));
  if (tv.chosen === null) {
    // The first time: the players, or everyone if only the crew sent something.
    const players = devices.filter((d) => d.role !== "crew");
    tv.chosen = new Set((players.length ? players : devices).map(tvKey));
  } else {
    tv.chosen = new Set([...tv.chosen].filter((key) => known.has(key)));
  }
  // A fresh range starts at its end, the latest moment; reloading keeps the moment.
  tv.time = keepTime && wasAt >= tv.start && wasAt <= tv.end ? wasAt : tv.end;
  tvRenderPicker();
  tvRenderSlider();
  if (devices.length === 0) tvSetNote("In diesem Zeitraum gibt es keine Positionen. Wähle einen anderen Zeitraum.");
  await tvLoadTracks();
  if (load === tv.loads) tvFit();
}

tvRange.addEventListener("change", () => {
  const custom = tvRange.value === "custom";
  tvCustom.hidden = !custom;
  if (custom && !tvFrom.value) {
    tvFrom.value = tvLocalInput(tv.from || Date.now() - 60 * 60_000);
    tvTo.value = tvLocalInput(tv.to || Date.now());
  }
  tvLoadRange();
});
tvFrom.addEventListener("change", () => tvLoadRange());
tvTo.addEventListener("change", () => tvLoadRange());
document.getElementById("tvReload").addEventListener("click", () => tvLoadRange({ keepTime: true }));

// Open and close

function tvSetOpen(open) {
  if (open === tv.open) return;
  tv.open = open;
  tvPanel.hidden = !open;
  tvButton.setAttribute("aria-pressed", String(open));
  document.body.classList.toggle("is-timeline", open);
  tvShowLiveLayers(!open);
  if (open) {
    tvLoadRange();
  } else {
    tv.loads++;
    tvSetPlaying(false);
    tvSetMenu(false);
    tvDraw();
  }
}

tvButton.addEventListener("click", () => tvSetOpen(!tv.open));
document.getElementById("tvClose").addEventListener("click", () => tvSetOpen(false));

// The bar's height, so the map's zoom buttons stay above it.
new ResizeObserver(() => document.documentElement.style.setProperty("--tv-height", `${tvPanel.offsetHeight + 16}px`)).observe(tvPanel);

import { getUser, publicUser } from "./accounts.js";
import { allDevicesBetween, devicesBetween, positionsBetween } from "./history.js";
import { listEvents } from "./game.js";

// The movement of a shoot as files: an After Effects script that builds the animation, and the
// raw tracks as JSON, CSV, GPX and GeoJSON for everything else (GEOlayers in AE reads GeoJSON).

export const EXPORT_FORMATS = ["jsx", "json", "csv", "gpx", "geojson"];

const ROLE_LABELS = { hunter: "Jäger", hunted: "Gejagt", crew: "Crew" };
// Hunters in reds, the hunted in blues and greens, the crew in greys; each person a shade of their own.
const PALETTES = {
  hunter: ["#d3171e", "#f0642b", "#b3125c", "#ff8a80", "#8c1d18"],
  hunted: ["#2f7de1", "#1fb5a8", "#4caf50", "#7e57c2", "#00a0e9"],
  crew: ["#8d99ae", "#5c677d", "#b0bac9"],
};

const rgb = (hex) => [1, 3, 5].map((i) => Math.round((parseInt(hex.slice(i, i + 2), 16) / 255) * 1000) / 1000);

// Keeps at most one fix per `intervalMs` (0 keeps all), always the first and the last one.
function thin(points, intervalMs) {
  if (!intervalMs || points.length < 3) return points;
  const kept = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    if (points[i].ts - kept[kept.length - 1].ts >= intervalMs) kept.push(points[i]);
  }
  kept.push(points[points.length - 1]);
  return kept;
}

// The tracks of these people between from and to (ms). Each person is one track, from the
// device that reported most in that time. intervalMs thins the fixes out.
export function buildExport({ userIds, from, to, intervalMs = 0 }) {
  const counters = { hunter: 0, hunted: 0, crew: 0 };
  const people = [];
  for (const id of userIds) {
    const user = publicUser(getUser(id));
    if (!user) continue;
    const device = devicesBetween(id, from, to)[0];
    const fixes = device ? thin(positionsBetween(id, device.deviceId, from, to), intervalMs) : [];
    const palette = PALETTES[user.role] ?? PALETTES.crew;
    const color = palette[counters[user.role]++ % palette.length];
    people.push({
      userId: user.id,
      name: user.displayName,
      username: user.username,
      role: user.role,
      roleLabel: ROLE_LABELS[user.role] ?? user.role,
      color,
      deviceId: device?.deviceId ?? null,
      caughtAt: user.caughtAt,
      // [ms since the epoch, latitude, longitude, accuracy in m or null]
      points: fixes.map((p) => [p.ts, round(p.lat, 7), round(p.lon, 7), p.accuracy == null ? null : Math.round(p.accuracy)]),
    });
  }
  const wanted = new Set(userIds);
  const events = listEvents({ from, to, limit: 10_000 })
    .filter((e) => e.userId === null || wanted.has(e.userId) || wanted.has(e.otherId))
    .reverse();
  const bounds = boundsOf(people);
  return { title: title(from), from, to, bounds, frame: frameOf(bounds), people, events };
}

// The area the After Effects composition shows with the script's default size and margin, in
// Web Mercator like the script. The dashboard renders the background map for exactly this area.
export const FRAME = { width: 1920, height: 1080, margin: 0.08 };
const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const unmercY = (y) => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - 2 * Math.PI * y));

export function frameOf(bounds, { width, height, margin } = FRAME) {
  if (!bounds) return null;
  const x0 = mercX(bounds.west);
  const y0 = mercY(bounds.north);
  const w = Math.max(mercX(bounds.east) - x0, 1e-9);
  const h = Math.max(mercY(bounds.south) - y0, 1e-9);
  const edge = Math.min(width, height) * margin;
  const scale = Math.min((width - 2 * edge) / w, (height - 2 * edge) / h);
  const offX = (width - w * scale) / 2;
  const offY = (height - h * scale) / 2;
  return {
    width,
    height,
    west: (x0 - offX / scale) * 360 - 180,
    east: (x0 + (width - offX) / scale) * 360 - 180,
    north: unmercY(y0 - offY / scale),
    south: unmercY(y0 + (height - offY) / scale),
  };
}

// The time view in the dashboard: which devices reported in a range, and their paths.

const ROLE_ORDER = { hunted: 0, hunter: 1, crew: 2 };
// A longer path is thinned to about this many points, more only slows the map down.
export const TIMELINE_MAX_POINTS = 4_000;

// Every device with fixes between from and to, players first, each with a colour of its own in the
// palette of its owner's role.
export function timelineDevices(from, to) {
  const devices = [];
  for (const row of allDevicesBetween(from, to)) {
    const user = publicUser(getUser(row.userId));
    if (!user) continue;
    devices.push({ ...row, name: user.displayName, username: user.username, role: user.role, caughtAt: user.caughtAt });
  }
  devices.sort(
    (a, b) =>
      (ROLE_ORDER[a.role] ?? 3) - (ROLE_ORDER[b.role] ?? 3) ||
      a.name.localeCompare(b.name, "de") ||
      a.deviceId.localeCompare(b.deviceId, "de")
  );
  const counters = {};
  return devices.map((d) => {
    const palette = PALETTES[d.role] ?? PALETTES.crew;
    const index = counters[d.role] ?? 0;
    counters[d.role] = index + 1;
    return { ...d, roleLabel: ROLE_LABELS[d.role] ?? d.role, color: palette[index % palette.length] };
  });
}

// The paths of these devices ({ userId, deviceId }) between from and to, as [ms, lat, lon, accuracy].
export function timelineTracks(devices, from, to) {
  const intervalMs = Math.floor((to - from) / TIMELINE_MAX_POINTS);
  return devices.map(({ userId, deviceId }) => {
    let fixes = positionsBetween(userId, deviceId, from, to);
    if (fixes.length > TIMELINE_MAX_POINTS) fixes = thin(fixes, intervalMs);
    return {
      userId,
      deviceId,
      points: fixes.map((p) => [p.ts, round(p.lat, 7), round(p.lon, 7), p.accuracy == null ? null : Math.round(p.accuracy)]),
    };
  });
}

const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

function boundsOf(people) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const person of people) {
    for (const [, lat, lon] of person.points) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  return Number.isFinite(west) ? { west, south, east, north } : null;
}

const pad = (n) => String(n).padStart(2, "0");
const localStamp = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const title = (from) => `NeoPin ${localStamp(from)}`;
export const exportFileName = (data, format) => `neopin-${localStamp(data.from).replace(/[ :]/g, "-")}.${format === "geojson" ? "geojson" : format}`;

const eventText = (e) => {
  if (e.type === "caught") return `${e.userName ?? "?"} gefasst`;
  if (e.type === "released") return `${e.userName ?? "?"} wieder frei`;
  if (e.type === "proximity") return `${e.otherName ?? "?"} → ${e.userName ?? "?"}: ${e.distanceM ?? "?"} m`;
  if (e.type === "message") return `Nachricht: ${e.text ?? ""}`;
  return e.type;
};

// CSV with a semicolon, as German Excel opens it without asking.
function toCsv(data) {
  const lines = ["zeit_iso;zeit_ms;sekunde;person;benutzer;rolle;breite;laenge;genauigkeit_m"];
  const cell = (v) => {
    const s = v == null ? "" : String(v);
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [];
  for (const p of data.people) {
    for (const [ts, lat, lon, acc] of p.points) rows.push([ts, p, lat, lon, acc]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  for (const [ts, p, lat, lon, acc] of rows) {
    lines.push(
      [new Date(ts).toISOString(), ts, ((ts - data.from) / 1000).toFixed(1), p.name, p.username, p.roleLabel, lat, lon, acc].map(cell).join(";")
    );
  }
  return lines.join("\r\n") + "\r\n";
}

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

function toGpx(data) {
  const tracks = data.people
    .filter((p) => p.points.length)
    .map(
      (p) => `  <trk>
    <name>${xml(p.name)}</name>
    <type>${xml(p.roleLabel)}</type>
    <trkseg>
${p.points.map(([ts, lat, lon]) => `      <trkpt lat="${lat}" lon="${lon}"><time>${new Date(ts).toISOString()}</time></trkpt>`).join("\n")}
    </trkseg>
  </trk>`
    )
    .join("\n");
  const waypoints = data.events
    .map((e) => {
      const at = positionAt(data, e);
      return at
        ? `  <wpt lat="${at[0]}" lon="${at[1]}"><time>${new Date(e.ts).toISOString()}</time><name>${xml(eventText(e))}</name></wpt>`
        : null;
    })
    .filter(Boolean)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="NeoPin" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xml(data.title)}</name><time>${new Date(data.from).toISOString()}</time></metadata>
${waypoints}${waypoints ? "\n" : ""}${tracks}
</gpx>
`;
}

// Where the person an event is about was at that moment, [lat, lon], or null.
function positionAt(data, event) {
  const person = data.people.find((p) => p.userId === event.userId);
  if (!person || person.points.length === 0) return null;
  let best = person.points[0];
  for (const point of person.points) {
    if (Math.abs(point[0] - event.ts) < Math.abs(best[0] - event.ts)) best = point;
  }
  return [best[1], best[2]];
}

function toGeoJson(data) {
  const features = data.people
    .filter((p) => p.points.length)
    .map((p) => ({
      type: "Feature",
      properties: {
        name: p.name,
        role: p.role,
        roleLabel: p.roleLabel,
        color: p.color,
        stroke: p.color,
        // The time of every vertex, ms since the epoch, in the order of the coordinates.
        times: p.points.map((pt) => pt[0]),
        start: new Date(p.points[0][0]).toISOString(),
        end: new Date(p.points[p.points.length - 1][0]).toISOString(),
      },
      geometry: { type: "LineString", coordinates: p.points.map(([, lat, lon]) => [lon, lat]) },
    }));
  for (const e of data.events) {
    const at = positionAt(data, e);
    if (!at) continue;
    features.push({
      type: "Feature",
      properties: { name: eventText(e), event: e.type, time: new Date(e.ts).toISOString() },
      geometry: { type: "Point", coordinates: [at[1], at[0]] },
    });
  }
  return JSON.stringify({ type: "FeatureCollection", name: data.title, features }, null, 1);
}

// ExtendScript is ES3: the data goes in as a literal, everything outside ASCII escaped.
const literal = (value) => JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

// map: the background image the dashboard rendered, { file, west, east, north, south }, or null.
function toJsx(data, { timeScale = 1, map = null } = {}) {
  const payload = {
    title: data.title,
    from: data.from,
    to: data.to,
    bounds: data.bounds,
    people: data.people
      .filter((p) => p.points.length)
      .map((p) => ({ name: p.name, role: p.roleLabel, color: rgb(p.color), points: p.points.map(([ts, lat, lon]) => [ts, lat, lon]) })),
    events: data.events.map((e) => ({ ts: e.ts, text: eventText(e), person: e.userName })),
    map,
  };
  // A byte order mark, so After Effects reads the umlauts in the comments and messages right.
  return `﻿${JSX_TEMPLATE.replace("__TIME_SCALE__", String(timeScale)).replace("__DATA__", () => literal(payload))}`;
}

export function renderExport(data, format, options = {}) {
  if (format === "json") return { body: JSON.stringify(data, null, 1), type: "application/json; charset=utf-8" };
  if (format === "csv") return { body: `﻿${toCsv(data)}`, type: "text/csv; charset=utf-8" };
  if (format === "gpx") return { body: toGpx(data), type: "application/gpx+xml; charset=utf-8" };
  if (format === "geojson") return { body: toGeoJson(data), type: "application/geo+json; charset=utf-8" };
  return { body: toJsx(data, options), type: "application/javascript; charset=utf-8" };
}

const JSX_TEMPLATE = `// NeoPin -> After Effects
//
// In After Effects: Datei > Skripts > Skriptdatei ausführen ... und diese Datei wählen.
// Das Skript legt eine neue Komposition an: pro Person eine Ebene mit Positions-Keyframes
// (ein Punkt mit Namen) und eine Ebene mit dem Weg, der sich über "Pfade trimmen" mitzeichnet.
// "Gefasst", Abstandswarnungen und Nachrichten stehen als Marker auf der Ebene "Ereignisse".
//
// Die Karte ist Web-Mercator (wie Google Maps, OpenStreetMap und GEOlayers). Die Ecken der
// Komposition stehen im Kommentar der Komposition, damit lässt sich ein Kartenbild ausrichten.
// Kam das Skript mit Karte (ZIP aus dem Dashboard), liegt das Kartenbild neben dieser Datei: das
// Skript legt es als unterste Ebene "Karte" passend unter die Wege. Erst die ZIP entpacken.

(function () {
  // ---- Einstellungen: hier anpassen, dann das Skript ausführen ----
  var COMP_WIDTH = 1920;
  var COMP_HEIGHT = 1080;
  var FPS = 25;
  // Sekunden Echtzeit pro Sekunde in der Komposition: 1 = Echtzeit, 60 = eine Minute pro Sekunde.
  var TIME_SCALE = __TIME_SCALE__;
  // Rand um alle Wege, als Anteil der kürzeren Seite.
  var MARGIN = 0.08;
  var DOT_SIZE = 26;
  var PATH_WIDTH = 6;
  var DRAW_PATHS = true;
  var LABELS = true;
  // -----------------------------------------------------------------

  var DATA = __DATA__;

  if (!DATA.bounds || DATA.people.length === 0) {
    alert("In diesem Zeitraum gibt es keine Positionen.");
    return;
  }

  function mercX(lon) {
    return (lon + 180) / 360;
  }
  function mercY(lat) {
    var s = Math.sin((lat * Math.PI) / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  }
  function unmercY(y) {
    var n = Math.PI - 2 * Math.PI * y;
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  var b = DATA.bounds;
  var x0 = mercX(b.west), x1 = mercX(b.east), y0 = mercY(b.north), y1 = mercY(b.south);
  var w = Math.max(x1 - x0, 1e-9), h = Math.max(y1 - y0, 1e-9);
  var margin = Math.min(COMP_WIDTH, COMP_HEIGHT) * MARGIN;
  var scale = Math.min((COMP_WIDTH - 2 * margin) / w, (COMP_HEIGHT - 2 * margin) / h);
  var offX = (COMP_WIDTH - w * scale) / 2;
  var offY = (COMP_HEIGHT - h * scale) / 2;

  function project(lat, lon) {
    return [offX + (mercX(lon) - x0) * scale, offY + (mercY(lat) - y0) * scale];
  }
  function compTime(ts) {
    return (ts - DATA.from) / 1000 / TIME_SCALE;
  }

  var duration = Math.max(compTime(DATA.to), 1);
  if (duration > 10800) {
    alert("Die Komposition wäre länger als 3 Stunden. Bitte TIME_SCALE oben im Skript erhöhen (z.B. auf " + Math.ceil((DATA.to - DATA.from) / 1000 / 10800) + ").");
    return;
  }

  app.beginUndoGroup("NeoPin Bewegung");
  var comp = app.project.items.addComp(DATA.title, COMP_WIDTH, COMP_HEIGHT, 1, duration, FPS);
  var westLon = x0 - offX / scale, eastLon = x0 + (COMP_WIDTH - offX) / scale;
  var northY = y0 - offY / scale, southY = y0 + (COMP_HEIGHT - offY) / scale;
  comp.comment =
    "NeoPin, Web-Mercator. Ecken der Komposition: oben links " +
    unmercY(northY).toFixed(6) + ", " + (westLon * 360 - 180).toFixed(6) +
    " / unten rechts " + unmercY(southY).toFixed(6) + ", " + (eastLon * 360 - 180).toFixed(6) +
    ". Start " + new Date(DATA.from).toString() + ", Zeitfaktor " + TIME_SCALE;

  function addGroup(layer) {
    return layer.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  }

  for (var i = DATA.people.length - 1; i >= 0; i--) {
    var person = DATA.people[i];
    var times = [];
    var values = [];
    var positions = [];
    var lastT = -1;
    for (var j = 0; j < person.points.length; j++) {
      var p = person.points[j];
      var t = compTime(p[0]);
      // One key per frame at most: AE wants the times strictly increasing.
      if (t - lastT < 1 / FPS) continue;
      var xy = project(p[1], p[2]);
      times.push(t);
      values.push(xy);
      positions.push([xy[0], xy[1], 0]);
      lastT = t;
    }
    if (times.length === 0) continue;

    if (DRAW_PATHS && values.length > 1) {
      var pathLayer = comp.layers.addShape();
      pathLayer.name = person.name + " (Weg)";
      pathLayer.property("ADBE Transform Group").property("ADBE Position").setValue([0, 0]);
      var group = addGroup(pathLayer);
      var contents = group.property("ADBE Vectors Group");
      var step = Math.max(1, Math.ceil(values.length / 1500));
      var vertices = [];
      var vertexTimes = [];
      for (var k = 0; k < values.length; k += step) {
        vertices.push(values[k]);
        vertexTimes.push(times[k]);
      }
      if (vertexTimes[vertexTimes.length - 1] !== times[times.length - 1]) {
        vertices.push(values[values.length - 1]);
        vertexTimes.push(times[times.length - 1]);
      }
      var shape = new Shape();
      shape.vertices = vertices;
      shape.closed = false;
      contents.addProperty("ADBE Vector Shape - Group").property("ADBE Vector Shape").setValue(shape);
      // The way draws itself as the person moves: the trim follows the length walked so far.
      var trim = contents.addProperty("ADBE Vector Filter - Trim");
      var total = 0;
      var lengths = [0];
      for (var m = 1; m < vertices.length; m++) {
        var dx = vertices[m][0] - vertices[m - 1][0];
        var dy = vertices[m][1] - vertices[m - 1][1];
        total += Math.sqrt(dx * dx + dy * dy);
        lengths.push(total);
      }
      var ends = [];
      for (var n = 0; n < lengths.length; n++) ends.push(total > 0 ? (lengths[n] / total) * 100 : 100);
      trim.property("ADBE Vector Trim End").setValuesAtTimes(vertexTimes, ends);
      var stroke = contents.addProperty("ADBE Vector Graphic - Stroke");
      stroke.property("ADBE Vector Stroke Color").setValue(person.color);
      stroke.property("ADBE Vector Stroke Width").setValue(PATH_WIDTH);
      stroke.property("ADBE Vector Stroke Line Cap").setValue(2);
      stroke.property("ADBE Vector Stroke Line Join").setValue(2);
    }

    var dot = comp.layers.addShape();
    dot.name = person.name;
    dot.comment = person.role;
    var dotGroup = addGroup(dot).property("ADBE Vectors Group");
    dotGroup.addProperty("ADBE Vector Shape - Ellipse").property("ADBE Vector Ellipse Size").setValue([DOT_SIZE, DOT_SIZE]);
    dotGroup.addProperty("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(person.color);
    var ring = dotGroup.addProperty("ADBE Vector Graphic - Stroke");
    ring.property("ADBE Vector Stroke Color").setValue([1, 1, 1]);
    ring.property("ADBE Vector Stroke Width").setValue(3);
    var position = dot.property("ADBE Transform Group").property("ADBE Position");
    position.setValuesAtTimes(times, positions);
    // Straight lines between the fixes: no overshoot of automatic curves, no easing.
    for (var key = 1; key <= position.numKeys; key++) {
      position.setInterpolationTypeAtKey(key, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
      position.setSpatialTangentsAtKey(key, [0, 0, 0], [0, 0, 0]);
    }

    if (LABELS) {
      var label = comp.layers.addText(person.name);
      label.name = person.name + " (Name)";
      var doc = label.property("ADBE Text Properties").property("ADBE Text Document").value;
      doc.fontSize = 28;
      doc.fillColor = [1, 1, 1];
      doc.applyStroke = true;
      doc.strokeColor = [0, 0, 0];
      doc.strokeWidth = 3;
      doc.justification = ParagraphJustification.CENTER_JUSTIFY;
      label.property("ADBE Text Properties").property("ADBE Text Document").setValue(doc);
      label.parent = dot;
      label.property("ADBE Transform Group").property("ADBE Position").setValue([0, -DOT_SIZE]);
    }
  }

  // The background map: the image from the ZIP, next to this script, placed by its corners.
  if (DATA.map) {
    var mapFile = new File(File($.fileName).parent.fsName + "/" + DATA.map.file);
    if (!mapFile.exists) mapFile = File.openDialog("Kartenbild " + DATA.map.file + " auswählen (lag in der ZIP neben dem Skript)");
    if (mapFile && mapFile.exists) {
      var footage = app.project.importFile(new ImportOptions(mapFile));
      var mapLayer = comp.layers.add(footage);
      mapLayer.name = "Karte";
      var left = offX + (mercX(DATA.map.west) - x0) * scale;
      var right = offX + (mercX(DATA.map.east) - x0) * scale;
      var top = offY + (mercY(DATA.map.north) - y0) * scale;
      var bottom = offY + (mercY(DATA.map.south) - y0) * scale;
      var mapTransform = mapLayer.property("ADBE Transform Group");
      mapTransform.property("ADBE Anchor Point").setValue([footage.width / 2, footage.height / 2]);
      mapTransform.property("ADBE Position").setValue([(left + right) / 2, (top + bottom) / 2]);
      mapTransform.property("ADBE Scale").setValue([((right - left) / footage.width) * 100, ((bottom - top) / footage.height) * 100]);
      mapLayer.moveToEnd();
      mapLayer.locked = true;

      // OpenStreetMap wants its name next to the map wherever the video is shown.
      var credit = comp.layers.addText(DATA.map.credit);
      credit.name = "Kartenquelle";
      var creditDoc = credit.property("ADBE Text Properties").property("ADBE Text Document").value;
      creditDoc.fontSize = 18;
      creditDoc.fillColor = DATA.map.dark ? [0.75, 0.78, 0.84] : [0.3, 0.33, 0.4];
      creditDoc.applyStroke = false;
      creditDoc.justification = ParagraphJustification.RIGHT_JUSTIFY;
      credit.property("ADBE Text Properties").property("ADBE Text Document").setValue(creditDoc);
      credit.property("ADBE Transform Group").property("ADBE Position").setValue([COMP_WIDTH - 24, COMP_HEIGHT - 20]);
    }
  }

  if (DATA.events.length > 0) {
    var markers = comp.layers.addNull();
    markers.name = "Ereignisse";
    markers.enabled = false;
    for (var e = 0; e < DATA.events.length; e++) {
      var event = DATA.events[e];
      var at = compTime(event.ts);
      if (at < 0 || at > duration) continue;
      markers.property("ADBE Marker").setValueAtTime(at, new MarkerValue(event.text));
    }
  }

  comp.openInViewer();
  app.endUndoGroup();
})();
`;

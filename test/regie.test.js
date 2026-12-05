import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { deviceHeaders, startServer } from "./helpers.js";

let s;

beforeEach(async () => {
  s = await startServer();
});

afterEach(async () => {
  await s.stop();
});

// Waits for the next message of this type on a socket, skipping the others.
async function nextOf(client, type, ms = 2000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const msg = await Promise.race([client.next(), new Promise((resolve) => setTimeout(() => resolve(null), deadline - Date.now()))]);
    if (!msg) break;
    if (msg.type === type) return msg;
  }
  throw new Error(`no ${type} message`);
}

async function viewer(cookie) {
  const client = await s.connect({ cookie });
  client.send({ type: "authenticate", viewer: true });
  assert.equal((await client.next()).successful, true);
  return client;
}

const json = (body) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("the dashboard is for the crew, hunters and hunted only use the app", async () => {
  await s.account("regie");
  await s.account("jaeger", "hunter");
  const refused = await s.post("/login", { username: "jaeger", password: "correct-horse" });
  assert.equal(refused.status, 403);
  const crew = await s.post("/login", { username: "regie", password: "correct-horse" });
  assert.equal(crew.status, 200);
});

test("a player sees only itself and none of the crew's routes", async () => {
  await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  await s.account("fuchs", "hunted");
  const headers = deviceHeaders("phone", hunter.token);
  const devices = await (await fetch(`${s.baseUrl}/api/getData`, { headers })).json();
  assert.deepEqual(
    devices.map((d) => d.owner.username),
    ["jaeger"]
  );
  assert.equal((await fetch(`${s.baseUrl}/api/users`, { headers })).status, 403);
  assert.equal((await fetch(`${s.baseUrl}/api/events`, { headers })).status, 403);
});

test("caught: the phones get a big alert, the caught person one of their own, and confirm it", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const fox = await s.account("fuchs", "hunted");
  const hunterPhone = await s.device("jaeger", "phone", hunter.token);
  const foxPhone = await s.device("fuchs", "phone", fox.token);
  assert.equal(hunterPhone.reply.me.role, "hunter");
  const dashboard = await viewer(regie.cookie);

  const res = await fetch(`${s.baseUrl}/api/players/${fox.user.id}/caught`, { ...json({ caught: true }), headers: { cookie: regie.cookie, "content-type": "application/json" } });
  assert.equal(res.status, 200);
  const { user, event } = await res.json();
  assert.ok(user.caughtAt > 0);
  assert.equal(event.type, "caught");
  assert.equal(event.alert.total, 3);

  const toHunter = await nextOf(hunterPhone, "alert");
  assert.equal(toHunter.kind, "caught");
  assert.match(toHunter.body, /fuchs wurde gefasst/);
  const toFox = await nextOf(foxPhone, "alert");
  assert.equal(toFox.title, "Du wurdest gefasst");
  assert.equal((await nextOf(foxPhone, "me")).me.caughtAt, user.caughtAt);

  // The hunter's phone confirms over HTTP, as the app does from the background.
  const ack = await fetch(`${s.baseUrl}/api/alerts/${toHunter.id}/ack`, {
    method: "POST",
    headers: { ...deviceHeaders("phone", hunter.token), "content-type": "application/json" },
    body: JSON.stringify({ state: "seen" }),
  });
  assert.equal(ack.status, 204);
  const status = await nextOf(dashboard, "alertStatus");
  assert.equal(status.eventId, event.id);
  assert.equal(status.alert.seen, 1);
  assert.ok(status.alert.pending.includes("fuchs"));

  // Caught twice is no new event.
  const again = await fetch(`${s.baseUrl}/api/players/${fox.user.id}/caught`, { ...json({ caught: true }), headers: { cookie: regie.cookie, "content-type": "application/json" } });
  assert.equal((await again.json()).event, null);
});

test("only the hunted can be caught", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const res = await fetch(`${s.baseUrl}/api/players/${hunter.user.id}/caught`, { ...json({ caught: true }), headers: { cookie: regie.cookie, "content-type": "application/json" } });
  assert.equal(res.status, 400);
});

test("a message to the hunters reaches only the hunters", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const fox = await s.account("fuchs", "hunted");
  const hunterPhone = await s.device("jaeger", "phone", hunter.token);
  const foxPhone = await s.device("fuchs", "phone", fox.token);
  const res = await fetch(`${s.baseUrl}/api/messages`, {
    method: "POST",
    headers: { cookie: regie.cookie, "content-type": "application/json" },
    body: JSON.stringify({ target: "hunters", text: "Zum Marktplatz" }),
  });
  assert.equal(res.status, 201);
  const alert = await nextOf(hunterPhone, "alert");
  assert.equal(alert.body, "Zum Marktplatz");
  await assert.rejects(nextOf(foxPhone, "alert", 300));
});

test("a hunter close to a free hunted person warns the dashboard, until they are apart again", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const fox = await s.account("fuchs", "hunted");
  const hunterPhone = await s.device("jaeger", "phone", hunter.token);
  const foxPhone = await s.device("fuchs", "phone", fox.token);
  const dashboard = await viewer(regie.cookie);
  const settings = await fetch(`${s.baseUrl}/api/game/settings`, { ...json({ proximityM: 200 }), headers: { cookie: regie.cookie, "content-type": "application/json" } });
  assert.equal(settings.status, 200);

  hunterPhone.send({ type: "updatePosition", latitude: 52.5, longitude: 13.4 });
  foxPhone.send({ type: "updatePosition", latitude: 52.5009, longitude: 13.4 });
  const warning = await nextOf(dashboard, "event");
  assert.equal(warning.event.type, "proximity");
  assert.equal(warning.event.userName, "fuchs");
  assert.equal(warning.event.otherName, "jaeger");
  assert.ok(warning.event.distanceM > 90 && warning.event.distanceM < 110);
  let pairs = (await nextOf(dashboard, "proximity")).pairs;
  while (pairs.length === 0) pairs = (await nextOf(dashboard, "proximity")).pairs;
  assert.equal(pairs[0].hunterId, hunter.user.id);

  foxPhone.send({ type: "updatePosition", latitude: 52.52, longitude: 13.4 });
  while (pairs.length > 0) pairs = (await nextOf(dashboard, "proximity")).pairs;
  assert.deepEqual(pairs, []);
});

test("the export gives the tracks in every format", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const phone = await s.device("jaeger", "phone", hunter.token);
  const start = Date.now() - 60_000;
  phone.send({
    type: "positionBatch",
    points: [
      { latitude: 52.5, longitude: 13.4, recordedAt: start },
      { latitude: 52.501, longitude: 13.401, recordedAt: start + 10_000 },
      { latitude: 52.502, longitude: 13.402, recordedAt: start + 20_000 },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const get = (format) =>
    fetch(`${s.baseUrl}/api/export?format=${format}&from=${start - 1000}&to=${Date.now()}`, { headers: { cookie: regie.cookie } });

  const data = await (await get("json")).json();
  assert.equal(data.people.length, 1);
  assert.equal(data.people[0].name, "jaeger");
  assert.equal(data.people[0].points.length, 3);

  const jsx = await (await get("jsx")).text();
  assert.match(jsx, /app\.project\.items\.addComp/);
  assert.match(jsx, /setValuesAtTimes/);
  const csv = await (await get("csv")).text();
  assert.equal(csv.trim().split("\r\n").length, 4);
  assert.match(await (await get("gpx")).text(), /<trkpt lat="52.5" lon="13.4">/);
  const geo = await (await get("geojson")).json();
  assert.equal(geo.features[0].geometry.type, "LineString");
  assert.equal(geo.features[0].geometry.coordinates.length, 3);
});

test("the time view lists the devices of a range and gives their paths", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const hunted = await s.account("fuchs", "hunted");
  const start = Date.now() - 60_000;
  const send = async (name, token, lat) => {
    const phone = await s.device(name, "phone", token);
    phone.send({
      type: "positionBatch",
      points: [0, 10_000, 20_000].map((dt, i) => ({ latitude: lat + i / 1000, longitude: 13.4, recordedAt: start + dt })),
    });
  };
  await send("jaeger", hunter.token, 52.5);
  await send("fuchs", hunted.token, 52.6);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const headers = { cookie: regie.cookie };
  const range = `from=${start - 1000}&to=${Date.now()}`;

  const devices = await (await fetch(`${s.baseUrl}/api/timeline/devices?${range}`, { headers })).json();
  // Players only (the crew sent nothing), the hunted first, each in a colour of its own.
  assert.deepEqual(
    devices.map((d) => [d.name, d.deviceId, d.role, d.count]),
    [
      ["fuchs", "phone", "hunted", 3],
      ["jaeger", "phone", "hunter", 3],
    ]
  );
  assert.notEqual(devices[0].color, devices[1].color);

  const res = await s.post(
    "/api/timeline",
    { from: start - 1000, to: Date.now(), devices: [{ userId: devices[1].userId, deviceId: "phone" }] },
    headers
  );
  assert.equal(res.status, 200);
  const [track] = await res.json();
  assert.equal(track.deviceId, "phone");
  assert.deepEqual(
    track.points.map((p) => [p[0], p[1]]),
    [
      [start, 52.5],
      [start + 10_000, 52.501],
      [start + 20_000, 52.502],
    ]
  );

  const bad = await fetch(`${s.baseUrl}/api/timeline/devices?from=${start}&to=${start}`, { headers });
  assert.equal(bad.status, 400);
  // Players have no business here.
  const player = await s.post("/api/timeline", { from: 0, to: Date.now(), devices: [] }, { authorization: `Bearer ${hunter.token}` });
  assert.ok(player.status === 401 || player.status === 403);
});

test("the page names its styles and scripts with the build, so no cache keeps old ones", async () => {
  const regie = await s.account("regie");
  const html = await (await fetch(`${s.baseUrl}/`, { headers: { cookie: regie.cookie } })).text();
  const css = /href="(\/assets\/styles\/regie\.css\?v=[^"]+)"/.exec(html)?.[1];
  const js = /src="(\/assets\/scripts\/timeview\.js\?v=[^"]+)"/.exec(html)?.[1];
  assert.ok(css && js, "versioned asset URLs");
  for (const url of [css, js]) assert.equal((await fetch(s.baseUrl + url)).status, 200);
  // The map library from the CDN keeps its own URL, its integrity hash depends on it.
  assert.match(html, /src="https:\/\/unpkg\.com\/maplibre-gl@[^"?]+\.js"/);
});

test("the AE export takes a background map rendered by the dashboard", async () => {
  const regie = await s.account("regie");
  const hunter = await s.account("jaeger", "hunter");
  const phone = await s.device("jaeger", "phone", hunter.token);
  const start = Date.now() - 60_000;
  phone.send({
    type: "positionBatch",
    points: [
      { latitude: 52.5, longitude: 13.4, recordedAt: start },
      { latitude: 52.51, longitude: 13.42, recordedAt: start + 10_000 },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const headers = { cookie: regie.cookie };
  const range = `from=${start - 1000}&to=${Date.now()}`;

  // The JSON names the area of the composition, 16:9 around the path.
  const { frame } = await (await fetch(`${s.baseUrl}/api/export?format=json&${range}`, { headers })).json();
  assert.equal(frame.width, 1920);
  assert.ok(frame.west < 13.4 && frame.east > 13.42 && frame.south < 52.5 && frame.north > 52.51);
  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const aspect = (((frame.east - frame.west) * Math.PI) / 180) / (mercY(frame.north) - mercY(frame.south));
  assert.ok(Math.abs(aspect - 1920 / 1080) < 1e-6);

  const map = `mapFile=karte.png&mapTheme=dark&mapWest=${frame.west}&mapEast=${frame.east}&mapNorth=${frame.north}&mapSouth=${frame.south}`;
  const jsx = await (await fetch(`${s.baseUrl}/api/export?format=jsx&${range}&${map}`, { headers })).text();
  assert.match(jsx, /"map":\{"file":"karte.png","dark":true/);
  assert.match(jsx, /mapLayer\.name = "Karte"/);
  const plain = await (await fetch(`${s.baseUrl}/api/export?format=jsx&${range}`, { headers })).text();
  assert.match(plain, /"map":null/);

  const bad = await fetch(`${s.baseUrl}/api/export?format=jsx&${range}&mapFile=../x.png&mapWest=1&mapEast=2&mapNorth=2&mapSouth=1`, { headers });
  assert.equal(bad.status, 400);
});

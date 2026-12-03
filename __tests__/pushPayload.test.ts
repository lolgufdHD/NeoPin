import { createDedupe, dataOf, needsRegistration, parseAlert, parsePushAction } from "../lib/pushPayload";

const wake = { type: "requestLocation", from: "Anna", id: "abc" };
// FCM sends every value as a string.
const alertData = { t: "alert", id: "a1", kind: "caught", title: "Gefasst!", body: "Lena wurde gefasst", at: "1700000000000" };
const alert = { id: "a1", kind: "caught", title: "Gefasst!", body: "Lena wurde gefasst", at: 1700000000000 };

test("android task payload carries the FCM data flat", () => {
  const payload = { data: { ...wake, dataString: null }, notification: null };
  expect(parsePushAction(payload)).toEqual({ type: "requestLocation", from: "Anna", id: "abc" });
  expect(parsePushAction({ data: alertData, notification: null })).toEqual({ type: "alert", alert });
});

test("a JSON string in dataString is read as well", () => {
  expect(parsePushAction({ data: { dataString: JSON.stringify(wake) }, notification: null })).toEqual({
    type: "requestLocation",
    from: "Anna",
    id: "abc",
  });
  expect(parsePushAction({ data: { body: JSON.stringify(alertData) } })).toEqual({ type: "alert", alert });
});

test("a received notification and a tapped one are read from the request content", () => {
  expect(parsePushAction({ request: { content: { data: wake } } })).toEqual({ type: "requestLocation", from: "Anna", id: "abc" });
  expect(parsePushAction({ notification: { request: { content: { data: alertData } } }, actionIdentifier: "x" })).toEqual({
    type: "alert",
    alert,
  });
});

test("a wake-up without name or id still works", () => {
  expect(parsePushAction({ data: { type: "requestLocation" } })).toEqual({ type: "requestLocation", from: "", id: null });
});

test("an alert over the socket has numbers, over FCM strings; both read the same", () => {
  expect(parseAlert({ type: "alert", id: "a1", kind: "caught", title: "Gefasst!", body: "Lena wurde gefasst", at: 1700000000000 })).toEqual(alert);
  expect(parseAlert(alertData)).toEqual(alert);
});

test("an alert without id is no alert, missing parts get defaults", () => {
  expect(parseAlert({ type: "alert", title: "x" })).toBeNull();
  const bare = parseAlert({ type: "alert", id: "b" });
  expect(bare).toMatchObject({ id: "b", kind: "message", title: "Nachricht der Regie", body: "" });
  expect(bare!.at).toBeGreaterThan(0);
});

test("unknown or broken payloads are ignored", () => {
  expect(parsePushAction(null)).toBeNull();
  expect(parsePushAction("x")).toBeNull();
  expect(parsePushAction({ data: { type: "other" } })).toBeNull();
  expect(parsePushAction({ data: { dataString: "{nope" } })).toBeNull();
  expect(parsePushAction({ data: {}, notification: null })).toBeNull();
  // Kinds of the original NeoPin are nothing this app knows.
  expect(parsePushAction({ data: { type: "groupInvite" } })).toBeNull();
});

test("the data of a push is found with the short type key too", () => {
  expect(dataOf({ data: alertData, notification: null })).toEqual(alertData);
  expect(dataOf({ request: { content: { dataString: JSON.stringify(alertData) } } })).toEqual(alertData);
});

const current = { token: "t1", serverIp: "ws://a", deviceId: "d", auth: "k" };

test("a token is registered once per token, server and login", () => {
  expect(needsRegistration(null, current)).toBe(true);
  expect(needsRegistration(current, { ...current })).toBe(false);
  expect(needsRegistration(current, { ...current, token: "t2" })).toBe(true);
  expect(needsRegistration(current, { ...current, auth: "k2" })).toBe(true);
});

test("an id is only let through once", () => {
  const fresh = createDedupe(2);
  expect(fresh("a")).toBe(true);
  expect(fresh("a")).toBe(false);
  expect(fresh(null)).toBe(true);
  fresh("b");
  fresh("c");
  expect(fresh("a")).toBe(true);
});

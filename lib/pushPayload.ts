// What a push message, or an alert over the socket, means for the app. Kept free of native modules
// so it can be tested.

// A big alert from the Regie: "Lena wurde gefasst", or a message. kind is "caught", "released" or "message".
export type Alert = { id: string; kind: string; title: string; body: string; at: number };

export type PushAction =
  | { type: "requestLocation"; from: string; id: string | null }
  | { type: "alert"; alert: Alert };

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseJson(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  try {
    return asObject(JSON.parse(value));
  } catch {
    return null;
  }
}

// The data of a push shows up in different places. FCM data keys arrive flat in `data` (Android task and
// notification content), the Expo style keeps a JSON string in `dataString`, and the task payload of a
// tapped notification wraps the same content in notification.request.content. Newer messages name
// their type with the short key `t`.
const typed = (value: Record<string, unknown> | null | undefined): boolean =>
  !!value && (typeof value.type === "string" || typeof value.t === "string");

export function dataOf(input: unknown): Record<string, unknown> | null {
  const root = asObject(input);
  if (!root) return null;

  const content = asObject(asObject(asObject(root.notification)?.request)?.content) ?? asObject(asObject(root.request)?.content);
  const holder = content ?? root;

  const flat = asObject(holder.data);
  if (flat && typed(flat)) return flat;
  const fromString = parseJson(holder.dataString) ?? parseJson(flat?.dataString) ?? parseJson(flat?.body);
  if (fromString && typed(fromString)) return fromString;
  return typed(holder) ? holder : null;
}

const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

// An alert from the socket ({ type: "alert", … }) or from FCM ({ t: "alert", … }, every value a string).
export function parseAlert(data: Record<string, unknown> | null | undefined): Alert | null {
  if (!data || (data.type !== "alert" && data.t !== "alert")) return null;
  const id = text(data.id);
  if (!id) return null;
  const at = Number(data.at);
  return {
    id,
    kind: text(data.kind) || "message",
    title: text(data.title) || "Nachricht der Regie",
    body: text(data.body),
    at: Number.isFinite(at) && at > 0 ? at : Date.now(),
  };
}

export function parsePushAction(input: unknown): PushAction | null {
  const data = dataOf(input);
  if (!data) return null;
  const alert = parseAlert(data);
  if (alert) return { type: "alert", alert };
  if (data.type === "requestLocation" || data.t === "requestLocation") {
    const from = typeof data.from === "string" && data.from ? data.from : "";
    return { type: "requestLocation", from, id: typeof data.id === "string" && data.id ? data.id : null };
  }
  return null;
}

export type StoredPush = { token: string; serverIp: string; deviceId: string; auth: string };

// The server has to hear about a token once per token and login, not on every start.
export function needsRegistration(stored: StoredPush | null, current: StoredPush): boolean {
  if (!stored) return true;
  return (
    stored.token !== current.token ||
    stored.serverIp !== current.serverIp ||
    stored.deviceId !== current.deviceId ||
    stored.auth !== current.auth
  );
}

// A wake-up or an alert can reach the app twice (socket, task and foreground listener), the second
// one is dropped.
export function createDedupe(limit = 50) {
  const seen: string[] = [];
  return (id: string | null): boolean => {
    if (!id) return true;
    if (seen.includes(id)) return false;
    seen.push(id);
    if (seen.length > limit) seen.shift();
    return true;
  };
}

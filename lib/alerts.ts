import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Platform } from "react-native";
import { AlertsNative } from "@/modules/neopin-alerts";
import { ackAlertRequest, alertAckUrl, deviceHeaders, type AlertAckState } from "@/lib/api";
import { readCredentials } from "@/lib/credentials";
import { createDedupe, type Alert } from "@/lib/pushPayload";
import { socket } from "@/lib/socket";
import { logEvent } from "@/lib/diagnostics";

export type { Alert };

// The same alert comes over the socket and by push, and a push may start a second JavaScript
// context without the app. In memory for the quick case, in storage across contexts.
const SEEN_KEY = "neopin.alertsSeen";
const SEEN_LIMIT = 60;
const firstHere = createDedupe(SEEN_LIMIT);

async function firstTime(id: string): Promise<boolean> {
  if (!firstHere(id)) return false;
  try {
    const raw = await AsyncStorage.getItem(SEEN_KEY);
    const seen: string[] = raw ? JSON.parse(raw) : [];
    if (seen.includes(id)) return false;
    await AsyncStorage.setItem(SEEN_KEY, JSON.stringify([...seen, id].slice(-SEEN_LIMIT)));
  } catch {
    // storage unavailable: the memory check has to do
  }
  return true;
}

// The in-app overlay (components/AlertOverlay) while the app is in front.
type Listener = (alert: Alert) => void;
let listeners: Listener[] = [];

export function onAlert(listener: Listener): () => void {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}

// Tells the server the alert was shown or closed: over the socket when it is up, else over HTTP.
export async function ackAlert(id: string, state: AlertAckState): Promise<void> {
  if (socket.connected && socket.features.includes("alert")) {
    socket.emit({ type: "alertAck", id, state });
    return;
  }
  const auth = await readCredentials();
  if (!auth) return;
  await ackAlertRequest(auth, id, state).catch((error) => logEvent("alert", { event: "ack-failed", reason: error?.message ?? "" }));
}

// Shows the alert as the big screen over everything (also the lock screen), which confirms "seen"
// by itself. Used whenever the app is not in front.
async function showNative(alert: Alert): Promise<boolean> {
  if (Platform.OS !== "android" || !AlertsNative) return false;
  const auth = await readCredentials();
  const result = await AlertsNative.show({
    id: alert.id,
    kind: alert.kind,
    title: alert.title,
    body: alert.body,
    ackUrl: auth ? alertAckUrl(auth, alert.id) : null,
    ackHeaders: auth ? deviceHeaders(auth) : null,
  }).catch(() => "failed" as const);
  logEvent("alert", { event: "native", result });
  return result === "shown";
}

// Every alert passes here, from the socket and from push. Shown once, confirmed as received.
export async function handleAlert(alert: Alert, source: "socket" | "push"): Promise<void> {
  if (!(await firstTime(alert.id))) return;
  logEvent("alert", { event: "received", source, kind: alert.kind });
  const inFront = AppState.currentState === "active" && listeners.length > 0;
  if (inFront) listeners.forEach((listener) => listener(alert));
  else if (!(await showNative(alert)) && listeners.length > 0) listeners.forEach((listener) => listener(alert));
  await ackAlert(alert.id, "received");
}

// A pretend alert for the setup screen, so the crew can check the pop-up on every phone. Not sent
// to the server, not confirmed.
export async function testAlert(inFront: boolean): Promise<boolean> {
  const alert: Alert = {
    id: `test-${Date.now()}`,
    kind: "message",
    title: "Test",
    body: "So sieht eine Meldung der Regie aus.",
    at: Date.now(),
  };
  if (inFront) {
    listeners.forEach((listener) => listener(alert));
    return true;
  }
  if (Platform.OS !== "android" || !AlertsNative) return false;
  return (await AlertsNative.show({ id: alert.id, kind: alert.kind, title: alert.title, body: alert.body }).catch(() => "failed")) === "shown";
}

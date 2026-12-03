import * as TaskManager from "expo-task-manager";
import * as Notifications from "expo-notifications";
import * as Location from "expo-location";
import { Platform } from "react-native";
import { toFix } from "@/lib/fixes";
import { createDedupe, parsePushAction } from "@/lib/pushPayload";
import { handleAlert } from "@/lib/alerts";
import { reportFixes } from "@/tasks/LocationTask";
import { logEvent } from "@/lib/diagnostics";

export const PUSH_TASK = "neopin-push-wakeup";

// The wake-up has to report within the few seconds Android gives a push, so each step is capped.
const POSITION_TIMEOUT_MS = 7_000;

const firstTime = createDedupe();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

async function currentPosition(): Promise<Location.LocationObject | null> {
  const fresh = await withTimeout(
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
    POSITION_TIMEOUT_MS
  );
  if (fresh) return fresh;
  return Location.getLastKnownPositionAsync().catch(() => null);
}

// What a push asks for: an alert of the Regie becomes the big screen, a wake-up reports the
// position. Used by the background task and the foreground listener; each is handled once.
export async function handlePush(payload: unknown): Promise<void> {
  const action = parsePushAction(payload);
  logEvent("push", { type: action?.type ?? "other" });
  if (action?.type === "alert") {
    await handleAlert(action.alert, "push");
    return;
  }
  if (action?.type !== "requestLocation" || !firstTime(action.id)) return;
  const permission = await Location.getForegroundPermissionsAsync().catch(() => null);
  if (permission?.status !== "granted") return;
  const position = await currentPosition();
  if (position) await reportFixes([toFix(position)], "push");
}

// Defined at module level so it exists when Android starts the JS without the app (data-only push).
TaskManager.defineTask(PUSH_TASK, async ({ data, error }) => {
  if (error) return;
  try {
    await handlePush(data);
  } catch (err: any) {
    console.warn("Push handling failed:", err?.message);
  }
});

if (Platform.OS === "android") {
  Notifications.registerTaskAsync(PUSH_TASK).catch((err) => console.warn("Push task unavailable:", err?.message));
}

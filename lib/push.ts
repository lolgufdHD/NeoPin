import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { fetchServerStatus, registerPushToken, removePushToken, type DeviceAuth } from "@/lib/api";
import { needsRegistration, parsePushAction, type StoredPush } from "@/lib/pushPayload";
import { handlePush } from "@/tasks/PushTask";

const STORED_KEY = "neopin.pushRegistration";
const CHANNEL_ID = "default";

// The Regie's messages are data-only and become the big alert (lib/alerts), never a plain banner.
// Anything else with a title is shown.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const action = parsePushAction(notification);
    const show = !action && (!!notification.request.content.title || !!notification.request.content.body);
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: false, shouldSetBadge: false };
  },
});

async function readStored(): Promise<StoredPush | null> {
  try {
    const raw = await AsyncStorage.getItem(STORED_KEY);
    return raw ? (JSON.parse(raw) as StoredPush) : null;
  } catch {
    return null;
  }
}

// Push needs an Android build with the Firebase config (google-services.json). Anything missing
// (no config, no Play services, a server without a key) just means no push, never an error.
async function nativeToken(): Promise<string | null> {
  if (Platform.OS !== "android") return null;
  try {
    const token = await Notifications.getDevicePushTokenAsync();
    return typeof token.data === "string" && token.data ? token.data : null;
  } catch {
    return null;
  }
}

async function register(auth: DeviceAuth, token: string) {
  const current: StoredPush = { token, serverIp: auth.serverIp, deviceId: auth.deviceId, auth: auth.token };
  if (!needsRegistration(await readStored(), current)) return;
  try {
    const status = await fetchServerStatus(auth.serverIp);
    if (status.push !== true) return;
    await registerPushToken(auth, token, "android");
    await AsyncStorage.setItem(STORED_KEY, JSON.stringify(current));
  } catch {
    // Offline or the server has no push: tried again with the next connection.
  }
}

// Keeps this device's token on the server for as long as the app is connected. Returns the cleanup.
export function startPush(auth: DeviceAuth): () => void {
  if (Platform.OS !== "android") return () => {};
  let active = true;

  Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "CNC Tracking",
    importance: Notifications.AndroidImportance.HIGH,
  }).catch(() => {});

  nativeToken().then((token) => {
    if (active && token) register(auth, token);
  });
  const tokens = Notifications.addPushTokenListener((token) => {
    if (active && typeof token.data === "string" && token.data) register(auth, token.data);
  });
  // A push while the app is open. The background task covers the other cases.
  const received = Notifications.addNotificationReceivedListener((notification) => {
    handlePush(notification).catch(() => {});
  });

  return () => {
    active = false;
    tokens.remove();
    received.remove();
  };
}

// Takes the token off the server, best effort, and forgets that it was registered.
export async function stopPush(auth: DeviceAuth | null) {
  await AsyncStorage.removeItem(STORED_KEY).catch(() => {});
  if (!auth || Platform.OS !== "android") return;
  await removePushToken(auth).catch(() => {});
}

import { SocketClient } from "@/lib/SocketClient";
import { installDiagnostics } from "@/lib/diagnosticsCapture";
import { logEvent } from "@/lib/diagnostics";
import { registerHandlers } from "@/handlers/WebSocket";
import { readCredentials } from "@/lib/credentials";
import { sendHeldFixes } from "@/lib/fixes";
import { setMe } from "@/lib/me";
import { loadSettings } from "@/lib/settings";

export { readCredentials };
export type { StoredCredentials } from "@/lib/credentials";

// One socket for the whole app. The UI and the Android foreground service share this instance,
// so the server only ever sees a single connection per device.
// The login carries the report interval, so the settings have to be loaded first.
installDiagnostics();

export const socket = new SocketClient(loadSettings);
socket.onTrace((event, detail) => logEvent("socket", { event, ...detail }));
registerHandlers(socket);
socket.onStatus((connected) => {
  if (!connected) return;
  // The login reply says who this phone is in the game: role, caught or not.
  setMe(socket.hello?.me);
  // Fixes the background task could not deliver go out as soon as the socket is back.
  sendHeldFixes(socket).catch(() => {});
});

export async function connectWithStoredCredentials(): Promise<boolean> {
  const creds = await readCredentials();
  if (!creds) return false;
  await socket.connect(creds.serverIp, creds.deviceId, creds.token);
  return true;
}

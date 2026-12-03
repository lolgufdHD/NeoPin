import * as Location from "expo-location";
import type { Message } from "@/lib/SocketClient";
import { noteServerDevices, readBattery } from "@/lib/battery";
import { toFix } from "@/lib/fixes";
import { logError, logFix } from "@/lib/diagnostics";
import { handleAlert } from "@/lib/alerts";
import { noteSent } from "@/lib/lastFix";
import { setMe } from "@/lib/me";
import { parseAlert } from "@/lib/pushPayload";

type Socket = {
  onMessage: (fn: (data: Message) => void) => () => void;
  emit: (msg: Message) => void;
};

export function registerHandlers(ws: Socket) {
  return ws.onMessage(async (data) => {
    if (!data || !data.type) return;

    switch (data.type) {
      case "requestLocation":
        try {
          const { status } = await Location.getForegroundPermissionsAsync();
          if (status !== "granted") {
            ws.emit({ type: "locationError", message: "Permission denied" });
            return;
          }

          const position = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          });

          const battery = await readBattery();
          const fix = toFix(position);
          logFix("request", fix, "live");
          ws.emit({ type: "updatePosition", ...fix, ...(battery && { battery }) });
          noteSent(fix.accuracy, "live");
        } catch (error: any) {
          logError("requestLocation", error);
          ws.emit({
            type: "locationError",
            message: error?.message || "Unknown error",
          });
        }
        break;

      // A big alert from the Regie: caught, back in the game, or a message.
      case "alert": {
        const alert = parseAlert(data);
        if (alert) handleAlert(alert, "socket").catch((error) => logError("alert", error));
        break;
      }

      // The own role or "caught" changed.
      case "me":
        setMe(data.me);
        break;

      case "ping":
        ws.emit({ type: "pong" });
        break;

      case "dataResponse":
        noteServerDevices(data.devices);
        break;

      default:
        break;
    }
  });
}

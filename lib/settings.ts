import * as Location from "expo-location";
import { setReportInterval } from "@/lib/reportInterval";

// On a shoot every phone reports the same way: every 5 seconds or 5 metres, with GPS. There is
// nothing to choose; the Regie needs smooth tracks for the map and the After Effects export.
export type ReportingPreset = "live";

export const REPORTING_PRESETS: Record<
  ReportingPreset,
  { label: string; description: string; timeInterval: number; distanceInterval: number; accuracy: Location.Accuracy }
> = {
  live: {
    label: "Live",
    description: "Alle 5 Sekunden oder 5 m",
    timeInterval: 5_000,
    distanceInterval: 5,
    accuracy: Location.Accuracy.High,
  },
};

type Settings = { reporting: ReportingPreset };

const settings: Settings = { reporting: "live" };

// The socket tells the server how often it reports.
setReportInterval(REPORTING_PRESETS.live.timeInterval);

export async function loadSettings(): Promise<Settings> {
  return settings;
}

export function getReportingPreset(): ReportingPreset {
  return settings.reporting;
}

// Nothing changes at runtime any more; kept so callers can subscribe without knowing that.
export function onSettingsChange(_listener: (s: Settings) => void): () => void {
  return () => {};
}

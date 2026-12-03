import { requireOptionalNativeModule } from "expo";

export type NativeAlert = {
  id: string;
  kind: string;
  title: string;
  body: string;
  // The alert screen confirms "seen" here by itself when OK is pressed.
  ackUrl?: string | null;
  ackHeaders?: Record<string, string> | null;
};

export type ShowResult = "shown" | "denied" | "failed";

// What AlertsModule.kt offers (Android only).
export type AlertsNativeModule = {
  addListener(event: "onSeen", listener: (event: { id: string }) => void): { remove(): void };
  show(alert: NativeAlert): Promise<ShowResult>;
  dismiss(id: string): Promise<void>;
  notificationsEnabled(): boolean;
  canUseFullScreenIntent(): boolean;
  isIgnoringBatteryOptimizations(): boolean;
  requestIgnoreBatteryOptimizations(): boolean;
  openFullScreenIntentSettings(): boolean;
  openNotificationSettings(): boolean;
  openAppSettings(): boolean;
};

// Null on iOS and in builds from before the module existed.
export const AlertsNative: AlertsNativeModule | null = requireOptionalNativeModule<AlertsNativeModule>("NeoPinAlerts");

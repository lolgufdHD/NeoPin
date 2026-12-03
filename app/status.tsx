import React, { useCallback, useEffect, useState } from "react";
import { Alert as Dialog, AppState, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { MaterialIcons } from "@expo/vector-icons";
import useThemeManager from "@/hooks/useThemeManager";
import { useWebSocketContext } from "@/context/WebSocket";
import { AlertsNative } from "@/modules/neopin-alerts";
import { httpBase } from "@/lib/api";
import { readBattery, type BatteryReport } from "@/lib/battery";
import { lastSent, onSent, type SentFix } from "@/lib/lastFix";
import { getMe, onMe, ROLE_LABELS, type Me } from "@/lib/me";
import { readCredentials } from "@/lib/socket";
import { testAlert } from "@/lib/alerts";
import { logout } from "@/lib/logout";
import { LOCATION_TASK } from "@/tasks/LocationTask";

type IconName = React.ComponentProps<typeof MaterialIcons>["name"];

// One thing the phone needs for the shoot, with a way to fix it when it is missing.
type Check = { key: string; label: string; hint: string; ok: boolean | null; fix?: () => void; fixLabel?: string };

const ROLE_COLORS = { hunter: "#d3171e", hunted: "#2f7de1", crew: "#64748b", caught: "#6b7280" };

function agoText(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 5) return "gerade eben";
  if (seconds < 60) return `vor ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `vor ${minutes} min`;
  return `vor ${Math.floor(minutes / 60)} h`;
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

async function readChecks(): Promise<Check[]> {
  const foreground = await Location.getForegroundPermissionsAsync().catch(() => null);
  const background = await Location.getBackgroundPermissionsAsync().catch(() => null);
  const notifications = await Notifications.getPermissionsAsync().catch(() => null);
  const running = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
  const android = Platform.OS === "android" && !!AlertsNative;

  const checks: Check[] = [
    {
      key: "location",
      label: "Standort",
      hint: "Ohne Standort sieht die Regie dich nicht.",
      ok: foreground?.status === "granted",
      fix: () =>
        Location.requestForegroundPermissionsAsync().then((r) => {
          if (r.status !== "granted") AlertsNative?.openAppSettings();
        }),
      fixLabel: "Erlauben",
    },
    {
      key: "background",
      label: "Standort „Immer erlauben“",
      hint: "Damit der Standort auch mit gesperrtem Handy weiterläuft.",
      ok: background?.status === "granted",
      fix: () =>
        Location.requestBackgroundPermissionsAsync()
          .catch(() => null)
          .then((r) => {
            if (r?.status !== "granted") AlertsNative?.openAppSettings();
          }),
      fixLabel: "Einstellen",
    },
    {
      key: "notifications",
      label: "Benachrichtigungen",
      hint: "Für die großen Meldungen der Regie.",
      ok: notifications?.granted ?? null,
      fix: () =>
        Notifications.requestPermissionsAsync().then((r) => {
          if (!r.granted) AlertsNative?.openNotificationSettings();
        }),
      fixLabel: "Erlauben",
    },
  ];
  if (android) {
    checks.push(
      {
        key: "fullscreen",
        label: "Meldungen im Vollbild",
        hint: "Damit eine Meldung auch über dem Sperrbildschirm erscheint.",
        ok: AlertsNative!.canUseFullScreenIntent(),
        fix: () => AlertsNative!.openFullScreenIntentSettings(),
        fixLabel: "Einstellen",
      },
      {
        key: "battery",
        label: "Akku-Optimierung aus",
        hint: "Sonst legt Android die App schlafen und die Regie verliert dich.",
        ok: AlertsNative!.isIgnoringBatteryOptimizations(),
        fix: () => AlertsNative!.requestIgnoreBatteryOptimizations(),
        fixLabel: "Ausnehmen",
      }
    );
  }
  checks.push({
    key: "service",
    label: "Standortdienst läuft",
    hint: "Die Benachrichtigung „CNC Tracking sendet deinen Standort“ muss da sein.",
    ok: running,
  });
  return checks;
}

// The only screen of the app on a shoot: who you are in the game, whether the Regie gets your
// position, and what the phone still needs. No map, nothing to do: the phone just has to run.
export default function Status() {
  const { colors } = useThemeManager();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isConnected } = useWebSocketContext();
  const [me, setMe] = useState<Me | null>(getMe());
  const [fix, setFix] = useState<SentFix | null>(lastSent());
  const [battery, setBattery] = useState<BatteryReport | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [server, setServer] = useState("");
  const [now, setNow] = useState(Date.now());
  const [testing, setTesting] = useState(false);

  const refresh = useCallback(() => {
    readChecks().then(setChecks).catch(() => {});
    readBattery().then(setBattery).catch(() => {});
  }, []);

  useEffect(() => onMe(setMe), []);
  useEffect(() => onSent(setFix), []);
  useEffect(() => {
    readCredentials()
      .then((creds) => creds && setServer(httpBase(creds.serverIp).replace(/^https?:\/\//i, "")))
      .catch(() => {});
  }, []);

  // Coming back from a settings page is when a check may have changed.
  useEffect(() => {
    refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const slow = setInterval(refresh, 15_000);
    return () => {
      subscription.remove();
      clearInterval(tick);
      clearInterval(slow);
    };
  }, [refresh]);

  const caught = me?.role === "hunted" && me.caughtAt != null;
  const roleColor = caught ? ROLE_COLORS.caught : ROLE_COLORS[me?.role ?? "crew"];
  const missing = checks.filter((c) => c.ok === false).length;

  const runTest = () => {
    // Locked or in the background the native screen shows; in front the overlay. Five seconds
    // are enough to lock the phone and see it come up over the lock screen.
    setTesting(true);
    setTimeout(() => {
      testAlert(AppState.currentState === "active").finally(() => setTesting(false));
    }, 5000);
  };

  const askLogout = () =>
    Dialog.alert("Abmelden?", "Danach sendet dieses Handy keinen Standort mehr an die Regie.", [
      { text: "Abbrechen", style: "cancel" },
      {
        text: "Abmelden",
        style: "destructive",
        onPress: async () => {
          await logout();
          router.replace("/login");
        },
      },
    ]);

  const row = (icon: IconName, label: string, value: string, tone?: string) => (
    <View style={styles.row}>
      <MaterialIcons name={icon} size={22} color={tone ?? colors.muted} />
      <Text style={[styles.rowLabel, { color: colors.muted }]}>{label}</Text>
      <Text style={[styles.rowValue, { color: tone ?? colors.primary }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );

  const fixStale = fix ? now - fix.at > 60_000 : true;

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 32 }]}
    >
      <View style={styles.header}>
        <Image source={require("@/assets/images/logo.png")} style={styles.logo} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.brand, { color: colors.primary }]}>CNC Tracking</Text>
          <Text style={[styles.server, { color: colors.muted }]} numberOfLines={1}>
            {server || "…"}
          </Text>
        </View>
      </View>

      <View style={[styles.roleCard, { backgroundColor: roleColor }]}>
        <Text style={styles.roleKicker}>{me ? (caught ? "GEFASST" : ROLE_LABELS[me.role].toUpperCase()) : "VERBINDE …"}</Text>
        <Text style={styles.roleName}>{me?.displayName ?? " "}</Text>
        <Text style={styles.roleText}>
          {!me
            ? "Warte auf den Server."
            : caught
              ? `Seit ${clock(me.caughtAt!)} gefasst.`
              : me.role === "crew"
                ? "Crew-Konto: das Dashboard ist im Browser."
                : "Du bist im Spiel. Lass die App einfach laufen."}
        </Text>
      </View>

      <View style={[styles.card, { backgroundColor: colors.subtle }]}>
        {row(isConnected ? "cloud-done" : "cloud-off", "Regie", isConnected ? "Verbunden" : "Verbinde neu …", isConnected ? "#16a34a" : "#d97706")}
        {row(
          "my-location",
          "Letzte Position",
          fix ? `${agoText(fix.at, now)}${fix.accuracy != null ? ` · ±${Math.round(fix.accuracy)} m` : ""}` : "noch keine",
          fixStale ? "#d97706" : undefined
        )}
        {battery &&
          row(
            battery.charging ? "battery-charging-full" : "battery-std",
            "Akku",
            `${battery.level} %${battery.charging ? " · lädt" : ""}`,
            battery.level <= 20 && !battery.charging ? "#dc2626" : undefined
          )}
      </View>

      <Text style={[styles.section, { color: colors.primary }]}>
        {missing ? `Einrichtung: ${missing} ${missing === 1 ? "Punkt fehlt" : "Punkte fehlen"}` : "Einrichtung"}
      </Text>
      <View style={[styles.card, { backgroundColor: colors.subtle }]}>
        {checks.map((check) => (
          <View key={check.key} style={styles.check}>
            <MaterialIcons
              name={check.ok ? "check-circle" : check.ok === false ? "error" : "help-outline"}
              size={24}
              color={check.ok ? "#16a34a" : check.ok === false ? "#dc2626" : colors.muted}
            />
            <View style={styles.checkText}>
              <Text style={[styles.checkLabel, { color: colors.primary }]}>{check.label}</Text>
              {!check.ok && <Text style={[styles.checkHint, { color: colors.muted }]}>{check.hint}</Text>}
            </View>
            {!check.ok && check.fix && (
              <Pressable
                style={({ pressed }) => [styles.fix, { backgroundColor: colors.secondary, opacity: pressed ? 0.85 : 1 }]}
                onPress={check.fix}
                accessibilityRole="button"
              >
                <Text style={[styles.fixText, { color: colors.onSecondary }]}>{check.fixLabel ?? "Beheben"}</Text>
              </Pressable>
            )}
          </View>
        ))}
      </View>

      <Pressable
        style={({ pressed }) => [styles.button, { backgroundColor: colors.subtle, opacity: testing ? 0.6 : pressed ? 0.85 : 1 }]}
        onPress={runTest}
        disabled={testing}
        accessibilityRole="button"
      >
        <MaterialIcons name="notifications-active" size={20} color={colors.primary} />
        <Text style={[styles.buttonText, { color: colors.primary }]}>
          {testing ? "Kommt in 5 s – jetzt sperren" : "Meldung testen"}
        </Text>
      </Pressable>

      <Pressable style={styles.logout} onPress={askLogout} accessibilityRole="button">
        <Text style={[styles.logoutText, { color: colors.muted }]}>Abmelden</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20 },
  header: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 20 },
  logo: { width: 44, height: 44 },
  brand: { fontSize: 22, fontWeight: "800" },
  server: { fontSize: 13 },
  roleCard: { borderRadius: 22, padding: 22, marginBottom: 16 },
  roleKicker: { color: "rgba(255,255,255,0.8)", fontSize: 13, fontWeight: "800", letterSpacing: 2 },
  roleName: { color: "#ffffff", fontSize: 32, fontWeight: "800", marginTop: 6 },
  roleText: { color: "#ffffff", fontSize: 15, marginTop: 6 },
  card: { borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6, marginBottom: 18 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  rowLabel: { fontSize: 15, width: 120 },
  rowValue: { flex: 1, fontSize: 15, fontWeight: "700", textAlign: "right" },
  section: { fontSize: 16, fontWeight: "800", marginBottom: 8, marginLeft: 4 },
  check: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11 },
  checkText: { flex: 1 },
  checkLabel: { fontSize: 15, fontWeight: "600" },
  checkHint: { fontSize: 13, marginTop: 2 },
  fix: { paddingHorizontal: 14, height: 36, borderRadius: 10, justifyContent: "center" },
  fixText: { fontSize: 14, fontWeight: "700" },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 52, borderRadius: 14 },
  buttonText: { fontSize: 16, fontWeight: "700" },
  logout: { alignItems: "center", paddingVertical: 20 },
  logoutText: { fontSize: 15, fontWeight: "600" },
});

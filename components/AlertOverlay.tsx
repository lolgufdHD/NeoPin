import React, { useEffect, useState } from "react";
import { Modal, Pressable, StatusBar, StyleSheet, Text, Vibration, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ackAlert, onAlert, type Alert } from "@/lib/alerts";
import { AlertsNative } from "@/modules/neopin-alerts";

const TONES: Record<string, { bg: string; kicker: string }> = {
  caught: { bg: "#B3121A", kicker: "GEFASST" },
  released: { bg: "#1D5FB8", kicker: "WIEDER IM SPIEL" },
  message: { bg: "#14171F", kicker: "NACHRICHT DER REGIE" },
};

// The big alert while the app is in front: one at a time, the next one after OK. Out of the
// app the native screen of modules/neopin-alerts does the same.
export default function AlertOverlay() {
  const [queue, setQueue] = useState<Alert[]>([]);
  const insets = useSafeAreaInsets();

  useEffect(
    () =>
      onAlert((alert) => {
        setQueue((list) => (list.some((a) => a.id === alert.id) ? list : [...list, alert]));
        Vibration.vibrate([0, 500, 250, 500, 250, 900]);
      }),
    []
  );

  const current = queue[0];
  if (!current) return null;
  const tone = TONES[current.kind] ?? TONES.message;

  const confirm = () => {
    setQueue((list) => list.slice(1));
    Vibration.cancel();
    if (current.id.startsWith("test-")) return;
    ackAlert(current.id, "seen").catch(() => {});
    AlertsNative?.dismiss(current.id).catch(() => {});
  };

  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <StatusBar barStyle="light-content" />
      <View style={[styles.screen, { backgroundColor: tone.bg, paddingTop: insets.top + 48, paddingBottom: insets.bottom + 32 }]}>
        <Text style={styles.kicker}>{tone.kicker}</Text>
        <Text style={styles.title}>{current.title}</Text>
        <Text style={styles.body}>{current.body}</Text>
        {queue.length > 1 && <Text style={styles.more}>+ {queue.length - 1} weitere</Text>}
        <Pressable
          style={({ pressed }) => [styles.button, { opacity: pressed ? 0.85 : 1 }]}
          onPress={confirm}
          accessibilityRole="button"
          accessibilityLabel="Gesehen"
        >
          <Text style={[styles.buttonText, { color: tone.bg }]}>OK</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 28, alignItems: "stretch", justifyContent: "center" },
  kicker: { color: "rgba(255,255,255,0.78)", fontSize: 16, fontWeight: "800", letterSpacing: 2.4, textAlign: "center" },
  title: { color: "#ffffff", fontSize: 40, fontWeight: "800", textAlign: "center", marginTop: 18, marginBottom: 12 },
  body: { flex: 1, color: "#ffffff", fontSize: 26, lineHeight: 34, textAlign: "center", marginTop: 8 },
  more: { color: "rgba(255,255,255,0.8)", fontSize: 15, textAlign: "center", marginBottom: 14 },
  button: { height: 76, borderRadius: 18, backgroundColor: "#ffffff", alignItems: "center", justifyContent: "center" },
  buttonText: { fontSize: 24, fontWeight: "800" },
});

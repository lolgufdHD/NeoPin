import React, { useEffect, useState } from "react";
import { AppState, View, Dimensions, StyleSheet } from "react-native";
import { Stack, usePathname, useRouter } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import * as SplashScreen from "expo-splash-screen";
import useThemeManager from "@/hooks/useThemeManager";
import { WebSocketProvider, useWebSocketContext } from "@/context/WebSocket";
import Footer from "@/components/Footer";
import AlertOverlay from "@/components/AlertOverlay";
import { resetLanding } from "@/components/StartScreen";
import { socket, readCredentials } from "@/lib/socket";
import { startPush } from "@/lib/push";
import { logout } from "@/lib/logout";
import { startPositionReporting } from "@/handlers/Location";
import { startBackgroundLocation } from "@/tasks/LocationTask";
import { REPORTING_PRESETS } from "@/lib/settings";
// Registers the push task at startup, also when Android starts the app only for a push.
import "@/tasks/PushTask";

const PRESET = REPORTING_PRESETS.live;

// Starts (or restarts) the background location service if someone is logged in.
function startBackground() {
  readCredentials()
    .then((creds) => (creds ? startBackgroundLocation(PRESET) : false))
    .catch((error) => console.warn("Background location unavailable:", error?.message));
}

function ConnectionLifecycle() {
  const { emit, isConnected } = useWebSocketContext();
  const router = useRouter();

  // The server no longer accepts the token (logged out elsewhere, account removed, new password).
  useEffect(
    () =>
      socket.onRejected(() => {
        logout({ remote: false })
          .catch(() => {})
          .finally(() => router.replace("/login"));
      }),
    [router]
  );

  // The device token for push goes to the server once the app is connected, and stays up to date.
  useEffect(() => {
    if (!isConnected) return;
    let stop = () => {};
    let cancelled = false;
    readCredentials().then((creds) => {
      if (creds && !cancelled) stop = startPush(creds);
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [isConnected]);

  useEffect(() => {
    if (!isConnected) return;
    return startPositionReporting({ emit }, PRESET);
  }, [isConnected, emit]);

  // The background service does not wait for the server: without a connection it keeps the fixes
  // on the phone until the next one. It only needs a login.
  useEffect(() => {
    startBackground();
    // The permission dialogs send the app to the background and back. Once it is in front again
    // (and the permissions are granted) the background service can start.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") startBackground();
    });
    return () => subscription.remove();
  }, []);
  // A new connection may come from a new login, the service starts for it. Not on a lost one: a
  // logout closes the socket before it forgets the login.
  useEffect(() => {
    if (isConnected) startBackground();
  }, [isConnected]);

  return null;
}

export default function RootLayout() {
  const theme = useThemeManager();
  const pathname = usePathname();
  // The root mounts once per app window; during its first render, before the start screen reads it.
  useState(resetLanding);

  // The start screen hides the splash the moment it is drawn, with the logo in the same place.
  // The timer is only a safety net for a screen that never gets there.
  useEffect(() => {
    SplashScreen.preventAutoHideAsync().catch(() => {});
    const timer = setTimeout(() => SplashScreen.hideAsync().catch(() => {}), 5000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <WebSocketProvider>
        <ConnectionLifecycle />
        <View style={[styles.container, { backgroundColor: theme.colors.surface }]}>
          <Stack
            screenOptions={{
              headerShown: false,
              animation: "fade",
            }}
          />
          {pathname === "/" && <Footer />}
        </View>
        {/* The big alerts of the Regie, over every screen while the app is in front. */}
        <AlertOverlay />
      </WebSocketProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  container: {
    flex: 1,
    minHeight: Dimensions.get("window").height,
    position: "relative",
  },
});

import "dotenv/config";
import fs from "fs";

// Firebase config for push on Android: the path of an EAS file secret, or a file next to this one.
// Without it the app still builds, it just cannot receive push.
const googleServicesFile = [process.env.GOOGLE_SERVICES_JSON, "./google-services.json"].find(
  (path) => path && fs.existsSync(path)
);

export default {
  expo: {
    name: "CNC Tracking",
    slug: "neopin",
    version: "1.12.0",
    orientation: "portrait",
    icon: "./assets/images/icon.png",
    scheme: "neopin",
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    ios: {
      bundleIdentifier: "de.cnctracking.app",
      // iOS is not part of the Regie version: the phones on a shoot are Android.
      appleTeamId: process.env.APPLE_TEAM_ID,
      supportsTablet: true,
      infoPlist: {
        NSAppTransportSecurity: {
          NSAllowsArbitraryLoads: true,
        },
        NSLocationWhenInUseUsageDescription:
          "Die Regie sieht deinen Standort während des Drehs.",
        NSLocationAlwaysUsageDescription:
          "CNC Tracking sendet deinen Standort auch im Hintergrund an den Regie-Server.",
        NSLocationAlwaysAndWhenInUseUsageDescription:
          "CNC Tracking sendet deinen Standort auch im Hintergrund an den Regie-Server.",
        UIBackgroundModes: ["location"],
      },
    },
    android: {
      package: "de.cnctracking.app",
      versionCode: 10,
      adaptiveIcon: {
        foregroundImage: "./assets/images/adaptive-icon.png",
        backgroundColor: "#d3171e",
      },
      permissions: [
        "ACCESS_FINE_LOCATION",
        "ACCESS_COARSE_LOCATION",
        "ACCESS_BACKGROUND_LOCATION",
        "FOREGROUND_SERVICE",
        "FOREGROUND_SERVICE_LOCATION",
        "POST_NOTIFICATIONS",
        "WAKE_LOCK",
        "VIBRATE",
        "RECEIVE_BOOT_COMPLETED",
        "USE_FULL_SCREEN_INTENT",
        "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
      ],
      softwareKeyboardLayoutMode: "pan",
      ...(googleServicesFile && { googleServicesFile }),
    },
    web: {
      bundler: "metro",
      output: "static",
      favicon: "./assets/images/favicon.png",
    },
    plugins: [
      "expo-router",
      "expo-font",
      "expo-status-bar",
      [
        "expo-notifications",
        {
          icon: "./assets/images/notification-icon.png",
          color: "#d3171e",
          defaultChannel: "default",
        },
      ],
      [
        "expo-location",
        {
          isIosBackgroundLocationEnabled: true,
          isAndroidBackgroundLocationEnabled: true,
          isAndroidForegroundServiceEnabled: true,
        },
      ],
      [
        "expo-splash-screen",
        {
          // The round logo reads on both backgrounds. The dark one is the app's dark surface, so the
          // splash follows the phone's setting and hands over to the loader without a jump.
          image: "./assets/images/logo.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: "#ffffff",
          dark: { backgroundColor: "#090a0d" },
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      router: {
        origin: false,
      },
      // Your own EAS project, if you build with EAS: `eas init` writes its id here.
      ...(process.env.EAS_PROJECT_ID && { eas: { projectId: process.env.EAS_PROJECT_ID } }),
    },
    runtimeVersion: "1.1.0",
    // No over-the-air updates: the original NeoPin's update channel would replace this version.
    updates: {
      enabled: false,
      checkAutomatically: "NEVER",
    },
  },
};

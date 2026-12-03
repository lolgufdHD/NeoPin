import React, { useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Device from "expo-device";
import { useRouter } from "expo-router";
import { MaterialIcons } from "@expo/vector-icons";
import Footer from "@/components/Footer";
import useThemeManager from "@/hooks/useThemeManager";
import Field from "@/components/Field";
import { useWebSocketContext } from "@/context/WebSocket";
import { fetchServerStatus, loginRequest, normalizeServerUrl } from "@/lib/api";
import { currentDeviceType } from "@/lib/deviceType";
import { saveCredentials } from "@/lib/credentials";

type Errors = { server?: string; username?: string; password?: string; name?: string };
// First the server, then the account the Regie made for this person.
type Step = "server" | "form";

// "https://regie.example.org/" -> "regie.example.org", how the chosen server is shown.
const hostOf = (server: string) => server.trim().replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");

const Login = () => {
  const { colors } = useThemeManager();
  const router = useRouter();
  const { connect } = useWebSocketContext();
  const [server, setServer] = useState("");
  const [step, setStep] = useState<Step>("server");
  const [checkingServer, setCheckingServer] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  // The name is what the server calls this device, its deviceId.
  const [name, setName] = useState(Device.deviceName || Device.modelName || "Handy");
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState("");
  const [connecting, setConnecting] = useState(false);

  const clear = (key: keyof Errors) => setErrors((e) => ({ ...e, [key]: undefined }));

  const continueToServer = async () => {
    if (checkingServer) return;
    const url = server.trim();
    if (!url) {
      setErrors({ server: "Bitte die Serveradresse eingeben" });
      return;
    }
    setErrors({});
    setFailure("");
    setCheckingServer(true);
    try {
      await fetchServerStatus(normalizeServerUrl(url));
      setStep("form");
    } catch (error: any) {
      setErrors({ server: error?.message ? `Server nicht erreichbar: ${error.message}` : "Server nicht erreichbar" });
    } finally {
      setCheckingServer(false);
    }
  };

  const handleSubmit = async () => {
    if (connecting) return;
    const deviceId = name.trim();
    const user = username.trim();
    const next: Errors = {
      username: user ? undefined : "Benutzername fehlt",
      password: password ? undefined : "Passwort fehlt",
      name: deviceId ? undefined : "Gerätename fehlt",
    };
    setErrors(next);
    setFailure("");
    if (next.username || next.password || next.name) return;

    setConnecting(true);
    const serverUrl = normalizeServerUrl(server.trim());
    try {
      const { token, user: account } = await loginRequest(serverUrl, { username: user, password, deviceId, deviceType: currentDeviceType() });
      // Connect with the shared socket right away: it has the auth timeout and clean error handling.
      await connect(serverUrl, deviceId, token);
      await saveCredentials({ serverIp: serverUrl, deviceId, token, user: account });
      router.replace("/");
    } catch (error: any) {
      setFailure(error?.message || "Anmeldung fehlgeschlagen");
    } finally {
      setConnecting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.surface }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Image source={require("@/assets/images/logo.png")} style={styles.logo} />
        <Text style={[styles.title, { color: colors.primary }]}>CNC Tracking</Text>
        <Text style={[styles.lead, { color: colors.muted }]}>
          {step === "server" ? "Adresse des Regie-Servers eingeben." : "Mit dem Konto anmelden, das du von der Regie bekommen hast."}
        </Text>

        {step === "server" && (
          <View style={styles.form}>
            <Field
              label="Serveradresse"
              icon="dns"
              placeholder="regie.example.org oder 192.168.1.20:3012"
              value={server}
              onChangeText={(text) => {
                setServer(text);
                clear("server");
              }}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              error={errors.server}
              returnKeyType="go"
              onSubmitEditing={continueToServer}
            />
            <Pressable
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: colors.secondary, opacity: checkingServer ? 0.7 : pressed ? 0.88 : 1 },
              ]}
              onPress={continueToServer}
              disabled={checkingServer}
              accessibilityRole="button"
            >
              {checkingServer ? (
                <ActivityIndicator color={colors.onSecondary} />
              ) : (
                <>
                  <Text style={[styles.buttonText, { color: colors.onSecondary }]}>Weiter</Text>
                  <MaterialIcons name="arrow-forward" size={20} color={colors.onSecondary} />
                </>
              )}
            </Pressable>
          </View>
        )}

        {step === "form" && (
          <View style={styles.form}>
            <View style={[styles.serverRow, { backgroundColor: colors.subtle }]}>
              <MaterialIcons name="dns" size={18} color={colors.muted} />
              <Text style={[styles.serverHost, { color: colors.primary }]} numberOfLines={1}>
                {hostOf(server)}
              </Text>
              <Pressable
                onPress={() => {
                  setErrors({});
                  setFailure("");
                  setStep("server");
                }}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Server ändern"
              >
                <Text style={[styles.serverChange, { color: colors.secondary }]}>Ändern</Text>
              </Pressable>
            </View>
            <Field
              label="Benutzername"
              icon="person-outline"
              placeholder="benutzername"
              value={username}
              onChangeText={(text) => {
                setUsername(text);
                clear("username");
              }}
              textContentType="username"
              error={errors.username}
              returnKeyType="next"
            />
            <Field
              label="Passwort"
              icon="lock-outline"
              placeholder="Passwort"
              value={password}
              onChangeText={(text) => {
                setPassword(text);
                clear("password");
              }}
              textContentType="password"
              secret
              error={errors.password}
              returnKeyType="next"
            />
            <Field
              label="Gerätename"
              icon="smartphone"
              placeholder="Handy"
              value={name}
              onChangeText={(text) => {
                setName(text);
                clear("name");
              }}
              autoCapitalize="words"
              error={errors.name}
              hint="Unter diesem Namen sieht die Regie dieses Handy."
              returnKeyType="go"
              onSubmitEditing={handleSubmit}
            />

            {failure ? (
              <View style={[styles.failure, { backgroundColor: colors.subtle }]}>
                <MaterialIcons name="error-outline" size={18} color={colors.secondary} />
                <Text style={[styles.failureText, { color: colors.primary }]}>{failure}</Text>
              </View>
            ) : null}

            <Pressable
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: colors.secondary, opacity: connecting ? 0.7 : pressed ? 0.88 : 1 },
              ]}
              onPress={handleSubmit}
              disabled={connecting}
              accessibilityRole="button"
            >
              {connecting ? (
                <ActivityIndicator color={colors.onSecondary} />
              ) : (
                <>
                  <Text style={[styles.buttonText, { color: colors.onSecondary }]}>Anmelden</Text>
                  <MaterialIcons name="arrow-forward" size={20} color={colors.onSecondary} />
                </>
              )}
            </Pressable>
          </View>
        )}
        <Footer inline />
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingTop: 48, paddingBottom: 32 },
  logo: { width: 84, height: 84, marginBottom: 14 },
  title: { fontSize: 30, fontWeight: "800", letterSpacing: -0.5 },
  lead: { fontSize: 15, marginTop: 6, marginBottom: 30, textAlign: "center" },
  form: { width: "100%", maxWidth: 420 },
  serverRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, height: 48, borderRadius: 14, marginBottom: 18 },
  serverHost: { flex: 1, fontSize: 15, fontWeight: "600" },
  serverChange: { fontSize: 14, fontWeight: "700" },
  failure: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 12, marginBottom: 14 },
  failureText: { flex: 1, fontSize: 13.5 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 54,
    borderRadius: 14,
    marginTop: 6,
  },
  buttonText: { fontSize: 17, fontWeight: "700" },
});

export default Login;

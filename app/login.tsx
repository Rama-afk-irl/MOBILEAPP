import React, { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import * as ExpoLinking from "expo-linking";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { API_BASE_URL } from "../src/config/api";
import { loginLocal, registerLocal, setAuthToken } from "../src/services/api";
import { ThemeTogglePill, useAppTheme } from "../src/theme/ThemeContext";

WebBrowser.maybeCompleteAuthSession();

type AuthMode = "login" | "register";
const MOBILE_SCHEME = "circlefeed";

export default function LoginScreen() {
  const { colors } = useAppTheme();
  const [mode, setMode] = useState<AuthMode>("login");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState("");

  const isBusy = submitting || googleLoading;

  function switchMode(nextMode: AuthMode) {
    if (isBusy) return;
    setMode(nextMode);
    setError("");
  }

  async function handleGoogleSignIn() {
    if (isBusy) return;
    setGoogleLoading(true);
    setError("");

    try {
      const mobileRedirectUri = ExpoLinking.createURL("auth", {
        scheme: MOBILE_SCHEME,
      });
      const params = new URLSearchParams({
        theme: colors.mode,
        platform: "mobile",
        mobile_redirect_uri: mobileRedirectUri,
      });
      const googleAuthUrl = `${API_BASE_URL}/auth/google?${params.toString()}`;

      const result = await WebBrowser.openAuthSessionAsync(
        googleAuthUrl,
        mobileRedirectUri
      );

      if (result.type !== "success" || !result.url) {
        return;
      }

      const parsed = ExpoLinking.parse(result.url);
      const oauthError =
        typeof parsed.queryParams?.error === "string"
          ? parsed.queryParams.error
          : "";
      const token =
        typeof parsed.queryParams?.token === "string"
          ? parsed.queryParams.token
          : "";

      if (oauthError) {
        setError(oauthError);
        return;
      }

      if (!token) {
        setError("Google sign-in did not return an access token.");
        return;
      }

      await setAuthToken(token);
      router.replace("/");
    } catch (err) {
      console.error("Google sign-in error:", err);
      const detail = err instanceof Error ? err.message : String(err);
      setError(
        detail
          ? `Unable to complete Google sign-in right now: ${detail}`
          : "Unable to complete Google sign-in right now."
      );
    } finally {
      setGoogleLoading(false);
    }
  }

  async function handleSubmit() {
    const cleanUsername = username.trim();
    const cleanFullName = fullName.trim();

    if (!cleanUsername || !password || isBusy) {
      if (!cleanUsername || !password) {
        setError("Please enter both username and password.");
      }
      return;
    }

    setSubmitting(true);
    setError("");

    try {
      if (mode === "register") {
        await registerLocal(cleanUsername, password, cleanFullName);
      } else {
        await loginLocal(cleanUsername, password);
      }
      router.replace("/");
    } catch (err) {
      let message =
        err instanceof Error
          ? err.message
          : mode === "register"
            ? "Account creation failed."
            : "Sign in failed.";
      try {
        const parsed = JSON.parse(message);
        if (parsed?.detail) {
          message = String(parsed.detail);
        }
      } catch {
        // Keep plain text message as-is
      }
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollCenter}
          keyboardShouldPersistTaps="handled"
        >
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.headerRow}>
              <View style={styles.brandRow}>
                <View style={[styles.brandBadge, { backgroundColor: colors.accent }]}>
                  <Text style={styles.brandBadgeText}>C</Text>
                </View>
                <Text style={[styles.brandTitle, { color: colors.text }]}>
                  CircleFeed
                </Text>
              </View>
              <ThemeTogglePill />
            </View>

            <Text style={[styles.heading, { color: colors.text }]}>
              {mode === "register"
                ? "Create your account"
                : "Sign in to your account"}
            </Text>
            <Text style={[styles.subtitle, { color: colors.muted }]}>
              {mode === "register"
                ? "Join CircleFeed to connect with friends and share updates."
                : "Use your username and password or continue with Google."}
            </Text>

            <View style={styles.modeSwitchRow}>
              <TouchableOpacity
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor:
                      mode === "login"
                        ? colors.mode === "dark"
                          ? "#334155"
                          : "#111827"
                        : colors.surfaceSubtle,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => switchMode("login")}
                disabled={isBusy}
              >
                <Text
                  style={[
                    styles.modeBtnText,
                    { color: mode === "login" ? "#ffffff" : colors.text },
                  ]}
                >
                  Login
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor:
                      mode === "register"
                        ? colors.mode === "dark"
                          ? "#334155"
                          : "#111827"
                        : colors.surfaceSubtle,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => switchMode("register")}
                disabled={isBusy}
              >
                <Text
                  style={[
                    styles.modeBtnText,
                    { color: mode === "register" ? "#ffffff" : colors.text },
                  ]}
                >
                  Register
                </Text>
              </TouchableOpacity>
            </View>

            {error ? (
              <View
                style={[
                  styles.errorBox,
                  { backgroundColor: colors.errBg, borderColor: colors.errBorder },
                ]}
              >
                <Text style={[styles.errorText, { color: colors.errText }]}>
                  {error}
                </Text>
              </View>
            ) : null}

            {mode === "register" ? (
              <>
                <Text style={[styles.label, { color: colors.textSecondary }]}>
                  Full Name (optional)
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                      color: colors.text,
                    },
                  ]}
                  placeholder="Enter full name"
                  placeholderTextColor={colors.muted}
                  value={fullName}
                  onChangeText={setFullName}
                  autoCapitalize="words"
                  editable={!isBusy}
                />
              </>
            ) : null}

            <Text style={[styles.label, { color: colors.textSecondary }]}>
              Username
            </Text>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                  color: colors.text,
                },
              ]}
              placeholder="Enter username"
              placeholderTextColor={colors.muted}
              value={username}
              onChangeText={setUsername}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              textContentType="username"
              editable={!isBusy}
            />

            <Text style={[styles.label, { color: colors.textSecondary }]}>
              {mode === "register" ? "Password (min 6 chars)" : "Password"}
            </Text>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                  color: colors.text,
                },
              ]}
              placeholder="Enter password"
              placeholderTextColor={colors.muted}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              textContentType={mode === "register" ? "newPassword" : "password"}
              editable={!isBusy}
              onSubmitEditing={handleSubmit}
            />

            <TouchableOpacity
              style={[
                styles.submitBtn,
                { backgroundColor: colors.accent },
                isBusy && styles.submitBtnDisabled,
              ]}
              onPress={handleSubmit}
              disabled={isBusy}
            >
              {submitting ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text style={styles.submitBtnText}>
                  {mode === "register" ? "Create Account" : "Sign In"}
                </Text>
              )}
            </TouchableOpacity>

            <View style={styles.dividerRow}>
              <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
              <Text style={[styles.dividerText, { color: colors.muted }]}>
                or continue with
              </Text>
              <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
            </View>

            <TouchableOpacity
              style={[
                styles.googleBtn,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                },
                isBusy && styles.submitBtnDisabled,
              ]}
              onPress={handleGoogleSignIn}
              disabled={isBusy}
            >
              {googleLoading ? (
                <ActivityIndicator color={colors.text} />
              ) : (
                <Text style={[styles.googleBtnText, { color: colors.text }]}>
                  Continue with Google
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    paddingTop: Platform.OS === "android" ? StatusBar.currentHeight ?? 0 : 0,
  },
  container: {
    flex: 1,
  },
  scrollCenter: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 16,
  },
  card: {
    borderRadius: 16,
    padding: 22,
    borderWidth: 1,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  brandBadge: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  brandBadgeText: {
    color: "#ffffff",
    fontWeight: "800",
    fontSize: 15,
  },
  brandTitle: {
    fontSize: 19,
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  heading: {
    fontSize: 20,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 13.5,
    marginBottom: 4,
  },
  modeSwitchRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 4,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
  },
  modeBtnText: {
    fontSize: 13.5,
    fontWeight: "600",
  },
  errorBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  errorText: {
    fontSize: 13,
    fontWeight: "500",
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    marginTop: 2,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14.5,
  },
  submitBtn: {
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    marginTop: 8,
  },
  submitBtnDisabled: {
    opacity: 0.7,
  },
  submitBtnText: {
    color: "#ffffff",
    fontWeight: "700",
    fontSize: 15,
  },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 4,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  dividerText: {
    fontSize: 12.5,
    fontWeight: "500",
  },
  googleBtn: {
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 11,
    alignItems: "center",
  },
  googleBtnText: {
    fontWeight: "700",
    fontSize: 14.5,
  },
});
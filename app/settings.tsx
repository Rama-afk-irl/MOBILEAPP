import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { router } from "expo-router";
import {
  formatUtcTimestamp,
  isUnauthorizedError,
} from "../src/components/SharedUi";
import {
  ActivityLogItem,
  activityApi,
  CelebrationItem,
  setAuthToken,
  socialApi,
} from "../src/services/api";
import { ThemeTogglePill, useAppTheme } from "../src/theme/ThemeContext";
import { useLanguage } from "../src/i18n/LanguageContext";
import LoggedInDevicesCard from "../src/components/LoggedInDevicesCard";
import { FingerprintLockSettingRow } from "../src/components/FingerprintLockSettingRow";

const LANGUAGE_PRESETS: Array<{ code: string; label: string }> = [
  { code: "en", label: "English" },
  { code: "ta", label: "Tamil (தமிழ்)" },
  { code: "hi", label: "Hindi (हिन्दी)" },
  { code: "ml", label: "Malayalam (മലയാളം)" },
  { code: "te", label: "Telugu (తెలుగు)" },
  { code: "kn", label: "Kannada (ಕನ್ನಡ)" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "ja", label: "Japanese" },
];

const ACTIVITY_PAGE_SIZE = 15;

function isOfflineNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("network request failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("connectexception") ||
    msg.includes("failed to connect") ||
    msg.includes("timeout")
  );
}

export default function SettingsScreen() {
  const { colors } = useAppTheme();
  const { language, setLanguage, t, translating } = useLanguage();

  const [customLangMode, setCustomLangMode] = useState(false);
  const [customLangInput, setCustomLangInput] = useState("");
  const [isOffline, setIsOffline] = useState(false);

  const initialBoot = socialApi.getCachedBootstrapSync();
  const initialActivity = activityApi.getCachedSync();

  const [currentUserId, setCurrentUserId] = useState<number | null>(
    initialBoot?.user?.id ?? null
  );
  const [loading, setLoading] = useState(!initialBoot?.user);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  const [celebrations, setCelebrations] = useState<CelebrationItem[]>(
    Array.isArray(initialBoot?.notifications) ? initialBoot.notifications : []
  );
  const [celebrationsVisible, setCelebrationsVisible] = useState(false);

  const [activityLogs, setActivityLogs] = useState<ActivityLogItem[]>(
    Array.isArray(initialActivity?.logs) ? initialActivity.logs : []
  );
  const [activityTotalCount, setActivityTotalCount] = useState(
    typeof initialActivity?.total_count === "number"
      ? initialActivity.total_count
      : 0
  );
  const [userTotalPosts, setUserTotalPosts] = useState(
    typeof initialActivity?.total_posts === "number"
      ? initialActivity.total_posts
      : 0
  );
  const [userTotalComments, setUserTotalComments] = useState(
    typeof initialActivity?.total_comments === "number"
      ? initialActivity.total_comments
      : 0
  );
  const [userTotalReactions, setUserTotalReactions] = useState(
    typeof initialActivity?.total_reactions === "number"
      ? initialActivity.total_reactions
      : 0
  );
  const [activityHasMore, setActivityHasMore] = useState(
    Boolean(initialActivity?.has_more)
  );
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [loadingMoreActivity, setLoadingMoreActivity] = useState(false);
  const [activityError, setActivityError] = useState("");

  useEffect(() => {
    const isPreset = LANGUAGE_PRESETS.some((p) => p.code === language);
    if (!isPreset && language && language !== "en") {
      setCustomLangMode(true);
      setCustomLangInput(language);
    }
  }, [language]);

  const redirectToLogin = useCallback(async () => {
    await setAuthToken(null);
    router.replace("/login");
  }, []);

  const loadActivity = useCallback(
    async (offset = 0, append = false) => {
      if (append) {
        setLoadingMoreActivity(true);
      } else {
        setLoadingActivity(true);
        setActivityError("");
      }

      try {
        const res = await activityApi.list(ACTIVITY_PAGE_SIZE, offset);
        const fetched = Array.isArray(res.logs) ? res.logs : [];
        setActivityTotalCount(
          typeof res.total_count === "number"
            ? res.total_count
            : fetched.length
        );
        setUserTotalPosts(
          typeof res.total_posts === "number" ? res.total_posts : 0
        );
        setUserTotalComments(
          typeof res.total_comments === "number" ? res.total_comments : 0
        );
        setUserTotalReactions(
          typeof res.total_reactions === "number" ? res.total_reactions : 0
        );
        setActivityHasMore(Boolean(res.has_more));

        setActivityLogs((prev) => {
          if (!append) return fetched;
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...fetched.filter((item) => !seen.has(item.id))];
        });
      } catch (err) {
        if (isUnauthorizedError(err)) {
          await redirectToLogin();
          return;
        }
        if (!append) {
          setActivityError("Could not load your account activity.");
        }
      } finally {
        setLoadingActivity(false);
        setLoadingMoreActivity(false);
      }
    },
    [redirectToLogin]
  );

  const loadSettings = useCallback(async () => {
    setError("");
    try {
      const bootResult = await socialApi.bootstrap();
      const offline = Boolean(bootResult?._offline);
      setIsOffline(offline);
      setError("");
      if (bootResult?.user?.id != null) {
        setCurrentUserId(bootResult.user.id);
      }
      setCelebrations(
        Array.isArray(bootResult?.notifications) ? bootResult.notifications : []
      );
      if (!offline) {
        await loadActivity(0, false);
      }
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await redirectToLogin();
        return;
      }
      if (isOfflineNetworkError(err)) {
        setIsOffline(true);
        setError("");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load settings");
    } finally {
      setLoading(false);
    }
  }, [loadActivity, redirectToLogin]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
      <View
        style={[
          styles.topBar,
          { backgroundColor: colors.surface, borderBottomColor: colors.border },
        ]}
      >
        <TouchableOpacity
          style={[
            styles.pillBtn,
            { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
          ]}
          onPress={() => router.back()}
        >
          <Text style={[styles.pillBtnText, { color: colors.accent }]}>
            ← {t("Feed")}
          </Text>
        </TouchableOpacity>

        <View style={styles.topActions}>
          <ThemeTogglePill />
          <TouchableOpacity
            style={[
              styles.pillBtn,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
            onPress={() => setCelebrationsVisible(true)}
          >
            <Text style={[styles.pillBtnText, { color: colors.text }]}>
              🔔{celebrations.length > 0 ? ` ${celebrations.length}` : ""}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.pillBtn,
              {
                backgroundColor: colors.errBg,
                borderColor: colors.errBorder,
              },
            ]}
            onPress={redirectToLogin}
          >
            <Text style={[styles.pillBtnText, { color: colors.errText }]}>
              {t("Log out")}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {isOffline ? (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: colors.amberBg, borderBottomColor: colors.border },
          ]}
        >
          <Text style={[styles.bannerText, { color: colors.amberText }]}>
            {t(
              "Offline mode: viewing saved preferences. Connect to view account activity."
            )}
          </Text>
        </View>
      ) : null}

      {error && !isOfflineNetworkError(error) ? (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: colors.errBg, borderBottomColor: colors.errBorder },
          ]}
        >
          <Text style={[styles.bannerText, { color: colors.errText }]}>
            {t(error)}
          </Text>
        </View>
      ) : null}

      {statusMsg ? (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: colors.okBg, borderBottomColor: colors.okBorder },
          ]}
        >
          <Text style={[styles.bannerText, { color: colors.okText }]}>
            {t(statusMsg)}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* Website Language & Preferences */}
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.cardTitle, { color: colors.text }]}>
              {t("Settings & Preferences")}
            </Text>

            <View
              style={[
                styles.langBox,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.langHeaderRow}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.personName, { color: colors.text }]}>
                    {t("Website Language")}
                  </Text>
                  <Text style={[styles.metaText, { color: colors.muted }]}>
                    {t("Applies across the entire website on demand")}
                  </Text>
                </View>
                {translating && (
                  <Text style={[styles.metaText, { color: colors.accent }]}>
                    {t("Translating...")}
                  </Text>
                )}
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.langChipsRow}
              >
                {LANGUAGE_PRESETS.map((preset) => {
                  const selected = !customLangMode && language === preset.code;
                  return (
                    <TouchableOpacity
                      key={preset.code}
                      style={[
                        styles.langChip,
                        {
                          backgroundColor: selected
                            ? colors.accent
                            : colors.surface,
                          borderColor: selected ? colors.accent : colors.border,
                        },
                      ]}
                      onPress={() => {
                        setCustomLangMode(false);
                        setLanguage(preset.code);
                      }}
                    >
                      <Text
                        style={[
                          styles.langChipText,
                          { color: selected ? "#ffffff" : colors.text },
                        ]}
                      >
                        {preset.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}

                <TouchableOpacity
                  style={[
                    styles.langChip,
                    {
                      backgroundColor: customLangMode
                        ? colors.accent
                        : colors.surface,
                      borderColor: customLangMode
                        ? colors.accent
                        : colors.border,
                    },
                  ]}
                  onPress={() => {
                    setCustomLangMode(true);
                    if (!customLangInput.trim() && language !== "en") {
                      setCustomLangInput(language);
                    }
                  }}
                >
                  <Text
                    style={[
                      styles.langChipText,
                      { color: customLangMode ? "#ffffff" : colors.text },
                    ]}
                  >
                    {t("Other language code...")}
                  </Text>
                </TouchableOpacity>
              </ScrollView>

              {customLangMode && (
                <View style={styles.customLangRow}>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        flex: 1,
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        color: colors.text,
                      },
                    ]}
                    placeholder={t("e.g. ar, ko")}
                    placeholderTextColor={colors.muted}
                    value={customLangInput}
                    onChangeText={setCustomLangInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TouchableOpacity
                    style={[
                      styles.miniBtn,
                      { backgroundColor: colors.accent, height: 40 },
                    ]}
                    onPress={() => {
                      const clean = customLangInput.trim().toLowerCase();
                      if (clean) {
                        setLanguage(clean);
                      }
                    }}
                  >
                    <Text style={styles.miniBtnText}>
                      {t("Change Language")}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </View>

          {/* App Security / Fingerprint Lock */}
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.cardTitle, { color: colors.text }]}>
              {t("Security")}
            </Text>
            <FingerprintLockSettingRow userId={currentUserId} />
          </View>

          {/* Logged-In Devices / Active Sessions */}
          <LoggedInDevicesCard
            isOffline={isOffline}
            onUnauthorized={redirectToLogin}
            onStatusChange={(msg) => {
              setError("");
              setStatusMsg(msg);
            }}
            onErrorChange={(msg) => {
              setStatusMsg("");
              setError(msg);
            }}
          />

          {/* Account Activity */}
          {!isOffline && (
            <View
              style={[
                styles.card,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <View style={styles.modalHeader}>
                <Text
                  style={[
                    styles.cardTitle,
                    { color: colors.text, marginBottom: 0 },
                  ]}
                >
                  {t("Account Activity")} ({activityTotalCount})
                </Text>
                <TouchableOpacity
                  style={[
                    styles.miniBtn,
                    { backgroundColor: colors.surfaceSubtle },
                  ]}
                  disabled={loadingActivity || loadingMoreActivity}
                  onPress={() => loadActivity(0, false)}
                >
                  <Text
                    style={[
                      styles.miniBtnText,
                      { color: colors.textSecondary },
                    ]}
                  >
                    {t("Refresh")}
                  </Text>
                </TouchableOpacity>
              </View>

              <Text style={[styles.metaText, { color: colors.muted }]}>
                {t("Posts")}:{" "}
                <Text style={{ fontWeight: "700", color: colors.text }}>
                  {userTotalPosts}
                </Text>{" "}
                · {t("Comments")}:{" "}
                <Text style={{ fontWeight: "700", color: colors.text }}>
                  {userTotalComments}
                </Text>{" "}
                · {t("Reactions")}:{" "}
                <Text style={{ fontWeight: "700", color: colors.text }}>
                  {userTotalReactions}
                </Text>
              </Text>

              <Text style={[styles.metaText, { color: colors.muted }]}>
                {t(
                  "Recent posts, reactions, and replies recorded on your account."
                )}
              </Text>

              {activityError ? (
                <Text style={[styles.metaText, { color: colors.errText }]}>
                  {t(activityError)}
                </Text>
              ) : loadingActivity && activityLogs.length === 0 ? (
                <Text style={[styles.metaText, { color: colors.muted }]}>
                  {t("Loading your recent activity...")}
                </Text>
              ) : activityLogs.length === 0 ? (
                <Text style={[styles.metaText, { color: colors.muted }]}>
                  {t("No account activity recorded yet.")}
                </Text>
              ) : (
                activityLogs.map((item) => (
                  <View
                    key={item.id}
                    style={[
                      styles.activityRow,
                      { borderBottomColor: colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.activitySummary,
                        { color: colors.text },
                      ]}
                    >
                      {t(item.summary || item.action)}
                    </Text>
                    <Text style={[styles.metaText, { color: colors.muted }]}>
                      {formatUtcTimestamp(item.created_at)}
                    </Text>
                  </View>
                ))
              )}

              {activityHasMore && (
                <TouchableOpacity
                  style={[
                    styles.pickBtn,
                    {
                      alignSelf: "center",
                      marginTop: 4,
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
                  ]}
                  disabled={loadingMoreActivity}
                  onPress={() => loadActivity(activityLogs.length, true)}
                >
                  <Text style={[styles.pickBtnText, { color: colors.text }]}>
                    {loadingMoreActivity
                      ? t("Loading...")
                      : t("Show older activity")}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </ScrollView>
      )}

      {/* Celebrations Modal */}
      <Modal
        visible={celebrationsVisible}
        animationType="fade"
        transparent
        statusBarTranslucent
        onRequestClose={() => setCelebrationsVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setCelebrationsVisible(false)}
          />
          <View
            style={[
              styles.modalCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text
                style={[
                  styles.cardTitle,
                  { color: colors.text, marginBottom: 0 },
                ]}
              >
                {t("Upcoming Celebrations (Next 7 Days)")}
              </Text>
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                onPress={() => setCelebrationsVisible(false)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  {t("Close")}
                </Text>
              </TouchableOpacity>
            </View>

            {celebrations.length === 0 ? (
              <Text style={[styles.metaText, { color: colors.muted }]}>
                {t("No friend birthdays or anniversaries in the next 7 days.")}
              </Text>
            ) : (
              celebrations.map((item) => {
                const when =
                  item.days_left === 0
                    ? t("Today")
                    : item.days_left === 1
                      ? t("Tomorrow")
                      : `${t("In")} ${item.days_left} ${t("days")}`;
                return (
                  <View
                    key={`${item.username}-${item.event_type}`}
                    style={[
                      styles.personRow,
                      { borderBottomColor: colors.border },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.personName, { color: colors.text }]}>
                        {item.display_name || item.username}
                      </Text>
                      <Text style={[styles.metaText, { color: colors.muted }]}>
                        {t(item.event_type)} · {item.event_date} · {when}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[
                        styles.miniBtn,
                        { backgroundColor: colors.accent },
                      ]}
                      onPress={() => {
                        setCelebrationsVisible(false);
                        router.push(`/user/${item.username}`);
                      }}
                    >
                      <Text style={styles.miniBtnText}>{t("View")}</Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    paddingTop: Platform.OS === "android" ? StatusBar.currentHeight ?? 0 : 0,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  pillBtn: {
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pillBtnText: { fontSize: 12.5, fontWeight: "600" },
  bannerBox: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  bannerText: { fontSize: 13, fontWeight: "600" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  scrollContent: {
    padding: 14,
    gap: 14,
    paddingBottom: Platform.OS === "android" ? 48 : 32,
  },
  card: {
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    gap: 10,
  },
  cardTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    marginBottom: 2,
  },
  langBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  langHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  langChipsRow: {
    flexDirection: "row",
    gap: 8,
    paddingVertical: 2,
  },
  langChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  langChipText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  customLangRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  metaText: { fontSize: 12.5 },
  pickBtn: {
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  pickBtnText: { fontSize: 12.5, fontWeight: "600" },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 10,
  },
  activityRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 12,
  },
  activitySummary: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "500",
  },
  personName: { fontSize: 14, fontWeight: "600" },
  miniBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  miniBtnText: { color: "#ffffff", fontSize: 12, fontWeight: "600" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    padding: 16,
  },
  modalCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  pillMuted: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  pillMutedText: {
    fontSize: 12,
    fontWeight: "600",
  },
});
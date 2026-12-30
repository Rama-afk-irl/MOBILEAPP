import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  applyOtaUpdateNow,
  checkForRequiredUpdate,
  UpdateCheckResult,
} from "../services/appUpdate";
import { useAppTheme } from "../theme/ThemeContext";
import { useLanguage } from "../i18n/LanguageContext";

export function ForceUpdateGate({ children }: { children: React.ReactNode }) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  const [state, setState] = useState<UpdateCheckResult>({
    required: false,
    optionalAvailable: false,
    policy: null,
    currentVersionCode: 0,
  });
  const [dismissedOptional, setDismissedOptional] = useState(false);
  const [busy, setBusy] = useState(false);

  const runCheck = useCallback(async () => {
    const res = await checkForRequiredUpdate();
    setState(res);
  }, []);

  useEffect(() => {
    void runCheck();
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void runCheck();
      }
    });
    return () => sub.remove();
  }, [runCheck]);

  async function handleUpdateNow() {
    if (busy) return;
    setBusy(true);
    try {
      const appliedOta = await applyOtaUpdateNow().catch(() => false);
      if (appliedOta) return;

      const url = state.policy?.download_url;
      if (url) {
        await Linking.openURL(url);
      }
    } finally {
      setBusy(false);
    }
  }

  const showModal =
    state.required || (state.optionalAvailable && !dismissedOptional);

  return (
    <>
      {children}
      <Modal
        visible={showModal}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (!state.required) setDismissedOptional(true);
        }}
      >
        <View style={styles.backdrop}>
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.title, { color: colors.text }]}>
              {state.required
                ? t("Update Required")
                : t("Update Available")}
            </Text>
            <Text style={[styles.body, { color: colors.muted }]}>
              {state.policy?.release_notes ||
                t("A newer version of CircleFeed is ready.")}
            </Text>
            <Text style={[styles.meta, { color: colors.muted }]}>
              {t("Current build")}: {state.currentVersionCode} ·{" "}
              {t("Required build")}: {state.policy?.min_supported_version_code ?? 0}
            </Text>

            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: colors.accent }]}
              disabled={busy}
              onPress={handleUpdateNow}
            >
              {busy ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text style={styles.primaryBtnText}>{t("Update Now")}</Text>
              )}
            </TouchableOpacity>

            {!state.required && (
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => setDismissedOptional(true)}
              >
                <Text style={[styles.secondaryBtnText, { color: colors.muted }]}>
                  {t("Later")}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.72)",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  title: { fontSize: 19, fontWeight: "700" },
  body: { fontSize: 14, lineHeight: 20 },
  meta: { fontSize: 12 },
  primaryBtn: {
    height: 44,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  primaryBtnText: { color: "#ffffff", fontWeight: "700", fontSize: 14.5 },
  secondaryBtn: { alignItems: "center", paddingVertical: 6 },
  secondaryBtnText: { fontSize: 13, fontWeight: "600" },
});
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Text, TouchableOpacity, View } from "react-native";
import {
  isAppBiometricLockEnabled,
  promptCircleFeedUnlock,
} from "../services/biometricLock";
import { useAppTheme } from "../theme/ThemeContext";
import { useLanguage } from "../i18n/LanguageContext";

export function CircleFeedLockGate({
  userId,
  refreshKey,
  children,
}: {
  userId: number | null;
  refreshKey: number; // bump this after toggling the setting in Settings
  children: React.ReactNode;
}) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const [lockEnabled, setLockEnabled] = useState(false);
  const [locked, setLocked] = useState(false);
  const promptingRef = useRef(false);

  const runUnlock = useCallback(async () => {
    if (promptingRef.current) return;
    promptingRef.current = true;
    try {
      const ok = await promptCircleFeedUnlock();
      if (ok) setLocked(false);
    } finally {
      promptingRef.current = false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const enabled = await isAppBiometricLockEnabled(userId);
      if (!active) return;
      setLockEnabled(enabled);
      setLocked(enabled);
      if (enabled) {
        void runUnlock();
      }
    })();
    return () => {
      active = false;
    };
  }, [userId, refreshKey, runUnlock]);

  useEffect(() => {
    if (!lockEnabled) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        setLocked(true);
      } else if (state === "active" && locked) {
        void runUnlock();
      }
    });
    return () => sub.remove();
  }, [lockEnabled, locked, runUnlock]);

  if (lockEnabled && locked) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.surface,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          gap: 14,
        }}
      >
        <Text style={{ color: colors.text, fontSize: 20, fontWeight: "700" }}>
          {t("CircleFeed Locked")}
        </Text>
        <Text
          style={{ color: colors.muted, fontSize: 13.5, textAlign: "center" }}
        >
          {t("Use your device fingerprint to open CircleFeed.")}
        </Text>
        <TouchableOpacity
          onPress={runUnlock}
          style={{
            backgroundColor: colors.accent,
            paddingHorizontal: 22,
            paddingVertical: 11,
            borderRadius: 999,
          }}
        >
          <Text style={{ color: "#ffffff", fontWeight: "700" }}>
            {t("Unlock with Fingerprint")}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return <>{children}</>;
}
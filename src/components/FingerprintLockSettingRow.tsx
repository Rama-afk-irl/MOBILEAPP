import React, { useEffect, useState } from "react";
import { Alert, Switch, Text, View } from "react-native";
import {
  getBiometricCapability,
  isAppBiometricLockEnabled,
  setAppBiometricLockEnabled,
} from "../services/biometricLock";
import { useAppTheme } from "../theme/ThemeContext";
import { useLanguage } from "../i18n/LanguageContext";

export function FingerprintLockSettingRow({
  userId,
}: {
  userId: number | null;
}) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const [enabled, setEnabled] = useState(false);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [cap, saved] = await Promise.all([
        getBiometricCapability(),
        isAppBiometricLockEnabled(userId),
      ]);
      if (!active) return;
      setSupported(cap.canEnable);
      setEnabled(saved && cap.canEnable);
    })();
    return () => {
      active = false;
    };
  }, [userId]);

  async function handleToggle(nextValue: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await setAppBiometricLockEnabled(userId, nextValue);
      if (!res.ok) {
        Alert.alert(t("Fingerprint Lock"), t(res.reason || "Could not update."));
        setEnabled(false);
        return;
      }
      setEnabled(nextValue);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingVertical: 12,
        gap: 12,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, fontWeight: "700", fontSize: 15 }}>
          {t("Fingerprint App Lock")}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 12.5, marginTop: 2 }}>
          {supported
            ? t("Optional: require your saved phone fingerprint only for CircleFeed.")
            : t("No enrolled fingerprint found on this device.")}
        </Text>
      </View>
      <Switch
        value={enabled}
        disabled={busy || (!supported && !enabled)}
        onValueChange={handleToggle}
      />
    </View>
  );
}
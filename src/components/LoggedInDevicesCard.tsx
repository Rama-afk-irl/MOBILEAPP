import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { isUnauthorizedError } from "./SharedUi";
import { DeviceSession, sessionsApi } from "../services/api";
import { useAppTheme } from "../theme/ThemeContext";
import { useLanguage } from "../i18n/LanguageContext";

interface LoggedInDevicesCardProps {
  isOffline?: boolean;
  onUnauthorized?: () => Promise<void> | void;
  onStatusChange?: (message: string) => void;
  onErrorChange?: (message: string) => void;
}

function formatWhen(iso?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDeviceLabel(session: DeviceSession): string {
  const raw = (session.device_label || "").trim();
  if (/^okhttp\//i.test(raw)) {
    return `Mobile App (${raw})`;
  }
  return raw || session.platform || "Unknown Device";
}

export default function LoggedInDevicesCard({
  isOffline = false,
  onUnauthorized,
  onStatusChange,
  onErrorChange,
}: LoggedInDevicesCardProps) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  const initialSessions = sessionsApi.getCachedSync()?.sessions;
  const [sessions, setSessions] = useState<DeviceSession[]>(initialSessions ?? []);
  const [loading, setLoading] = useState(!initialSessions);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState("");

  const reportError = useCallback(
    (msg: string) => {
      setLocalError(msg);
      onErrorChange?.(msg);
    },
    [onErrorChange]
  );

  const reportStatus = useCallback(
    (msg: string) => {
      setLocalError("");
      onStatusChange?.(msg);
    },
    [onStatusChange]
  );

  const loadSessions = useCallback(async () => {
    if (isOffline) {
      setLoading(false);
      return;
    }
    setLocalError("");
    try {
      const res = await sessionsApi.list();
      setSessions(Array.isArray(res?.sessions) ? res.sessions : []);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await onUnauthorized?.();
        return;
      }
      reportError(
        err instanceof Error ? err.message : "Could not load active sessions."
      );
    } finally {
      setLoading(false);
    }
  }, [isOffline, onUnauthorized, reportError]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function runRevoke(session: DeviceSession) {
    if (revokingId || isOffline) return;
    setRevokingId(session.id);
    setLocalError("");

    try {
      const res = await sessionsApi.revoke(session.id);
      if (res?.revoked_current || session.is_current) {
        await onUnauthorized?.();
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      reportStatus(
        `${t("Signed out of")} ${formatDeviceLabel(session)}.`
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await onUnauthorized?.();
        return;
      }
      reportError(
        err instanceof Error ? err.message : "Could not remove device session."
      );
    } finally {
      setRevokingId(null);
    }
  }

  function handleRevokePress(session: DeviceSession) {
    if (revokingId || isOffline) return;
    const label = formatDeviceLabel(session);
    Alert.alert(
      session.is_current
        ? t("Log out of this device?")
        : t("Remove device session?"),
      session.is_current
        ? t("You will need to sign in again on this device.")
        : `${t("Sign out of")} ${label}?`,
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: session.is_current ? t("Log out") : t("Remove"),
          style: "destructive",
          onPress: () => void runRevoke(session),
        },
      ]
    );
  }

  async function handleRevokeOthers() {
    if (revokingId || isOffline) return;
    setRevokingId("others");
    setLocalError("");

    try {
      await sessionsApi.revokeOthers();
      await loadSessions();
      reportStatus(t("Signed out of all other devices."));
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await onUnauthorized?.();
        return;
      }
      reportError(
        err instanceof Error
          ? err.message
          : "Could not sign out of other devices."
      );
    } finally {
      setRevokingId(null);
    }
  }

  if (isOffline && sessions.length === 0) {
    return null;
  }

  const hasOtherSessions = sessions.some((s) => !s.is_current);

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: colors.text }]}>
          {t("Logged-In Devices")} ({sessions.length})
        </Text>

        {!isOffline && hasOtherSessions && (
          <TouchableOpacity
            style={[
              styles.miniBtn,
              { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
            ]}
            disabled={revokingId !== null}
            onPress={handleRevokeOthers}
          >
            <Text style={[styles.miniBtnText, { color: colors.textSecondary }]}>
              {revokingId === "others" ? "..." : t("Log out others")}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <Text style={[styles.metaText, { color: colors.muted }]}>
        {t("Remove any device session to sign that device out of your account.")}
      </Text>

      {localError ? (
        <Text style={[styles.metaText, { color: colors.errText }]}>
          {t(localError)}
        </Text>
      ) : null}

      {loading ? (
        <ActivityIndicator size="small" color={colors.accent} style={{ marginVertical: 6 }} />
      ) : sessions.length === 0 ? (
        <Text style={[styles.metaText, { color: colors.muted }]}>
          {t("No active device sessions found.")}
        </Text>
      ) : (
        sessions.map((s, idx) => {
          const busy = revokingId === s.id;
          const metaParts = [
            s.platform ? s.platform.toUpperCase() : "",
            s.ip_address || "",
            s.last_active_at ? `${t("Active")} ${formatWhen(s.last_active_at)}` : "",
          ].filter(Boolean);

          return (
            <View
              key={s.id}
              style={[
                styles.row,
                { borderBottomColor: colors.border },
                idx === sessions.length - 1 && { borderBottomWidth: 0 },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <View style={styles.labelRow}>
                  <Text style={[styles.deviceTitle, { color: colors.text }]}>
                    {formatDeviceLabel(s)}
                  </Text>
                  {s.is_current && (
                    <View
                      style={[
                        styles.badge,
                        { backgroundColor: colors.accentSoft },
                      ]}
                    >
                      <Text style={[styles.badgeText, { color: colors.accent }]}>
                        {t("This device")}
                      </Text>
                    </View>
                  )}
                </View>

                {metaParts.length > 0 && (
                  <Text style={[styles.metaText, { color: colors.muted }]}>
                    {metaParts.join(" · ")}
                  </Text>
                )}
              </View>

              {!isOffline && (
                <TouchableOpacity
                  style={[
                    styles.miniBtn,
                    {
                      backgroundColor: s.is_current
                        ? colors.surfaceSubtle
                        : colors.accent,
                      borderColor: s.is_current ? colors.border : colors.accent,
                    },
                  ]}
                  disabled={revokingId !== null}
                  onPress={() => handleRevokePress(s)}
                >
                  <Text
                    style={[
                      styles.miniBtnText,
                      { color: s.is_current ? colors.textSecondary : "#ffffff" },
                    ]}
                  >
                    {busy ? "..." : s.is_current ? t("Log out") : t("Remove")}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    fontSize: 16.5,
    fontWeight: "700",
    flexShrink: 1,
  },
  metaText: {
    fontSize: 12.5,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  deviceTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
  miniBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  miniBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
});
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { API_BASE_URL } from "../config/api";
import { useAppTheme } from "../theme/ThemeContext";

export function resolveMediaUrl(url?: string): string {
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  return `${API_BASE_URL}${url.startsWith("/") ? "" : "/"}${url}`;
}

export function isUnauthorizedError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("HTTP 401");
}

export function formatPostTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const localStr = d.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const utcStr = d.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    });
    return `${localStr} (${utcStr} UTC)`;
  } catch {
    return iso;
  }
}

export function formatUtcTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return (
      d.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: "UTC",
      }) + " UTC"
    );
  } catch {
    return iso;
  }
}

export function UserAvatar({
  avatarUrl,
  label,
  size = 38,
}: {
  avatarUrl?: string;
  label: string;
  size?: number;
}) {
  const { colors } = useAppTheme();
  const uri = resolveMediaUrl(avatarUrl);
  if (uri) {
    return (
      <Image
        source={{ uri }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
      />
    );
  }
  return (
    <View
      style={[
        styles.avatarCircle,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: colors.avatarBg,
        },
      ]}
    >
      <Text
        style={[
          styles.avatarText,
          { color: colors.avatarText, fontSize: Math.max(11, size * 0.34) },
        ]}
      >
        {(label || "U").slice(0, 2).toUpperCase()}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  avatarCircle: {
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: {
    fontWeight: "700",
  },
});

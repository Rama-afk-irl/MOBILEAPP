import React, { createContext, useContext, useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, useColorScheme } from "react-native";
import * as SecureStore from "expo-secure-store";

export type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "circlefeed_theme";

export interface ThemePalette {
  mode: ThemeMode;
  bg: string;
  surface: string;
  surfaceSubtle: string;
  surfaceHover: string;
  text: string;
  textSecondary: string;
  muted: string;
  border: string;
  accent: string;
  accentSoft: string;
  like: string;
  likeSoft: string;
  errBg: string;
  errText: string;
  errBorder: string;
  okBg: string;
  okText: string;
  okBorder: string;
  amberBg: string;
  amberText: string;
  avatarBg: string;
  avatarText: string;
}

const LIGHT_COLORS: ThemePalette = {
  mode: "light",
  bg: "#f8fafc",
  surface: "#ffffff",
  surfaceSubtle: "#f1f5f9",
  surfaceHover: "#e2e8f0",
  text: "#0f172a",
  textSecondary: "#475569",
  muted: "#64748b",
  border: "rgba(15, 23, 42, 0.08)",
  accent: "#2563eb",
  accentSoft: "rgba(37, 99, 235, 0.11)",
  like: "#e11d48",
  likeSoft: "rgba(225, 29, 72, 0.12)",
  errBg: "#fef2f2",
  errText: "#991b1b",
  errBorder: "#fecaca",
  okBg: "#ecfdf5",
  okText: "#065f46",
  okBorder: "#a7f3d0",
  amberBg: "rgba(245, 158, 11, 0.14)",
  amberText: "#d97706",
  avatarBg: "#e0e7ff",
  avatarText: "#2563eb",
};

const DARK_COLORS: ThemePalette = {
  mode: "dark",
  bg: "#090d16",
  surface: "#111827",
  surfaceSubtle: "#1f2937",
  surfaceHover: "#283548",
  text: "#f8fafc",
  textSecondary: "#cbd5e1",
  muted: "#94a3b8",
  border: "rgba(248, 250, 252, 0.08)",
  accent: "#3b82f6",
  accentSoft: "rgba(59, 130, 246, 0.16)",
  like: "#fb7185",
  likeSoft: "rgba(251, 113, 133, 0.16)",
  errBg: "#3b1219",
  errText: "#fecaca",
  errBorder: "#7f1d1d",
  okBg: "#064e3b",
  okText: "#a7f3d0",
  okBorder: "#047857",
  amberBg: "rgba(245, 158, 11, 0.18)",
  amberText: "#fbbf24",
  avatarBg: "rgba(59, 130, 246, 0.2)",
  avatarText: "#60a5fa",
};

interface ThemeContextValue {
  mode: ThemeMode;
  colors: ThemePalette;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: "light",
  colors: LIGHT_COLORS,
  toggleTheme: () => {},
});

/** Provides light/dark theme tokens matching the CircleFeed web UI. */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setMode] = useState<ThemeMode>(
    systemScheme === "dark" ? "dark" : "light"
  );

  useEffect(() => {
    let active = true;
    SecureStore.getItemAsync(THEME_STORAGE_KEY)
      .then((saved) => {
        if (!active) return;
        if (saved === "light" || saved === "dark") {
          setMode(saved);
        }
      })
      .catch(() => {
        // Ignore storage errors
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleTheme = () => {
    setMode((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      SecureStore.setItemAsync(THEME_STORAGE_KEY, next).catch(() => {});
      return next;
    });
  };

  const colors = mode === "dark" ? DARK_COLORS : LIGHT_COLORS;

  return (
    <ThemeContext.Provider value={{ mode, colors, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useAppTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

/** Pill button matching the web ThemeToggle control. */
export function ThemeTogglePill() {
  const { mode, colors, toggleTheme } = useAppTheme();

  return (
    <TouchableOpacity
      onPress={toggleTheme}
      accessibilityLabel="Toggle color theme"
      style={[
        pillStyles.btn,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
        },
      ]}
    >
      <Text style={[pillStyles.text, { color: colors.text }]}>
        {mode === "dark" ? "☀️ Light" : "🌙 Dark"}
      </Text>
    </TouchableOpacity>
  );
}

const pillStyles = StyleSheet.create({
  btn: {
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  text: {
    fontSize: 12,
    fontWeight: "600",
  },
});

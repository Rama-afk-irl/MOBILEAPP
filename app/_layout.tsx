import { useEffect } from "react";
import { View } from "react-native";
import { Stack, usePathname } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { ThemeProvider, useAppTheme } from "../src/theme/ThemeContext";
import { LanguageProvider } from "../src/i18n/LanguageContext";
import { getAuthToken } from "../src/services/api";
import {
  initTelemetry,
  setLogAuthProvider,
  setLogContext,
} from "../src/utils/logger";

function ThemedRootStack() {
  const { mode, colors } = useAppTheme();
  const pathname = usePathname();

  useEffect(() => {
    initTelemetry();
    setLogAuthProvider(() => getAuthToken());
    return () => setLogAuthProvider(null);
  }, []);

  useEffect(() => {
    setLogContext({ route: pathname || "/" });
  }, [pathname]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={mode === "dark" ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
        }}
      />
    </View>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LanguageProvider>
        <ThemeProvider>
          <ThemedRootStack />
        </ThemeProvider>
      </LanguageProvider>
    </SafeAreaProvider>
  );
}
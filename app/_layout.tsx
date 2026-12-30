import { useEffect, useState } from "react";
import { View } from "react-native";
import { Stack, usePathname } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { ThemeProvider, useAppTheme } from "../src/theme/ThemeContext";
import { LanguageProvider } from "../src/i18n/LanguageContext";
import { getAuthToken, socialApi } from "../src/services/api";
import { CircleFeedLockGate } from "../src/components/CircleFeedLockGate";
import {
  initTelemetry,
  setLogAuthProvider,
  setLogContext,
} from "../src/utils/logger";

function ThemedRootStack() {
  const { mode, colors } = useAppTheme();
  const pathname = usePathname();
  const [lockRefreshKey, setLockRefreshKey] = useState(0);

  const currentUserId = socialApi.getCachedBootstrapSync()?.user?.id ?? null;

  useEffect(() => {
    initTelemetry();
    setLogAuthProvider(() => getAuthToken());
    return () => setLogAuthProvider(null);
  }, []);

  useEffect(() => {
    setLogContext({ route: pathname || "/" });
    // Re-check lock preference when returning from Settings or Login
    setLockRefreshKey((prev) => prev + 1);
  }, [pathname]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={mode === "dark" ? "light" : "dark"} />
      <CircleFeedLockGate userId={currentUserId} refreshKey={lockRefreshKey}>
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
      </CircleFeedLockGate>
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
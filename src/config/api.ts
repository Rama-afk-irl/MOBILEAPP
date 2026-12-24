import { Platform } from "react-native";

const LAN_HOST = "192.168.29.44";
const BACKEND_PORT = 8000;

// Set USE_ANDROID_EMULATOR_LOOPBACK = true only when running inside an Android emulator
const USE_ANDROID_EMULATOR_LOOPBACK = false;

const resolvedHost =
  Platform.OS === "android" && USE_ANDROID_EMULATOR_LOOPBACK
    ? "10.0.2.2"
    : LAN_HOST;

export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL?.trim() ||
  `http://${resolvedHost}:${BACKEND_PORT}`;

export const WS_FEED_URL =
  process.env.EXPO_PUBLIC_WS_FEED_URL?.trim() ||
  `${API_BASE_URL.replace(/^http/, "ws")}/ws/feed`;
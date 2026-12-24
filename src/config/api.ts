import { Platform } from "react-native";

const LAN_HOST = "192.168.29.44";
const BACKEND_PORT = 8000;
const PRODUCTION_API_URL = "https://webapp-o7g2.onrender.com";

// Set USE_ANDROID_EMULATOR_LOOPBACK = true only when running inside an Android emulator
const USE_ANDROID_EMULATOR_LOOPBACK = false;

const resolvedHost =
  Platform.OS === "android" && USE_ANDROID_EMULATOR_LOOPBACK
    ? "10.0.2.2"
    : LAN_HOST;

const fallbackBaseUrl =
  PRODUCTION_API_URL || `http://${resolvedHost}:${BACKEND_PORT}`;

export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_URL?.trim() ||
  process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ||
  fallbackBaseUrl
).replace(/\/+$/, "");

export const WS_BASE_URL = (
  process.env.EXPO_PUBLIC_WS_BASE_URL?.trim() ||
  API_BASE_URL.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://")
).replace(/\/+$/, "");

export const WS_FEED_URL = (
  process.env.EXPO_PUBLIC_WS_FEED_URL?.trim() || `${WS_BASE_URL}/ws/feed`
).replace(/\/+$/, "");

export const FEED_WS_URL = WS_FEED_URL;
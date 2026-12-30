import AsyncStorage from "@react-native-async-storage/async-storage";
import * as LocalAuthentication from "expo-local-authentication";

const DEVICE_LOCK_KEY = "circlefeed_rn_biometric_lock:v1:device_default";
const keyForUser = (userId: number | string | null) =>
  `circlefeed_rn_biometric_lock:v1:${userId ?? "guest"}`;

export async function getBiometricCapability() {
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const isEnrolled = await LocalAuthentication.isEnrolledAsync();
  const types = hasHardware
    ? await LocalAuthentication.supportedAuthenticationTypesAsync()
    : [];

  return {
    hasHardware,
    isEnrolled,
    hasFingerprint: types.includes(
      LocalAuthentication.AuthenticationType.FINGERPRINT
    ),
    canEnable: hasHardware && isEnrolled,
  };
}

export async function isAppBiometricLockEnabled(
  userId: number | string | null
): Promise<boolean> {
  if (userId != null) {
    const raw = await AsyncStorage.getItem(keyForUser(userId));
    return raw === "true";
  }
  const fallback = await AsyncStorage.getItem(DEVICE_LOCK_KEY);
  return fallback === "true";
}

export async function setAppBiometricLockEnabled(
  userId: number | string | null,
  enabled: boolean
): Promise<{ ok: boolean; reason?: string }> {
  if (!enabled) {
    await AsyncStorage.multiSet([
      [keyForUser(userId), "false"],
      [DEVICE_LOCK_KEY, "false"],
    ]);
    return { ok: true };
  }

  const cap = await getBiometricCapability();
  if (!cap.hasHardware) {
    return { ok: false, reason: "This device has no biometric sensor." };
  }
  if (!cap.isEnrolled) {
    return {
      ok: false,
      reason: "Add a fingerprint in your phone Settings first.",
    };
  }

  // Verify with an already-enrolled fingerprint before enabling for CircleFeed
  const auth = await LocalAuthentication.authenticateAsync({
    promptMessage: "Verify fingerprint to enable CircleFeed lock",
    cancelLabel: "Cancel",
    disableDeviceFallback: true, // fingerprint only (set false if you want PIN fallback)
  });

  if (!auth.success) {
    return { ok: false, reason: "Fingerprint verification was cancelled." };
  }

  await AsyncStorage.multiSet([
    [keyForUser(userId), "true"],
    [DEVICE_LOCK_KEY, "true"],
  ]);
  return { ok: true };
}

export async function promptCircleFeedUnlock(): Promise<boolean> {
  const res = await LocalAuthentication.authenticateAsync({
    promptMessage: "Unlock CircleFeed",
    cancelLabel: "Cancel",
    disableDeviceFallback: true,
  });
  return res.success;
}
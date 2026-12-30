import * as Application from "expo-application";
import * as Updates from "expo-updates";
import { apiRequest } from "./api";

export interface AppVersionPolicy {
  latest_version_code: number;
  min_supported_version_code: number;
  force_ota: boolean;
  download_url: string;
  release_notes: string;
}

export interface UpdateCheckResult {
  required: boolean;
  optionalAvailable: boolean;
  policy: AppVersionPolicy | null;
  currentVersionCode: number;
}

export function getCurrentVersionCode(): number {
  const raw = Application.nativeBuildVersion;
  const parsed = raw ? Number.parseInt(raw, 10) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function fetchVersionPolicy(): Promise<AppVersionPolicy | null> {
  try {
    return await apiRequest<AppVersionPolicy>("/api/app/version", {
      action: "check_app_version",
      intent: "Check required CircleFeed version policy",
    });
  } catch {
    return null;
  }
}

export async function applyOtaUpdateNow(): Promise<boolean> {
  if (__DEV__ || !Updates.isEnabled) return false;
  const check = await Updates.checkForUpdateAsync();
  if (!check.isAvailable) return false;
  await Updates.fetchUpdateAsync();
  await Updates.reloadAsync();
  return true;
}

export async function checkForRequiredUpdate(): Promise<UpdateCheckResult> {
  const currentVersionCode = getCurrentVersionCode();
  const policy = await fetchVersionPolicy();

  if (!policy) {
    return {
      required: false,
      optionalAvailable: false,
      policy: null,
      currentVersionCode,
    };
  }

  if (policy.force_ota && !__DEV__ && Updates.isEnabled) {
    try {
      const ota = await Updates.checkForUpdateAsync();
      if (ota.isAvailable) {
        await Updates.fetchUpdateAsync();
        await Updates.reloadAsync();
      }
    } catch {
      // Fall through to native version check if OTA fails
    }
  }

  const required = currentVersionCode < policy.min_supported_version_code;
  const optionalAvailable =
    !required && currentVersionCode < policy.latest_version_code;

  return {
    required,
    optionalAvailable,
    policy,
    currentVersionCode,
  };
}
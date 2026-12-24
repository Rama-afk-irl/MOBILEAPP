import { AppState, type AppStateStatus } from "react-native";
import * as Clipboard from "expo-clipboard";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogPlatform = "mobile" | "web";
export type LogOutcome = "started" | "succeeded" | "failed" | "crashed";

export interface LogErrorInfo {
  name: string;
  message: string;
  stack?: string;
  status?: number;
  fatal?: boolean;
}

export interface LogContext {
  userId?: number | string | null;
  username?: string | null;
  route?: string;
  release?: string;
}

export interface LogOptions {
  traceId?: string;
  durationMs?: number;
  userId?: number | string | null;
  username?: string | null;
  route?: string;
  action?: string;
  intent?: string;
  outcome?: LogOutcome;
  error?: unknown;
  fatal?: boolean;
}

export interface LogEntry {
  ts: string;
  local_ts: string;
  app: "circlefeed";
  platform: LogPlatform;
  env: "development" | "production";
  release?: string;
  session_id: string;
  trace_id?: string;
  user_id: number | string | null;
  username?: string | null;
  route?: string;
  action: string;
  intent?: string;
  outcome?: LogOutcome;
  level: LogLevel;
  event: string;
  duration_ms?: number;
  error?: LogErrorInfo;
  meta?: Record<string, unknown>;
}

type AuthTokenProvider = () => Promise<string | null> | string | null;

const REDACTED_KEY_PATTERN =
  /^(token|password|authorization|cookie|set-cookie|secret|api_?key|access_?token|refresh_?token|body)$/i;
const MAX_DEV_BUFFER = 200;
const MAX_QUEUE_SIZE = 250;
const BATCH_SIZE = 25;
const FLUSH_INTERVAL_MS = 4000;

declare const __DEV__: boolean | undefined;
const isDev = typeof __DEV__ !== "undefined" ? __DEV__ : false;

const SESSION_ID = `mob_${Date.now().toString(36)}_${Math.random()
  .toString(36)
  .slice(2, 7)}`;

let currentUserId: number | string | null = null;
let currentUsername: string | null = null;
let currentRoute: string | undefined;
let currentRelease: string | undefined =
  typeof process !== "undefined" && process.env?.EXPO_PUBLIC_APP_VERSION
    ? process.env.EXPO_PUBLIC_APP_VERSION
    : undefined;
let authTokenProvider: AuthTokenProvider | null = null;

let devLogBuffer: LogEntry[] = [];
let shipQueue: LogEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let isFlushing = false;
let appStateSubAttached = false;
let crashHooksAttached = false;

function formatLocalTimestamp(date: Date): string {
  try {
    return date.toLocaleString();
  } catch {
    return date.toISOString();
  }
}

function normalizeError(err: unknown, fatal = false): LogErrorInfo | undefined {
  if (err === null || err === undefined) return undefined;

  if (err instanceof Error) {
    const status =
      "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : undefined;
    return {
      name: err.name || "Error",
      message: err.message,
      ...(err.stack ? { stack: err.stack.slice(0, 2500) } : {}),
      ...(typeof status === "number" ? { status } : {}),
      ...(fatal ? { fatal: true } : {}),
    };
  }

  if (typeof err === "object") {
    const obj = err as Record<string, unknown>;
    return {
      name: typeof obj.name === "string" ? obj.name : "Error",
      message:
        typeof obj.message === "string" ? obj.message : JSON.stringify(obj),
      ...(typeof obj.stack === "string"
        ? { stack: obj.stack.slice(0, 2500) }
        : {}),
      ...(typeof obj.status === "number" ? { status: obj.status } : {}),
      ...(fatal ? { fatal: true } : {}),
    };
  }

  return {
    name: "Error",
    message: String(err),
    ...(fatal ? { fatal: true } : {}),
  };
}

function getIngestUrl(): string | null {
  const rawBase =
    typeof process !== "undefined" && process.env?.EXPO_PUBLIC_API_URL
      ? process.env.EXPO_PUBLIC_API_URL.trim()
      : "";
  const explicitEnabled =
    typeof process !== "undefined" &&
    process.env?.EXPO_PUBLIC_ENABLE_REMOTE_LOGS === "true";

  if (!explicitEnabled || !rawBase) return null;
  return `${rawBase.replace(/\/+$/, "")}/api/logs`;
}

function sanitizeValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>()
): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 4) return "[MAX_DEPTH]";

  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }

  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value
      .slice(0, 25)
      .map((item) => sanitizeValue(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = REDACTED_KEY_PATTERN.test(k.trim())
      ? "[REDACTED]"
      : sanitizeValue(v, depth + 1, seen);
  }
  return out;
}

function sanitizeMeta(
  meta?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  return sanitizeValue(meta) as Record<string, unknown>;
}

export function setLogAuthProvider(provider: AuthTokenProvider | null): void {
  authTokenProvider = provider;
}

export function setLogContext(ctx: LogContext): void {
  if (ctx.userId !== undefined) currentUserId = ctx.userId;
  if (ctx.username !== undefined) currentUsername = ctx.username;
  if (ctx.route !== undefined) currentRoute = ctx.route;
  if (ctx.release !== undefined) currentRelease = ctx.release;
}

export function createTraceId(prefix = "req"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

export async function flushLogs(): Promise<void> {
  const ingestUrl = getIngestUrl();
  if (!ingestUrl || isFlushing || shipQueue.length === 0) return;

  isFlushing = true;
  const batch = shipQueue.splice(0, BATCH_SIZE);

  try {
    const token = authTokenProvider ? await authTokenProvider() : null;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Client-Platform": "mobile",
      "X-Session-Id": SESSION_ID,
      "X-Request-Id": createTraceId("log"),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(ingestUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ entries: batch }),
    });
    if (!res.ok) {
      shipQueue = [...batch, ...shipQueue].slice(-MAX_QUEUE_SIZE);
    }
  } catch {
    shipQueue = [...batch, ...shipQueue].slice(-MAX_QUEUE_SIZE);
  } finally {
    isFlushing = false;
    if (shipQueue.length > 0) {
      scheduleFlush();
    }
  }
}

function scheduleFlush(): void {
  if (flushTimer || !getIngestUrl()) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushLogs();
  }, FLUSH_INTERVAL_MS);
}

function ensureAppStateListener(): void {
  if (appStateSubAttached) return;
  appStateSubAttached = true;

  AppState.addEventListener("change", (state: AppStateStatus) => {
    if (state === "background" || state === "inactive") {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      void flushLogs();
    }
  });
}

export function installCrashHandlers(): void {
  if (crashHooksAttached) return;
  crashHooksAttached = true;

  const errorUtils = (
    globalThis as unknown as {
      ErrorUtils?: {
        getGlobalHandler?: () => (err: unknown, isFatal?: boolean) => void;
        setGlobalHandler?: (fn: (err: unknown, isFatal?: boolean) => void) => void;
      };
    }
  ).ErrorUtils;

  if (errorUtils?.getGlobalHandler && errorUtils?.setGlobalHandler) {
    const prevHandler = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      logEvent(
        "error",
        "app_crash",
        { reason: isFatal ? "fatal_js_exception" : "uncaught_js_error" },
        {
          action: "app_runtime",
          intent: "Keep mobile app running without crashing",
          outcome: "crashed",
          error,
          fatal: Boolean(isFatal),
        }
      );
      void flushLogs();
      prevHandler?.(error, isFatal);
    });
  }
}

export function initTelemetry(): void {
  ensureAppStateListener();
  installCrashHandlers();
}

function formatConsoleLine(entry: LogEntry): string {
  const userLabel =
    entry.user_id !== null
      ? entry.username
        ? `${entry.user_id}(@${entry.username})`
        : String(entry.user_id)
      : "anon";

  const parts = [
    `[${entry.app}:${entry.platform}]`,
    entry.level.toUpperCase(),
    `at=${entry.local_ts}`,
    `user=${userLabel}`,
    `action=${entry.action}`,
    ...(entry.outcome ? [`outcome=${entry.outcome}`] : []),
    `event=${entry.event}`,
    `route=${entry.route ?? "-"}`,
    `sess=${entry.session_id}`,
  ];
  if (entry.trace_id) parts.push(`trace=${entry.trace_id}`);
  if (typeof entry.duration_ms === "number") {
    parts.push(`dur=${entry.duration_ms}ms`);
  }
  if (entry.error) {
    parts.push(`err=${entry.error.name}:${entry.error.message}`);
  }
  const metaJson = entry.meta ? ` ${JSON.stringify(entry.meta)}` : "";
  const stackLine = entry.error?.stack ? `\n${entry.error.stack}` : "";
  return `${parts.join(" ")}${metaJson}${stackLine}`;
}

export function logEvent(
  level: LogLevel,
  event: string,
  meta?: Record<string, unknown>,
  opts?: LogOptions
): void {
  if (!isDev && level === "debug") return;

  initTelemetry();

  const now = new Date();
  const resolvedUserId =
    opts?.userId !== undefined ? opts.userId : currentUserId;
  const resolvedUsername =
    opts?.username !== undefined ? opts.username : currentUsername;
  const resolvedRoute = opts?.route !== undefined ? opts.route : currentRoute;
  const errorInfo = normalizeError(opts?.error, opts?.fatal);

  const entry: LogEntry = {
    ts: now.toISOString(),
    local_ts: formatLocalTimestamp(now),
    app: "circlefeed",
    platform: "mobile",
    env: isDev ? "development" : "production",
    ...(currentRelease ? { release: currentRelease } : {}),
    session_id: SESSION_ID,
    ...(opts?.traceId ? { trace_id: opts.traceId } : {}),
    user_id: resolvedUserId,
    ...(resolvedUsername !== undefined ? { username: resolvedUsername } : {}),
    ...(resolvedRoute ? { route: resolvedRoute } : {}),
    action: opts?.action ?? event,
    ...(opts?.intent ? { intent: opts.intent } : {}),
    outcome:
      opts?.outcome ??
      (errorInfo ? (errorInfo.fatal ? "crashed" : "failed") : undefined),
    level,
    event,
    ...(typeof opts?.durationMs === "number"
      ? { duration_ms: opts.durationMs }
      : {}),
    ...(errorInfo ? { error: errorInfo } : {}),
    ...(meta ? { meta: sanitizeMeta(meta) } : {}),
  };

  if (isDev) {
    devLogBuffer = [...devLogBuffer.slice(-(MAX_DEV_BUFFER - 1)), entry];
    const line = formatConsoleLine(entry);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  }

  if (getIngestUrl() && level !== "debug") {
    shipQueue = [...shipQueue.slice(-(MAX_QUEUE_SIZE - 1)), entry];
    if (shipQueue.length >= BATCH_SIZE || level === "error") {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      void flushLogs();
    } else {
      scheduleFlush();
    }
  }
}

export function getDevLogs(): LogEntry[] {
  if (!isDev) return [];
  return [...devLogBuffer];
}

export function getDevLogsJson(): string {
  if (!isDev) return "[]";
  return JSON.stringify(devLogBuffer, null, 2);
}

export function clearDevLogs(): void {
  if (!isDev) return;
  devLogBuffer = [];
}

export async function copyDevLogsToClipboard(): Promise<boolean> {
  if (!isDev) return false;
  await Clipboard.setStringAsync(getDevLogsJson());
  return true;
}
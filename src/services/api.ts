import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { API_BASE_URL } from "../config/api";
import { createTraceId, logEvent, setLogContext } from "../utils/logger";

const TOKEN_KEY = "social_auth_token";
const CACHE_PREFIX = "circlefeed_offline_v1_";
const REQUEST_TIMEOUT_MS = 65000; // Covers Render free-tier cold starts

export type SessionExpiredHandler = () => void | Promise<void>;

let sessionExpiredHandler: SessionExpiredHandler | null = null;
let handlingUnauthorized = false;

export function setSessionExpiredHandler(
  handler: SessionExpiredHandler | null
): void {
  sessionExpiredHandler = handler;
}

export type FriendRelation =
  | "none"
  | "friends"
  | "outgoing_pending"
  | "incoming_pending";

export const POST_REACTIONS = ["❤️", "😂", "😮", "👏", "🔥"] as const;
export type ReactionEmoji = (typeof POST_REACTIONS)[number];
export type PostVisibility = "public" | "private";

export interface AuthorInfo {
  id: number;
  username: string;
  full_name: string;
  avatar_url: string;
}

export interface CommentItem {
  id: number;
  post_id: number;
  body: string;
  created_at: string;
  author: AuthorInfo;
}

export interface PostItem {
  id: number;
  content: string;
  image_url: string;
  visibility: PostVisibility;
  created_at: string;
  author: AuthorInfo;
  reactions: Record<string, number>;
  my_reaction: string | null;
  likes_count: number;
  liked_by_me: boolean;
  comments: CommentItem[];
}

export interface PostsResponse {
  posts: PostItem[];
  page: number;
  total_pages: number;
  total_count: number;
  has_next: boolean;
  _offline?: boolean;
}

export interface FriendPerson {
  id: number;
  username: string;
  full_name: string;
  avatar_url: string;
  city?: string;
  relation: FriendRelation;
  request_id?: number | null;
  suggestion_reason?: string;
  mutual_count?: number;
}

export interface CelebrationItem {
  username: string;
  display_name: string;
  avatar_url: string;
  event_type: string;
  days_left: number;
  event_date: string;
}

export interface ActivityLogItem {
  id: number;
  action: string;
  entity_type: string;
  entity_id: number | null;
  metadata: Record<string, unknown>;
  summary: string;
  created_at: string;
}

export interface ActivityLogsResponse {
  logs: ActivityLogItem[];
  total_count: number;
  total_posts: number;
  total_comments: number;
  total_reactions: number;
  post_ids?: number[];
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface UserProfileDetail {
  id: number;
  username: string;
  full_name: string;
  avatar_url: string;
  city: string;
  bio: string;
  email: string;
  phone: string;
  favorite_food: string;
  hobbies: string;
  date_of_birth: string;
  anniversary_date: string;
  is_friend: boolean;
  is_self: boolean;
  relation:
    | "self"
    | "friends"
    | "outgoing_pending"
    | "incoming_pending"
    | "none";
  request_id: number | null;
  mutual_friends: Array<{
    id: number;
    username: string;
    full_name: string;
    city?: string;
    avatar_url: string;
  }>;
}

export interface SessionBootstrapResponse {
  user?: {
    id: number;
    username: string;
    auth_provider?: string;
    full_name: string;
    email?: string;
    phone?: string;
    date_of_birth?: string;
    anniversary_date?: string;
    city?: string;
    favorite_food?: string;
    hobbies?: string;
    bio?: string;
    avatar_url: string;
  } | null;
  notifications?: CelebrationItem[];
  show_celebration_popup?: boolean;
  _offline?: boolean;
}

export interface ApiRequestInit extends RequestInit {
  silentStatuses?: number[];
  action?: string;
  intent?: string;
  timeoutMs?: number;
}

export class HttpApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function isUnauthorizedError(err: unknown): boolean {
  return err instanceof HttpApiError && err.status === 401;
}

export function isTransientHttpStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 529);
}

export interface NotificationActor {
  id: number;
  username: string;
  full_name: string;
  avatar_url: string;
}

export interface AppNotification {
  id: number;
  recipient_id: number;
  type: string;
  entity_type: string;
  entity_id: number | null;
  body: string;
  metadata?: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
  actor: NotificationActor;
}

export interface NotificationsListResponse {
  notifications: AppNotification[];
  unread_count: number;
  _offline?: boolean;
}

export type UnifiedNotificationEntry =
  | {
      kind: "activity";
      id: string;
      sortTime: number;
      item: AppNotification;
    }
  | {
      kind: "celebration";
      id: string;
      sortTime: number;
      item: CelebrationItem;
    };

function isNetworkFailure(err: unknown): boolean {
  if (err instanceof HttpApiError) {
    return isTransientHttpStatus(err.status);
  }
  if (err instanceof TypeError) return true;
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`.toLowerCase()
      : String(err).toLowerCase();
  return (
    msg.includes("network request failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("fetch failed") ||
    msg.includes("networkerror") ||
    msg.includes("unknownhostexception") ||
    msg.includes("unable to resolve host") ||
    msg.includes("no address associated with hostname") ||
    msg.includes("enamenotfound") ||
    msg.includes("eai_again") ||
    msg.includes("enetdown") ||
    msg.includes("ehostunreach") ||
    msg.includes("connectexception") ||
    msg.includes("failed to connect") ||
    msg.includes("timeout") ||
    msg.includes("aborted") ||
    msg.includes("aborterror")
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: init.signal ?? controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

const memoryCache = new Map<string, unknown>();
let cachedAuthToken: string | null | undefined = undefined;

export function readCacheSync<T>(key: string): T | null {
  return memoryCache.has(key) ? (memoryCache.get(key) as T) : null;
}

async function readCache<T>(key: string): Promise<T | null> {
  if (memoryCache.has(key)) {
    return memoryCache.get(key) as T;
  }
  try {
    const raw = await AsyncStorage.getItem(`${CACHE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memoryCache.set(key, parsed);
    return parsed;
  } catch (err) {
    logEvent(
      "warn",
      "cache_read_failed",
      { key },
      { action: "read_cache", outcome: "failed", error: err }
    );
    return null;
  }
}

async function writeCache<T>(key: string, value: T): Promise<void> {
  memoryCache.set(key, value);
  try {
    await AsyncStorage.setItem(`${CACHE_PREFIX}${key}`, JSON.stringify(value));
  } catch (err) {
    logEvent(
      "warn",
      "cache_write_failed",
      { key },
      { action: "write_cache", outcome: "failed", error: err }
    );
  }
}

export async function getAuthToken(): Promise<string | null> {
  if (cachedAuthToken !== undefined) {
    return cachedAuthToken;
  }
  try {
    const token = await SecureStore.getItemAsync(TOKEN_KEY);
    cachedAuthToken = token;
    return token;
  } catch (err) {
    logEvent(
      "warn",
      "auth_token_read_failed",
      undefined,
      { action: "read_auth_token", outcome: "failed", error: err }
    );
    return null;
  }
}

export async function setAuthToken(token: string | null): Promise<void> {
  cachedAuthToken = token;
  if (!token) {
    memoryCache.clear();
    setLogContext({ userId: null, username: null });
  }
  try {
    if (token) {
      await SecureStore.setItemAsync(TOKEN_KEY, token);
      logEvent("info", "auth_token_saved", undefined, {
        action: "save_auth_token",
        outcome: "succeeded",
      });
    } else {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      logEvent("info", "auth_token_cleared", undefined, {
        action: "clear_auth_token",
        outcome: "succeeded",
      });
    }
  } catch (err) {
    logEvent(
      "warn",
      "auth_token_write_failed",
      undefined,
      { action: "write_auth_token", outcome: "failed", error: err }
    );
  }
}

async function handleUnauthorizedSession(): Promise<void> {
  if (handlingUnauthorized) return;
  handlingUnauthorized = true;
  try {
    await setAuthToken(null);
    if (sessionExpiredHandler) {
      await sessionExpiredHandler();
    }
  } finally {
    handlingUnauthorized = false;
  }
}

function parseErrorMessage(
  rawText: string,
  fallback: string,
  status?: number
): string {
  if (status !== undefined && isTransientHttpStatus(status)) {
    return "Server is updating or waking up. Pull to refresh in a moment.";
  }
  if (!rawText) return fallback;
  const trimmed = rawText.trim();
  try {
    const parsed = JSON.parse(trimmed) as { detail?: string; message?: string };
    const msg = parsed.detail || parsed.message;
    if (msg) {
      const looksLikeHtmlMsg =
        msg.startsWith("<!DOCTYPE") ||
        msg.startsWith("<html") ||
        /<\/?[a-z][\s\S]*>/i.test(msg);
      if (!looksLikeHtmlMsg) {
        return msg.length > 200 ? `${msg.slice(0, 200)}…` : msg;
      }
    }
  } catch {
    // Non-JSON response
  }

  const looksLikeHtml =
    trimmed.startsWith("<!DOCTYPE") ||
    trimmed.startsWith("<html") ||
    /<\/?[a-z][\s\S]*>/i.test(trimmed);

  if (looksLikeHtml) {
    return fallback;
  }

  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
}

export async function apiRequest<T>(
  path: string,
  init: ApiRequestInit = {}
): Promise<T> {
  const { silentStatuses, action, intent, timeoutMs, ...fetchInit } = init;
  const method = fetchInit.method || "GET";
  const traceId = createTraceId("api");
  const startedAt = Date.now();
  const token = await getAuthToken();
  const headers = new Headers(fetchInit.headers ?? {});

  if (
    fetchInit.body &&
    !(fetchInit.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!headers.has("X-Request-Id")) {
    headers.set("X-Request-Id", traceId);
  }

  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${API_BASE_URL}${path}`,
      { ...fetchInit, headers },
      timeoutMs
    );
  } catch (err) {
    logEvent(
      "warn",
      "api_network_error",
      { method, path },
      {
        traceId,
        durationMs: Date.now() - startedAt,
        action: action ?? `${method.toLowerCase()}_api`,
        intent: intent ?? `Call ${method} ${path}`,
        outcome: "failed",
        error: err,
      }
    );
    throw err;
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    const message = parseErrorMessage(
      errorText,
      response.statusText || `Request failed (${response.status})`,
      response.status
    );
    const httpErr = new HttpApiError(response.status, message);

    if (response.status === 401) {
      await handleUnauthorizedSession();
    }

    if (!silentStatuses?.includes(response.status)) {
      logEvent(
        response.status >= 500 ? "error" : "warn",
        "api_http_error",
        { method, path, status: response.status },
        {
          traceId,
          durationMs: Date.now() - startedAt,
          action: action ?? `${method.toLowerCase()}_api`,
          intent: intent ?? `Call ${method} ${path}`,
          outcome: "failed",
          error: httpErr,
        }
      );
    }
    throw httpErr;
  }

  return (await response.json()) as T;
}

export const notificationsApi = {
  list: async (limit = 30): Promise<NotificationsListResponse> => {
    try {
      const data = await apiRequest<NotificationsListResponse>(
        `/api/notifications?limit=${limit}`,
        { action: "list_notifications", intent: "Load notifications list" }
      );
      const list = Array.isArray(data.notifications) ? data.notifications : [];
      const unreadCount =
        typeof data.unread_count === "number"
          ? data.unread_count
          : list.filter((n) => !n.is_read).length;
      const normalized: NotificationsListResponse = {
        notifications: list,
        unread_count: unreadCount,
        _offline: false,
      };
      await writeCache("notifications", normalized);
      return normalized;
    } catch (err) {
      if (isNetworkFailure(err)) {
        const cached = await readCache<NotificationsListResponse>("notifications");
        logEvent(
          "info",
          "notifications_offline_fallback",
          { hasCache: Boolean(cached) },
          { action: "list_notifications", outcome: "succeeded" }
        );
        if (cached) {
          return { ...cached, _offline: true };
        }
        return { notifications: [], unread_count: 0, _offline: true };
      }
      throw err;
    }
  },
  markRead: (payload: { ids?: number[]; all?: boolean }) =>
    apiRequest<{ unread_count: number }>("/api/notifications/read", {
      method: "POST",
      body: JSON.stringify(payload),
      action: "mark_notifications_read",
      intent: "Mark notifications as read",
    }),
};

export async function registerLocal(
  username: string,
  password: string,
  fullName = ""
) {
  const startedAt = Date.now();
  const traceId = createTraceId("auth");
  const formBody = new URLSearchParams({
    username,
    password,
    full_name: fullName,
  }).toString();

  let response: Response;
  try {
    response = await fetchWithTimeout(`${API_BASE_URL}/register/local`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Client-Platform": "mobile",
        "X-Request-Id": traceId,
      },
      body: formBody,
    });
  } catch (err) {
    logEvent(
      "error",
      "register_local_network_error",
      { attempted_username: username },
      {
        traceId,
        durationMs: Date.now() - startedAt,
        action: "register_local",
        intent: "Create new local user account",
        outcome: "failed",
        error: err,
      }
    );
    throw err;
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const message = parseErrorMessage(
      detail,
      `Registration failed (${response.status})`,
      response.status
    );
    const httpErr = new HttpApiError(response.status, message);
    logEvent(
      "error",
      "register_local_failed",
      { status: response.status, attempted_username: username },
      {
        traceId,
        durationMs: Date.now() - startedAt,
        action: "register_local",
        intent: "Create new local user account",
        outcome: "failed",
        error: httpErr,
      }
    );
    throw httpErr;
  }

  const data = await response.json();
  if (data?.access_token) {
    await setAuthToken(data.access_token);
  }
  if (data?.user?.id != null) {
    setLogContext({
      userId: data.user.id,
      username: data.user.username ?? username,
    });
  }
  logEvent(
    "info",
    "register_local_succeeded",
    undefined,
    {
      traceId,
      durationMs: Date.now() - startedAt,
      action: "register_local",
      intent: "Create new local user account",
      outcome: "succeeded",
    }
  );
  return data;
}

export async function loginLocal(username: string, password: string) {
  const startedAt = Date.now();
  const traceId = createTraceId("auth");
  const formBody = new URLSearchParams({ username, password }).toString();

  let response: Response;
  try {
    response = await fetchWithTimeout(`${API_BASE_URL}/login/local`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Client-Platform": "mobile",
        "X-Request-Id": traceId,
      },
      body: formBody,
    });
  } catch (err) {
    logEvent(
      "error",
      "login_local_network_error",
      { attempted_username: username },
      {
        traceId,
        durationMs: Date.now() - startedAt,
        action: "login_local",
        intent: "Sign in with local credentials",
        outcome: "failed",
        error: err,
      }
    );
    throw err;
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const message = parseErrorMessage(
      detail,
      `Login failed (${response.status})`,
      response.status
    );
    const httpErr = new HttpApiError(response.status, message);
    logEvent(
      "error",
      "login_local_failed",
      { status: response.status, attempted_username: username },
      {
        traceId,
        durationMs: Date.now() - startedAt,
        action: "login_local",
        intent: "Sign in with local credentials",
        outcome: "failed",
        error: httpErr,
      }
    );
    throw httpErr;
  }

  const data = await response.json();
  if (data?.access_token) {
    await setAuthToken(data.access_token);
  }
  if (data?.user?.id != null) {
    setLogContext({
      userId: data.user.id,
      username: data.user.username ?? username,
    });
  }
  logEvent(
    "info",
    "login_local_succeeded",
    undefined,
    {
      traceId,
      durationMs: Date.now() - startedAt,
      action: "login_local",
      intent: "Sign in with local credentials",
      outcome: "succeeded",
    }
  );
  return data;
}

export interface DeviceSession {
  id: string;
  platform: string;
  device_label: string;
  ip_address: string;
  created_at: string;
  last_active_at: string;
  is_current: boolean;
}

export const sessionsApi = {
  getCachedSync: () => readCacheSync<{ sessions: DeviceSession[] }>("sessions"),
  list: async () => {
    const data = await apiRequest<{ sessions: DeviceSession[] }>(
      "/api/auth/sessions",
      { action: "list_sessions", intent: "View active device sessions" }
    );
    void writeCache("sessions", data);
    return data;
  },
  revoke: (sessionId: string) =>
    apiRequest<{
      revoked: boolean;
      session_id: string;
      revoked_current: boolean;
    }>(`/api/auth/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: "POST",
      action: "revoke_session",
      intent: "Revoke a device session",
    }),
  revokeOthers: () =>
    apiRequest<{ revoked_others: boolean }>("/api/auth/sessions/revoke-others", {
      method: "POST",
      action: "revoke_other_sessions",
      intent: "Sign out all other devices",
    }),
};

export const activityApi = {
  getCachedSync: () => readCacheSync<ActivityLogsResponse>("activity_0"),
  list: async (limit = 15, offset = 0) => {
    const data = await apiRequest<ActivityLogsResponse>(
      `/api/activity-logs?limit=${limit}&offset=${offset}`,
      { action: "list_activity_logs", intent: "View account activity logs" }
    );
    if (offset === 0) {
      void writeCache("activity_0", data);
    }
    return data;
  },
};

export async function prefetchFriendProfiles(
  friends: Array<{ username: string }>,
  options: { concurrency?: number; force?: boolean } = {}
): Promise<void> {
  const concurrency = Math.max(1, options.concurrency ?? 3);
  const force = Boolean(options.force);

  const targets = friends
    .map((f) => f.username?.trim())
    .filter((u): u is string => Boolean(u));

  if (targets.length === 0) return;

  const queue: string[] = [];
  for (const username of targets) {
    const key = `user_${username.toLowerCase()}`;
    if (!force) {
      const alreadyCached = await readCache<UserProfileDetail>(key);
      if (alreadyCached) continue;
    }
    queue.push(username);
  }

  const workers = Array.from(
    { length: Math.min(concurrency, queue.length) },
    async () => {
      while (queue.length > 0) {
        const current = queue.shift();
        if (!current) break;
        try {
          await socialApi.getUserProfile(current);
        } catch {
          // Ignore individual prefetch failures (e.g., offline or 404)
        }
      }
    }
  );

  await Promise.all(workers);
}

export const socialApi = {
  getCachedBootstrapSync: () =>
    readCacheSync<SessionBootstrapResponse>("bootstrap"),
  getCachedBootstrap: () => readCache<SessionBootstrapResponse>("bootstrap"),
  getCachedFriendsSync: () =>
    readCacheSync<{ results: FriendPerson[] }>("friends"),
  getCachedFriends: () => readCache<{ results: FriendPerson[] }>("friends"),
  getCachedUserProfileSync: (username: string) =>
    readCacheSync<UserProfileDetail>(`user_${username.toLowerCase()}`),
  getCachedUserProfile: (username: string) =>
    readCache<UserProfileDetail>(`user_${username.toLowerCase()}`),
  bootstrap: async (): Promise<SessionBootstrapResponse> => {
    try {
      const data = await apiRequest<SessionBootstrapResponse>(
        "/api/me/session-bootstrap",
        { action: "session_bootstrap", intent: "Load current user session" }
      );
      if (data?.user) {
        setLogContext({
          userId: data.user.id,
          username: data.user.username,
        });
      }
      await writeCache("bootstrap", data);
      return { ...data, _offline: false };
    } catch (err) {
      if (isNetworkFailure(err)) {
        const cached = await readCache<SessionBootstrapResponse>("bootstrap");
        logEvent(
          "info",
          "bootstrap_offline_fallback",
          { hasCachedUser: Boolean(cached?.user) },
          { action: "session_bootstrap", outcome: "succeeded" }
        );
        if (cached?.user) {
          setLogContext({
            userId: cached.user.id,
            username: cached.user.username,
          });
          return { ...cached, _offline: true };
        }
        throw new Error(
          "Server is updating or offline, and no saved profile data is available."
        );
      }
      throw err;
    }
  },
  listPosts: async (page = 1, pageSize = 10): Promise<PostsResponse> => {
    const cacheKey = `posts_${page}_${pageSize}`;
    try {
      const data = await apiRequest<PostsResponse>(
        `/api/posts?page=${page}&page_size=${pageSize}`,
        { action: "list_posts", intent: `Load feed page ${page}` }
      );
      if (page === 1) {
        await writeCache(cacheKey, data);
      }
      return { ...data, _offline: false };
    } catch (err) {
      if (isNetworkFailure(err) && page === 1) {
        const cached = await readCache<PostsResponse>(cacheKey);
        logEvent(
          "info",
          "posts_offline_fallback",
          { page, hasCache: Boolean(cached) },
          { action: "list_posts", outcome: "succeeded" }
        );
        if (cached) {
          return { ...cached, _offline: true };
        }
      }
      throw err;
    }
  },
  createPost: (
    content: string,
    image_url = "",
    visibility: PostVisibility = "public"
  ) =>
    apiRequest<{ post: PostItem }>("/api/posts", {
      method: "POST",
      body: JSON.stringify({ content, image_url, visibility }),
      action: "create_post",
      intent: "Publish a new post",
    }),
  reactPost: (postId: number, reaction_type: ReactionEmoji) =>
    apiRequest<{
      reactions: Record<string, number>;
      my_reaction: string | null;
      likes_count: number;
      liked_by_me: boolean;
    }>(`/api/posts/${postId}/react`, {
      method: "POST",
      body: JSON.stringify({ reaction_type }),
      action: "react_post",
      intent: `React ${reaction_type} to post ${postId}`,
    }),
  addComment: (postId: number, body: string) =>
    apiRequest<{ comment: CommentItem }>(`/api/posts/${postId}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
      action: "add_comment",
      intent: `Reply to post ${postId}`,
    }),
  listFriends: async (): Promise<{
    results: FriendPerson[];
    _offline?: boolean;
  }> => {
    try {
      const data = await apiRequest<{ results: FriendPerson[] }>(
        "/api/friends",
        { action: "list_friends", intent: "Load friends list" }
      );
      await writeCache("friends", data);
      if (Array.isArray(data.results) && data.results.length > 0) {
        void prefetchFriendProfiles(data.results);
      }
      return { ...data, _offline: false };
    } catch (err) {
      if (isNetworkFailure(err)) {
        const cached = await readCache<{ results: FriendPerson[] }>("friends");
        logEvent(
          "info",
          "friends_offline_fallback",
          { hasCache: Boolean(cached) },
          { action: "list_friends", outcome: "succeeded" }
        );
        if (cached) {
          return { ...cached, _offline: true };
        }
        throw new Error(
          "Server is updating or offline, and no saved friends list is available."
        );
      }
      throw err;
    }
  },
  removeFriend: (friendUserId: number) =>
    apiRequest<{ status: string }>(`/api/friends/remove/${friendUserId}`, {
      method: "POST",
      action: "remove_friend",
      intent: `Remove friend ${friendUserId}`,
    }),
  searchPeople: (q: string) =>
    apiRequest<{ results: FriendPerson[] }>(
      `/api/friends/search?q=${encodeURIComponent(q)}`,
      { action: "search_people", intent: "Search users" }
    ),
  incomingRequests: () =>
    apiRequest<{ results: FriendPerson[] }>("/api/friends/requests/incoming", {
      action: "list_incoming_requests",
      intent: "Load incoming friend requests",
    }),
  suggestions: () =>
    apiRequest<{ results: FriendPerson[] }>("/api/friends/suggestions", {
      action: "list_suggestions",
      intent: "Load friend suggestions",
    }),
  sendRequest: (targetUserId: number) =>
    apiRequest<{ status: string }>(`/api/friends/request/${targetUserId}`, {
      method: "POST",
      action: "send_friend_request",
      intent: `Send friend request to user ${targetUserId}`,
    }),
  getUserProfile: async (
    username: string
  ): Promise<UserProfileDetail & { _offline?: boolean }> => {
    const cacheKey = `user_${username.toLowerCase()}`;
    try {
      const data = await apiRequest<UserProfileDetail>(
        `/api/users/${encodeURIComponent(username)}`,
        { action: "view_profile", intent: `View @${username} profile` }
      );
      await writeCache(cacheKey, data);
      return { ...data, _offline: false };
    } catch (err) {
      if (isNetworkFailure(err)) {
        const cached = await readCache<UserProfileDetail>(cacheKey);
        if (cached) {
          return { ...cached, _offline: true };
        }
        throw new Error(
          `Server is updating or offline, and ${username}'s details haven't been cached yet.`
        );
      }
      throw err;
    }
  },
  acceptRequest: (requestId: number) =>
    apiRequest<{ status: string }>(`/api/friends/accept/${requestId}`, {
      method: "POST",
      action: "accept_friend_request",
      intent: `Accept friend request ${requestId}`,
    }),
  declineRequest: (requestId: number) =>
    apiRequest<{ status: string }>(`/api/friends/decline/${requestId}`, {
      method: "POST",
      action: "decline_friend_request",
      intent: `Decline friend request ${requestId}`,
    }),
  updatePost: (
    postId: number,
    payload: { content?: string; visibility?: "public" | "private" }
  ) =>
    apiRequest<{
      id: number;
      content: string;
      visibility: "public" | "private";
    }>(`/api/posts/${postId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
      action: "update_post",
      intent: `Edit post ${postId}`,
    }),
  deletePost: (postId: number) =>
    apiRequest<{ deleted: boolean; post_id: number }>(`/api/posts/${postId}`, {
      method: "DELETE",
      action: "delete_post",
      intent: `Delete post ${postId}`,
    }),
  updateComment: (postId: number, commentId: number, body: string) =>
    apiRequest<{ id: number; post_id: number; body: string }>(
      `/api/posts/${postId}/comments/${commentId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ body }),
        action: "update_comment",
        intent: `Edit comment ${commentId} on post ${postId}`,
      }
    ),
  deleteComment: (postId: number, commentId: number) =>
    apiRequest<{ deleted: boolean; post_id: number; comment_id: number }>(
      `/api/posts/${postId}/comments/${commentId}`,
      {
        method: "DELETE",
        action: "delete_comment",
        intent: `Delete comment ${commentId} on post ${postId}`,
      }
    ),
};
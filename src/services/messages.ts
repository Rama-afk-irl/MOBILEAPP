import AsyncStorage from "@react-native-async-storage/async-storage";
import { apiRequest, AuthorInfo, FriendPerson } from "./api";

export interface DirectMessageItem {
  id: number;
  client_id?: string;
  sender_id: number;
  recipient_id: number;
  body: string;
  created_at: string;
  read_at?: string | null;
  pending?: boolean;
  failed?: boolean;
  sender?: AuthorInfo;
}

export interface MessageThreadItem {
  partner: FriendPerson;
  last_message: DirectMessageItem | null;
  unread_count: number;
  updated_at: string;
}

export interface ThreadsResponse {
  threads: MessageThreadItem[];
  total_unread: number;
}

export interface ConversationResponse {
  partner: FriendPerson;
  messages: DirectMessageItem[];
}

export interface OutboxEntry {
  client_id: string;
  recipient_username: string;
  recipient_id?: number;
  body: string;
  created_at: string;
}

const THREADS_CACHE_KEY = "circlefeed_rn_cache:v1:dm_threads";
const CONVO_CACHE_PREFIX = "circlefeed_rn_cache:v1:dm_convo:";
const OUTBOX_CACHE_KEY = "circlefeed_rn_cache:v1:dm_outbox";

// Shared lock + recently flushed guard so concurrent or rapid back-to-back calls never double-send
let activeFlushPromise: Promise<{
  sentCount: number;
  remaining: OutboxEntry[];
}> | null = null;
const recentlyFlushedClientIds = new Set<string>();

function isOfflineErr(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const msg =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("network request failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("connectexception") ||
    msg.includes("failed to connect") ||
    msg.includes("timeout")
  );
}

export function deduplicateMessages(
  items: DirectMessageItem[]
): DirectMessageItem[] {
  const byClientId = new Map<string, DirectMessageItem>();
  const standalone: DirectMessageItem[] = [];

  const scoreMessage = (m: DirectMessageItem): number => {
    let s = 0;
    if (!m.pending) s += 10;
    if (typeof m.id === "number" && m.id > 0) s += 5;
    if (m.read_at) s += 1;
    return s;
  };

  for (const raw of items) {
    if (raw.client_id) {
      const existing = byClientId.get(raw.client_id);
      if (!existing) {
        byClientId.set(raw.client_id, raw);
      } else {
        const preferred =
          scoreMessage(raw) >= scoreMessage(existing) ? raw : existing;
        const fallback = preferred === raw ? existing : raw;
        byClientId.set(raw.client_id, {
          ...fallback,
          ...preferred,
          id:
            typeof preferred.id === "number" && preferred.id > 0
              ? preferred.id
              : fallback.id,
          pending: Boolean(preferred.pending && fallback.pending),
        });
      }
    } else {
      standalone.push(raw);
    }
  }

  const byId = new Map<number, DirectMessageItem>();
  const noPositiveId: DirectMessageItem[] = [];

  for (const item of [...byClientId.values(), ...standalone]) {
    if (typeof item.id === "number" && item.id > 0) {
      const existing = byId.get(item.id);
      if (!existing || scoreMessage(item) >= scoreMessage(existing)) {
        byId.set(item.id, item);
      }
    } else {
      noPositiveId.push(item);
    }
  }

  const merged = [...byId.values(), ...noPositiveId];
  merged.sort((a, b) => {
    const ta = Date.parse(a.created_at) || 0;
    const tb = Date.parse(b.created_at) || 0;
    if (ta !== tb) return ta - tb;
    const ia = typeof a.id === "number" && a.id > 0 ? a.id : Number.MAX_SAFE_INTEGER;
    const ib = typeof b.id === "number" && b.id > 0 ? b.id : Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });

  return merged;
}

export async function readCachedThreads(): Promise<ThreadsResponse> {
  try {
    const raw = await AsyncStorage.getItem(THREADS_CACHE_KEY);
    if (!raw) return { threads: [], total_unread: 0 };
    const parsed = JSON.parse(raw) as ThreadsResponse;
    return {
      threads: Array.isArray(parsed?.threads) ? parsed.threads : [],
      total_unread:
        typeof parsed?.total_unread === "number" ? parsed.total_unread : 0,
    };
  } catch {
    return { threads: [], total_unread: 0 };
  }
}

export async function writeCachedThreads(data: ThreadsResponse): Promise<void> {
  try {
    await AsyncStorage.setItem(THREADS_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota/write errors
  }
}

export async function readCachedConversation(
  username: string
): Promise<DirectMessageItem[]> {
  try {
    const key = `${CONVO_CACHE_PREFIX}${username.toLowerCase()}`;
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? deduplicateMessages(parsed as DirectMessageItem[])
      : [];
  } catch {
    return [];
  }
}

export async function writeCachedConversation(
  username: string,
  messages: DirectMessageItem[]
): Promise<void> {
  try {
    const key = `${CONVO_CACHE_PREFIX}${username.toLowerCase()}`;
    const cleaned = deduplicateMessages(messages.filter((m) => !m.pending)).slice(
      -150
    );
    await AsyncStorage.setItem(key, JSON.stringify(cleaned));
  } catch {
    // Ignore storage write errors
  }
}

export async function readOutboxQueue(): Promise<OutboxEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(OUTBOX_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const unique: OutboxEntry[] = [];
    for (const item of parsed as OutboxEntry[]) {
      if (!item?.client_id || seen.has(item.client_id)) continue;
      if (recentlyFlushedClientIds.has(item.client_id)) continue;
      seen.add(item.client_id);
      unique.push(item);
    }
    return unique;
  } catch {
    return [];
  }
}

export async function writeOutboxQueue(queue: OutboxEntry[]): Promise<void> {
  try {
    await AsyncStorage.setItem(OUTBOX_CACHE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore storage write errors
  }
}

export async function enqueueOutboxMessage(
  entry: OutboxEntry
): Promise<OutboxEntry[]> {
  if (recentlyFlushedClientIds.has(entry.client_id)) {
    return readOutboxQueue();
  }
  const current = await readOutboxQueue();
  if (current.some((item) => item.client_id === entry.client_id)) {
    return current;
  }
  const next = [...current, entry];
  await writeOutboxQueue(next);
  return next;
}

export async function removeOutboxMessage(clientId: string): Promise<void> {
  recentlyFlushedClientIds.add(clientId);
  const current = await readOutboxQueue();
  await writeOutboxQueue(current.filter((item) => item.client_id !== clientId));
}

export const messagesApi = {
  threads: async (): Promise<ThreadsResponse & { _offline?: boolean }> => {
    try {
      const data = await apiRequest<ThreadsResponse>("/api/messages/threads", {
        action: "list_dm_threads",
        intent: "Load direct message threads",
      });
      const normalized: ThreadsResponse = {
        threads: Array.isArray(data?.threads) ? data.threads : [],
        total_unread:
          typeof data?.total_unread === "number" ? data.total_unread : 0,
      };
      await writeCachedThreads(normalized);
      return { ...normalized, _offline: false };
    } catch (err) {
      if (isOfflineErr(err)) {
        const cached = await readCachedThreads();
        return { ...cached, _offline: true };
      }
      throw err;
    }
  },

  conversation: async (
    username: string
  ): Promise<ConversationResponse & { _offline?: boolean }> => {
    try {
      const data = await apiRequest<ConversationResponse>(
        `/api/messages/${encodeURIComponent(username)}`,
        {
          action: "open_dm_conversation",
          intent: `Load conversation with @${username}`,
        }
      );
      const msgs = deduplicateMessages(
        Array.isArray(data?.messages) ? data.messages : []
      );
      await writeCachedConversation(username, msgs);
      return { ...data, messages: msgs, _offline: false };
    } catch (err) {
      if (isOfflineErr(err)) {
        const cachedMsgs = await readCachedConversation(username);
        return {
          partner: {
            id: 0,
            username,
            full_name: username,
            avatar_url: "",
            relation: "friends",
          },
          messages: cachedMsgs,
          _offline: true,
        };
      }
      throw err;
    }
  },

  send: async (
    username: string,
    body: string,
    clientId?: string
  ): Promise<{ message: DirectMessageItem }> => {
    return apiRequest<{ message: DirectMessageItem }>(
      `/api/messages/${encodeURIComponent(username)}`,
      {
        method: "POST",
        body: JSON.stringify({ body, client_id: clientId }),
        action: "send_dm",
        intent: `Send direct message to @${username}`,
      }
    );
  },

  markRead: async (
    username: string
  ): Promise<{ unread_count: number; _unsupported?: boolean }> => {
    try {
      return await apiRequest<{ unread_count: number }>(
        `/api/messages/${encodeURIComponent(username)}/read`,
        {
          method: "POST",
          silentStatuses: [404],
          action: "mark_dm_read",
          intent: `Mark DM thread with @${username} as read`,
        }
      );
    } catch (err) {
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? (err as { status?: number }).status
          : undefined;
      const msg = err instanceof Error ? err.message : String(err);

      // Don't crash or block the UI if the backend doesn't expose /:username/read yet
      if (status === 404 || msg.includes("404") || /not found/i.test(msg)) {
        return { unread_count: 0, _unsupported: true };
      }
      throw err;
    }
  },

  flushOutbox: async (
    currentUserId: number | null
  ): Promise<{ sentCount: number; remaining: OutboxEntry[] }> => {
    if (activeFlushPromise) {
      return activeFlushPromise;
    }

    activeFlushPromise = (async () => {
      let currentQueue = await readOutboxQueue();
      if (currentQueue.length === 0) {
        return { sentCount: 0, remaining: [] };
      }

      let sentCount = 0;
      const remaining: OutboxEntry[] = [];

      for (const item of currentQueue) {
        if (recentlyFlushedClientIds.has(item.client_id)) {
          continue;
        }
        try {
          const res = await messagesApi.send(
            item.recipient_username,
            item.body,
            item.client_id
          );
          sentCount += 1;
          recentlyFlushedClientIds.add(item.client_id);

          currentQueue = currentQueue.filter(
            (q) => q.client_id !== item.client_id
          );
          await writeOutboxQueue(currentQueue);

          const serverMsg: DirectMessageItem = {
            ...(res.message || {
              id: Date.now(),
              sender_id: currentUserId ?? 0,
              recipient_id: item.recipient_id ?? 0,
              body: item.body,
              created_at: item.created_at,
            }),
            client_id: res.message?.client_id || item.client_id,
            pending: false,
          };

          const existingConvo = await readCachedConversation(
            item.recipient_username
          );
          await writeCachedConversation(item.recipient_username, [
            ...existingConvo.filter((m) => m.client_id !== item.client_id),
            serverMsg,
          ]);
        } catch (err) {
          remaining.push(item);
          if (isOfflineErr(err)) {
            const idx = currentQueue.indexOf(item);
            if (idx >= 0) {
              remaining.push(...currentQueue.slice(idx + 1));
            }
            break;
          }
        }
      }

      await writeOutboxQueue(remaining);
      if (sentCount > 0 && currentUserId !== null) {
        try {
          await messagesApi.threads();
        } catch {
          // Ignore refresh error
        }
      }

      return { sentCount, remaining };
    })().finally(() => {
      activeFlushPromise = null;
    });

    return activeFlushPromise;
  },
};
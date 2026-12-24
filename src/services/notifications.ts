import AsyncStorage from "@react-native-async-storage/async-storage";

export type NotificationType =
  | "post_reaction"
  | "post_comment"
  | "friend_request"
  | "friend_accepted"
  | string;

export interface NotificationActor {
  id: number;
  username: string;
  full_name: string;
  avatar_url: string;
}

export interface AppNotification {
  id: number;
  recipient_id: number;
  type: NotificationType;
  entity_type: string;
  entity_id: number | null;
  body: string;
  metadata?: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
  actor: NotificationActor;
}

export interface CelebrationItem {
  username: string;
  display_name: string;
  avatar_url: string;
  event_type: string;
  days_left: number;
  event_date: string;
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

const CACHE_KEY = "circlefeed_rn_cache:v1:notifications";

export async function saveNotificationsOffline(
  notifications: AppNotification[],
  unreadCount: number
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        notifications: notifications.slice(0, 40),
        unreadCount,
      })
    );
  } catch {
    // Ignore storage write errors
  }
}

export async function readNotificationsOffline(): Promise<{
  notifications: AppNotification[];
  unreadCount: number;
}> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return { notifications: [], unreadCount: 0 };
    const parsed = JSON.parse(raw) as {
      notifications?: AppNotification[];
      unreadCount?: number;
    };
    const list = Array.isArray(parsed?.notifications) ? parsed.notifications : [];
    const unreadCount =
      typeof parsed?.unreadCount === "number"
        ? parsed.unreadCount
        : list.filter((n) => !n.is_read).length;
    return { notifications: list, unreadCount };
  } catch {
    return { notifications: [], unreadCount: 0 };
  }
}

export async function fetchNotificationsApi(
  apiBaseUrl: string,
  limit = 30
): Promise<{ notifications: AppNotification[]; unread_count: number }> {
  const res = await fetch(`${apiBaseUrl}/api/notifications?limit=${limit}`, {
    credentials: "include",
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch notifications (${res.status})`);
  }
  const data = await res.json();
  return {
    notifications: Array.isArray(data?.notifications) ? data.notifications : [],
    unread_count: typeof data?.unread_count === "number" ? data.unread_count : 0,
  };
}

export async function markNotificationsReadApi(
  apiBaseUrl: string,
  payload: { ids?: number[]; all?: boolean }
): Promise<number> {
  const res = await fetch(`${apiBaseUrl}/api/notifications/read`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Failed to mark notifications read (${res.status})`);
  }
  const data = await res.json();
  return typeof data?.unread_count === "number" ? data.unread_count : 0;
}

export function buildUnifiedNotifications(
  notifications: AppNotification[],
  celebrations: CelebrationItem[]
): UnifiedNotificationEntry[] {
  const actEntries: UnifiedNotificationEntry[] = notifications.map((item) => {
    const parsed = Date.parse(item.created_at);
    return {
      kind: "activity",
      id: `act-${item.id}`,
      sortTime: Number.isNaN(parsed) ? 0 : parsed,
      item,
    };
  });

  const celEntries: UnifiedNotificationEntry[] = celebrations.map((item, idx) => {
    const parsed = Date.parse(item.event_date);
    const fallbackTime = Date.now() - (item.days_left ?? 0) * 86400000 - idx;
    return {
      kind: "celebration",
      id: `cel-${item.username}-${item.event_type}-${idx}`,
      sortTime: Number.isNaN(parsed) ? fallbackTime : parsed,
      item,
    };
  });

  return [...actEntries, ...celEntries].sort((a, b) => b.sortTime - a.sortTime);
}
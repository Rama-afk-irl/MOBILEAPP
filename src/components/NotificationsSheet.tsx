import React from "react";
import {
  FlatList,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  AppNotification,
  CelebrationItem,
  UnifiedNotificationEntry,
} from "../services/notifications";

interface NotificationsSheetProps {
  visible: boolean;
  onClose: () => void;
  entries: UnifiedNotificationEntry[];
  unreadCount: number;
  onMarkAllRead: () => void;
  onSelectActivity: (item: AppNotification) => void;
  onSelectCelebration: (item: CelebrationItem) => void;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function getActivityCopy(item: AppNotification): {
  icon: string;
  headline: string;
  detail?: string;
} {
  const actorName = item.actor.full_name || item.actor.username;
  const rawSnippet =
    typeof item.metadata?.post_snippet === "string"
      ? item.metadata.post_snippet
      : "";
  const detail = rawSnippet
    ? `“${rawSnippet}${rawSnippet.length >= 60 ? "…" : ""}”`
    : undefined;

  switch (item.type) {
    case "post_reaction":
      return {
        icon: item.body || "❤️",
        headline: `${actorName} reacted ${item.body || "❤️"} to your post`,
        detail,
      };
    case "post_comment":
      return {
        icon: "💬",
        headline: `${actorName} commented on your post`,
        detail: item.body ? `“${item.body}”` : detail,
      };
    case "friend_request":
      return {
        icon: "👋",
        headline: `${actorName} sent you a friend request`,
        detail: `@${item.actor.username}`,
      };
    case "friend_accepted":
      return {
        icon: "🤝",
        headline: `${actorName} accepted your friend request`,
        detail: `@${item.actor.username}`,
      };
    default:
      return {
        icon: typeof item.metadata?.icon === "string" ? item.metadata.icon : "✨",
        headline: `${actorName} ${item.type.replace(/_/g, " ")}`,
        detail: item.body || detail,
      };
  }
}

export function NotificationsSheet({
  visible,
  onClose,
  entries,
  unreadCount,
  onMarkAllRead,
  onSelectActivity,
  onSelectCelebration,
}: NotificationsSheetProps) {
  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable style={styles.dismissArea} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>Notifications</Text>
            <View style={styles.headerActions}>
              {unreadCount > 0 && (
                <Pressable onPress={onMarkAllRead} style={styles.actionChip}>
                  <Text style={styles.actionChipText}>Mark all read</Text>
                </Pressable>
              )}
              <Pressable onPress={onClose} style={styles.actionChip}>
                <Text style={styles.actionChipText}>Close</Text>
              </Pressable>
            </View>
          </View>

          {entries.length === 0 ? (
            <Text style={styles.emptyText}>
              No recent notifications or celebrations right now.
            </Text>
          ) : (
            <FlatList
              data={entries}
              keyExtractor={(entry) => entry.id}
              renderItem={({ item: entry }) => {
                if (entry.kind === "celebration") {
                  const cel = entry.item;
                  const displayName = cel.display_name || cel.username;
                  const initials = displayName.slice(0, 2).toUpperCase();
                  const whenLabel =
                    cel.days_left === 0
                      ? "Today"
                      : cel.days_left === 1
                      ? "Tomorrow"
                      : `In ${cel.days_left} days`;

                  return (
                    <Pressable
                      onPress={() => onSelectCelebration(cel)}
                      style={styles.row}
                    >
                      <View style={styles.avatarWrap}>
                        {cel.avatar_url ? (
                          <Image
                            source={{ uri: cel.avatar_url }}
                            style={styles.avatar}
                          />
                        ) : (
                          <View style={styles.avatarFallback}>
                            <Text style={styles.avatarText}>{initials}</Text>
                          </View>
                        )}
                        <Text style={styles.badgeIcon}>🎂</Text>
                      </View>
                      <View style={styles.rowBody}>
                        <Text style={styles.headline}>
                          {displayName} · {cel.event_type}
                        </Text>
                        <Text style={styles.subMeta}>
                          {cel.event_date} · {whenLabel}
                        </Text>
                      </View>
                    </Pressable>
                  );
                }

                const act = entry.item;
                const copy = getActivityCopy(act);
                const actorName = act.actor.full_name || act.actor.username;
                const actorInit = actorName.slice(0, 2).toUpperCase();

                return (
                  <Pressable
                    onPress={() => onSelectActivity(act)}
                    style={[
                      styles.row,
                      !act.is_read && styles.unreadRow,
                    ]}
                  >
                    <View style={styles.avatarWrap}>
                      {act.actor.avatar_url ? (
                        <Image
                          source={{ uri: act.actor.avatar_url }}
                          style={styles.avatar}
                        />
                      ) : (
                        <View style={styles.avatarFallback}>
                          <Text style={styles.avatarText}>{actorInit}</Text>
                        </View>
                      )}
                      <Text style={styles.badgeIcon}>{copy.icon}</Text>
                    </View>
                    <View style={styles.rowBody}>
                      <Text
                        style={[
                          styles.headline,
                          !act.is_read && styles.unreadHeadline,
                        ]}
                      >
                        {copy.headline}
                      </Text>
                      {copy.detail ? (
                        <Text numberOfLines={1} style={styles.subMeta}>
                          {copy.detail}
                        </Text>
                      ) : null}
                      <Text style={styles.timeMeta}>
                        {formatShortTime(act.created_at)}
                      </Text>
                    </View>
                    {!act.is_read && <View style={styles.unreadDot} />}
                  </Pressable>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  dismissArea: {
    flex: 1,
  },
  sheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 28,
    maxHeight: "78%",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#e5e7eb",
  },
  title: {
    fontSize: 17,
    fontWeight: "700",
    color: "#111827",
  },
  headerActions: {
    flexDirection: "row",
    gap: 8,
  },
  actionChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "#f3f4f6",
  },
  actionChipText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#374151",
  },
  emptyText: {
    fontSize: 13.5,
    color: "#6b7280",
    paddingVertical: 20,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  unreadRow: {
    backgroundColor: "rgba(99, 102, 241, 0.08)",
  },
  avatarWrap: {
    position: "relative",
    width: 36,
    height: 36,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 999,
  },
  avatarFallback: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: "#e0e7ff",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#3730a3",
  },
  badgeIcon: {
    position: "absolute",
    bottom: -3,
    right: -4,
    fontSize: 12,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
  },
  headline: {
    fontSize: 13.5,
    fontWeight: "500",
    color: "#111827",
  },
  unreadHeadline: {
    fontWeight: "700",
  },
  subMeta: {
    fontSize: 12,
    color: "#6b7280",
    marginTop: 2,
  },
  timeMeta: {
    fontSize: 11,
    color: "#9ca3af",
    marginTop: 2,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: "#6366f1",
    marginTop: 6,
  },
});
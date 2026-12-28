import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { API_BASE_URL } from "../src/config/api";
import {
  formatPostTimestamp,
  formatUtcTimestamp,
  resolveMediaUrl,
  UserAvatar,
} from "../src/components/SharedUi";
import { FeedSocketEvent, useFeedWebSocket } from "../src/hooks/useFeedWebSocket";
import { PrivateMessagesModal } from "../src/components/PrivateMessagesModal";
import {
  AppNotification,
  CelebrationItem,
  FriendPerson,
  getAuthToken,
  isUnauthorizedError,
  notificationsApi,
  POST_REACTIONS,
  PostItem,
  PostVisibility,
  ReactionEmoji,
  setAuthToken,
  socialApi,
  UnifiedNotificationEntry,
} from "../src/services/api";
import {
  messagesApi,
  readCachedThreads,
  readOutboxQueue,
} from "../src/services/messages";
import { ThemeTogglePill, useAppTheme } from "../src/theme/ThemeContext";
import { useLanguage } from "../src/i18n/LanguageContext";
import { logEvent, setLogContext } from "../src/utils/logger";

type FeedNavTab = "for_you" | "friends_only" | "network" | "celebrations";

interface CurrentUser {
  id: number;
  username: string;
  full_name: string;
  avatar_url: string;
}

const NOTIFICATIONS_STORAGE_KEY = "circlefeed_rn_cache:v1:notifications";

function isOfflineNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const msg =
    typeof err === "string"
      ? err.toLowerCase()
      : err instanceof Error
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
    msg.includes("aborterror")
  );
}

async function readCachedNotifications(): Promise<{
  notifications: AppNotification[];
  unreadCount: number;
}> {
  try {
    const raw = await AsyncStorage.getItem(NOTIFICATIONS_STORAGE_KEY);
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

async function writeCachedNotifications(
  list: AppNotification[],
  unreadCount: number
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      NOTIFICATIONS_STORAGE_KEY,
      JSON.stringify({ notifications: list.slice(0, 50), unreadCount })
    );
  } catch {
    // Ignore storage write errors
  }
}

function normalizeNotification(
  raw: unknown,
  fallbackRecipientId: number,
  fallbackType: string
): AppNotification | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const actorObj =
    obj.actor && typeof obj.actor === "object"
      ? (obj.actor as Record<string, unknown>)
      : {};

  const actorId =
    typeof actorObj.id === "number"
      ? actorObj.id
      : typeof obj.actor_id === "number"
        ? obj.actor_id
        : 0;
  const username =
    typeof actorObj.username === "string" && actorObj.username
      ? actorObj.username
      : typeof obj.actor_username === "string"
        ? obj.actor_username
        : "friend";
  const fullName =
    typeof actorObj.full_name === "string" && actorObj.full_name
      ? actorObj.full_name
      : typeof obj.actor_name === "string" && obj.actor_name
        ? obj.actor_name
        : username;
  const avatarUrl =
    typeof actorObj.avatar_url === "string" ? actorObj.avatar_url : "";

  const recipientId =
    typeof obj.recipient_id === "number"
      ? obj.recipient_id
      : fallbackRecipientId;

  const type =
    typeof obj.type === "string" && obj.type ? obj.type : fallbackType;

  const entityType =
    typeof obj.entity_type === "string" ? obj.entity_type : "post";

  const entityId =
    typeof obj.entity_id === "number"
      ? obj.entity_id
      : typeof obj.post_id === "number"
        ? obj.post_id
        : null;

  const id =
    typeof obj.id === "number"
      ? obj.id
      : Date.now() + Math.floor(Math.random() * 1000);

  return {
    id,
    recipient_id: recipientId,
    type,
    entity_type: entityType,
    entity_id: entityId,
    body: typeof obj.body === "string" ? obj.body : "",
    metadata:
      obj.metadata && typeof obj.metadata === "object"
        ? (obj.metadata as Record<string, unknown>)
        : undefined,
    is_read: Boolean(obj.is_read),
    created_at:
      typeof obj.created_at === "string" && obj.created_at
        ? obj.created_at
        : new Date().toISOString(),
    actor: {
      id: actorId,
      username,
      full_name: fullName,
      avatar_url: avatarUrl,
    },
  };
}

export default function CircleFeedMobileScreen() {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();

  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const currentUserRef = useRef<CurrentUser | null>(null);
  const unauthorizedRedirectingRef = useRef(false);
  const [isOffline, setIsOffline] = useState(false);
  const [activeTab, setActiveTab] = useState<FeedNavTab>("for_you");
  const [posts, setPosts] = useState<PostItem[]>([]);
  const postsRef = useRef<PostItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const feedListRef = useRef<FlatList<PostItem> | null>(null);

  const [composerOpen, setComposerOpen] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [draftImageUrl, setDraftImageUrl] = useState("");
  const [draftVisibility, setDraftVisibility] = useState<PostVisibility>("public");
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [posting, setPosting] = useState(false);

  const [editingPostId, setEditingPostId] = useState<number | null>(null);
  const [editPostText, setEditPostText] = useState("");
  const [editPostVisibility, setEditPostVisibility] =
    useState<PostVisibility>("public");
  const [savingPostId, setSavingPostId] = useState<number | null>(null);
  const [deletingPostId, setDeletingPostId] = useState<number | null>(null);

  const [expandedComments, setExpandedComments] = useState<Record<number, boolean>>(
    {}
  );
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [sendingReply, setSendingReply] = useState<Record<number, boolean>>({});
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editCommentText, setEditCommentText] = useState("");
  const [savingCommentId, setSavingCommentId] = useState<number | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<number | null>(null);
  const [reactingPostId, setReactingPostId] = useState<number | null>(null);
  const replyInputRefs = useRef<
    Record<number, React.ComponentRef<typeof TextInput> | null>
  >({});

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<FriendPerson[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);

  const [friends, setFriends] = useState<FriendPerson[]>([]);
  const friendsRef = useRef<FriendPerson[]>([]);
  const friendIdsRef = useRef<Set<number>>(new Set());
  const [incomingRequests, setIncomingRequests] = useState<FriendPerson[]>([]);
  const [suggestions, setSuggestions] = useState<FriendPerson[]>([]);
  const [busyUserIds, setBusyUserIds] = useState<Record<number, boolean>>({});

  const [celebrations, setCelebrations] = useState<CelebrationItem[]>([]);
  const [celebrationsVisible, setCelebrationsVisible] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [notificationsSheetVisible, setNotificationsSheetVisible] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(false);

  const [dmModalOpen, setDmModalOpen] = useState(false);
  const dmModalOpenRef = useRef(false);
  const [dmTargetUsername, setDmTargetUsername] = useState<string | null>(null);
  const [unreadDmCount, setUnreadDmCount] = useState(0);
  const [queuedDmCount, setQueuedDmCount] = useState(0);
  const [latestDmEvent, setLatestDmEvent] = useState<Record<
    string,
    unknown
  > | null>(null);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  useEffect(() => {
    postsRef.current = posts;
  }, [posts]);

  useEffect(() => {
    friendsRef.current = friends;
    friendIdsRef.current = new Set(friends.map((f) => f.id));
  }, [friends]);

  useEffect(() => {
    dmModalOpenRef.current = dmModalOpen;
  }, [dmModalOpen]);

  const appendActivityNotification = useCallback((incoming: AppNotification) => {
    setNotifications((prev) => {
      const duplicate = prev.some((n) => {
        if (n.id === incoming.id) return true;
        if (
          n.type === incoming.type &&
          n.entity_id != null &&
          n.entity_id === incoming.entity_id &&
          n.actor?.id != null &&
          n.actor.id === incoming.actor.id &&
          Math.abs(Date.parse(n.created_at) - Date.parse(incoming.created_at)) <
            5000
        ) {
          return true;
        }
        return false;
      });
      if (duplicate) return prev;
      const next = [incoming, ...prev].slice(0, 50);
      const nextUnread = next.filter((n) => !n.is_read).length;
      setUnreadNotificationsCount(nextUnread);
      void writeCachedNotifications(next, nextUnread);
      return next;
    });
  }, []);

  const openMessages = useCallback((username: string | null = null) => {
    setDrawerVisible(false);
    setSearchDropdownOpen(false);
    setDmTargetUsername(username);
    setDmModalOpen(true);
  }, []);

  const handleUnauthorized = useCallback(async () => {
    if (unauthorizedRedirectingRef.current) return;
    unauthorizedRedirectingRef.current = true;
    logEvent("warn", "session_unauthorized_redirect", undefined, {
      action: "session_auth",
      intent: "Redirect expired session to login",
      outcome: "failed",
    });
    setLogContext({ userId: null, username: null });
    await setAuthToken(null);
    router.replace("/login");
  }, []);

  const syncDmMeta = useCallback(
    async (offlineMode: boolean) => {
      try {
        const outbox = await readOutboxQueue();
        setQueuedDmCount(outbox.length);
      } catch {
        // Ignore storage error
      }

      const cached = await readCachedThreads();
      setUnreadDmCount((prev) =>
        cached.total_unread > 0 ? cached.total_unread : prev
      );

      if (offlineMode) return;

      const token = await getAuthToken();
      if (!token) return;

      try {
        const res = await messagesApi.threads();
        setUnreadDmCount(res.total_unread ?? 0);
      } catch (err) {
        if (isUnauthorizedError(err)) {
          await handleUnauthorized();
        }
      }
    },
    [handleUnauthorized]
  );

  const openUserProfile = useCallback(
    (username: string) => {
      if (!username) return;
      setSearchDropdownOpen(false);
      if (currentUser && username === currentUser.username) {
        router.push("/profile");
        return;
      }
      router.push(`/user/${encodeURIComponent(username)}`);
    },
    [currentUser]
  );

  const loadNotifications = useCallback(async () => {
    const cached = await readCachedNotifications();
    if (cached.notifications.length > 0) {
      setNotifications((prev) => (prev.length > 0 ? prev : cached.notifications));
      setUnreadNotificationsCount((prev) =>
        prev > 0 ? prev : cached.unreadCount
      );
    }

    try {
      const res = await notificationsApi.list(30);
      const list = Array.isArray(res.notifications) ? res.notifications : [];
      const unread =
        typeof res.unread_count === "number"
          ? res.unread_count
          : list.filter((n) => !n.is_read).length;
      if (res._offline && list.length === 0 && cached.notifications.length > 0) {
        return;
      }
      setNotifications(list);
      setUnreadNotificationsCount(unread);
      await writeCachedNotifications(list, unread);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
      }
    }
  }, [handleUnauthorized]);

  const loadBootstrapAndSocial = useCallback(async () => {
    let offlineDetected = false;
    try {
      const boot = await socialApi.bootstrap();
      if (boot?._offline) offlineDetected = true;
      if (boot?.user) {
        setCurrentUser(boot.user);
        currentUserRef.current = boot.user;
        setLogContext({
          userId: boot.user.id,
          username: boot.user.username,
        });
      }
      const items = Array.isArray(boot?.notifications) ? boot.notifications : [];
      setCelebrations(items);
      if (!boot?._offline && boot?.show_celebration_popup && items.length > 0) {
        setNotificationsSheetVisible(true);
      }
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
    }

    try {
      const fr = await socialApi.listFriends();
      if (fr._offline) offlineDetected = true;
      setFriends(fr.results || []);
      friendsRef.current = fr.results || [];
      friendIdsRef.current = new Set((fr.results || []).map((f) => f.id));
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
    }

    setIsOffline(offlineDetected);
    if (offlineDetected) {
      setError("");
    }

    await syncDmMeta(offlineDetected);

    if (!offlineDetected) {
      try {
        const [inc, sug] = await Promise.all([
          socialApi.incomingRequests(),
          socialApi.suggestions(),
        ]);
        setIncomingRequests(inc.results || []);
        setSuggestions(
          (sug.results || []).filter((person) => person.relation !== "friends")
        );
      } catch (err) {
        if (isUnauthorizedError(err)) {
          await handleUnauthorized();
        }
      }
    } else {
      setIncomingRequests([]);
      setSuggestions([]);
    }
  }, [handleUnauthorized, syncDmMeta]);

  const loadPosts = useCallback(
    async (
      targetPage = 1,
      mode: "initial" | "refresh" | "append" = "initial"
    ) => {
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode === "append") setLoadingMore(true);
      setError("");
      const startedAt = Date.now();

      try {
        const data = await socialApi.listPosts(targetPage, 10);
        if (data._offline) {
          setIsOffline(true);
          setPosts(data.posts || []);
          setHasNext(false);
          setError("");
          return;
        }
        setIsOffline(false);
        setPosts((prev) => {
          if (mode !== "append") return data.posts;
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...data.posts.filter((p) => !seen.has(p.id))];
        });
        setPage(data.page ?? targetPage);
        setTotalCount(data.total_count ?? data.posts.length);
        setHasNext(Boolean(data.has_next));
        logEvent(
          "info",
          "feed_loaded",
          {
            page: data.page ?? targetPage,
            count: data.posts.length,
            mode,
          },
          {
            durationMs: Date.now() - startedAt,
            action: "load_posts",
            intent: `Load feed posts (${mode})`,
            outcome: "succeeded",
          }
        );
      } catch (err) {
        if (isUnauthorizedError(err)) {
          await handleUnauthorized();
          return;
        }
        const msg = err instanceof Error ? err.message : "Failed to load posts";
        if (isOfflineNetworkError(err) || isOfflineNetworkError(msg)) {
          setIsOffline(true);
          if (mode === "initial") {
            setPosts([]);
          }
          setHasNext(false);
          setError("");
        } else {
          setError(msg);
          logEvent(
            "error",
            "feed_load_failed",
            { page: targetPage, mode },
            {
              durationMs: Date.now() - startedAt,
              action: "load_posts",
              intent: `Load feed posts (${mode})`,
              outcome: "failed",
              error: err,
            }
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      }
    },
    [handleUnauthorized]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      const token = await getAuthToken();
      if (!active) return;
      if (!token) {
        await handleUnauthorized();
        return;
      }
      unauthorizedRedirectingRef.current = false;
      await Promise.all([
        loadPosts(1, "initial"),
        loadBootstrapAndSocial(),
        loadNotifications(),
      ]);
    })();
    return () => {
      active = false;
    };
  }, [handleUnauthorized, loadBootstrapAndSocial, loadNotifications, loadPosts]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || isOffline) {
      setSearchResults([]);
      setSearching(false);
      setSearchDropdownOpen(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    setSearchDropdownOpen(true);
    const timer = setTimeout(async () => {
      try {
        const res = await socialApi.searchPeople(trimmed);
        if (!cancelled) {
          setSearchResults(res.results || []);
        }
      } catch (err) {
        if (isUnauthorizedError(err)) {
          await handleUnauthorized();
          return;
        }
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [handleUnauthorized, isOffline, searchQuery]);

  const handleWsEvent = useCallback(
    (rawMsg: FeedSocketEvent) => {
      const msg = rawMsg as { type: string; [key: string]: unknown };
      const meId = currentUserRef.current?.id ?? null;

      if (
        msg.type === "post_created" &&
        msg.post &&
        typeof (msg.post as PostItem).id === "number"
      ) {
        const incomingPost = msg.post as PostItem;
        let added = false;
        setPosts((prev) => {
          if (prev.some((p) => p.id === incomingPost.id)) return prev;
          added = true;
          return [incomingPost, ...prev];
        });
        if (added) {
          setTotalCount((c) => c + 1);
        }

        const isFromFriend =
          incomingPost.author?.id != null &&
          incomingPost.author.id !== meId &&
          friendIdsRef.current.has(incomingPost.author.id);

        if (isFromFriend) {
          appendActivityNotification({
            id: incomingPost.id * 100000 + Math.floor(Math.random() * 999),
            recipient_id: meId ?? 0,
            type: "friend_post",
            entity_type: "post",
            entity_id: incomingPost.id,
            body: incomingPost.content || "",
            metadata: { post_snippet: (incomingPost.content || "").slice(0, 60) },
            is_read: false,
            created_at: incomingPost.created_at || new Date().toISOString(),
            actor: incomingPost.author,
          });
        }
      } else if (msg.type === "post_updated" && typeof msg.id === "number") {
        setPosts((prev) =>
          prev.map((p) =>
            p.id === msg.id
              ? {
                  ...p,
                  content:
                    typeof msg.content === "string" ? msg.content : p.content,
                  visibility:
                    msg.visibility === "private" || msg.visibility === "public"
                      ? msg.visibility
                      : p.visibility,
                }
              : p
          )
        );
      } else if (msg.type === "post_deleted" && typeof msg.post_id === "number") {
        let removed = false;
        setPosts((prev) => {
          if (!prev.some((p) => p.id === msg.post_id)) return prev;
          removed = true;
          return prev.filter((p) => p.id !== msg.post_id);
        });
        if (removed) {
          setTotalCount((c) => Math.max(0, c - 1));
        }
      } else if (
        msg.type === "post_reaction_updated" &&
        typeof msg.post_id === "number"
      ) {
        const targetPost = postsRef.current.find((p) => p.id === msg.post_id);
        setPosts((prev) =>
          prev.map((p) =>
            p.id === msg.post_id
              ? {
                  ...p,
                  reactions:
                    (msg.reactions as Record<string, number>) ?? p.reactions,
                  likes_count:
                    typeof msg.likes_count === "number"
                      ? msg.likes_count
                      : p.likes_count,
                }
              : p
          )
        );

        const reactorObj =
          msg.actor && typeof msg.actor === "object"
            ? (msg.actor as Record<string, unknown>)
            : null;
        const reactorId =
          typeof reactorObj?.id === "number"
            ? reactorObj.id
            : typeof msg.actor_id === "number"
              ? msg.actor_id
              : null;

        const matchedFriend =
          reactorId != null
            ? friendsRef.current.find((f) => f.id === reactorId)
            : undefined;

        if (
          meId != null &&
          targetPost &&
          targetPost.author.id === meId &&
          reactorId != null &&
          reactorId !== meId &&
          (reactorObj || matchedFriend)
        ) {
          const emoji =
            typeof msg.reaction_type === "string"
              ? msg.reaction_type
              : typeof msg.emoji === "string"
                ? msg.emoji
                : "❤️";

          const actorUsername =
            typeof reactorObj?.username === "string" && reactorObj.username
              ? reactorObj.username
              : matchedFriend?.username || "";
          const actorFullName =
            typeof reactorObj?.full_name === "string" && reactorObj.full_name
              ? reactorObj.full_name
              : matchedFriend?.full_name || actorUsername;
          const actorAvatar =
            typeof reactorObj?.avatar_url === "string" && reactorObj.avatar_url
              ? reactorObj.avatar_url
              : matchedFriend?.avatar_url || "";

          appendActivityNotification({
            id: Date.now() + Math.floor(Math.random() * 1000),
            recipient_id: meId,
            type: "post_reaction",
            entity_type: "post",
            entity_id: msg.post_id,
            body: emoji,
            metadata: { post_snippet: targetPost.content.slice(0, 60) },
            is_read: false,
            created_at: new Date().toISOString(),
            actor: {
              id: reactorId,
              username: actorUsername,
              full_name: actorFullName,
              avatar_url: actorAvatar,
            },
          });
        }
      } else if (
        msg.type === "post_comment_added" &&
        typeof msg.post_id === "number" &&
        msg.comment
      ) {
        const incomingComment = msg.comment as PostItem["comments"][number];
        setPosts((prev) =>
          prev.map((p) => {
            if (p.id !== msg.post_id) return p;
            if (p.comments.some((c) => c.id === incomingComment.id)) return p;
            return { ...p, comments: [...p.comments, incomingComment] };
          })
        );
      } else if (
        msg.type === "post_comment_updated" &&
        typeof msg.post_id === "number" &&
        typeof msg.comment_id === "number"
      ) {
        setPosts((prev) =>
          prev.map((p) =>
            p.id === msg.post_id
              ? {
                  ...p,
                  comments: p.comments.map((c) =>
                    c.id === msg.comment_id && typeof msg.body === "string"
                      ? { ...c, body: msg.body }
                      : c
                  ),
                }
              : p
          )
        );
      } else if (
        msg.type === "post_comment_deleted" &&
        typeof msg.post_id === "number" &&
        typeof msg.comment_id === "number"
      ) {
        setPosts((prev) =>
          prev.map((p) =>
            p.id === msg.post_id
              ? {
                  ...p,
                  comments: p.comments.filter((c) => c.id !== msg.comment_id),
                }
              : p
          )
        );
      } else if (msg.type === "notification_created") {
        const rawNotif = msg.notification ?? msg;
        const normalized = normalizeNotification(
          rawNotif,
          meId ?? 0,
          "activity"
        );
        if (!normalized) return;

        const targetRecipientId =
          typeof msg.recipient_id === "number"
            ? msg.recipient_id
            : normalized.recipient_id;

        if (
          meId != null &&
          targetRecipientId != null &&
          targetRecipientId !== 0 &&
          targetRecipientId !== meId
        ) {
          return;
        }

        appendActivityNotification(normalized);

        if (
          normalized.type === "friend_request" ||
          normalized.type === "friend_accepted"
        ) {
          void loadBootstrapAndSocial();
        }
      } else if (msg.type === "dm_created" || msg.type === "dm_read") {
        if (
          msg.type === "dm_created" &&
          typeof msg.recipient_id === "number" &&
          meId != null &&
          msg.recipient_id === meId &&
          !dmModalOpenRef.current
        ) {
          setUnreadDmCount((c) => c + 1);
        }
        setLatestDmEvent({ ...msg, _ts: Date.now() });
      }
    },
    [appendActivityNotification, loadBootstrapAndSocial]
  );

  const { connected: wsConnected } = useFeedWebSocket(handleWsEvent, !isOffline);

  useEffect(() => {
    if (!wsConnected || isOffline) return;
    let cancelled = false;
    void messagesApi
      .flushOutbox(currentUserRef.current?.id ?? null)
      .then(({ sentCount }) => {
        if (cancelled) return;
        void syncDmMeta(false);
        if (sentCount > 0) {
          setLatestDmEvent({ type: "dm_outbox_flushed", _ts: Date.now() });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [wsConnected, isOffline, syncDmMeta]);

  const unifiedNotifications: UnifiedNotificationEntry[] = useMemo(() => {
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
  }, [notifications, celebrations]);

  const totalBellCount = unreadNotificationsCount + celebrations.length;
  const dmBadgeTotal = unreadDmCount + queuedDmCount;

  async function handleMarkAllNotificationsRead() {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, is_read: true }));
      void writeCachedNotifications(next, 0);
      return next;
    });
    setUnreadNotificationsCount(0);

    if (isOffline) return;
    try {
      await notificationsApi.markRead({ all: true });
    } catch {
      // Optimistic state already updated
    }
  }

  async function handleSelectActivityNotification(item: AppNotification) {
    if (!item.is_read) {
      setNotifications((prev) => {
        const next = prev.map((n) =>
          n.id === item.id ? { ...n, is_read: true } : n
        );
        const nextUnread = next.filter((n) => !n.is_read).length;
        setUnreadNotificationsCount(nextUnread);
        void writeCachedNotifications(next, nextUnread);
        return next;
      });
      if (!isOffline) {
        notificationsApi.markRead({ ids: [item.id] }).catch(() => {});
      }
    }

    setNotificationsSheetVisible(false);

    if (
      (item.type === "post_reaction" ||
        item.type === "post_comment" ||
        item.type === "friend_post" ||
        item.type === "new_post") &&
      item.entity_id
    ) {
      setActiveTab("for_you");
      if (item.type === "post_comment") {
        setExpandedComments((prev) => ({ ...prev, [item.entity_id!]: true }));
      }
      const idx = posts.findIndex((p) => p.id === item.entity_id);
      if (idx >= 0) {
        setTimeout(() => {
          feedListRef.current?.scrollToIndex({
            index: idx,
            animated: true,
            viewPosition: 0.3,
          });
        }, 80);
      }
    } else if (item.type === "friend_request") {
      setActiveTab("network");
    } else if (item.type === "friend_accepted" && item.actor?.username) {
      openUserProfile(item.actor.username);
    }
  }

  function renderActivityCopy(item: AppNotification): {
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
      case "reaction":
      case "post_liked":
        return {
          icon: item.body || "❤️",
          headline: `${actorName} ${t("reacted")} ${item.body || "❤️"} ${t(
            "to your post"
          )}`,
          detail,
        };
      case "post_comment":
        return {
          icon: "💬",
          headline: `${actorName} ${t("commented on your post")}`,
          detail: item.body ? `“${item.body}”` : detail,
        };
      case "friend_post":
      case "new_post":
        return {
          icon: "📝",
          headline: `${actorName} ${t("shared a new post")}`,
          detail: item.body
            ? `“${item.body.slice(0, 60)}${item.body.length > 60 ? "…" : ""}”`
            : detail,
        };
      case "friend_request":
        return {
          icon: "👋",
          headline: `${actorName} ${t("sent you a friend request")}`,
          detail: `@${item.actor.username}`,
        };
      case "friend_accepted":
        return {
          icon: "🤝",
          headline: `${actorName} ${t("accepted your friend request")}`,
          detail: `@${item.actor.username}`,
        };
      default:
        return {
          icon:
            typeof item.metadata?.icon === "string" ? item.metadata.icon : "✨",
          headline: `${actorName} ${item.type.replace(/_/g, " ")}`,
          detail: item.body || detail,
        };
    }
  }

  const pickAndUploadImage = useCallback(async () => {
    if (uploadingPhoto || isOffline) return;
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError("Photo library permission is required to upload images.");
      return;
    }

    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: false,
      quality: 0.85,
    });
    if (picked.canceled || !picked.assets[0]) return;

    const asset = picked.assets[0];
    const mimeType = asset.mimeType || "image/jpeg";
    const ext = mimeType.split("/")[1] || "jpg";
    const fileName = asset.fileName || `upload_${Date.now()}.${ext}`;

    setUploadingPhoto(true);
    setError("");
    const startedAt = Date.now();
    try {
      const token = await getAuthToken();

      const data = await new Promise<{ url?: string; detail?: string }>(
        (resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", `${API_BASE_URL}/api/uploads/image`);
          if (token) {
            xhr.setRequestHeader("Authorization", `Bearer ${token}`);
          }

          xhr.onload = async () => {
            if (xhr.status === 401) {
              await handleUnauthorized();
              reject(new Error("Session expired. Please sign in again."));
              return;
            }
            try {
              const parsed = JSON.parse(xhr.responseText || "{}");
              if (xhr.status < 200 || xhr.status >= 300 || !parsed.url) {
                reject(new Error(parsed.detail || "Photo upload failed"));
                return;
              }
              resolve(parsed);
            } catch {
              reject(new Error("Photo upload failed"));
            }
          };

          xhr.onerror = () => reject(new Error("Network request failed"));

          const formData = new FormData();
          formData.append("file", {
            uri: asset.uri,
            name: fileName,
            type: mimeType,
          } as unknown as Blob);
          xhr.send(formData);
        }
      );

      if (data.url) {
        setDraftImageUrl(data.url);
        setComposerOpen(true);
        logEvent("info", "photo_upload_succeeded", undefined, {
          durationMs: Date.now() - startedAt,
          action: "upload_photo",
          intent: "Upload photo for post composer",
          outcome: "succeeded",
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Photo upload failed";
      setError(message);
      logEvent("error", "photo_upload_failed", undefined, {
        durationMs: Date.now() - startedAt,
        action: "upload_photo",
        intent: "Upload photo for post composer",
        outcome: "failed",
        error: err,
      });
    } finally {
      setUploadingPhoto(false);
    }
  }, [handleUnauthorized, isOffline, uploadingPhoto]);

  const handlePublishPost = useCallback(async () => {
    const content = draftContent.trim();
    if (!content || posting || uploadingPhoto || isOffline) return;

    setPosting(true);
    setError("");
    const startedAt = Date.now();
    try {
      const created = await socialApi.createPost(
        content,
        draftImageUrl.trim(),
        draftVisibility
      );
      if (created?.post) {
        let added = false;
        setPosts((prev) => {
          if (prev.some((p) => p.id === created.post.id)) return prev;
          added = true;
          return [created.post, ...prev];
        });
        if (added) {
          setTotalCount((c) => c + 1);
        }
      }
      setDraftContent("");
      setDraftImageUrl("");
      setDraftVisibility("public");
      setComposerOpen(false);
      logEvent(
        "info",
        "post_created",
        { visibility: draftVisibility },
        {
          durationMs: Date.now() - startedAt,
          action: "create_post",
          intent: "Publish a new post",
          outcome: "succeeded",
        }
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to create post";
      setError(message);
      logEvent("error", "post_create_failed", undefined, {
        durationMs: Date.now() - startedAt,
        action: "create_post",
        intent: "Publish a new post",
        outcome: "failed",
        error: err,
      });
    } finally {
      setPosting(false);
    }
  }, [
    draftContent,
    draftImageUrl,
    draftVisibility,
    handleUnauthorized,
    isOffline,
    posting,
    uploadingPhoto,
  ]);

  function startEditPost(post: PostItem) {
    setEditingPostId(post.id);
    setEditPostText(post.content);
    setEditPostVisibility(post.visibility || "public");
  }

  async function handleSavePostEdit(postId: number) {
    const trimmed = editPostText.trim();
    if (!trimmed || savingPostId === postId || isOffline) return;

    setSavingPostId(postId);
    setError("");
    const startedAt = Date.now();
    try {
      const updated = await socialApi.updatePost(postId, {
        content: trimmed,
        visibility: editPostVisibility,
      });
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? { ...p, content: updated.content, visibility: updated.visibility }
            : p
        )
      );
      setEditingPostId(null);
      logEvent(
        "info",
        "post_updated",
        { post_id: postId },
        {
          durationMs: Date.now() - startedAt,
          action: "update_post",
          intent: `Edit post ${postId}`,
          outcome: "succeeded",
        }
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to update post";
      setError(message);
      logEvent(
        "error",
        "post_update_failed",
        { post_id: postId },
        {
          durationMs: Date.now() - startedAt,
          action: "update_post",
          intent: `Edit post ${postId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setSavingPostId(null);
    }
  }

  async function handleDeletePost(postId: number) {
    if (deletingPostId === postId || isOffline) return;
    setDeletingPostId(postId);
    setError("");
    const startedAt = Date.now();
    try {
      await socialApi.deletePost(postId);
      let removed = false;
      setPosts((prev) => {
        if (!prev.some((p) => p.id === postId)) return prev;
        removed = true;
        return prev.filter((p) => p.id !== postId);
      });
      if (removed) {
        setTotalCount((c) => Math.max(0, c - 1));
      }
      if (editingPostId === postId) setEditingPostId(null);
      logEvent(
        "info",
        "post_deleted",
        { post_id: postId },
        {
          durationMs: Date.now() - startedAt,
          action: "delete_post",
          intent: `Delete post ${postId}`,
          outcome: "succeeded",
        }
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to delete post";
      setError(message);
      logEvent(
        "error",
        "post_delete_failed",
        { post_id: postId },
        {
          durationMs: Date.now() - startedAt,
          action: "delete_post",
          intent: `Delete post ${postId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setDeletingPostId(null);
    }
  }

  async function handleReact(postId: number, emoji: ReactionEmoji) {
    if (reactingPostId === postId || isOffline) return;
    setReactingPostId(postId);
    const startedAt = Date.now();
    try {
      const summary = await socialApi.reactPost(postId, emoji);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                reactions: summary.reactions,
                my_reaction: summary.my_reaction,
                likes_count: summary.likes_count,
                liked_by_me: summary.liked_by_me,
              }
            : p
        )
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to react";
      setError(message);
      logEvent(
        "error",
        "post_react_failed",
        { post_id: postId, emoji },
        {
          durationMs: Date.now() - startedAt,
          action: "react_post",
          intent: `React ${emoji} to post ${postId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setReactingPostId(null);
    }
  }

  function handleOpenCommentBox(postId: number) {
    setExpandedComments((prev) => ({ ...prev, [postId]: true }));
    setTimeout(() => {
      replyInputRefs.current[postId]?.focus();
    }, 60);
  }

  async function handleSendReply(postId: number) {
    const body = (replyDrafts[postId] || "").trim();
    if (!body || sendingReply[postId] || isOffline) return;

    setSendingReply((prev) => ({ ...prev, [postId]: true }));
    const startedAt = Date.now();
    try {
      const res = await socialApi.addComment(postId, body);
      setPosts((prev) =>
        prev.map((p) => {
          if (p.id !== postId) return p;
          if (p.comments.some((c) => c.id === res.comment.id)) return p;
          return { ...p, comments: [...p.comments, res.comment] };
        })
      );
      setReplyDrafts((prev) => ({ ...prev, [postId]: "" }));
      setExpandedComments((prev) => ({ ...prev, [postId]: true }));
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to send reply";
      setError(message);
      logEvent(
        "error",
        "comment_create_failed",
        { post_id: postId },
        {
          durationMs: Date.now() - startedAt,
          action: "add_comment",
          intent: `Reply to post ${postId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setSendingReply((prev) => ({ ...prev, [postId]: false }));
    }
  }

  function startEditComment(comment: PostItem["comments"][number]) {
    setEditingCommentId(comment.id);
    setEditCommentText(comment.body);
  }

  async function handleSaveCommentEdit(postId: number, commentId: number) {
    const trimmed = editCommentText.trim();
    if (!trimmed || savingCommentId === commentId || isOffline) return;

    setSavingCommentId(commentId);
    setError("");
    const startedAt = Date.now();
    try {
      const updated = await socialApi.updateComment(postId, commentId, trimmed);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                comments: p.comments.map((c) =>
                  c.id === commentId ? { ...c, body: updated.body } : c
                ),
              }
            : p
        )
      );
      setEditingCommentId(null);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to update reply";
      setError(message);
      logEvent(
        "error",
        "comment_update_failed",
        { post_id: postId, comment_id: commentId },
        {
          durationMs: Date.now() - startedAt,
          action: "update_comment",
          intent: `Edit comment ${commentId} on post ${postId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setSavingCommentId(null);
    }
  }

  async function handleDeleteComment(postId: number, commentId: number) {
    if (deletingCommentId === commentId || isOffline) return;
    setDeletingCommentId(commentId);
    setError("");
    const startedAt = Date.now();
    try {
      await socialApi.deleteComment(postId, commentId);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? { ...p, comments: p.comments.filter((c) => c.id !== commentId) }
            : p
        )
      );
      if (editingCommentId === commentId) setEditingCommentId(null);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to delete reply";
      setError(message);
      logEvent(
        "error",
        "comment_delete_failed",
        { post_id: postId, comment_id: commentId },
        {
          durationMs: Date.now() - startedAt,
          action: "delete_comment",
          intent: `Delete comment ${commentId} on post ${postId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setDeletingCommentId(null);
    }
  }

  async function handleSendFriendRequest(targetId: number) {
    if (busyUserIds[targetId] || isOffline) return;
    setBusyUserIds((prev) => ({ ...prev, [targetId]: true }));
    const startedAt = Date.now();
    try {
      await socialApi.sendRequest(targetId);
      const updateRel = (person: FriendPerson): FriendPerson =>
        person.id === targetId
          ? { ...person, relation: "outgoing_pending" }
          : person;
      setSuggestions((prev) => prev.map(updateRel));
      setSearchResults((prev) => prev.map(updateRel));
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : "Could not send request";
      setError(message);
      logEvent(
        "error",
        "friend_request_send_failed",
        { target_id: targetId },
        {
          durationMs: Date.now() - startedAt,
          action: "send_friend_request",
          intent: `Send friend request to user ${targetId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setBusyUserIds((prev) => ({ ...prev, [targetId]: false }));
    }
  }

  async function handleRespondFriendRequest(
    person: FriendPerson,
    action: "accept" | "decline"
  ) {
    if (!person.request_id || busyUserIds[person.id] || isOffline) return;
    setBusyUserIds((prev) => ({ ...prev, [person.id]: true }));
    const startedAt = Date.now();
    try {
      if (action === "accept") {
        await socialApi.acceptRequest(person.request_id);
        await Promise.all([loadPosts(1, "refresh"), loadBootstrapAndSocial()]);
      } else {
        await socialApi.declineRequest(person.request_id);
      }
      setIncomingRequests((prev) => prev.filter((item) => item.id !== person.id));
      setSuggestions((prev) => prev.filter((item) => item.id !== person.id));
      setSearchResults((prev) =>
        prev.map((item) =>
          item.id === person.id
            ? {
                ...item,
                relation: action === "accept" ? "friends" : "none",
                request_id: null,
              }
            : item
        )
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message =
        err instanceof Error ? err.message : "Could not update friend request";
      setError(message);
      logEvent(
        "error",
        "friend_request_respond_failed",
        { action, target_id: person.id },
        {
          durationMs: Date.now() - startedAt,
          action:
            action === "accept"
              ? "accept_friend_request"
              : "decline_friend_request",
          intent: `${action === "accept" ? "Accept" : "Decline"} friend request from user ${person.id}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setBusyUserIds((prev) => ({ ...prev, [person.id]: false }));
    }
  }

  async function handleUnfriend(friendId: number) {
    if (busyUserIds[friendId] || isOffline) return;
    setBusyUserIds((prev) => ({ ...prev, [friendId]: true }));
    const startedAt = Date.now();
    try {
      await socialApi.removeFriend(friendId);
      await Promise.all([loadPosts(1, "refresh"), loadBootstrapAndSocial()]);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      const message =
        err instanceof Error ? err.message : "Could not remove friend";
      setError(message);
      logEvent(
        "error",
        "unfriend_failed",
        { friend_id: friendId },
        {
          durationMs: Date.now() - startedAt,
          action: "remove_friend",
          intent: `Remove friend ${friendId}`,
          outcome: "failed",
          error: err,
        }
      );
    } finally {
      setBusyUserIds((prev) => ({ ...prev, [friendId]: false }));
    }
  }

  const friendIdSet = useMemo(
    () => new Set(friends.map((f) => f.id)),
    [friends]
  );

  const visiblePosts = useMemo(() => {
    if (activeTab !== "friends_only") return posts;
    return posts.filter(
      (p) =>
        (currentUser !== null && p.author.id === currentUser.id) ||
        p.visibility === "private" ||
        friendIdSet.has(p.author.id)
    );
  }, [activeTab, currentUser, friendIdSet, posts]);

  const currentUserLabel = currentUser
    ? currentUser.full_name || currentUser.username
    : "YOU";

  const renderPersonRow = (
    person: FriendPerson,
    options: { allowUnfriend?: boolean } = {}
  ) => {
    const label = person.full_name || person.username;
    const isBusy = Boolean(busyUserIds[person.id]);

    return (
      <View
        key={person.id}
        style={[styles.personRow, { borderBottomColor: colors.border }]}
      >
        <TouchableOpacity
          style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}
          onPress={() => openUserProfile(person.username)}
        >
          <UserAvatar avatarUrl={person.avatar_url} label={label} size={34} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.authorName, { color: colors.text }]}>
              {label}
            </Text>
            <Text style={[styles.metaText, { color: colors.muted }]}>
              @{person.username}
              {person.city ? ` · ${person.city}` : ""}
              {typeof person.mutual_count === "number"
                ? ` · ${person.mutual_count} ${t("mutual")}`
                : ""}
            </Text>
            {person.suggestion_reason ? (
              <Text
                style={[styles.metaText, { color: colors.muted, fontSize: 11.5 }]}
              >
                {t(person.suggestion_reason)}
              </Text>
            ) : null}
          </View>
        </TouchableOpacity>

        {person.relation === "friends" ? (
          <View style={{ flexDirection: "row", gap: 6 }}>
            <TouchableOpacity
              style={[
                styles.pillMuted,
                { backgroundColor: colors.surfaceSubtle },
              ]}
              onPress={() => openUserProfile(person.username)}
            >
              <Text
                style={[styles.pillMutedText, { color: colors.textSecondary }]}
              >
                {t("View")}
              </Text>
            </TouchableOpacity>
            {options.allowUnfriend && !isOffline && (
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                disabled={isBusy}
                onPress={() => handleUnfriend(person.id)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  {isBusy ? "..." : t("Unfriend")}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        ) : person.relation === "outgoing_pending" ? (
          <View
            style={[styles.pillMuted, { backgroundColor: colors.surfaceSubtle }]}
          >
            <Text style={[styles.pillMutedText, { color: colors.muted }]}>
              {t("Sent")}
            </Text>
          </View>
        ) : person.relation === "incoming_pending" && person.request_id ? (
          <View style={{ flexDirection: "row", gap: 6 }}>
            <TouchableOpacity
              style={[
                styles.smallPrimaryBtn,
                { backgroundColor: colors.accent, opacity: isOffline ? 0.5 : 1 },
              ]}
              disabled={isBusy || isOffline}
              onPress={() => handleRespondFriendRequest(person, "accept")}
            >
              <Text style={styles.smallPrimaryBtnText}>
                {isBusy ? "..." : t("Accept")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.pillMuted,
                {
                  backgroundColor: colors.surfaceSubtle,
                  opacity: isOffline ? 0.5 : 1,
                },
              ]}
              disabled={isBusy || isOffline}
              onPress={() => handleRespondFriendRequest(person, "decline")}
            >
              <Text
                style={[styles.pillMutedText, { color: colors.textSecondary }]}
              >
                {t("Decline")}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity
            style={[
              styles.smallPrimaryBtn,
              { backgroundColor: colors.accent, opacity: isOffline ? 0.5 : 1 },
            ]}
            disabled={isBusy || isOffline}
            onPress={() => handleSendFriendRequest(person.id)}
          >
            <Text style={styles.smallPrimaryBtnText}>
              {isBusy ? "..." : `+ ${t("Add")}`}
            </Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  const inlineComposerHeader = useMemo(() => {
    if (isOffline) return undefined;

    const showExtras =
      composerOpen || Boolean(draftContent.trim()) || Boolean(draftImageUrl.trim());
    return (
      <View
        style={[
          styles.card,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={styles.composerRow}>
          <UserAvatar
            avatarUrl={currentUser?.avatar_url}
            label={currentUserLabel}
            size={40}
          />
          <TextInput
            style={[
              styles.composerTextarea,
              {
                backgroundColor: colors.surfaceSubtle,
                borderColor: composerOpen ? colors.accent : "transparent",
                color: colors.text,
                minHeight: showExtras ? 84 : 44,
              },
            ]}
            placeholder={
              activeTab === "friends_only"
                ? t("Share an update with your friends...")
                : t("Share something with your circle...")
            }
            placeholderTextColor={colors.muted}
            multiline
            value={draftContent}
            onFocus={() => setComposerOpen(true)}
            onChangeText={setDraftContent}
            maxLength={2000}
          />
        </View>

        {draftImageUrl.trim() ? (
          <View style={{ marginTop: 10, gap: 6 }}>
            <Image
              source={{ uri: resolveMediaUrl(draftImageUrl.trim()) }}
              style={styles.previewImg}
              resizeMode="cover"
            />
            <TouchableOpacity
              onPress={() => setDraftImageUrl("")}
              style={{ alignSelf: "flex-end" }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: colors.muted }}>
                {t("Remove photo")}
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {showExtras && (
          <View
            style={[styles.composerExtras, { borderTopColor: colors.border }]}
          >
            <TextInput
              style={[
                styles.urlPill,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                  color: colors.text,
                },
              ]}
              placeholder={t("🖼️ Optional photo URL (https://...)")}
              placeholderTextColor={colors.muted}
              value={draftImageUrl}
              onChangeText={setDraftImageUrl}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <View style={styles.composerActionRow}>
              <TouchableOpacity
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  },
                ]}
                onPress={pickAndUploadImage}
                disabled={uploadingPhoto || posting}
              >
                <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                  {uploadingPhoto
                    ? t("Uploading...")
                    : `📁 ${t("Upload Photo")}`}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() =>
                  setDraftVisibility((v) =>
                    v === "public" ? "private" : "public"
                  )
                }
              >
                <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                  {draftVisibility === "public"
                    ? `🌍 ${t("Public")}`
                    : `🔒 ${t("Friends only")}`}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.publishBtn,
                  {
                    backgroundColor: colors.accent,
                    opacity:
                      !draftContent.trim() || posting || uploadingPhoto
                        ? 0.45
                        : 1,
                  },
                ]}
                onPress={handlePublishPost}
                disabled={!draftContent.trim() || posting || uploadingPhoto}
              >
                <Text style={styles.publishBtnText}>
                  {posting ? t("Sharing...") : t("Share Post")}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>
    );
  }, [
    activeTab,
    colors,
    composerOpen,
    currentUser?.avatar_url,
    currentUserLabel,
    draftContent,
    draftImageUrl,
    draftVisibility,
    handlePublishPost,
    isOffline,
    pickAndUploadImage,
    posting,
    t,
    uploadingPhoto,
  ]);

  const renderPostCard = ({ item }: { item: PostItem }) => {
    const authorLabel = item.author.full_name || item.author.username;
    const isCommentsOpen = expandedComments[item.id] ?? item.comments.length > 0;
    const mediaUri = resolveMediaUrl(item.image_url);
    const isOwnPost = currentUser !== null && item.author.id === currentUser.id;
    const isEditingPost = editingPostId === item.id;
    const isPrivate = item.visibility === "private";

    return (
      <View
        style={[
          styles.card,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={styles.postHeader}>
          <TouchableOpacity
            style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}
            onPress={() => openUserProfile(item.author.username)}
          >
            <UserAvatar
              avatarUrl={item.author.avatar_url}
              label={authorLabel}
              size={40}
            />
            <View style={{ flex: 1 }}>
              <Text style={[styles.authorName, { color: colors.text }]}>
                {authorLabel}
              </Text>
              <View style={styles.postMetaWrap}>
                <Text style={[styles.metaText, { color: colors.muted }]}>
                  @{item.author.username} · {formatPostTimestamp(item.created_at)}
                </Text>
                {isPrivate ? (
                  <View
                    style={[
                      styles.visibilityPill,
                      { backgroundColor: colors.amberBg },
                    ]}
                  >
                    <Text
                      style={[
                        styles.visibilityPillText,
                        { color: colors.amberText },
                      ]}
                    >
                      🔒 {t("Friends only")}
                    </Text>
                  </View>
                ) : (
                  <Text style={[styles.metaText, { color: colors.muted }]}>
                    · 🌍 {t("Public")}
                  </Text>
                )}
              </View>
            </View>
          </TouchableOpacity>

          {isOwnPost && !isEditingPost && (
            <View style={{ flexDirection: "row", gap: 6 }}>
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                onPress={() => startEditPost(item)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  {t("Edit")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                disabled={deletingPostId === item.id}
                onPress={() => handleDeletePost(item.id)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  {deletingPostId === item.id ? "..." : t("Delete")}
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        {isEditingPost ? (
          <View style={styles.editBox}>
            <TextInput
              style={[
                styles.composerTextarea,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                  color: colors.text,
                  minHeight: 84,
                },
              ]}
              multiline
              value={editPostText}
              onChangeText={setEditPostText}
              maxLength={2000}
            />
            <View style={styles.composerActionRow}>
              <TouchableOpacity
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() =>
                  setEditPostVisibility((v) =>
                    v === "public" ? "private" : "public"
                  )
                }
              >
                <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                  {editPostVisibility === "public"
                    ? `🌍 ${t("Public")}`
                    : `🔒 ${t("Friends only")}`}
                </Text>
              </TouchableOpacity>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <TouchableOpacity
                  style={[
                    styles.pillMuted,
                    { backgroundColor: colors.surfaceSubtle },
                  ]}
                  onPress={() => setEditingPostId(null)}
                >
                  <Text
                    style={[
                      styles.pillMutedText,
                      { color: colors.textSecondary },
                    ]}
                  >
                    {t("Cancel")}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.smallPrimaryBtn,
                    { backgroundColor: colors.accent },
                  ]}
                  disabled={!editPostText.trim() || savingPostId === item.id}
                  onPress={() => handleSavePostEdit(item.id)}
                >
                  <Text style={styles.smallPrimaryBtnText}>
                    {savingPostId === item.id ? t("Saving...") : t("Save")}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        ) : (
          <Text style={[styles.postBody, { color: colors.text }]}>
            {t(item.content)}
          </Text>
        )}

        {mediaUri ? (
          <Image
            source={{ uri: mediaUri }}
            style={styles.postImage}
            resizeMode="cover"
          />
        ) : null}

        <View
          style={[styles.postFooterBar, { borderTopColor: colors.border }]}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.reactionsRow}
          >
            {POST_REACTIONS.map((emoji) => {
              const count = item.reactions?.[emoji] ?? 0;
              const active = item.my_reaction === emoji;
              return (
                <TouchableOpacity
                  key={emoji}
                  style={[
                    styles.reactionChip,
                    {
                      backgroundColor: active
                        ? colors.likeSoft
                        : colors.surfaceSubtle,
                    },
                  ]}
                  onPress={() => handleReact(item.id, emoji)}
                  disabled={reactingPostId === item.id}
                >
                  <Text style={styles.reactionEmoji}>{emoji}</Text>
                  {count > 0 && (
                    <Text
                      style={[
                        styles.reactionCount,
                        { color: active ? colors.like : colors.textSecondary },
                      ]}
                    >
                      {count}
                    </Text>
                  )}
                </TouchableOpacity>
              );
            })}

            <TouchableOpacity
              style={[
                styles.reactionChip,
                { backgroundColor: colors.surfaceSubtle },
              ]}
              onPress={() => handleOpenCommentBox(item.id)}
            >
              <Text style={styles.reactionEmoji}>💬</Text>
              <Text
                style={[styles.reactionCount, { color: colors.textSecondary }]}
              >
                {item.comments.length}
              </Text>
            </TouchableOpacity>
          </ScrollView>

          <TouchableOpacity
            onPress={() =>
              setExpandedComments((prev) => ({
                ...prev,
                [item.id]: !isCommentsOpen,
              }))
            }
          >
            <Text style={[styles.metaText, { color: colors.muted }]}>
              {isCommentsOpen ? t("Hide replies") : t("Add reply")}
            </Text>
          </TouchableOpacity>
        </View>

        {isCommentsOpen && (
          <View
            style={[styles.commentsSection, { borderTopColor: colors.border }]}
          >
            {item.comments.map((c) => {
              const isOwnComment =
                currentUser !== null && c.author.id === currentUser.id;
              const isEditingComment = editingCommentId === c.id;
              const commentLabel = c.author.full_name || c.author.username;

              return (
                <View key={c.id} style={styles.commentItemRow}>
                  <TouchableOpacity
                    onPress={() => openUserProfile(c.author.username)}
                  >
                    <UserAvatar
                      avatarUrl={c.author.avatar_url}
                      label={commentLabel}
                      size={28}
                    />
                  </TouchableOpacity>

                  <View
                    style={[
                      styles.commentBubble,
                      { backgroundColor: colors.surfaceSubtle },
                    ]}
                  >
                    <View style={styles.commentTopRow}>
                      <TouchableOpacity
                        style={{ flex: 1 }}
                        onPress={() => openUserProfile(c.author.username)}
                      >
                        <Text
                          style={[styles.commentAuthor, { color: colors.text }]}
                        >
                          {commentLabel}{" "}
                          <Text style={[styles.metaText, { color: colors.muted }]}>
                            @{c.author.username} · {formatUtcTimestamp(c.created_at)}
                          </Text>
                        </Text>
                      </TouchableOpacity>

                      {isOwnComment && !isEditingComment && (
                        <View style={{ flexDirection: "row", gap: 6 }}>
                          <TouchableOpacity onPress={() => startEditComment(c)}>
                            <Text
                              style={[
                                styles.linkActionText,
                                { color: colors.accent },
                              ]}
                            >
                              {t("Edit")}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            disabled={deletingCommentId === c.id}
                            onPress={() => handleDeleteComment(item.id, c.id)}
                          >
                            <Text
                              style={[
                                styles.linkActionText,
                                { color: colors.accent },
                              ]}
                            >
                              {deletingCommentId === c.id ? "..." : t("Delete")}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>

                    {isEditingComment ? (
                      <View style={{ gap: 6, marginTop: 6 }}>
                        <TextInput
                          style={[
                            styles.replyInput,
                            {
                              backgroundColor: colors.surface,
                              borderColor: colors.border,
                              borderWidth: 1,
                              color: colors.text,
                            },
                          ]}
                          value={editCommentText}
                          onChangeText={setEditCommentText}
                          maxLength={1000}
                        />
                        <View
                          style={{
                            flexDirection: "row",
                            gap: 6,
                            justifyContent: "flex-end",
                          }}
                        >
                          <TouchableOpacity
                            style={[
                              styles.pillMuted,
                              { backgroundColor: colors.surface },
                            ]}
                            onPress={() => setEditingCommentId(null)}
                          >
                            <Text
                              style={[
                                styles.pillMutedText,
                                { color: colors.textSecondary },
                              ]}
                            >
                              {t("Cancel")}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[
                              styles.smallPrimaryBtn,
                              { backgroundColor: colors.accent },
                            ]}
                            disabled={
                              !editCommentText.trim() || savingCommentId === c.id
                            }
                            onPress={() => handleSaveCommentEdit(item.id, c.id)}
                          >
                            <Text style={styles.smallPrimaryBtnText}>
                              {savingCommentId === c.id ? "..." : t("Save")}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ) : (
                      <Text
                        style={[
                          styles.commentBody,
                          { color: colors.textSecondary },
                        ]}
                      >
                        {t(c.body)}
                      </Text>
                    )}
                  </View>
                </View>
              );
            })}

            <View style={styles.replyRow}>
              <TextInput
                ref={(el) => {
                  replyInputRefs.current[item.id] = el;
                }}
                style={[
                  styles.replyInput,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    color: colors.text,
                  },
                ]}
                placeholder={t("Write a reply...")}
                placeholderTextColor={colors.muted}
                value={replyDrafts[item.id] || ""}
                onChangeText={(txt) =>
                  setReplyDrafts((prev) => ({ ...prev, [item.id]: txt }))
                }
                maxLength={1000}
              />
              <TouchableOpacity
                style={[
                  styles.replyBtn,
                  {
                    backgroundColor: colors.accent,
                    opacity:
                      Boolean(sendingReply[item.id]) ||
                      !(replyDrafts[item.id] || "").trim()
                        ? 0.45
                        : 1,
                  },
                ]}
                onPress={() => handleSendReply(item.id)}
                disabled={
                  Boolean(sendingReply[item.id]) ||
                  !(replyDrafts[item.id] || "").trim()
                }
              >
                <Text style={styles.replyBtnText}>
                  {sendingReply[item.id] ? "..." : t("Reply")}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>
    );
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[styles.safeArea, { backgroundColor: colors.bg }]}
    >
      <View
        style={[
          styles.topBar,
          { backgroundColor: colors.surface, borderBottomColor: colors.border },
        ]}
      >
        <View style={styles.brandWrap}>
          <TouchableOpacity
            style={[
              styles.menuBtn,
              {
                backgroundColor: colors.surfaceSubtle,
                borderColor: colors.border,
              },
            ]}
            onPress={() => setDrawerVisible(true)}
            accessibilityLabel={t("Open navigation menu")}
          >
            <Text style={[styles.menuBtnText, { color: colors.text }]}>☰</Text>
            {(incomingRequests.length > 0 || dmBadgeTotal > 0) && (
              <View
                style={[styles.menuBadgeDot, { backgroundColor: colors.accent }]}
              />
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.brandWrap}
            onPress={() => setActiveTab("for_you")}
          >
            <View style={[styles.brandBadge, { backgroundColor: colors.accent }]}>
              <Text style={styles.brandBadgeText}>C</Text>
            </View>
            <Text
              numberOfLines={1}
              style={[styles.brandTitle, { color: colors.text }]}
            >
              CircleFeed
            </Text>
            <View
              style={[
                styles.liveDot,
                { backgroundColor: wsConnected ? "#16a34a" : "#9ca3af" },
              ]}
            />
          </TouchableOpacity>
        </View>

        <View style={styles.topBarActions}>
          <View style={styles.themePillCompact}>
            <ThemeTogglePill />
          </View>

          <TouchableOpacity
            style={[
              styles.iconActionBtn,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
            onPress={() => openMessages(null)}
            accessibilityLabel={t("Messages")}
          >
            <Text
              numberOfLines={1}
              style={[styles.iconActionText, { color: colors.text }]}
            >
              💬{dmBadgeTotal > 0 ? ` ${dmBadgeTotal}` : ""}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.iconActionBtn,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
            onPress={() => setNotificationsSheetVisible(true)}
            accessibilityLabel={t("Notifications")}
          >
            <Text
              numberOfLines={1}
              style={[styles.iconActionText, { color: colors.text }]}
            >
              🔔{totalBellCount > 0 ? ` ${totalBellCount}` : ""}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.iconActionBtn,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
            onPress={() => router.push("/profile")}
          >
            <Text
              numberOfLines={1}
              style={[styles.iconActionText, { color: colors.text }]}
            >
              {t("Profile")}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {!isOffline && (
        <View
          style={[
            styles.searchBarWrap,
            { backgroundColor: colors.surface, borderBottomColor: colors.border },
          ]}
        >
          <View
            style={[
              styles.searchPill,
              { backgroundColor: colors.surfaceSubtle },
            ]}
          >
            <Text style={{ fontSize: 13 }}>🔍</Text>
            <TextInput
              style={[styles.searchInput, { color: colors.text }]}
              placeholder={t("Search people by name, @username, or city...")}
              placeholderTextColor={colors.muted}
              value={searchQuery}
              onFocus={() => {
                if (searchQuery.trim()) setSearchDropdownOpen(true);
              }}
              onChangeText={setSearchQuery}
            />
            {searchQuery.trim().length > 0 && (
              <TouchableOpacity
                onPress={() => {
                  setSearchQuery("");
                  setSearchDropdownOpen(false);
                }}
              >
                <Text style={[styles.metaText, { color: colors.muted }]}>
                  {t("Clear")}
                </Text>
              </TouchableOpacity>
            )}
          </View>

          {searchDropdownOpen && searchQuery.trim().length > 0 && (
            <View
              style={[
                styles.searchDropdown,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <View style={styles.dropdownHeader}>
                <Text style={[styles.railLabel, { color: colors.muted }]}>
                  {t("SEARCH RESULTS")}
                </Text>
                {searching && (
                  <Text style={[styles.metaText, { color: colors.muted }]}>
                    {t("Searching...")}
                  </Text>
                )}
              </View>
              <ScrollView
                style={{ maxHeight: 260 }}
                keyboardShouldPersistTaps="handled"
              >
                {!searching && searchResults.length === 0 ? (
                  <Text style={[styles.metaText, { color: colors.muted }]}>
                    {t("No matching users found.")}
                  </Text>
                ) : (
                  searchResults
                    .slice(0, 8)
                    .map((person) => renderPersonRow(person))
                )}
              </ScrollView>
            </View>
          )}
        </View>
      )}

      {isOffline ? (
        <View
          style={[
            styles.offlineBanner,
            {
              backgroundColor: colors.amberBg,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <Text style={[styles.offlineBannerText, { color: colors.amberText }]}>
            {t(
              "Offline mode: posts require internet. You can still view your Profile, cached Friends, and cached Messages."
            )}
          </Text>
        </View>
      ) : null}

      {error && !isOffline && !isOfflineNetworkError(error) ? (
        <View
          style={[
            styles.errorBanner,
            {
              backgroundColor: colors.errBg,
              borderBottomColor: colors.errBorder,
            },
          ]}
        >
          <Text style={[styles.errorText, { color: colors.errText }]}>
            {t(error)}
          </Text>
        </View>
      ) : null}

      {activeTab === "network" ? (
        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={loadBootstrapAndSocial}
            />
          }
        >
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              {t("Requests & Connections")}
            </Text>
            <Text
              style={[
                styles.metaText,
                { color: colors.muted, marginBottom: 12 },
              ]}
            >
              {isOffline
                ? t("Viewing cached friends offline. Connect to manage requests.")
                : t(
                    "Respond to incoming friend requests or discover people to add."
                  )}
            </Text>

            {!isOffline && (
              <>
                <Text style={[styles.railLabel, { color: colors.muted }]}>
                  {t("INCOMING REQUESTS")} ({incomingRequests.length})
                </Text>
                {incomingRequests.length === 0 ? (
                  <Text
                    style={[
                      styles.metaText,
                      { color: colors.muted, marginBottom: 14 },
                    ]}
                  >
                    {t("No pending incoming requests right now.")}
                  </Text>
                ) : (
                  <View style={{ marginBottom: 14 }}>
                    {incomingRequests.map((person) => renderPersonRow(person))}
                  </View>
                )}
              </>
            )}

            <Text style={[styles.railLabel, { color: colors.muted }]}>
              {t("MY FRIENDS")} ({friends.length})
            </Text>
            {friends.length === 0 ? (
              <Text
                style={[
                  styles.metaText,
                  { color: colors.muted, marginBottom: 14 },
                ]}
              >
                {t("No friends connected yet.")}
              </Text>
            ) : (
              <View style={{ marginBottom: 14 }}>
                {friends.map((person) =>
                  renderPersonRow(person, { allowUnfriend: true })
                )}
              </View>
            )}

            {!isOffline && (
              <>
                <Text style={[styles.railLabel, { color: colors.muted }]}>
                  {t("PEOPLE YOU MAY KNOW")}
                </Text>
                {suggestions.length === 0 ? (
                  <Text style={[styles.metaText, { color: colors.muted }]}>
                    {t("No additional suggestions right now.")}
                  </Text>
                ) : (
                  suggestions
                    .slice(0, 10)
                    .map((person) => renderPersonRow(person))
                )}
              </>
            )}
          </View>
        </ScrollView>
      ) : activeTab === "celebrations" ? (
        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={loadBootstrapAndSocial}
            />
          }
        >
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              {t("Upcoming Celebrations")}
            </Text>
            <Text
              style={[
                styles.metaText,
                { color: colors.muted, marginBottom: 12 },
              ]}
            >
              {t("Birthdays and anniversaries coming up in your circle.")}
            </Text>

            {celebrations.length === 0 ? (
              <Text style={[styles.metaText, { color: colors.muted }]}>
                {t(
                  "No upcoming friend birthdays or anniversaries in the next 7 days."
                )}
              </Text>
            ) : (
              celebrations.map((item) => {
                const whenLabel =
                  item.days_left === 0
                    ? t("Today")
                    : item.days_left === 1
                      ? t("Tomorrow")
                      : `${t("In")} ${item.days_left} ${t("days")}`;
                return (
                  <View
                    key={`${item.username}-${item.event_type}`}
                    style={[
                      styles.personRow,
                      { borderBottomColor: colors.border },
                    ]}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        flex: 1,
                      }}
                    >
                      <UserAvatar
                        avatarUrl={item.avatar_url}
                        label={item.display_name || item.username}
                        size={36}
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[styles.authorName, { color: colors.text }]}
                        >
                          {item.display_name || item.username}
                        </Text>
                        <Text style={[styles.metaText, { color: colors.muted }]}>
                          {t(item.event_type)} · {item.event_date} · {whenLabel}
                        </Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      style={[
                        styles.smallPrimaryBtn,
                        { backgroundColor: colors.accent },
                      ]}
                      onPress={() => openUserProfile(item.username)}
                    >
                      <Text style={styles.smallPrimaryBtnText}>{t("View")}</Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </View>
        </ScrollView>
      ) : loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : isOffline ? (
        <ScrollView
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                loadPosts(1, "refresh");
                loadBootstrapAndSocial();
                loadNotifications();
              }}
            />
          }
        >
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                alignItems: "center",
                paddingVertical: 28,
                gap: 10,
              },
            ]}
          >
            <Text
              style={{
                fontWeight: "700",
                fontSize: 16,
                color: colors.text,
                textAlign: "center",
              }}
            >
              {t("Posts require an internet connection")}
            </Text>
            <Text
              style={[
                styles.metaText,
                { color: colors.muted, textAlign: "center" },
              ]}
            >
              {t(
                "You're currently offline. View your own details, cached friends, or cached messages below, or pull down to retry once back online."
              )}
            </Text>
            <View
              style={{
                flexDirection: "row",
                gap: 10,
                marginTop: 6,
                flexWrap: "wrap",
                justifyContent: "center",
              }}
            >
              <TouchableOpacity
                style={[
                  styles.smallPrimaryBtn,
                  {
                    backgroundColor: colors.accent,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                  },
                ]}
                onPress={() => router.push("/profile")}
              >
                <Text style={styles.smallPrimaryBtnText}>
                  {t("My Profile Details")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => setActiveTab("network")}
              >
                <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                  {t("Friends List")} ({friends.length})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => openMessages(null)}
              >
                <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                  {t("Messages")}
                  {dmBadgeTotal > 0 ? ` (${dmBadgeTotal})` : ""}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      ) : (
        <FlatList
          ref={feedListRef}
          data={visiblePosts}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderPostCard}
          ListHeaderComponent={inlineComposerHeader}
          initialNumToRender={6}
          maxToRenderPerBatch={5}
          updateCellsBatchingPeriod={50}
          windowSize={7}
          removeClippedSubviews={true}
          onScrollToIndexFailed={() => {}}
          ListEmptyComponent={
            <View
              style={[
                styles.card,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  alignItems: "center",
                  paddingVertical: 28,
                },
              ]}
            >
              <Text
                style={{
                  fontWeight: "700",
                  fontSize: 15,
                  color: colors.text,
                  marginBottom: 4,
                }}
              >
                {activeTab === "friends_only"
                  ? t("No friends-circle posts here yet")
                  : t("Your feed is quiet")}
              </Text>
              <Text style={[styles.metaText, { color: colors.muted }]}>
                {activeTab === "friends_only"
                  ? t("Switch to For You Feed or connect with more friends.")
                  : t("Write the first post above to kick things off.")}
              </Text>
            </View>
          }
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                loadPosts(1, "refresh");
                loadBootstrapAndSocial();
                loadNotifications();
              }}
            />
          }
          onEndReached={() => {
            if (hasNext && !loadingMore) {
              loadPosts(page + 1, "append");
            }
          }}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            <View style={{ alignItems: "center", paddingVertical: 14 }}>
              {loadingMore ? (
                <ActivityIndicator color={colors.accent} />
              ) : hasNext ? (
                <TouchableOpacity
                  style={[
                    styles.pillMuted,
                    { backgroundColor: colors.surfaceSubtle },
                  ]}
                  onPress={() => loadPosts(page + 1, "append")}
                >
                  <Text
                    style={[
                      styles.pillMutedText,
                      { color: colors.textSecondary },
                    ]}
                  >
                    {t("Load more posts")} ({posts.length} / {totalCount})
                  </Text>
                </TouchableOpacity>
              ) : visiblePosts.length > 0 ? (
                <Text style={[styles.metaText, { color: colors.muted }]}>
                  {t("You're all caught up")} ({totalCount})
                </Text>
              ) : null}
            </View>
          }
        />
      )}

      <PrivateMessagesModal
        open={dmModalOpen}
        onClose={() => {
          setDmModalOpen(false);
          void syncDmMeta(isOffline);
        }}
        currentUserId={currentUser?.id ?? null}
        friends={friends}
        initialUsername={dmTargetUsername}
        isOffline={isOffline}
        latestWsEvent={latestDmEvent}
        onUnreadCountChange={(count) => setUnreadDmCount(count)}
      />

      <Modal
        visible={notificationsSheetVisible}
        animationType="slide"
        transparent
        statusBarTranslucent
        onRequestClose={() => setNotificationsSheetVisible(false)}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable
            style={styles.sheetDismissArea}
            onPress={() => setNotificationsSheetVisible(false)}
          />
          <View
            style={[
              styles.sheetCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View
              style={[
                styles.modalHeaderRow,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth: 1,
                  paddingBottom: 10,
                },
              ]}
            >
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {t("Notifications")}
              </Text>
              <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                {unreadNotificationsCount > 0 && (
                  <TouchableOpacity
                    style={[
                      styles.pillMuted,
                      { backgroundColor: colors.surfaceSubtle },
                    ]}
                    onPress={handleMarkAllNotificationsRead}
                  >
                    <Text
                      style={[
                        styles.pillMutedText,
                        { color: colors.textSecondary },
                      ]}
                    >
                      {t("Mark all read")}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[
                    styles.pillMuted,
                    { backgroundColor: colors.surfaceSubtle },
                  ]}
                  onPress={() => setNotificationsSheetVisible(false)}
                >
                  <Text
                    style={[
                      styles.pillMutedText,
                      { color: colors.textSecondary },
                    ]}
                  >
                    {t("Close")}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {unifiedNotifications.length === 0 ? (
              <Text
                style={[
                  styles.metaText,
                  { color: colors.muted, paddingVertical: 16 },
                ]}
              >
                {t("No recent notifications or celebrations right now.")}
              </Text>
            ) : (
              <ScrollView
                style={{ maxHeight: 380 }}
                keyboardShouldPersistTaps="handled"
              >
                {unifiedNotifications.map((entry) => {
                  if (entry.kind === "celebration") {
                    const cel = entry.item;
                    const whenLabel =
                      cel.days_left === 0
                        ? t("Today")
                        : cel.days_left === 1
                          ? t("Tomorrow")
                          : `${t("In")} ${cel.days_left} ${t("days")}`;

                    return (
                      <TouchableOpacity
                        key={entry.id}
                        style={[
                          styles.notifRow,
                          { borderBottomColor: colors.border },
                        ]}
                        onPress={() => {
                          setNotificationsSheetVisible(false);
                          openUserProfile(cel.username);
                        }}
                      >
                        <View style={styles.notifAvatarWrap}>
                          <UserAvatar
                            avatarUrl={cel.avatar_url}
                            label={cel.display_name || cel.username}
                            size={36}
                          />
                          <Text style={styles.notifBadgeEmoji}>🎂</Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[styles.authorName, { color: colors.text }]}
                          >
                            {cel.display_name || cel.username} ·{" "}
                            {t(cel.event_type)}
                          </Text>
                          <Text
                            style={[
                              styles.metaText,
                              { color: colors.muted, marginTop: 2 },
                            ]}
                          >
                            {cel.event_date} · {whenLabel}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    );
                  }

                  const act = entry.item;
                  const copy = renderActivityCopy(act);
                  const actorName = act.actor.full_name || act.actor.username;

                  return (
                    <TouchableOpacity
                      key={entry.id}
                      style={[
                        styles.notifRow,
                        {
                          borderBottomColor: colors.border,
                          backgroundColor: act.is_read
                            ? "transparent"
                            : colors.accentSoft,
                        },
                      ]}
                      onPress={() => handleSelectActivityNotification(act)}
                    >
                      <View style={styles.notifAvatarWrap}>
                        <UserAvatar
                          avatarUrl={act.actor.avatar_url}
                          label={actorName}
                          size={36}
                        />
                        <Text style={styles.notifBadgeEmoji}>{copy.icon}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[
                            styles.notifHeadline,
                            {
                              color: colors.text,
                              fontWeight: act.is_read ? "500" : "700",
                            },
                          ]}
                        >
                          {copy.headline}
                        </Text>
                        {copy.detail ? (
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.metaText,
                              { color: colors.muted, marginTop: 2 },
                            ]}
                          >
                            {copy.detail}
                          </Text>
                        ) : null}
                        <Text
                          style={[
                            styles.metaText,
                            { color: colors.muted, fontSize: 11, marginTop: 2 },
                          ]}
                        >
                          {formatPostTimestamp(act.created_at)}
                        </Text>
                      </View>
                      {!act.is_read && (
                        <View
                          style={[
                            styles.unreadDot,
                            { backgroundColor: colors.accent },
                          ]}
                        />
                      )}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      <Modal
        visible={drawerVisible}
        animationType="fade"
        transparent
        statusBarTranslucent
        onRequestClose={() => setDrawerVisible(false)}
      >
        <View style={styles.drawerBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setDrawerVisible(false)}
          />
          <View
            style={[
              styles.drawerPanel,
              {
                backgroundColor: colors.surface,
                borderRightColor: colors.border,
                paddingTop: Platform.OS === "android" ? insets.top + 14 : 52,
              },
            ]}
          >
            <View style={styles.drawerHeader}>
              <View style={styles.brandWrap}>
                <View
                  style={[styles.brandBadge, { backgroundColor: colors.accent }]}
                >
                  <Text style={styles.brandBadgeText}>C</Text>
                </View>
                <Text style={[styles.brandTitle, { color: colors.text }]}>
                  CircleFeed
                </Text>
              </View>
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                onPress={() => setDrawerVisible(false)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  ✕
                </Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.railLabel, { color: colors.muted }]}>
              {t("EXPLORE")}
            </Text>

            {(
              [
                { key: "for_you", icon: "✨", label: "For You Feed" },
                { key: "friends_only", icon: "👥", label: "Friends Only" },
                {
                  key: "network",
                  icon: "🤝",
                  label: "Requests & Circle",
                  badge: incomingRequests.length,
                },
                { key: "celebrations", icon: "🎂", label: "Celebrations" },
              ] as const
            ).map((item) => {
              const active = activeTab === item.key;
              return (
                <TouchableOpacity
                  key={item.key}
                  style={[
                    styles.drawerItem,
                    active && { backgroundColor: colors.accentSoft },
                  ]}
                  onPress={() => {
                    setActiveTab(item.key);
                    setDrawerVisible(false);
                  }}
                >
                  <View style={styles.drawerItemLeft}>
                    <Text style={{ fontSize: 16 }}>{item.icon}</Text>
                    <Text
                      style={[
                        styles.drawerItemText,
                        { color: active ? colors.accent : colors.textSecondary },
                      ]}
                    >
                      {t(item.label)}
                    </Text>
                  </View>
                  {"badge" in item && item.badge ? (
                    <View
                      style={[
                        styles.smallPrimaryBtn,
                        { backgroundColor: colors.accent },
                      ]}
                    >
                      <Text style={styles.smallPrimaryBtnText}>
                        {item.badge}
                      </Text>
                    </View>
                  ) : null}
                </TouchableOpacity>
              );
            })}

            <TouchableOpacity
              style={styles.drawerItem}
              onPress={() => openMessages(null)}
            >
              <View style={styles.drawerItemLeft}>
                <Text style={{ fontSize: 16 }}>💬</Text>
                <Text
                  style={[styles.drawerItemText, { color: colors.textSecondary }]}
                >
                  {t("Messages")}
                </Text>
              </View>
              {dmBadgeTotal > 0 ? (
                <View
                  style={[
                    styles.smallPrimaryBtn,
                    { backgroundColor: colors.accent },
                  ]}
                >
                  <Text style={styles.smallPrimaryBtnText}>
                    {dmBadgeTotal}
                  </Text>
                </View>
              ) : null}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.drawerItem}
              onPress={() => {
                setDrawerVisible(false);
                router.push("/profile");
              }}
            >
              <View style={styles.drawerItemLeft}>
                <Text style={{ fontSize: 16 }}>👤</Text>
                <Text
                  style={[styles.drawerItemText, { color: colors.textSecondary }]}
                >
                  {t("Profile")}
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.drawerItem}
              onPress={() => {
                setDrawerVisible(false);
                router.push("/settings");
              }}
            >
              <View style={styles.drawerItemLeft}>
                <Text style={{ fontSize: 16 }}>⚙️</Text>
                <Text
                  style={[styles.drawerItemText, { color: colors.textSecondary }]}
                >
                  {t("Settings")}
                </Text>
              </View>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={celebrationsVisible}
        animationType="fade"
        transparent
        statusBarTranslucent
        onRequestClose={() => setCelebrationsVisible(false)}
      >
        <View style={styles.centerModalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setCelebrationsVisible(false)}
          />
          <View
            style={[
              styles.centerModalCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {t("Upcoming Celebrations (Next 7 Days)")}
              </Text>
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                onPress={() => setCelebrationsVisible(false)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  {t("Close")}
                </Text>
              </TouchableOpacity>
            </View>

            {celebrations.length === 0 ? (
              <Text style={[styles.metaText, { color: colors.muted }]}>
                {t("No friend birthdays or anniversaries in the next 7 days.")}
              </Text>
            ) : (
              celebrations.map((item) => {
                const when =
                  item.days_left === 0
                    ? t("Today")
                    : item.days_left === 1
                      ? t("Tomorrow")
                      : `${t("In")} ${item.days_left} ${t("days")}`;
                return (
                  <View
                    key={`${item.username}-${item.event_type}`}
                    style={[
                      styles.personRow,
                      { borderBottomColor: colors.border },
                    ]}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        flex: 1,
                      }}
                    >
                      <UserAvatar
                        avatarUrl={item.avatar_url}
                        label={item.display_name || item.username}
                        size={36}
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[styles.authorName, { color: colors.text }]}
                        >
                          {item.display_name || item.username}
                        </Text>
                        <Text style={[styles.metaText, { color: colors.muted }]}>
                          {t(item.event_type)} · {item.event_date} · {when}
                        </Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      style={[
                        styles.smallPrimaryBtn,
                        { backgroundColor: colors.accent },
                      ]}
                      onPress={() => {
                        setCelebrationsVisible(false);
                        openUserProfile(item.username);
                      }}
                    >
                      <Text style={styles.smallPrimaryBtnText}>{t("View")}</Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 6,
  },
  brandWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
  },
  menuBtn: {
    width: 32,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  menuBtnText: { fontSize: 15, fontWeight: "700" },
  menuBadgeDot: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  drawerBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    flexDirection: "row",
  },
  drawerPanel: {
    width: 268,
    height: "100%",
    borderRightWidth: 1,
    paddingHorizontal: 14,
    gap: 6,
  },
  drawerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  drawerItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
  },
  drawerItemLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  drawerItemText: {
    fontSize: 14.5,
    fontWeight: "600",
  },
  brandBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  brandBadgeText: { color: "#ffffff", fontWeight: "800", fontSize: 13.5 },
  brandTitle: {
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.3,
    flexShrink: 1,
  },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  topBarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  themePillCompact: {
    transform: [{ scale: 0.9 }],
  },
  iconActionBtn: {
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  iconActionText: { fontSize: 12, fontWeight: "600" },
  searchBarWrap: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    zIndex: 20,
  },
  searchPill: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 999,
    paddingHorizontal: 12,
    height: 38,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 0,
  },
  searchDropdown: {
    marginTop: 8,
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
  },
  dropdownHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  offlineBanner: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  offlineBannerText: { fontSize: 12.5, fontWeight: "600" },
  errorBanner: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  errorText: { fontSize: 13 },
  centerBox: { flex: 1, alignItems: "center", justifyContent: "center" },
  listContent: { padding: 12, gap: 14, paddingBottom: 32 },
  card: {
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
  },
  sectionTitle: { fontSize: 18, fontWeight: "700", marginBottom: 4 },
  railLabel: {
    fontSize: 11.5,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginBottom: 6,
  },
  composerRow: {
    flexDirection: "row",
    gap: 10,
    alignItems: "flex-start",
  },
  composerTextarea: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14.5,
    textAlignVertical: "top",
  },
  composerExtras: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    gap: 10,
  },
  urlPill: {
    height: 36,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    fontSize: 13,
  },
  composerActionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  secondaryBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: { fontSize: 12.5, fontWeight: "600" },
  publishBtn: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  publishBtnText: { color: "#ffffff", fontWeight: "600", fontSize: 13 },
  postHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
  },
  postMetaWrap: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 2,
  },
  visibilityPill: {
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 999,
  },
  visibilityPillText: { fontSize: 11, fontWeight: "600" },
  authorName: { fontWeight: "700", fontSize: 14.5 },
  metaText: { fontSize: 12 },
  postBody: { fontSize: 15, lineHeight: 22, marginBottom: 12 },
  editBox: { gap: 8, marginBottom: 10 },
  postImage: { width: "100%", height: 230, borderRadius: 12, marginBottom: 12 },
  previewImg: { width: "100%", height: 180, borderRadius: 12 },
  postFooterBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 8,
  },
  reactionsRow: { flexDirection: "row", gap: 6 },
  reactionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  reactionEmoji: { fontSize: 14 },
  reactionCount: { fontSize: 12.5, fontWeight: "600" },
  commentsSection: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    gap: 10,
  },
  commentItemRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  commentBubble: {
    flex: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  commentTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  commentAuthor: { fontSize: 13, fontWeight: "700" },
  commentBody: { fontSize: 13.5, marginTop: 3 },
  linkActionText: { fontSize: 12, fontWeight: "600" },
  replyRow: { flexDirection: "row", gap: 8, alignItems: "center", marginTop: 2 },
  replyInput: {
    flex: 1,
    height: 36,
    borderRadius: 999,
    paddingHorizontal: 14,
    fontSize: 13.5,
  },
  replyBtn: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  replyBtnText: { color: "#ffffff", fontWeight: "600", fontSize: 13 },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.48)",
    justifyContent: "flex-end",
  },
  sheetDismissArea: {
    flex: 1,
  },
  sheetCard: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 24,
    maxHeight: "76%",
    gap: 6,
  },
  notifRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  notifAvatarWrap: {
    position: "relative",
    width: 36,
    height: 36,
  },
  notifBadgeEmoji: {
    position: "absolute",
    bottom: -3,
    right: -4,
    fontSize: 12,
  },
  notifHeadline: {
    fontSize: 13.5,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 6,
  },
  centerModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.52)",
    justifyContent: "center",
    padding: 16,
  },
  centerModalCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  modalHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  modalTitle: { fontSize: 16.5, fontWeight: "700", flex: 1 },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 10,
  },
  pillMuted: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  pillMutedText: { fontSize: 12, fontWeight: "600" },
  smallPrimaryBtn: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  smallPrimaryBtnText: { fontSize: 12, fontWeight: "600", color: "#ffffff" },
});
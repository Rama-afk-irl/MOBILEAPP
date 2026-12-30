import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { formatPostTimestamp, UserAvatar } from "./SharedUi";
import { FriendPerson } from "../services/api";
import {
  deduplicateMessages,
  DirectMessageItem,
  enqueueOutboxMessage,
  messagesApi,
  MessageThreadItem,
  readCachedConversation,
  readCachedThreads,
  readOutboxQueue,
  writeCachedConversation,
} from "../services/messages";
import { useAppTheme } from "../theme/ThemeContext";
import { useLanguage } from "../i18n/LanguageContext";

interface PrivateMessagesModalProps {
  open: boolean;
  onClose: () => void;
  currentUserId: number | null;
  friends: FriendPerson[];
  initialUsername?: string | null;
  isOffline: boolean;
  latestWsEvent?: Record<string, unknown> | null;
  onUnreadCountChange?: (count: number) => void;
}

export function PrivateMessagesModal({
  open,
  onClose,
  currentUserId,
  friends,
  initialUsername = null,
  isOffline,
  latestWsEvent = null,
  onUnreadCountChange,
}: PrivateMessagesModalProps) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  const [threads, setThreads] = useState<MessageThreadItem[]>([]);
  const [selectedUsername, setSelectedUsername] = useState<string | null>(
    initialUsername
  );
  const [messages, setMessages] = useState<DirectMessageItem[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const [draft, setDraft] = useState("");
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingConvo, setLoadingConvo] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusNote, setStatusNote] = useState("");

  const listRef = useRef<FlatList<DirectMessageItem> | null>(null);
  const prevMsgCountRef = useRef(0);
  const lastHandledWsTsRef = useRef<number | null>(null);
  const flushedForOnlineSessionRef = useRef(false);
  const selectedUsernameRef = useRef<string | null>(selectedUsername);
  selectedUsernameRef.current = selectedUsername;

  const syncOutboxBadge = useCallback(async () => {
    const q = await readOutboxQueue();
    setQueuedCount(q.length);
  }, []);

  const loadThreads = useCallback(async () => {
    setLoadingThreads(true);
    try {
      const cached = await readCachedThreads();
      if (cached.threads.length > 0) {
        setThreads(cached.threads);
        onUnreadCountChange?.(cached.total_unread);
      }

      if (!isOffline) {
        const res = await messagesApi.threads();
        setThreads(res.threads);
        onUnreadCountChange?.(res.total_unread);
      }
    } catch {
      // Keep cached threads
    } finally {
      setLoadingThreads(false);
    }
  }, [isOffline, onUnreadCountChange]);

  const loadConversation = useCallback(
    async (username: string) => {
      setLoadingConvo(true);
      setStatusNote("");
      try {
        const [cachedMsgs, outbox] = await Promise.all([
          readCachedConversation(username),
          readOutboxQueue(),
        ]);
        const pendingForUser: DirectMessageItem[] = outbox
          .filter(
            (o) =>
              o.recipient_username.toLowerCase() === username.toLowerCase()
          )
          .map((o, idx) => ({
            id: -(idx + 1),
            client_id: o.client_id,
            sender_id: currentUserId ?? 0,
            recipient_id: o.recipient_id ?? 0,
            body: o.body,
            created_at: o.created_at,
            pending: true,
          }));

        setMessages(deduplicateMessages([...cachedMsgs, ...pendingForUser]));

        if (!isOffline) {
          const res = await messagesApi.conversation(username);
          const stillPending = (await readOutboxQueue())
            .filter(
              (o) =>
                o.recipient_username.toLowerCase() === username.toLowerCase()
            )
            .map((o, idx) => ({
              id: -(idx + 1),
              client_id: o.client_id,
              sender_id: currentUserId ?? 0,
              recipient_id: o.recipient_id ?? 0,
              body: o.body,
              created_at: o.created_at,
              pending: true,
            }));

          setMessages(deduplicateMessages([...res.messages, ...stillPending]));
          await messagesApi.markRead(username).catch(() => {});
          await loadThreads();
        }
      } catch {
        setStatusNote(t("Could not refresh messages right now."));
      } finally {
        setLoadingConvo(false);
      }
    },
    [currentUserId, isOffline, loadThreads, t]
  );

  // Reset scroll tracker when switching threads or closing the modal
  useEffect(() => {
    if (!open || !selectedUsername) {
      prevMsgCountRef.current = 0;
    }
  }, [open, selectedUsername]);

  // Jump to latest message on open, then smooth-scroll on new incoming messages
  useEffect(() => {
    if (!open || !selectedUsername || loadingConvo) return;
    if (messages.length === 0) return;

    const isInitialLoad = prevMsgCountRef.current === 0;
    const grew = messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;

    if (!isInitialLoad && !grew) return;

    const frame = requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: !isInitialLoad });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, selectedUsername, loadingConvo, messages.length]);

  // Flush offline outbox at most once per online open session
  useEffect(() => {
    if (!open || isOffline) {
      flushedForOnlineSessionRef.current = false;
      return;
    }
    if (flushedForOnlineSessionRef.current) return;
    flushedForOnlineSessionRef.current = true;

    let active = true;
    void messagesApi.flushOutbox(currentUserId).then(async ({ sentCount }) => {
      if (!active) return;
      await syncOutboxBadge();
      if (sentCount > 0) {
        setStatusNote(t("Queued messages sent."));
        await loadThreads();
        const activeUser = selectedUsernameRef.current;
        if (activeUser) {
          await loadConversation(activeUser);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [open, isOffline, currentUserId, syncOutboxBadge, loadThreads, loadConversation, t]);

  useEffect(() => {
    if (!open) return;
    void syncOutboxBadge();
    void loadThreads();
    if (initialUsername) {
      setSelectedUsername(initialUsername);
    }
  }, [open, initialUsername, syncOutboxBadge, loadThreads]);

  useEffect(() => {
    if (!open || !selectedUsername) return;
    void loadConversation(selectedUsername);
  }, [open, selectedUsername, loadConversation]);

  // React to live DM events from WebSocket without re-processing the same event
  useEffect(() => {
    if (!open || !latestWsEvent) return;
    const ts =
      typeof latestWsEvent._ts === "number" ? latestWsEvent._ts : null;
    if (ts !== null && lastHandledWsTsRef.current === ts) return;
    if (ts !== null) lastHandledWsTsRef.current = ts;

    const type = latestWsEvent.type;
    if (
      type === "dm_created" ||
      type === "dm_read" ||
      type === "dm_outbox_flushed"
    ) {
      void syncOutboxBadge();
      void loadThreads();
      if (selectedUsernameRef.current) {
        void loadConversation(selectedUsernameRef.current);
      }
    }
  }, [open, latestWsEvent, syncOutboxBadge, loadThreads, loadConversation]);

  const contacts: FriendPerson[] = useMemo(() => {
    const map = new Map<string, FriendPerson>();
    threads.forEach((th) => {
      if (th.partner?.username) {
        map.set(th.partner.username.toLowerCase(), th.partner);
      }
    });
    friends.forEach((fr) => {
      if (fr.username && !map.has(fr.username.toLowerCase())) {
        map.set(fr.username.toLowerCase(), fr);
      }
    });
    return Array.from(map.values());
  }, [threads, friends]);

  const activePartner = useMemo(() => {
    if (!selectedUsername) return null;
    return (
      contacts.find(
        (c) => c.username.toLowerCase() === selectedUsername.toLowerCase()
      ) || {
        id: 0,
        username: selectedUsername,
        full_name: selectedUsername,
        avatar_url: "",
        relation: "friends" as const,
      }
    );
  }, [contacts, selectedUsername]);

  async function handleSend() {
    const text = draft.trim();
    if (!text || !selectedUsername || sending) return;

    const clientId = `dm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();
    const optimisticMsg: DirectMessageItem = {
      id: -Date.now(),
      client_id: clientId,
      sender_id: currentUserId ?? 0,
      recipient_id: activePartner?.id ?? 0,
      body: text,
      created_at: nowIso,
      pending: isOffline,
    };

    setDraft("");
    setStatusNote("");
    setMessages((prev) => deduplicateMessages([...prev, optimisticMsg]));
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);

    if (isOffline) {
      await enqueueOutboxMessage({
        client_id: clientId,
        recipient_username: selectedUsername,
        recipient_id: activePartner?.id,
        body: text,
        created_at: nowIso,
      });
      await syncOutboxBadge();
      setStatusNote(
        t("Saved offline. Will send automatically when reconnected.")
      );
      return;
    }

    setSending(true);
    try {
      const res = await messagesApi.send(selectedUsername, text, clientId);
      const confirmed: DirectMessageItem = {
        ...res.message,
        client_id: res.message?.client_id || clientId,
        pending: false,
      };
      setMessages((prev) => {
        const next = deduplicateMessages(
          prev.map((m) => (m.client_id === clientId ? confirmed : m))
        );
        void writeCachedConversation(selectedUsername, next);
        return next;
      });
      await loadThreads();
    } catch {
      await enqueueOutboxMessage({
        client_id: clientId,
        recipient_username: selectedUsername,
        recipient_id: activePartner?.id,
        body: text,
        created_at: nowIso,
      });
      setMessages((prev) =>
        deduplicateMessages(
          prev.map((m) => (m.client_id === clientId ? { ...m, pending: true } : m))
        )
      );
      await syncOutboxBadge();
      setStatusNote(
        t("Connection interrupted — queued to send when back online.")
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal
      visible={open}
      animationType="slide"
      transparent
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable style={styles.dismissArea} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            {selectedUsername ? (
              <View style={styles.headerLeft}>
                <TouchableOpacity
                  style={[
                    styles.pillBtn,
                    { backgroundColor: colors.surfaceSubtle },
                  ]}
                  onPress={() => setSelectedUsername(null)}
                >
                  <Text
                    style={[styles.pillBtnText, { color: colors.textSecondary }]}
                  >
                    ← {t("Chats")}
                  </Text>
                </TouchableOpacity>
                <UserAvatar
                  avatarUrl={activePartner?.avatar_url}
                  label={activePartner?.full_name || selectedUsername}
                  size={32}
                />
                <View>
                  <Text style={[styles.title, { color: colors.text }]}>
                    {activePartner?.full_name || selectedUsername}
                  </Text>
                  <Text style={[styles.subMeta, { color: colors.muted }]}>
                    @{selectedUsername}
                  </Text>
                </View>
              </View>
            ) : (
              <View style={styles.headerLeft}>
                <Text style={[styles.title, { color: colors.text }]}>
                  {t("Messages")}
                </Text>
                {queuedCount > 0 && (
                  <View
                    style={[
                      styles.queueBadge,
                      { backgroundColor: colors.amberBg },
                    ]}
                  >
                    <Text
                      style={[styles.queueBadgeText, { color: colors.amberText }]}
                    >
                      {queuedCount} {t("queued")}
                    </Text>
                  </View>
                )}
              </View>
            )}

            <TouchableOpacity
              style={[styles.pillBtn, { backgroundColor: colors.surfaceSubtle }]}
              onPress={onClose}
            >
              <Text style={[styles.pillBtnText, { color: colors.textSecondary }]}>
                {t("Close")}
              </Text>
            </TouchableOpacity>
          </View>

          {statusNote ? (
            <View
              style={[styles.noteBar, { backgroundColor: colors.surfaceSubtle }]}
            >
              <Text style={[styles.noteText, { color: colors.muted }]}>
                {statusNote}
              </Text>
            </View>
          ) : null}

          {!selectedUsername ? (
            loadingThreads && contacts.length === 0 ? (
              <View style={styles.center}>
                <ActivityIndicator color={colors.accent} />
              </View>
            ) : (
              <FlatList
                data={contacts}
                keyExtractor={(item) => item.username}
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={
                  <Text style={[styles.emptyText, { color: colors.muted }]}>
                    {t("No conversations or cached friends yet.")}
                  </Text>
                }
                renderItem={({ item }) => {
                  const th = threads.find(
                    (tItem) =>
                      tItem.partner?.username?.toLowerCase() ===
                      item.username.toLowerCase()
                  );
                  const unread = th?.unread_count ?? 0;
                  const preview = th?.last_message?.body || `@${item.username}`;

                  return (
                    <TouchableOpacity
                      style={[
                        styles.threadRow,
                        { borderBottomColor: colors.border },
                      ]}
                      onPress={() => setSelectedUsername(item.username)}
                    >
                      <UserAvatar
                        avatarUrl={item.avatar_url}
                        label={item.full_name || item.username}
                        size={38}
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[styles.threadName, { color: colors.text }]}
                        >
                          {item.full_name || item.username}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[styles.subMeta, { color: colors.muted }]}
                        >
                          {preview}
                        </Text>
                      </View>
                      {unread > 0 && (
                        <View
                          style={[
                            styles.unreadPill,
                            { backgroundColor: colors.accent },
                          ]}
                        >
                          <Text style={styles.unreadPillText}>{unread}</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                }}
              />
            )
          ) : (
            <>
              {loadingConvo && messages.length === 0 ? (
                <View style={styles.center}>
                  <ActivityIndicator color={colors.accent} />
                </View>
              ) : (
                <FlatList
                  ref={listRef}
                  data={messages}
                  keyExtractor={(item, index) =>
                    item.client_id
                      ? `cid_${item.client_id}`
                      : `mid_${item.id}_${index}`
                  }
                  contentContainerStyle={styles.msgList}
                  keyboardShouldPersistTaps="handled"
                  onContentSizeChange={() => {
                    if (prevMsgCountRef.current <= 1 && messages.length > 0) {
                      listRef.current?.scrollToEnd({ animated: false });
                    }
                  }}
                  ListEmptyComponent={
                    <Text style={[styles.emptyText, { color: colors.muted }]}>
                      {isOffline
                        ? t("No cached messages for this chat yet.")
                        : t("Say hello to start the conversation.")}
                    </Text>
                  }
                  renderItem={({ item }) => {
                    const mine =
                      currentUserId !== null && item.sender_id === currentUserId;
                    const isOptimisticInFlight =
                      mine && !item.pending && Number(item.id) < 0;
                    const metaLabel = item.pending
                      ? t("Queued")
                      : isOptimisticInFlight
                        ? t("Sending...")
                        : formatPostTimestamp(item.created_at);

                    return (
                      <View
                        style={[
                          styles.bubble,
                          mine
                            ? [
                                styles.mineBubble,
                                { backgroundColor: colors.accent },
                              ]
                            : [
                                styles.theirBubble,
                                { backgroundColor: colors.surfaceSubtle },
                              ],
                        ]}
                      >
                        <Text
                          style={[
                            styles.bubbleText,
                            { color: mine ? "#ffffff" : colors.text },
                          ]}
                        >
                          {item.body}
                        </Text>
                        <Text
                          style={[
                            styles.bubbleMeta,
                            {
                              color: mine
                                ? "rgba(255,255,255,0.8)"
                                : colors.muted,
                            },
                          ]}
                        >
                          {metaLabel}
                        </Text>
                      </View>
                    );
                  }}
                />
              )}

              <View
                style={[
                  styles.composerRow,
                  { borderTopColor: colors.border },
                ]}
              >
                <TextInput
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      color: colors.text,
                    },
                  ]}
                  placeholder={
                    isOffline
                      ? t("Write a message to send when online...")
                      : t("Write a message...")
                  }
                  placeholderTextColor={colors.muted}
                  value={draft}
                  onChangeText={setDraft}
                  maxLength={2000}
                />
                <TouchableOpacity
                  style={[
                    styles.sendBtn,
                    {
                      backgroundColor: colors.accent,
                      opacity: !draft.trim() || sending ? 0.45 : 1,
                    },
                  ]}
                  disabled={!draft.trim() || sending}
                  onPress={handleSend}
                >
                  <Text style={styles.sendBtnText}>
                    {sending ? "..." : isOffline ? t("Queue") : t("Send")}
                  </Text>
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  dismissArea: { flex: 1 },
  sheet: {
    height: "82%",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  title: { fontSize: 16.5, fontWeight: "700" },
  subMeta: { fontSize: 12 },
  pillBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  pillBtnText: { fontSize: 12, fontWeight: "600" },
  queueBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  queueBadgeText: { fontSize: 11, fontWeight: "700" },
  noteBar: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, marginTop: 8 },
  noteText: { fontSize: 12 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  emptyText: { textAlign: "center", paddingVertical: 24, fontSize: 13 },
  threadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  threadName: { fontSize: 14, fontWeight: "700" },
  unreadPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  unreadPillText: { color: "#ffffff", fontSize: 11.5, fontWeight: "700" },
  msgList: { paddingVertical: 12, gap: 8 },
  bubble: {
    maxWidth: "80%",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    gap: 3,
  },
  mineBubble: { alignSelf: "flex-end" },
  theirBubble: { alignSelf: "flex-start" },
  bubbleText: { fontSize: 14, lineHeight: 19 },
  bubbleMeta: { fontSize: 10.5 },
  composerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    height: 38,
    borderRadius: 999,
    paddingHorizontal: 14,
    fontSize: 13.5,
  },
  sendBtn: {
    height: 38,
    paddingHorizontal: 16,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtnText: { color: "#ffffff", fontWeight: "600", fontSize: 13 },
});
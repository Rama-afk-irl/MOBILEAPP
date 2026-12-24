import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { isUnauthorizedError, UserAvatar } from "../../src/components/SharedUi";
import { PrivateMessagesModal } from "../../src/components/PrivateMessagesModal";
import {
  FriendPerson,
  setAuthToken,
  socialApi,
  UserProfileDetail,
} from "../../src/services/api";
import { ThemeTogglePill, useAppTheme } from "../../src/theme/ThemeContext";
import { useLanguage } from "../../src/i18n/LanguageContext";

type OfflineProfileDetail = UserProfileDetail & { _offline?: boolean };

export default function UserDetailScreen() {
  const { username } = useLocalSearchParams<{ username: string }>();
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  const targetUsername = typeof username === "string" ? username.trim() : "";
  const initialCachedProfile = targetUsername
    ? socialApi.getCachedUserProfileSync(targetUsername)
    : null;
  const initialBoot = socialApi.getCachedBootstrapSync();
  const initialFriends = socialApi.getCachedFriendsSync()?.results;

  const [currentUserId, setCurrentUserId] = useState<number | null>(
    initialBoot?.user?.id ?? null
  );
  const [friends, setFriends] = useState<FriendPerson[]>(initialFriends ?? []);
  const [profile, setProfile] = useState<OfflineProfileDetail | null>(
    initialCachedProfile
  );
  const [isOffline, setIsOffline] = useState(false);
  const [loading, setLoading] = useState(!initialCachedProfile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dmModalOpen, setDmModalOpen] = useState(false);

  const handleUnauthorized = useCallback(async () => {
    await setAuthToken(null);
    router.replace("/login");
  }, []);

  const loadSessionAndFriends = useCallback(async () => {
    const [bootRes, friendsRes] = await Promise.allSettled([
      socialApi.bootstrap(),
      socialApi.listFriends(),
    ]);
    if (bootRes.status === "fulfilled" && bootRes.value?.user?.id) {
      setCurrentUserId(bootRes.value.user.id);
    }
    if (friendsRes.status === "fulfilled") {
      setFriends(friendsRes.value.results || []);
    }
  }, []);

  const loadUser = useCallback(async () => {
    const target = targetUsername;
    if (!target) {
      setError("Username missing.");
      setLoading(false);
      return;
    }

    const syncCached = socialApi.getCachedUserProfileSync(target);
    if (syncCached) {
      if (syncCached.is_self) {
        router.replace("/profile");
        return;
      }
      setProfile(syncCached);
      setLoading(false);
    } else {
      const diskCached = await socialApi
        .getCachedUserProfile(target)
        .catch(() => null);
      if (diskCached) {
        if (diskCached.is_self) {
          router.replace("/profile");
          return;
        }
        setProfile(diskCached);
        setLoading(false);
      } else {
        setLoading(true);
      }
    }

    setError("");
    try {
      const detail = await socialApi.getUserProfile(target);
      if (detail.is_self) {
        router.replace("/profile");
        return;
      }
      setProfile(detail);
      setIsOffline(Boolean(detail._offline));
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not load profile");
    } finally {
      setLoading(false);
    }
  }, [handleUnauthorized, targetUsername]);

  useEffect(() => {
    loadUser();
    loadSessionAndFriends();
  }, [loadUser, loadSessionAndFriends]);

  async function handleAddFriend() {
    if (!profile || busy || isOffline) return;
    setBusy(true);
    setError("");
    try {
      await socialApi.sendRequest(profile.id);
      setProfile((prev) =>
        prev ? { ...prev, relation: "outgoing_pending" } : prev
      );
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not send request");
    } finally {
      setBusy(false);
    }
  }

  async function handleRespond(action: "accept" | "decline") {
    if (!profile?.request_id || busy || isOffline) return;
    setBusy(true);
    setError("");
    try {
      if (action === "accept") {
        await socialApi.acceptRequest(profile.request_id);
        await Promise.all([loadUser(), loadSessionAndFriends()]);
      } else {
        await socialApi.declineRequest(profile.request_id);
        setProfile((prev) =>
          prev
            ? { ...prev, relation: "none", request_id: null, is_friend: false }
            : prev
        );
      }
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not update request");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnfriend() {
    if (!profile || busy || isOffline) return;
    setBusy(true);
    setError("");
    try {
      await socialApi.removeFriend(profile.id);
      await Promise.all([loadUser(), loadSessionAndFriends()]);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await handleUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not remove friend");
    } finally {
      setBusy(false);
    }
  }

  const displayName = profile?.full_name || profile?.username || "";

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
      <View
        style={[
          styles.topBar,
          { backgroundColor: colors.surface, borderBottomColor: colors.border },
        ]}
      >
        <TouchableOpacity
          style={[
            styles.pillBtn,
            { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
          ]}
          onPress={() => router.back()}
        >
          <Text style={[styles.pillBtnText, { color: colors.accent }]}>
            ← {t("Back")}
          </Text>
        </TouchableOpacity>
        <View style={styles.topActions}>
          <ThemeTogglePill />
          {profile ? (
            <TouchableOpacity
              style={[
                styles.pillBtn,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                },
              ]}
              onPress={() => setDmModalOpen(true)}
            >
              <Text style={[styles.pillBtnText, { color: colors.text }]}>
                💬 {t("Message")}
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[
              styles.pillBtn,
              { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
            ]}
            onPress={() => router.replace("/")}
          >
            <Text style={[styles.pillBtnText, { color: colors.text }]}>
              {t("Social Feed")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.pillBtn,
              { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
            ]}
            onPress={() => router.push("/profile")}
          >
            <Text style={[styles.pillBtnText, { color: colors.text }]}>
              {t("Account")}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {isOffline ? (
        <View
          style={[
            styles.offlineBox,
            {
              backgroundColor: colors.amberBg,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <Text style={[styles.offlineText, { color: colors.amberText }]}>
            {t(
              "Offline mode: showing saved details. Network is required for posts and friend changes, while messages can be read or queued."
            )}
          </Text>
        </View>
      ) : null}

      {error ? (
        <View
          style={[
            styles.errBox,
            { backgroundColor: colors.errBg, borderBottomColor: colors.errBorder },
          ]}
        >
          <Text style={[styles.errText, { color: colors.errText }]}>
            {t(error)}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : !profile ? (
        <View style={styles.center}>
          <Text style={{ color: colors.muted }}>{t("User not found.")}</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent}>
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            {/* Header */}
            <View
              style={[styles.headerRow, { borderBottomColor: colors.border }]}
            >
              <View style={styles.identityRow}>
                <UserAvatar
                  avatarUrl={profile.avatar_url}
                  label={displayName}
                  size={64}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.nameTitle, { color: colors.text }]}>
                    {displayName}
                  </Text>
                  <Text style={[styles.subText, { color: colors.muted }]}>
                    @{profile.username}
                    {profile.city ? ` · ${t(profile.city)}` : ""}
                  </Text>
                </View>
              </View>
            </View>

            {/* Public vs Friend Details */}
            {!profile.is_friend ? (
              <>
                <View
                  style={[
                    styles.noticeBox,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.noticeTitle, { color: colors.text }]}>
                      {t("Public Profile")}
                    </Text>
                    <Text style={[styles.subText, { color: colors.muted }]}>
                      {t("Add")} {displayName}{" "}
                      {t("as a friend to view their full personal details.")}
                    </Text>
                  </View>

                  <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    {profile.relation === "outgoing_pending" ? (
                      <View
                        style={[
                          styles.actionBtn,
                          {
                            backgroundColor: colors.surface,
                            borderColor: colors.border,
                            borderWidth: 1,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.actionBtnText, { color: colors.muted }]}
                        >
                          {t("Request Sent")}
                        </Text>
                      </View>
                    ) : profile.relation === "incoming_pending" &&
                      profile.request_id ? (
                      <>
                        <TouchableOpacity
                          style={[
                            styles.actionBtn,
                            {
                              backgroundColor: colors.accent,
                              opacity: isOffline ? 0.5 : 1,
                            },
                          ]}
                          disabled={busy || isOffline}
                          onPress={() => handleRespond("accept")}
                        >
                          <Text style={styles.actionBtnPrimaryText}>
                            {busy ? "..." : t("Accept Request")}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[
                            styles.actionBtn,
                            {
                              backgroundColor: colors.surface,
                              borderColor: colors.border,
                              borderWidth: 1,
                              opacity: isOffline ? 0.5 : 1,
                            },
                          ]}
                          disabled={busy || isOffline}
                          onPress={() => handleRespond("decline")}
                        >
                          <Text
                            style={[
                              styles.actionBtnText,
                              { color: colors.textSecondary },
                            ]}
                          >
                            {t("Decline")}
                          </Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <TouchableOpacity
                        style={[
                          styles.actionBtn,
                          {
                            backgroundColor: colors.accent,
                            opacity: isOffline ? 0.5 : 1,
                          },
                        ]}
                        disabled={busy || isOffline}
                        onPress={handleAddFriend}
                      >
                        <Text style={styles.actionBtnPrimaryText}>
                          {busy ? "..." : `+ ${t("Add Friend")}`}
                        </Text>
                      </TouchableOpacity>
                    )}

                    <TouchableOpacity
                      style={[
                        styles.actionBtn,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                          borderWidth: 1,
                        },
                      ]}
                      onPress={() => setDmModalOpen(true)}
                    >
                      <Text style={[styles.actionBtnText, { color: colors.text }]}>
                        💬 {t("Message")}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <View style={styles.detailGrid}>
                  <View
                    style={[
                      styles.fieldBox,
                      {
                        backgroundColor: colors.surfaceSubtle,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.fieldLabel, { color: colors.muted }]}>
                      {t("Name")}
                    </Text>
                    <Text style={[styles.fieldValue, { color: colors.text }]}>
                      {displayName}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.fieldBox,
                      {
                        backgroundColor: colors.surfaceSubtle,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.fieldLabel, { color: colors.muted }]}>
                      {t("City / Hometown")}
                    </Text>
                    <Text style={[styles.fieldValue, { color: colors.text }]}>
                      {profile.city ? t(profile.city) : t("Not provided")}
                    </Text>
                  </View>
                </View>
              </>
            ) : (
              <>
                <View style={styles.friendActionBar}>
                  <View
                    style={[
                      styles.friendBadge,
                      { backgroundColor: colors.accentSoft },
                    ]}
                  >
                    <Text
                      style={[styles.friendBadgeText, { color: colors.accent }]}
                    >
                      ✓ {t("Friends")}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <TouchableOpacity
                      style={[
                        styles.actionBtn,
                        { backgroundColor: colors.accent },
                      ]}
                      onPress={() => setDmModalOpen(true)}
                    >
                      <Text style={styles.actionBtnPrimaryText}>
                        💬 {t("Message")}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.actionBtn,
                        {
                          backgroundColor: colors.surfaceSubtle,
                          borderColor: colors.border,
                          borderWidth: 1,
                          opacity: isOffline ? 0.5 : 1,
                        },
                      ]}
                      disabled={busy || isOffline}
                      onPress={handleUnfriend}
                    >
                      <Text
                        style={[
                          styles.actionBtnText,
                          { color: colors.textSecondary },
                        ]}
                      >
                        {busy ? "..." : t("Unfriend")}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <View style={styles.detailGrid}>
                  {[
                    { label: "Email", value: profile.email },
                    { label: "Phone", value: profile.phone },
                    { label: "Date of Birth", value: profile.date_of_birth },
                    {
                      label: "Anniversary Date",
                      value: profile.anniversary_date,
                    },
                    { label: "City / Hometown", value: profile.city },
                    { label: "Favorite Food", value: profile.favorite_food },
                  ].map((item) => (
                    <View
                      key={item.label}
                      style={[
                        styles.fieldBox,
                        {
                          backgroundColor: colors.surfaceSubtle,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <Text style={[styles.fieldLabel, { color: colors.muted }]}>
                        {t(item.label)}
                      </Text>
                      <Text style={[styles.fieldValue, { color: colors.text }]}>
                        {item.value ? t(item.value) : t("Not provided")}
                      </Text>
                    </View>
                  ))}
                </View>

                <View
                  style={[
                    styles.fieldBox,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.fieldLabel, { color: colors.muted }]}>
                    {t("Hobbies & Interests")}
                  </Text>
                  <Text style={[styles.fieldValue, { color: colors.text }]}>
                    {profile.hobbies ? t(profile.hobbies) : t("Not provided")}
                  </Text>
                </View>

                <View
                  style={[
                    styles.fieldBox,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.fieldLabel, { color: colors.muted }]}>
                    {t("About")} {displayName}
                  </Text>
                  <Text style={[styles.fieldValue, { color: colors.text }]}>
                    {profile.bio ? t(profile.bio) : t("No bio written yet.")}
                  </Text>
                </View>
              </>
            )}

            {/* Mutual Friends */}
            <View
              style={[
                styles.fieldBox,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text style={[styles.fieldLabel, { color: colors.muted }]}>
                {t("Mutual Friends")} ({profile.mutual_friends.length})
              </Text>
              {profile.mutual_friends.length === 0 ? (
                <Text style={[styles.subText, { color: colors.muted }]}>
                  {t("No mutual friends yet.")}
                </Text>
              ) : (
                profile.mutual_friends.map((mf, idx) => (
                  <View
                    key={mf.id}
                    style={[
                      styles.mutualRow,
                      {
                        borderBottomColor: colors.border,
                        borderBottomWidth:
                          idx === profile.mutual_friends.length - 1 ? 0 : 1,
                      },
                    ]}
                  >
                    <View style={styles.mutualLeft}>
                      <UserAvatar
                        avatarUrl={mf.avatar_url}
                        label={mf.full_name || mf.username}
                        size={30}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.mutualName, { color: colors.text }]}>
                          {mf.full_name || mf.username}
                        </Text>
                        <Text style={[styles.subText, { color: colors.muted }]}>
                          @{mf.username}
                          {mf.city ? ` · ${t(mf.city)}` : ""}
                        </Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      onPress={() => router.push(`/user/${mf.username}`)}
                    >
                      <Text style={[styles.viewLink, { color: colors.accent }]}>
                        {t("View Profile")}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </View>
          </View>
        </ScrollView>
      )}

      {profile ? (
        <PrivateMessagesModal
          open={dmModalOpen}
          onClose={() => setDmModalOpen(false)}
          currentUserId={currentUserId}
          friends={friends}
          initialUsername={profile.username}
          isOffline={isOffline}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    paddingTop: Platform.OS === "android" ? StatusBar.currentHeight ?? 0 : 0,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    justifyContent: "flex-end",
    flex: 1,
  },
  pillBtn: {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pillBtnText: { fontSize: 12, fontWeight: "600" },
  offlineBox: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  offlineText: { fontSize: 12.5, fontWeight: "600" },
  errBox: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  errText: { fontSize: 13 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  scrollContent: {
    padding: 14,
    paddingBottom: 36,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  headerRow: {
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  identityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  nameTitle: { fontSize: 20, fontWeight: "700" },
  subText: { fontSize: 13, marginTop: 2 },
  noticeBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  noticeTitle: { fontSize: 14.5, fontWeight: "700" },
  friendActionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  friendBadge: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  friendBadgeText: { fontSize: 12.5, fontWeight: "700" },
  actionBtn: {
    alignSelf: "flex-start",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  actionBtnPrimaryText: { color: "#ffffff", fontSize: 13, fontWeight: "600" },
  actionBtnText: { fontSize: 13, fontWeight: "600" },
  detailGrid: {
    gap: 10,
  },
  fieldBox: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  fieldLabel: {
    fontSize: 11.5,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  fieldValue: { fontSize: 14.5 },
  mutualRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    gap: 10,
  },
  mutualLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  mutualName: { fontSize: 14, fontWeight: "600" },
  viewLink: { fontSize: 13, fontWeight: "600" },
});
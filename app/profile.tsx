import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { API_BASE_URL } from "../src/config/api";
import {
  isUnauthorizedError,
  resolveMediaUrl,
  UserAvatar,
} from "../src/components/SharedUi";
import {
  FriendPerson,
  getAuthToken,
  setAuthToken,
  socialApi,
} from "../src/services/api";
import { useAppTheme } from "../src/theme/ThemeContext";
import { useLanguage } from "../src/i18n/LanguageContext";

interface ProfileFormState {
  username: string;
  auth_provider: string;
  full_name: string;
  email: string;
  phone: string;
  date_of_birth: string;
  anniversary_date: string;
  city: string;
  favorite_food: string;
  hobbies: string;
  bio: string;
  avatar_url: string;
}

interface PickedAvatar {
  uri: string;
  name: string;
  type: string;
}

function isOfflineNetworkError(err: unknown): boolean {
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

export default function ProfileScreen() {
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  const [isOffline, setIsOffline] = useState(false);

  const initialBoot = socialApi.getCachedBootstrapSync();
  const initialFriends = socialApi.getCachedFriendsSync()?.results;
  const initialUser = initialBoot?.user;

  const [form, setForm] = useState<ProfileFormState>({
    username: initialUser?.username ?? "",
    auth_provider: initialUser?.auth_provider ?? "local",
    full_name: initialUser?.full_name ?? "",
    email: initialUser?.email ?? "",
    phone: initialUser?.phone ?? "",
    date_of_birth: initialUser?.date_of_birth ?? "",
    anniversary_date: initialUser?.anniversary_date ?? "",
    city: initialUser?.city ?? "",
    favorite_food: initialUser?.favorite_food ?? "",
    hobbies: initialUser?.hobbies ?? "",
    bio: initialUser?.bio ?? "",
    avatar_url: initialUser?.avatar_url ?? "",
  });
  const [pickedAvatar, setPickedAvatar] = useState<PickedAvatar | null>(null);
  const [friends, setFriends] = useState<FriendPerson[]>(initialFriends ?? []);
  const [busyFriendIds, setBusyFriendIds] = useState<Record<number, boolean>>(
    {}
  );
  const [loading, setLoading] = useState(!initialUser);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  const [activeDateField, setActiveDateField] = useState<
    "date_of_birth" | "anniversary_date" | null
  >(null);
  const [pickerYear, setPickerYear] = useState(2000);
  const [pickerMonth, setPickerMonth] = useState(1);
  const [pickerDay, setPickerDay] = useState(1);

  const redirectToLogin = useCallback(async () => {
    await setAuthToken(null);
    router.replace("/login");
  }, []);

  const loadFriendsList = useCallback(async () => {
    try {
      const friendsRes = await socialApi.listFriends();
      setFriends(friendsRes.results || []);
    } catch {
      // Keep current friends list on fallback
    }
  }, []);

  const loadProfile = useCallback(async () => {
    const hasInitialCache = Boolean(socialApi.getCachedBootstrapSync()?.user);
    if (!hasInitialCache) {
      const cachedBoot = await socialApi.getCachedBootstrap().catch(() => null);
      if (cachedBoot?.user) {
        const u = cachedBoot.user;
        setForm((prev) => ({
          ...prev,
          username: u.username ?? prev.username,
          auth_provider: u.auth_provider ?? "local",
          full_name: u.full_name ?? "",
          email: u.email ?? "",
          phone: u.phone ?? "",
          date_of_birth: u.date_of_birth ?? "",
          anniversary_date: u.anniversary_date ?? "",
          city: u.city ?? "",
          favorite_food: u.favorite_food ?? "",
          hobbies: u.hobbies ?? "",
          bio: u.bio ?? "",
          avatar_url: u.avatar_url ?? "",
        }));
        setLoading(false);
      } else {
        setLoading(true);
      }
    } else {
      setLoading(false);
    }

    setError("");
    try {
      const [bootResult] = await Promise.all([
        socialApi.bootstrap(),
        loadFriendsList(),
      ]);
      const offline = Boolean(bootResult?._offline);
      setIsOffline(offline);
      setError("");

      const user = bootResult?.user;
      if (user) {
        setForm((prev) => ({
          ...prev,
          username: user.username ?? prev.username,
          auth_provider: user.auth_provider ?? "local",
          full_name: user.full_name ?? "",
          email: user.email ?? "",
          phone: user.phone ?? "",
          date_of_birth: user.date_of_birth ?? "",
          anniversary_date: user.anniversary_date ?? "",
          city: user.city ?? "",
          favorite_food: user.favorite_food ?? "",
          hobbies: user.hobbies ?? "",
          bio: user.bio ?? "",
          avatar_url: user.avatar_url ?? "",
        }));
      }
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await redirectToLogin();
        return;
      }
      if (isOfflineNetworkError(err)) {
        setIsOffline(true);
        setError("");
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load profile");
    } finally {
      setLoading(false);
    }
  }, [loadFriendsList, redirectToLogin]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  async function handlePickAvatar() {
    if (isOffline) return;
    setError("");
    setStatusMsg("");
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError("Photo library permission is required to choose an avatar.");
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    });
    if (result.canceled || !result.assets[0]) return;

    const asset = result.assets[0];
    setPickedAvatar({
      uri: asset.uri,
      name: asset.fileName || "avatar.jpg",
      type: asset.mimeType || "image/jpeg",
    });
  }

  async function handleSaveProfile() {
    if (saving || isOffline) return;
    setSaving(true);
    setError("");
    setStatusMsg("");

    try {
      const token = await getAuthToken();
      const body = new FormData();
      body.append("full_name", form.full_name.trim());
      body.append("email", form.email.trim());
      body.append("phone", form.phone.trim());
      body.append("date_of_birth", form.date_of_birth.trim());
      body.append("anniversary_date", form.anniversary_date.trim());
      body.append("city", form.city.trim());
      body.append("favorite_food", form.favorite_food.trim());
      body.append("hobbies", form.hobbies.trim());
      body.append("bio", form.bio.trim());

      if (pickedAvatar) {
        body.append("avatar", {
          uri: pickedAvatar.uri,
          name: pickedAvatar.name,
          type: pickedAvatar.type,
        } as unknown as Blob);
      }

      const headers: Record<string, string> = {
        Accept: "application/json",
        "X-Client-Platform": "mobile",
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch(`${API_BASE_URL}/profile/update`, {
        method: "POST",
        headers,
        body,
      });

      if (res.status === 401) {
        await redirectToLogin();
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.detail || data.error || `Save failed (${res.status})`
        );
      }

      if (data?.user) {
        const updated = data.user as Partial<ProfileFormState>;
        setForm((prev) => ({
          ...prev,
          full_name: updated.full_name ?? prev.full_name,
          email: updated.email ?? prev.email,
          phone: updated.phone ?? prev.phone,
          date_of_birth: updated.date_of_birth ?? prev.date_of_birth,
          anniversary_date: updated.anniversary_date ?? prev.anniversary_date,
          city: updated.city ?? prev.city,
          favorite_food: updated.favorite_food ?? prev.favorite_food,
          hobbies: updated.hobbies ?? prev.hobbies,
          bio: updated.bio ?? prev.bio,
          avatar_url: updated.avatar_url ?? prev.avatar_url,
        }));
      }
      setPickedAvatar(null);
      setStatusMsg(data?.message || "Profile details saved successfully.");
      await socialApi.bootstrap().catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save profile");
    } finally {
      setSaving(false);
    }
  }

  async function handleUnfriend(friendId: number) {
    if (busyFriendIds[friendId] || isOffline) return;
    setBusyFriendIds((p) => ({ ...p, [friendId]: true }));
    setError("");
    setStatusMsg("");
    try {
      await socialApi.removeFriend(friendId);
      setStatusMsg("Friend removed.");
      await loadFriendsList();
    } catch (err) {
      if (isUnauthorizedError(err)) {
        await redirectToLogin();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not remove friend");
    } finally {
      setBusyFriendIds((p) => ({ ...p, [friendId]: false }));
    }
  }

  const openDatePicker = (field: "date_of_birth" | "anniversary_date") => {
    if (isOffline) return;
    const raw = form[field]?.trim() || "";
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (match) {
      setPickerYear(Number(match[1]));
      setPickerMonth(Number(match[2]));
      setPickerDay(Number(match[3]));
    } else {
      const now = new Date();
      setPickerYear(field === "date_of_birth" ? 2000 : now.getFullYear());
      setPickerMonth(now.getMonth() + 1);
      setPickerDay(now.getDate());
    }
    setActiveDateField(field);
  };

  const confirmDatePicker = () => {
    if (!activeDateField) return;
    const maxDay = new Date(pickerYear, pickerMonth, 0).getDate();
    const safeDay = Math.min(pickerDay, maxDay);
    const formatted = `${pickerYear}-${String(pickerMonth).padStart(
      2,
      "0"
    )}-${String(safeDay).padStart(2, "0")}`;
    setForm((p) => ({ ...p, [activeDateField]: formatted }));
    setActiveDateField(null);
  };

  const previewUri =
    pickedAvatar?.uri ||
    (form.avatar_url ? resolveMediaUrl(form.avatar_url) : "");
  const initials = (form.full_name || form.username || "ME")
    .slice(0, 2)
    .toUpperCase();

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
            ← {t("Feed")}
          </Text>
        </TouchableOpacity>

        <Text style={[styles.headerTitle, { color: colors.text }]}>
          {t("Profile")}
        </Text>

        <TouchableOpacity
          style={[
            styles.pillBtn,
            { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
          ]}
          onPress={() => router.push("/settings")}
        >
          <Text style={[styles.pillBtnText, { color: colors.text }]}>
            ⚙️ {t("Settings")}
          </Text>
        </TouchableOpacity>
      </View>

      {isOffline ? (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: colors.amberBg, borderBottomColor: colors.border },
          ]}
        >
          <Text style={[styles.bannerText, { color: colors.amberText }]}>
            {t(
              "Offline mode: viewing your saved details and cached friends. Connect to edit your profile."
            )}
          </Text>
        </View>
      ) : null}

      {error && !isOfflineNetworkError(error) ? (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: colors.errBg, borderBottomColor: colors.errBorder },
          ]}
        >
          <Text style={[styles.bannerText, { color: colors.errText }]}>
            {t(error)}
          </Text>
        </View>
      ) : null}

      {statusMsg ? (
        <View
          style={[
            styles.bannerBox,
            { backgroundColor: colors.okBg, borderBottomColor: colors.okBorder },
          ]}
        >
          <Text style={[styles.bannerText, { color: colors.okText }]}>
            {t(statusMsg)}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            <View
              style={[
                styles.card,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <View style={styles.avatarSection}>
                {previewUri ? (
                  <Image source={{ uri: previewUri }} style={styles.avatarImg} />
                ) : (
                  <View
                    style={[
                      styles.avatarFallback,
                      { backgroundColor: colors.avatarBg },
                    ]}
                  >
                    <Text
                      style={[
                        styles.avatarFallbackText,
                        { color: colors.avatarText },
                      ]}
                    >
                      {initials}
                    </Text>
                  </View>
                )}
                <View style={{ flex: 1, gap: 6 }}>
                  <View style={styles.identityTitleRow}>
                    <Text style={[styles.handleText, { color: colors.text }]}>
                      {form.full_name || form.username || t("Account")}
                    </Text>
                    <View
                      style={[
                        styles.providerBadge,
                        { backgroundColor: colors.accentSoft },
                      ]}
                    >
                      <Text
                        style={[
                          styles.providerBadgeText,
                          { color: colors.accent },
                        ]}
                      >
                        {form.auth_provider}
                      </Text>
                    </View>
                  </View>
                  {form.username ? (
                    <Text style={[styles.metaText, { color: colors.muted }]}>
                      @{form.username}
                    </Text>
                  ) : null}
                  {!isOffline && (
                    <TouchableOpacity
                      style={[
                        styles.pickBtn,
                        {
                          backgroundColor: colors.surfaceSubtle,
                          borderColor: colors.border,
                        },
                      ]}
                      onPress={handlePickAvatar}
                      disabled={saving}
                    >
                      <Text style={[styles.pickBtnText, { color: colors.text }]}>
                        {pickedAvatar
                          ? t("Change Selected Photo")
                          : t("Upload Avatar")}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>

              <Text style={[styles.cardTitle, { color: colors.text }]}>
                {t("My Personal Details")}
              </Text>

              {[
                {
                  key: "full_name",
                  label: "Full Name",
                  placeholder: "Your full name",
                },
                {
                  key: "email",
                  label: "Email Address",
                  placeholder: "you@example.com",
                  keyboardType: "email-address" as const,
                  autoCapitalize: "none" as const,
                },
                {
                  key: "phone",
                  label: "Phone Number",
                  placeholder: "Phone number",
                  keyboardType: "phone-pad" as const,
                },
                {
                  key: "city",
                  label: "City / Hometown",
                  placeholder: "City",
                },
                {
                  key: "favorite_food",
                  label: "Favorite Food",
                  placeholder: "Favorite food",
                },
                {
                  key: "hobbies",
                  label: "Hobbies & Interests",
                  placeholder: "Hobbies",
                },
              ].map((field) => (
                <View key={field.key} style={{ gap: 4 }}>
                  <Text style={[styles.label, { color: colors.textSecondary }]}>
                    {t(field.label)}
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceSubtle,
                        borderColor: colors.border,
                        color: colors.text,
                      },
                    ]}
                    editable={!isOffline}
                    value={form[field.key as keyof ProfileFormState]}
                    onChangeText={(v) =>
                      setForm((p) => ({ ...p, [field.key]: v }))
                    }
                    placeholder={t(field.placeholder)}
                    placeholderTextColor={colors.muted}
                    keyboardType={field.keyboardType}
                    autoCapitalize={field.autoCapitalize}
                  />
                </View>
              ))}

              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t("Date of Birth")}
              </Text>
              <View style={styles.dateRow}>
                <TouchableOpacity
                  style={[
                    styles.input,
                    styles.dateBtn,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
                  ]}
                  disabled={isOffline}
                  onPress={() => openDatePicker("date_of_birth")}
                >
                  <Text
                    style={{
                      color: form.date_of_birth ? colors.text : colors.muted,
                      fontSize: 14,
                    }}
                  >
                    📅 {form.date_of_birth || t("Select date of birth")}
                  </Text>
                </TouchableOpacity>
                {form.date_of_birth && !isOffline ? (
                  <TouchableOpacity
                    style={[
                      styles.clearDateBtn,
                      {
                        backgroundColor: colors.surfaceSubtle,
                        borderColor: colors.border,
                      },
                    ]}
                    onPress={() =>
                      setForm((p) => ({ ...p, date_of_birth: "" }))
                    }
                  >
                    <Text style={{ color: colors.muted, fontWeight: "700" }}>
                      ✕
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t("Anniversary Date")}
              </Text>
              <View style={styles.dateRow}>
                <TouchableOpacity
                  style={[
                    styles.input,
                    styles.dateBtn,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
                  ]}
                  disabled={isOffline}
                  onPress={() => openDatePicker("anniversary_date")}
                >
                  <Text
                    style={{
                      color: form.anniversary_date ? colors.text : colors.muted,
                      fontSize: 14,
                    }}
                  >
                    📅 {form.anniversary_date || t("Select anniversary date")}
                  </Text>
                </TouchableOpacity>
                {form.anniversary_date && !isOffline ? (
                  <TouchableOpacity
                    style={[
                      styles.clearDateBtn,
                      {
                        backgroundColor: colors.surfaceSubtle,
                        borderColor: colors.border,
                      },
                    ]}
                    onPress={() =>
                      setForm((p) => ({ ...p, anniversary_date: "" }))
                    }
                  >
                    <Text style={{ color: colors.muted, fontWeight: "700" }}>
                      ✕
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t("About Me / Bio")}
              </Text>
              <TextInput
                style={[
                  styles.input,
                  styles.bioInput,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    borderColor: colors.border,
                    color: colors.text,
                  },
                ]}
                editable={!isOffline}
                value={form.bio}
                onChangeText={(v) => setForm((p) => ({ ...p, bio: v }))}
                placeholder={t("Tell people about yourself...")}
                placeholderTextColor={colors.muted}
                multiline
                numberOfLines={4}
              />

              {!isOffline && (
                <TouchableOpacity
                  style={[styles.saveBtn, { backgroundColor: colors.accent }]}
                  onPress={handleSaveProfile}
                  disabled={saving}
                >
                  <Text style={styles.saveBtnText}>
                    {saving ? t("Saving...") : t("Save Personal Details")}
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            {/* My Friends */}
            <View
              style={[
                styles.card,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <Text style={[styles.cardTitle, { color: colors.text }]}>
                {t("My Friends")} ({friends.length})
              </Text>
              {friends.length === 0 ? (
                <Text style={[styles.metaText, { color: colors.muted }]}>
                  {t("No friends connected yet.")}
                </Text>
              ) : (
                friends.map((friend) => {
                  const busy = Boolean(busyFriendIds[friend.id]);
                  const label = friend.full_name || friend.username;
                  return (
                    <View
                      key={friend.id}
                      style={[
                        styles.personRow,
                        { borderBottomColor: colors.border },
                      ]}
                    >
                      <TouchableOpacity
                        style={styles.personMeta}
                        onPress={() => router.push(`/user/${friend.username}`)}
                      >
                        <UserAvatar
                          avatarUrl={friend.avatar_url}
                          label={label}
                          size={38}
                        />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[styles.personName, { color: colors.text }]}
                          >
                            {label}
                          </Text>
                          <Text
                            style={[styles.metaText, { color: colors.muted }]}
                          >
                            @{friend.username} · {friend.mutual_count ?? 0}{" "}
                            {t("mutual friends")}
                          </Text>
                        </View>
                      </TouchableOpacity>
                      <View style={styles.rowActions}>
                        <TouchableOpacity
                          style={[
                            styles.miniBtn,
                            { backgroundColor: colors.accent },
                          ]}
                          onPress={() => router.push(`/user/${friend.username}`)}
                        >
                          <Text style={styles.miniBtnText}>{t("View")}</Text>
                        </TouchableOpacity>
                        {!isOffline && (
                          <TouchableOpacity
                            style={[
                              styles.miniBtn,
                              { backgroundColor: colors.surfaceSubtle },
                            ]}
                            disabled={busy}
                            onPress={() => handleUnfriend(friend.id)}
                          >
                            <Text
                              style={[
                                styles.miniBtnText,
                                { color: colors.textSecondary },
                              ]}
                            >
                              {busy ? "..." : t("Unfriend")}
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  );
                })
              )}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      )}

      {/* Date Picker Modal */}
      <Modal
        visible={activeDateField !== null}
        animationType="fade"
        transparent
        statusBarTranslucent
        onRequestClose={() => setActiveDateField(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setActiveDateField(null)}
          />
          <View
            style={[
              styles.modalCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text
                style={[
                  styles.cardTitle,
                  { color: colors.text, marginBottom: 0 },
                ]}
              >
                {activeDateField === "date_of_birth"
                  ? t("Select Date of Birth")
                  : t("Select Anniversary Date")}
              </Text>
              <TouchableOpacity
                style={[
                  styles.pillMuted,
                  { backgroundColor: colors.surfaceSubtle },
                ]}
                onPress={() => setActiveDateField(null)}
              >
                <Text
                  style={[styles.pillMutedText, { color: colors.textSecondary }]}
                >
                  {t("Cancel")}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.dateColumns}>
              <View style={styles.dateCol}>
                <Text style={[styles.dateColLabel, { color: colors.muted }]}>
                  {t("Year")}
                </Text>
                <ScrollView style={styles.dateScroll} nestedScrollEnabled>
                  {Array.from(
                    { length: new Date().getFullYear() - 1939 },
                    (_, i) => new Date().getFullYear() - i
                  ).map((yr) => {
                    const selected = pickerYear === yr;
                    return (
                      <TouchableOpacity
                        key={yr}
                        style={[
                          styles.dateOption,
                          selected && { backgroundColor: colors.accentSoft },
                        ]}
                        onPress={() => setPickerYear(yr)}
                      >
                        <Text
                          style={[
                            styles.dateOptionText,
                            { color: selected ? colors.accent : colors.text },
                          ]}
                        >
                          {yr}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.dateCol}>
                <Text style={[styles.dateColLabel, { color: colors.muted }]}>
                  {t("Month")}
                </Text>
                <ScrollView style={styles.dateScroll} nestedScrollEnabled>
                  {[
                    "Jan",
                    "Feb",
                    "Mar",
                    "Apr",
                    "May",
                    "Jun",
                    "Jul",
                    "Aug",
                    "Sep",
                    "Oct",
                    "Nov",
                    "Dec",
                  ].map((mLabel, idx) => {
                    const mNum = idx + 1;
                    const selected = pickerMonth === mNum;
                    return (
                      <TouchableOpacity
                        key={mLabel}
                        style={[
                          styles.dateOption,
                          selected && { backgroundColor: colors.accentSoft },
                        ]}
                        onPress={() => setPickerMonth(mNum)}
                      >
                        <Text
                          style={[
                            styles.dateOptionText,
                            { color: selected ? colors.accent : colors.text },
                          ]}
                        >
                          {t(mLabel)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.dateCol}>
                <Text style={[styles.dateColLabel, { color: colors.muted }]}>
                  {t("Day")}
                </Text>
                <ScrollView style={styles.dateScroll} nestedScrollEnabled>
                  {Array.from(
                    { length: new Date(pickerYear, pickerMonth, 0).getDate() },
                    (_, i) => i + 1
                  ).map((d) => {
                    const selected = pickerDay === d;
                    return (
                      <TouchableOpacity
                        key={d}
                        style={[
                          styles.dateOption,
                          selected && { backgroundColor: colors.accentSoft },
                        ]}
                        onPress={() => setPickerDay(d)}
                      >
                        <Text
                          style={[
                            styles.dateOptionText,
                            { color: selected ? colors.accent : colors.text },
                          ]}
                        >
                          {String(d).padStart(2, "0")}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.saveBtn, { backgroundColor: colors.accent }]}
              onPress={confirmDatePicker}
            >
              <Text style={styles.saveBtnText}>{t("Confirm Date")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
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
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "700",
  },
  pillBtn: {
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pillBtnText: { fontSize: 12.5, fontWeight: "600" },
  bannerBox: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  bannerText: { fontSize: 13, fontWeight: "600" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  scrollContent: {
    padding: 14,
    gap: 14,
    paddingBottom: Platform.OS === "android" ? 48 : 32,
  },
  card: {
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    gap: 10,
  },
  cardTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    marginBottom: 2,
  },
  avatarSection: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginBottom: 4,
  },
  avatarImg: { width: 64, height: 64, borderRadius: 32 },
  avatarFallback: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarFallbackText: { fontSize: 20, fontWeight: "700" },
  identityTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  handleText: { fontSize: 16, fontWeight: "700" },
  providerBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  providerBadgeText: { fontSize: 11.5, fontWeight: "700" },
  metaText: { fontSize: 12.5 },
  pickBtn: {
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  pickBtnText: { fontSize: 12.5, fontWeight: "600" },
  label: { fontSize: 12.5, fontWeight: "600", marginTop: 2 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  bioInput: { minHeight: 86, textAlignVertical: "top" },
  saveBtn: {
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    marginTop: 6,
  },
  saveBtnText: { color: "#ffffff", fontWeight: "700", fontSize: 15 },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 10,
  },
  personMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  personName: { fontSize: 14, fontWeight: "600" },
  rowActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  dateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dateBtn: {
    flex: 1,
    justifyContent: "center",
  },
  clearDateBtn: {
    height: 40,
    width: 40,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  dateColumns: {
    flexDirection: "row",
    gap: 8,
    height: 210,
  },
  dateCol: {
    flex: 1,
    gap: 4,
  },
  dateColLabel: {
    fontSize: 11.5,
    fontWeight: "700",
    textAlign: "center",
    textTransform: "uppercase",
  },
  dateScroll: {
    flex: 1,
  },
  dateOption: {
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: "center",
  },
  dateOptionText: {
    fontSize: 14,
    fontWeight: "600",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    padding: 16,
  },
  modalCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  pillMuted: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  pillMutedText: {
    fontSize: 12,
    fontWeight: "600",
  },
  miniBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  miniBtnText: {
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "600",
  },
});
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { API_BASE_URL } from "../config/api";

const STORAGE_LANG_KEY = "circlefeed_mobile_lang_v1";
const STORAGE_CACHE_PREFIX = "circlefeed_mobile_i18n_v1_";
const TOKEN_KEY = "social_auth_token";
const TRANSLATE_TIMEOUT_MS = 12000;
const AUTH_BLOCK_COOLDOWN_MS = 60000;

type TranslationMap = Record<string, string>;

interface LanguageContextValue {
  language: string;
  setLanguage: (lang: string) => void;
  t: (text: string) => string;
  translating: boolean;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: "en",
  setLanguage: () => {},
  t: (text) => text,
  translating: false,
});

function normalizeLang(raw: string | null | undefined): string {
  const clean = (raw || "en").trim().toLowerCase();
  return clean || "en";
}

async function getBearerToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<string>("en");
  const [cache, setCache] = useState<TranslationMap>({});
  const [translating, setTranslating] = useState<boolean>(false);

  const cacheRef = useRef<TranslationMap>({});
  cacheRef.current = cache;

  const languageRef = useRef<string>("en");
  languageRef.current = language;

  const pendingTextsRef = useRef<Set<string>>(new Set());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<Set<string>>(new Set());
  const blockedUntilRef = useRef<number>(0);

  const persistCache = useCallback(async (lang: string, map: TranslationMap) => {
    if (lang === "en") return;
    try {
      await AsyncStorage.setItem(
        `${STORAGE_CACHE_PREFIX}${lang}`,
        JSON.stringify(map)
      );
    } catch {
      // Ignore storage quota/write errors
    }
  }, []);

  const loadCacheForLang = useCallback(async (lang: string) => {
    if (lang === "en") {
      setCache({});
      cacheRef.current = {};
      return;
    }
    try {
      const raw = await AsyncStorage.getItem(`${STORAGE_CACHE_PREFIX}${lang}`);
      if (raw) {
        const parsed = JSON.parse(raw) as TranslationMap;
        if (parsed && typeof parsed === "object") {
          setCache(parsed);
          cacheRef.current = parsed;
          return;
        }
      }
    } catch {
      // Fallback to empty map
    }
    setCache({});
    cacheRef.current = {};
  }, []);

  // Load saved language on startup
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const saved = await AsyncStorage.getItem(STORAGE_LANG_KEY);
        const normalized = normalizeLang(saved);
        if (!active) return;
        setLanguageState(normalized);
        languageRef.current = normalized;
        await loadCacheForLang(normalized);
      } catch {
        // Keep default "en"
      }
    })();
    return () => {
      active = false;
    };
  }, [loadCacheForLang]);

  const flushQueue = useCallback(async () => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }

    const targetLang = languageRef.current;
    if (!targetLang || targetLang === "en") {
      pendingTextsRef.current.clear();
      setTranslating(false);
      return;
    }

    if (Date.now() < blockedUntilRef.current) {
      pendingTextsRef.current.clear();
      setTranslating(false);
      return;
    }

    const batch = Array.from(pendingTextsRef.current)
      .filter(
        (str) =>
          str.trim().length > 0 &&
          !(str in cacheRef.current) &&
          !inFlightRef.current.has(str)
      )
      .slice(0, 50);
    pendingTextsRef.current.clear();

    if (batch.length === 0) {
      if (inFlightRef.current.size === 0) {
        setTranslating(false);
      }
      return;
    }

    batch.forEach((item) => inFlightRef.current.add(item));
    setTranslating(true);

    try {
      const token = await getBearerToken();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Client-Platform": "mobile",
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const endpoints = [
        `${API_BASE_URL}/api/translate`,
        `${API_BASE_URL}/api/translations/batch`,
      ];

      let translatedMap: TranslationMap | null = null;
      let hitAuthOrRateBlock = false;

      for (const url of endpoints) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TRANSLATE_TIMEOUT_MS);
        try {
          const res = await fetch(url, {
            method: "POST",
            headers,
            signal: controller.signal,
            body: JSON.stringify({
              source_lang: "en",
              target_lang: targetLang,
              target: targetLang,
              texts: batch,
            }),
          });

          if (res.status === 401 || res.status === 403 || res.status === 429) {
            hitAuthOrRateBlock = true;
            continue;
          }

          if (!res.ok) continue;
          const data = await res.json().catch(() => null);
          if (!data || typeof data !== "object") continue;

          if (Array.isArray(data.translations)) {
            const nextMap: TranslationMap = {};
            batch.forEach((orig, idx) => {
              const candidate = data.translations[idx];
              nextMap[orig] =
                typeof candidate === "string" && candidate.trim()
                  ? candidate
                  : orig;
            });
            translatedMap = nextMap;
            break;
          }

          if (data.translations && typeof data.translations === "object") {
            const nextMap: TranslationMap = {};
            batch.forEach((orig) => {
              const candidate = data.translations[orig];
              nextMap[orig] =
                typeof candidate === "string" && candidate.trim()
                  ? candidate
                  : orig;
            });
            translatedMap = nextMap;
            break;
          }
        } catch {
          // Try next candidate endpoint
        } finally {
          clearTimeout(timer);
        }
      }

      if (hitAuthOrRateBlock && !translatedMap) {
        blockedUntilRef.current = Date.now() + AUTH_BLOCK_COOLDOWN_MS;
      }

      if (translatedMap && languageRef.current === targetLang) {
        const merged: TranslationMap = {
          ...cacheRef.current,
          ...translatedMap,
        };
        cacheRef.current = merged;
        setCache(merged);
        await persistCache(targetLang, merged);
      }
    } finally {
      batch.forEach((item) => inFlightRef.current.delete(item));
      if (inFlightRef.current.size === 0) {
        setTranslating(false);
      }
    }
  }, [persistCache]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current) return;
    flushTimerRef.current = setTimeout(() => {
      flushQueue();
    }, 60);
  }, [flushQueue]);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
      }
    };
  }, []);

  const setLanguage = useCallback(
    (nextRaw: string) => {
      const nextLang = normalizeLang(nextRaw);
      blockedUntilRef.current = 0;
      setLanguageState(nextLang);
      languageRef.current = nextLang;
      AsyncStorage.setItem(STORAGE_LANG_KEY, nextLang).catch(() => {});

      if (nextLang === "en") {
        setCache({});
        cacheRef.current = {};
        setTranslating(false);
        return;
      }

      loadCacheForLang(nextLang).then(() => {
        if (pendingTextsRef.current.size > 0) {
          scheduleFlush();
        }
      });
    },
    [loadCacheForLang, scheduleFlush]
  );

  const t = useCallback(
    (text: string): string => {
      if (!text || language === "en") return text;
      const existing = cache[text];
      if (typeof existing === "string" && existing.length > 0) {
        return existing;
      }
      if (!inFlightRef.current.has(text)) {
        pendingTextsRef.current.add(text);
        scheduleFlush();
      }
      return text;
    },
    [cache, language, scheduleFlush]
  );

  return (
    <LanguageContext.Provider
      value={{ language, setLanguage, t, translating }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
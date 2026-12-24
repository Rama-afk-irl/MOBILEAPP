import { useEffect, useRef, useState } from "react";
import { WS_FEED_URL } from "../config/api";
import { getAuthToken } from "../services/api";
import { logEvent } from "../utils/logger";

export interface FeedReactionEvent {
  type: "post_reaction_updated";
  post_id: number;
  likes_count: number;
  reactions?: unknown;
}

export type FeedSocketEvent =
  | FeedReactionEvent
  | { type: string; [key: string]: unknown };

const AUTH_OR_ORIGIN_CLOSE_CODES = new Set([4401, 4403, 1008]);

function buildAuthenticatedWsUrl(baseUrl: string, token: string | null): string {
  if (!token) return baseUrl;
  const separator = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${separator}token=${encodeURIComponent(token)}`;
}

export function useFeedWebSocket(
  onEvent: (event: FeedSocketEvent) => void,
  enabled = true
) {
  const [connected, setConnected] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      return;
    }

    let isUnmounted = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;
    let ws: WebSocket | null = null;

    const connect = async () => {
      if (isUnmounted) return;
      const token = await getAuthToken();
      if (isUnmounted) return;

      const url = buildAuthenticatedWsUrl(WS_FEED_URL, token);
      const socket = new WebSocket(url);
      ws = socket;

      socket.onopen = () => {
        if (isUnmounted || ws !== socket) return;
        reconnectAttempt = 0;
        setConnected(true);
        logEvent("info", "ws_feed_connected");
      };

      socket.onmessage = (message) => {
        if (isUnmounted || ws !== socket || typeof message.data !== "string") {
          return;
        }
        try {
          const parsed = JSON.parse(message.data) as FeedSocketEvent;
          logEvent("debug", "ws_feed_event", { eventType: parsed.type });
          onEventRef.current(parsed);
        } catch {
          logEvent("warn", "ws_feed_invalid_json");
        }
      };

      socket.onclose = (ev) => {
        if (isUnmounted || ws !== socket) return;
        setConnected(false);
        logEvent("warn", "ws_feed_closed", {
          code: ev.code,
          reconnectAttempt,
        });

        if (AUTH_OR_ORIGIN_CLOSE_CODES.has(ev.code)) {
          return;
        }

        const delayMs = Math.min(5000, 500 * 2 ** reconnectAttempt);
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(() => {
          void connect();
        }, delayMs);
      };

      socket.onerror = () => {
        if (isUnmounted || ws !== socket) return;
        logEvent("warn", "ws_feed_error", { readyState: socket.readyState });
      };
    };

    void connect();

    return () => {
      isUnmounted = true;
      setConnected(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        const current = ws;
        ws = null;
        current.onopen = null;
        current.onmessage = null;
        current.onerror = null;
        current.onclose = null;
        if (current.readyState < WebSocket.CLOSING) {
          current.close();
        }
      }
    };
  }, [enabled]);

  return { connected };
}
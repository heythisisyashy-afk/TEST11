import { useEffect, useRef, useState } from 'react';
import { wsUrl } from './api';

export type SocketStatus = 'connecting' | 'open' | 'closed';

export function useRealtime(
  token: string | null,
  channels: string[],
  onEvent: (event: string, payload: unknown) => void,
): SocketStatus {
  const [status, setStatus] = useState<SocketStatus>('closed');
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const channelKey = channels.join(',');

  useEffect(() => {
    if (!token) return;
    let stopped = false;
    let socket: WebSocket | null = null;
    let attempt = 0;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (stopped) return;
      setStatus('connecting');
      socket = new WebSocket(wsUrl(token));
      socket.onopen = () => {
        attempt = 0;
        setStatus('open');
        socket?.send(JSON.stringify({ type: 'subscribe', channels: channelKey.split(',').filter(Boolean) }));
      };
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as { type?: string; event?: string; payload?: unknown };
          if (msg.type === 'event' && msg.event) handler.current(msg.event, msg.payload);
        } catch { /* ignore malformed frames */ }
      };
      socket.onclose = () => {
        setStatus('closed');
        if (stopped) return;
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, Math.min(8000, 500 * 2 ** attempt));
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      stopped = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [token, channelKey]);

  return status;
}

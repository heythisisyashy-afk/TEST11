import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { verifyToken } from './auth.js';

interface Client {
  socket: WebSocket;
  channels: Set<string>;
  alive: boolean;
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<Client>();
  private timer: NodeJS.Timeout | null = null;

  attach(server: Server): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (socket, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const token = url.searchParams.get('token');
      const client: Client = { socket, channels: new Set(), alive: true };
      try {
        if (token) {
          const payload = verifyToken(token);
          if (payload.type === 'access' && payload.sub) {
            client.channels.add(`user:${payload.sub}`);
            if (payload.restaurantId) client.channels.add(`tenant:${payload.restaurantId}`);
            if (payload.branchId) client.channels.add(`branch:${payload.branchId}`);
          } else if (payload.type === 'qr') {
            client.channels.add(`qr:${payload.sessionId}`);
            client.channels.add(`table:${payload.tableId}`);
            client.channels.add(`branch:${payload.branchId}`);
          } else if (payload.type === 'order' && payload.orderId) {
            client.channels.add(`order:${payload.orderId}`);
          } else if (payload.type === 'delivery' && payload.deliveryId) {
            client.channels.add(`delivery:${payload.deliveryId}`);
          }
        }
        client.channels.add('public');
      } catch {
        // Unauthenticated sockets may only listen on public broadcasts.
      }
      this.clients.add(client);
      socket.on('pong', () => { client.alive = true; });
      socket.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as { type?: string; channels?: string[] };
          if (msg.type === 'subscribe' && Array.isArray(msg.channels)) {
            for (const channel of msg.channels) {
              if (typeof channel === 'string' && this.channelAllowed(client, channel)) client.channels.add(channel);
            }
            socket.send(JSON.stringify({ type: 'subscribed', channels: [...client.channels] }));
          }
          if (msg.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
        } catch {
          // Ignore malformed client messages.
        }
      });
      socket.on('close', () => this.clients.delete(client));
    });
    this.timer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.alive) {
          client.socket.terminate();
          continue;
        }
        client.alive = false;
        client.socket.ping();
      }
    }, 30_000);
  }

  private channelAllowed(client: Client, channel: string): boolean {
    if (channel === 'public') return true;
    const [prefix, id] = channel.split(':');
    if (!prefix || !id) return false;
    return [...client.channels].some((own) => {
      const [ownPrefix, ownId] = own.split(':');
      if (ownPrefix === prefix && ownId === id) return true;
      if (prefix === 'branch' && ownPrefix === 'tenant') return true;
      return false;
    });
  }

  publish(channels: string | string[], event: string, payload: unknown): void {
    const targets = Array.isArray(channels) ? channels : [channels];
    const message = JSON.stringify({ type: 'event', event, payload, channels: targets, at: new Date().toISOString() });
    for (const client of this.clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      if (targets.some((c) => client.channels.has(c))) client.socket.send(message);
    }
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.wss?.close();
    this.clients.clear();
  }
}

export const realtime = new RealtimeHub();

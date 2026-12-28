import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { AppConfig } from '../config.js';
import type { Database } from '../db.js';
import type { CallIceServer, CallStatus, IncomingCallInfo } from '../../../shared/types.js';
import { generateOpaqueToken } from '../utils/crypto.js';

export const CALL_RING_TIMEOUT_MS = 25_000;
export const CALL_MAX_DURATION_MS = 120_000;
export const CALL_HEARTBEAT_MS = 20_000;
export const CALL_MAX_MESSAGE_BYTES = 64 * 1024;

const ALLOWED_SIGNAL_TYPES = new Set([
  'owner-accepted',
  'call-declined',
  'offer',
  'answer',
  'ice-candidate',
  'recording-state',
  'call-ended',
]);

export interface CallSignalingTiming {
  ringTimeoutMs?: number;
  maxCallDurationMs?: number;
  heartbeatMs?: number;
}

export interface CallRoom {
  roomId: string;
  alertId: string;
  vehicleId: string;
  ownerId: string;
  vehicleLabel: string;
  scannerToken: string;
  ownerToken: string;
  scannerWs: WebSocket | null;
  ownerWs: WebSocket | null;
  status: CallStatus;
  createdAt: number;
  connectedAt: number | null;
  ringTimer: ReturnType<typeof setTimeout> | null;
  maxDurationTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

export interface CreateCallRoomInput {
  roomId?: string;
  alertId: string;
  vehicleId: string;
  ownerId: string;
  vehicleLabel: string;
  scannerToken?: string;
  ownerToken?: string;
}

type LiveSocket = WebSocket & { isAlive?: boolean };

function safeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '').toLowerCase();
}

export function buildIceServers(
  config: Pick<AppConfig, 'turnUrl' | 'turnUsername' | 'turnCredential'>
): CallIceServer[] {
  const servers: CallIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  if (config.turnUrl && config.turnUsername && config.turnCredential) {
    servers.push({
      urls: config.turnUrl,
      username: config.turnUsername,
      credential: config.turnCredential,
    });
  }
  return servers;
}

function rawDataToBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.from(String(data), 'utf8');
}

export class CallSignaling {
  private readonly db: Database;
  private readonly allowedOrigins: Set<string>;
  private readonly ringTimeoutMs: number;
  private readonly maxCallDurationMs: number;
  private readonly heartbeatMs: number;
  private readonly rooms = new Map<string, CallRoom>();
  private readonly wss: WebSocketServer;
  private readonly heartbeatTimer: ReturnType<typeof setInterval>;
  private attachedServer: HttpServer | null = null;
  private upgradeHandler:
    | ((req: IncomingMessage, socket: Duplex, head: Buffer) => void)
    | null = null;

  constructor(db: Database, config: AppConfig, timing: CallSignalingTiming = {}) {
    this.db = db;
    this.ringTimeoutMs = timing.ringTimeoutMs ?? CALL_RING_TIMEOUT_MS;
    this.maxCallDurationMs = timing.maxCallDurationMs ?? CALL_MAX_DURATION_MS;
    this.heartbeatMs = timing.heartbeatMs ?? CALL_HEARTBEAT_MS;

    this.allowedOrigins = new Set(
      [
        config.frontendOrigin,
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
      ]
        .filter(Boolean)
        .map(normalizeOrigin)
    );

    this.wss = new WebSocketServer({
      noServer: true,
      clientTracking: false,
      maxPayload: CALL_MAX_MESSAGE_BYTES,
    });

    this.heartbeatTimer = setInterval(() => this.runHeartbeat(), this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  attach(server: HttpServer): void {
    if (this.attachedServer === server) return;
    this.detach();
    this.attachedServer = server;
    this.upgradeHandler = (req, socket, head) => this.handleUpgrade(req, socket, head);
    server.on('upgrade', this.upgradeHandler);
  }

  private detach(): void {
    if (this.attachedServer && this.upgradeHandler) {
      this.attachedServer.off('upgrade', this.upgradeHandler);
    }
    this.attachedServer = null;
    this.upgradeHandler = null;
  }

  createRoom(input: CreateCallRoomInput): CallRoom {
    const roomId = input.roomId ?? crypto.randomUUID();
    const room: CallRoom = {
      roomId,
      alertId: input.alertId,
      vehicleId: input.vehicleId,
      ownerId: input.ownerId,
      vehicleLabel: input.vehicleLabel,
      scannerToken: input.scannerToken ?? generateOpaqueToken(24),
      ownerToken: input.ownerToken ?? generateOpaqueToken(24),
      scannerWs: null,
      ownerWs: null,
      status: 'ringing',
      createdAt: Date.now(),
      connectedAt: null,
      ringTimer: null,
      maxDurationTimer: null,
      closed: false,
    };

    room.ringTimer = setTimeout(() => {
      void this.handleRingTimeout(roomId);
    }, this.ringTimeoutMs);
    room.ringTimer.unref?.();

    this.rooms.set(roomId, room);
    return room;
  }

  getRoom(roomId: string): CallRoom | undefined {
    return this.rooms.get(roomId);
  }

  getIncomingCallForOwner(
    ownerId: string,
    iceServers: CallIceServer[] = []
  ): IncomingCallInfo | null {
    for (const room of this.rooms.values()) {
      if (room.closed || room.status !== 'ringing') continue;
      if (room.ownerId !== ownerId) continue;
      // If the owner already has an active signaling socket on this room,
      // their open tab is handling the call; avoid opening a duplicate modal.
      if (room.ownerWs) continue;
      return {
        roomId: room.roomId,
        ownerToken: room.ownerToken,
        alertId: room.alertId,
        vehicleLabel: room.vehicleLabel,
        createdAt: new Date(room.createdAt).toISOString(),
        iceServers,
      };
    }
    return null;
  }

  private send(ws: WebSocket | null, payload: Record<string, unknown> | string): void {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    } catch {
      /* Socket may have closed between the readyState check and send. */
    }
  }

  private relayToOther(room: CallRoom, sender: WebSocket, raw: string): void {
    const target =
      sender === room.scannerWs
        ? room.ownerWs
        : sender === room.ownerWs
          ? room.scannerWs
          : null;
    this.send(target, raw);
  }

  private async updateAlertCallStatus(
    alertId: string,
    status: CallStatus,
    durationSec?: number
  ): Promise<void> {
    try {
      if (typeof durationSec === 'number' && Number.isFinite(durationSec)) {
        const bounded = Math.max(0, Math.min(180, Math.round(durationSec)));
        await this.db.run(
          'UPDATE alerts SET call_status = ?, call_duration_sec = ? WHERE id = ?',
          status,
          bounded,
          alertId
        );
      } else {
        await this.db.run('UPDATE alerts SET call_status = ? WHERE id = ?', status, alertId);
      }
    } catch (err) {
      console.error('[ParkPing] Failed to update call status:', err);
    }
  }

  private durationForRoom(room: CallRoom): number | undefined {
    if (!room.connectedAt) return undefined;
    const seconds = (Date.now() - room.connectedAt) / 1000;
    return Math.max(0, Math.min(this.maxCallDurationMs / 1000, seconds));
  }

  private async handleRingTimeout(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room || room.closed || room.status !== 'ringing') return;
    room.status = 'missed';
    await this.updateAlertCallStatus(room.alertId, 'missed');
    if (room.closed) return;
    const missed = { type: 'call-missed', reason: 'timeout' };
    this.send(room.scannerWs, missed);
    this.send(room.ownerWs, missed);
    this.destroyRoom(room, 1000, 'call-missed');
  }

  private async handleMaxDuration(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room || room.closed || room.status !== 'connected') return;
    const durationSec = this.durationForRoom(room);
    room.status = 'ended';
    await this.updateAlertCallStatus(room.alertId, 'ended', durationSec);
    if (room.closed) return;
    const ended = { type: 'call-ended', reason: 'time_limit' };
    this.send(room.scannerWs, ended);
    this.send(room.ownerWs, ended);
    this.destroyRoom(room, 1000, 'call-ended');
  }

  private destroyRoom(
    room: CallRoom,
    closeCode = 1000,
    closeReason = 'call-ended'
  ): void {
    if (room.closed) return;
    room.closed = true;
    if (room.ringTimer) clearTimeout(room.ringTimer);
    if (room.maxDurationTimer) clearTimeout(room.maxDurationTimer);
    room.ringTimer = null;
    room.maxDurationTimer = null;
    this.rooms.delete(room.roomId);

    const sockets = [room.scannerWs, room.ownerWs].filter(
      (ws): ws is WebSocket => Boolean(ws)
    );
    room.scannerWs = null;
    room.ownerWs = null;

    for (const ws of sockets) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(closeCode, closeReason);
          const forceTimer = setTimeout(() => {
            try {
              if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
            } catch {
              /* ignore */
            }
          }, 500);
          forceTimer.unref?.();
        } else if (ws.readyState !== WebSocket.CLOSED) {
          ws.terminate();
        }
      } catch {
        /* ignore */
      }
    }
  }

  private runHeartbeat(): void {
    for (const room of this.rooms.values()) {
      if (room.closed) continue;
      for (const ws of [room.scannerWs, room.ownerWs]) {
        if (!ws) continue;
        const live = ws as LiveSocket;
        if (live.isAlive === false) {
          try {
            ws.terminate();
          } catch {
            /* ignore */
          }
          continue;
        }
        live.isAlive = false;
        try {
          ws.ping();
        } catch {
          /* ignore */
        }
      }
    }
  }

  private rejectUpgrade(
    socket: Duplex,
    status: number,
    statusText: string,
    body = ''
  ): void {
    try {
      socket.write(
        `HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(
          body
        )}\r\n\r\n${body}`
      );
    } catch {
      /* ignore */
    }
    socket.destroy();
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      this.rejectUpgrade(socket, 400, 'Bad Request', 'Invalid URL');
      return;
    }

    if (url.pathname !== '/ws/call') {
      this.rejectUpgrade(socket, 404, 'Not Found', 'WebSocket endpoint not found');
      return;
    }

    const origin = req.headers.origin;
    if (origin !== undefined) {
      const origins = Array.isArray(origin) ? origin : [origin];
      const allowed = origins.every((value) =>
        this.allowedOrigins.has(normalizeOrigin(value))
      );
      if (!allowed) {
        this.rejectUpgrade(socket, 403, 'Forbidden', 'Origin not allowed');
        return;
      }
    }

    const roomId = url.searchParams.get('roomId')?.trim() ?? '';
    const token =
      (
        url.searchParams.get('token') ??
        url.searchParams.get('scannerToken') ??
        url.searchParams.get('ownerToken') ??
        ''
      ).trim();
    if (!roomId || !token) {
      this.rejectUpgrade(socket, 400, 'Bad Request', 'roomId and token are required');
      return;
    }

    const room = this.rooms.get(roomId);
    if (!room || room.closed) {
      this.rejectUpgrade(socket, 404, 'Not Found', 'Call room not found');
      return;
    }

    let role: 'scanner' | 'owner' | null = null;
    if (safeStringEqual(token, room.scannerToken)) role = 'scanner';
    else if (safeStringEqual(token, room.ownerToken)) role = 'owner';

    if (!role) {
      this.rejectUpgrade(socket, 401, 'Unauthorized', 'Invalid call token');
      return;
    }

    if (room.status === 'ended' || room.status === 'declined' || room.status === 'missed') {
      this.rejectUpgrade(socket, 410, 'Gone', 'Call has already ended');
      return;
    }

    const existing = role === 'scanner' ? room.scannerWs : room.ownerWs;
    if (existing && existing.readyState !== WebSocket.CLOSED) {
      this.rejectUpgrade(socket, 409, 'Conflict', 'Room already has a socket for this role');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.handleConnection(ws, room, role);
    });
  }

  private handleConnection(ws: WebSocket, room: CallRoom, role: 'scanner' | 'owner'): void {
    const live = ws as LiveSocket;
    live.isAlive = true;
    if (role === 'scanner') room.scannerWs = ws;
    else room.ownerWs = ws;

    ws.on('pong', () => {
      live.isAlive = true;
    });

    ws.on('error', () => {
      /* Close handler performs cleanup. */
    });

    this.send(ws, {
      type: 'joined',
      role,
      roomId: room.roomId,
      status: room.status,
    });

    ws.on('message', (data, isBinary) => {
      void this.handleMessage(room, role, ws, data, isBinary);
    });

    ws.on('close', () => {
      void this.handleSocketClose(room, role, ws);
    });
  }

  private async handleMessage(
    room: CallRoom,
    role: 'scanner' | 'owner',
    ws: WebSocket,
    data: unknown,
    isBinary: boolean
  ): Promise<void> {
    if (room.closed) return;
    if (isBinary) return;
    const buffer = rawDataToBuffer(data);
    if (buffer.length > CALL_MAX_MESSAGE_BYTES) {
      try {
        ws.close(1009, 'Message too large');
      } catch {
        /* ignore */
      }
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(buffer.toString('utf8'));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const message = parsed as Record<string, unknown>;
    const type = typeof message.type === 'string' ? message.type : '';
    if (!ALLOWED_SIGNAL_TYPES.has(type)) return;
    const rawPayload = buffer.toString('utf8');

    if (type === 'owner-accepted') {
      if (role !== 'owner' || room.status !== 'ringing') return;
      room.status = 'connected';
      room.connectedAt = Date.now();
      if (room.ringTimer) clearTimeout(room.ringTimer);
      room.ringTimer = null;
      room.maxDurationTimer = setTimeout(() => {
        void this.handleMaxDuration(room.roomId);
      }, this.maxCallDurationMs);
      room.maxDurationTimer.unref?.();
      await this.updateAlertCallStatus(room.alertId, 'connected');
      if (room.closed) return;
      this.relayToOther(room, ws, rawPayload);
      return;
    }

    if (type === 'call-declined') {
      if (role !== 'owner') return;
      if (room.status !== 'ringing') return;
      room.status = 'declined';
      await this.updateAlertCallStatus(room.alertId, 'declined');
      if (room.closed) return;
      this.relayToOther(room, ws, rawPayload);
      this.destroyRoom(room, 1000, 'call-declined');
      return;
    }

    if (type === 'call-ended') {
      const durationSec = this.durationForRoom(room);
      room.status = 'ended';
      await this.updateAlertCallStatus(room.alertId, 'ended', durationSec);
      if (room.closed) return;
      this.relayToOther(room, ws, rawPayload);
      this.destroyRoom(room, 1000, 'call-ended');
      return;
    }

    if (type === 'offer') {
      if (role !== 'scanner') return;
      this.relayToOther(room, ws, rawPayload);
      return;
    }

    if (type === 'answer') {
      if (role !== 'owner') return;
      this.relayToOther(room, ws, rawPayload);
      return;
    }

    if (type === 'recording-state') {
      if (role !== 'owner') return;
      this.relayToOther(room, ws, rawPayload);
      return;
    }

    if (type === 'ice-candidate') {
      this.relayToOther(room, ws, rawPayload);
    }
  }

  private async handleSocketClose(
    room: CallRoom,
    role: 'scanner' | 'owner',
    ws: WebSocket
  ): Promise<void> {
    if (role === 'scanner' && room.scannerWs === ws) room.scannerWs = null;
    if (role === 'owner' && room.ownerWs === ws) room.ownerWs = null;
    if (room.closed) return;

    if (room.status === 'connected') {
      const durationSec = this.durationForRoom(room);
      room.status = 'ended';
      await this.updateAlertCallStatus(room.alertId, 'ended', durationSec);
      if (room.closed) return;
      const reason = 'peer_disconnected';
      this.send(room.scannerWs, { type: 'call-ended', reason });
      this.send(room.ownerWs, { type: 'call-ended', reason });
      this.destroyRoom(room, 1000, 'call-ended');
      return;
    }

    if (room.status === 'ringing' && role === 'scanner') {
      // Scanner hung up / closed the tab before it was answered.
      room.status = 'missed';
      await this.updateAlertCallStatus(room.alertId, 'missed');
      if (room.closed) return;
      this.destroyRoom(room, 1000, 'call-missed');
    }
  }

  close(): void {
    clearInterval(this.heartbeatTimer);
    this.detach();
    for (const room of this.rooms.values()) {
      if (room.ringTimer) clearTimeout(room.ringTimer);
      if (room.maxDurationTimer) clearTimeout(room.maxDurationTimer);
      for (const ws of [room.scannerWs, room.ownerWs]) {
        try {
          ws?.terminate();
        } catch {
          /* ignore */
        }
      }
      room.closed = true;
    }
    this.rooms.clear();
    try {
      this.wss.close();
    } catch {
      /* ignore */
    }
  }
}

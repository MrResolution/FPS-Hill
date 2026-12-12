/**
 * PeerSession.ts — Dual-channel WebRTC P2P session using PeerJS, with a
 * zero-signaling BroadcastChannel fallback (?localnet or localOnly: true)
 * for same-origin two-tab local testing.
 */
import Peer, { type DataConnection, type PeerJSOption } from 'peerjs';
import {
  isNetMessage,
  type NetAppMessage,
  type NetEventMessage,
  type NetMessage,
  type NetRole,
  type NetStateMessage,
  type NetStatus,
} from './protocol';

export const PEER_ID_PREFIX = 'fpshill-';
/** Unambiguous uppercase alphanumeric alphabet (excludes 0, O, 1, I). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;

const HEARTBEAT_INTERVAL_MS = 2000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15000;
const LOCAL_HANDSHAKE_RETRY_MS = 250;

export interface HostOptions {
  /** Optional explicit 6-char room code (defaults to a generated random code). */
  roomCode?: string;
  /** Force same-origin BroadcastChannel transport instead of PeerJS WebRTC. */
  localOnly?: boolean;
  /** Optional PeerJS signaling / ICE configuration overrides. */
  peerOptions?: PeerJSOption;
}

export interface JoinOptions {
  /** Force same-origin BroadcastChannel transport instead of PeerJS WebRTC. */
  localOnly?: boolean;
  /** Optional PeerJS signaling / ICE configuration overrides. */
  peerOptions?: PeerJSOption;
  /** Connection timeout in ms (default 15000). */
  timeoutMs?: number;
}

export interface PeerSessionHandlers {
  onMessage?: ((msg: NetAppMessage) => void) | null;
  onState?: ((msg: NetStateMessage) => void) | null;
  onEvent?: ((msg: NetEventMessage) => void) | null;
  onStatusChange?: ((status: NetStatus, errorMessage: string | null) => void) | null;
  onConnected?: ((role: NetRole, roomCode: string) => void) | null;
  onDisconnected?: ((reason: string) => void) | null;
  onPing?: ((pingMs: number | null) => void) | null;
}

interface LocalEnvelope {
  kind: 'handshake-syn' | 'handshake-ack' | 'msg' | 'bye';
  from: string;
  to?: string;
  channel?: 'reliable' | 'unreliable';
  data?: NetMessage;
}

export function generateRoomCode(length = ROOM_CODE_LENGTH): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    const idx = Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[idx];
  }
  return code;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^FPSHILL-/, '')
    .replace(/[^A-Z0-9]/g, '');
}

export function isLocalNetRequested(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).has('localnet');
  } catch {
    return false;
  }
}

export class PeerSession {
  private _role: NetRole = 'offline';
  private _status: NetStatus = 'disconnected';
  private _roomCode: string | null = null;
  private _pingMs: number | null = null;
  private _errorMessage: string | null = null;
  private _isLocalMode = false;

  private peer: Peer | null = null;
  private reliableConn: DataConnection | null = null;
  private unreliableConn: DataConnection | null = null;
  private remotePeerId: string | null = null;

  private localChannel: BroadcastChannel | null = null;
  private readonly localInstanceId = `tab-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
  private remoteLocalId: string | null = null;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private localHandshakeTimer: ReturnType<typeof setInterval> | null = null;

  /** Incremented on every reset/dispose to ignore stale async callbacks. */
  private sessionGen = 0;

  private handlers: PeerSessionHandlers = {};
  private statusListeners = new Set<(status: NetStatus, errorMessage: string | null) => void>();

  public get role(): NetRole {
    return this._role;
  }

  public get status(): NetStatus {
    return this._status;
  }

  public get roomCode(): string | null {
    return this._roomCode;
  }

  public get pingMs(): number | null {
    return this._pingMs;
  }

  public get errorMessage(): string | null {
    return this._errorMessage;
  }

  public get isLocalMode(): boolean {
    return this._isLocalMode;
  }

  public get isConnected(): boolean {
    return this._status === 'connected';
  }

  public setHandlers(handlers: Partial<PeerSessionHandlers>): void {
    Object.assign(this.handlers, handlers);
  }

  public clearHandlers(): void {
    this.handlers = {};
  }

  public setOnMessage(cb: PeerSessionHandlers['onMessage']): void {
    this.handlers.onMessage = cb;
  }

  public setOnState(cb: PeerSessionHandlers['onState']): void {
    this.handlers.onState = cb;
  }

  public setOnEvent(cb: PeerSessionHandlers['onEvent']): void {
    this.handlers.onEvent = cb;
  }

  public setOnStatusChange(cb: PeerSessionHandlers['onStatusChange']): void {
    this.handlers.onStatusChange = cb;
  }

  public setOnConnected(cb: PeerSessionHandlers['onConnected']): void {
    this.handlers.onConnected = cb;
  }

  public setOnDisconnected(cb: PeerSessionHandlers['onDisconnected']): void {
    this.handlers.onDisconnected = cb;
  }

  public setOnPing(cb: PeerSessionHandlers['onPing']): void {
    this.handlers.onPing = cb;
  }

  /** Multi-subscriber helper so both Engine and UI can observe status updates. */
  public subscribeStatus(listener: (status: NetStatus, errorMessage: string | null) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /**
   * Create and host a 2-player room. Resolves with the 6-char uppercase room code
   * once the host is listening for the guest connection.
   */
  public async host(options: HostOptions = {}): Promise<string> {
    this.teardownTransport();
    const gen = ++this.sessionGen;

    const explicitCode = options.roomCode ? normalizeRoomCode(options.roomCode) : null;
    if (explicitCode !== null && explicitCode.length !== ROOM_CODE_LENGTH) {
      const msg = `Room code must be ${ROOM_CODE_LENGTH} characters.`;
      this.setStatus('error', msg);
      throw new Error(msg);
    }

    const useLocal = options.localOnly ?? isLocalNetRequested();
    this._isLocalMode = useLocal;
    this._role = 'host';
    this._pingMs = null;

    if (useLocal) {
      const code = explicitCode ?? generateRoomCode();
      this._roomCode = code;
      this.setStatus('hosting', null);
      this.startLocalHost(code, gen);
      return code;
    }

    const maxAttempts = explicitCode ? 1 : 3;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (gen !== this.sessionGen) {
        throw new Error('Session cancelled.');
      }
      const code = explicitCode ?? generateRoomCode();
      this._roomCode = code;
      this.setStatus('hosting', null);

      try {
        await this.startPeerHost(code, options.peerOptions, gen);
        return code;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const isIdTaken = (err as { peerErrorType?: string })?.peerErrorType === 'unavailable-id';
        if (!isIdTaken || attempt === maxAttempts - 1) {
          if (gen === this.sessionGen) {
            this.teardownTransport();
            this.setStatus('error', lastError.message);
          }
          throw lastError;
        }
        this.teardownTransport();
      }
    }

    throw lastError ?? new Error('Failed to host session.');
  }

  /**
   * Join an existing 2-player room by 6-char room code. Resolves once the
   * reliable data channel is open and ready to exchange game messages.
   */
  public async join(code: string, options: JoinOptions = {}): Promise<void> {
    this.teardownTransport();
    const gen = ++this.sessionGen;

    const normalized = normalizeRoomCode(code);
    if (normalized.length !== ROOM_CODE_LENGTH) {
      const msg = `Enter a valid ${ROOM_CODE_LENGTH}-character room code.`;
      this._role = 'guest';
      this._roomCode = normalized || null;
      this.setStatus('error', msg);
      throw new Error(msg);
    }

    const useLocal = options.localOnly ?? isLocalNetRequested();
    const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    this._isLocalMode = useLocal;
    this._role = 'guest';
    this._roomCode = normalized;
    this._pingMs = null;
    this.setStatus('connecting', null);

    if (useLocal) {
      return this.startLocalGuest(normalized, timeoutMs, gen);
    }

    return this.startPeerGuest(normalized, options.peerOptions, timeoutMs, gen);
  }

  /**
   * Send high-rate state snapshots over the unreliable channel, transparently
   * falling back to the reliable channel if unreliable is not open yet.
   */
  public sendState(msg: NetStateMessage): boolean {
    if (this._status !== 'connected') return false;

    if (this._isLocalMode) {
      return this.postLocal({
        kind: 'msg',
        from: this.localInstanceId,
        to: this.remoteLocalId ?? undefined,
        channel: 'unreliable',
        data: msg,
      });
    }

    const conn = this.unreliableConn?.open ? this.unreliableConn : this.reliableConn;
    if (!conn || !conn.open) return false;
    try {
      conn.send(msg);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Send guaranteed-delivery events over the reliable channel.
   */
  public sendEvent(msg: NetEventMessage): boolean {
    if (this._status !== 'connected') return false;

    if (this._isLocalMode) {
      return this.postLocal({
        kind: 'msg',
        from: this.localInstanceId,
        to: this.remoteLocalId ?? undefined,
        channel: 'reliable',
        data: msg,
      });
    }

    const conn = this.reliableConn;
    if (!conn || !conn.open) return false;
    try {
      conn.send(msg);
      return true;
    } catch {
      return false;
    }
  }

  /** Close all connections, destroy PeerJS / BroadcastChannel, and reset state. */
  public dispose(): void {
    this.sessionGen++;
    if (this._isLocalMode && this.localChannel && this._status === 'connected') {
      this.postLocal({
        kind: 'bye',
        from: this.localInstanceId,
        to: this.remoteLocalId ?? undefined,
      });
    }
    this.teardownTransport();
    this._role = 'offline';
    this._roomCode = null;
    this._pingMs = null;
    this._isLocalMode = false;
    this.setStatus('disconnected', null);
  }

  // ==========================================================================
  // PeerJS Host & Guest Setup
  // ==========================================================================

  private startPeerHost(code: string, peerOptions: PeerJSOption | undefined, gen: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const peer = peerOptions ? new Peer(`${PEER_ID_PREFIX}${code}`, peerOptions) : new Peer(`${PEER_ID_PREFIX}${code}`);
      this.peer = peer;

      peer.on('open', () => {
        if (gen !== this.sessionGen) return;
        if (!settled) {
          settled = true;
          resolve(code);
        }
      });

      peer.on('connection', (conn) => {
        if (gen !== this.sessionGen) {
          conn.close();
          return;
        }
        this.handleHostIncomingConnection(conn, gen);
      });

      peer.on('disconnected', () => {
        if (gen !== this.sessionGen) return;
        if (!peer.destroyed && !this.reliableConn?.open) {
          try {
            peer.reconnect();
          } catch {
            // Ignore reconnect failures if peer is tearing down.
          }
        }
      });

      peer.on('error', (err) => {
        if (gen !== this.sessionGen) return;
        const message = this.formatPeerError(err.type, err.message);
        if (!settled) {
          settled = true;
          const wrapped = new Error(message) as Error & { peerErrorType?: string };
          wrapped.peerErrorType = err.type;
          reject(wrapped);
          return;
        }
        if (!this.reliableConn?.open) {
          this.stopHeartbeat();
          this.setStatus('error', message);
          this.handlers.onDisconnected?.(message);
        }
      });
    });
  }

  private handleHostIncomingConnection(conn: DataConnection, gen: number): void {
    // Only allow one remote guest at a time.
    if (this.remotePeerId && this.remotePeerId !== conn.peer && this.reliableConn?.open) {
      conn.close();
      return;
    }

    this.remotePeerId = conn.peer;

    if (conn.label === 'unreliable') {
      if (this.unreliableConn && this.unreliableConn !== conn) {
        try {
          this.unreliableConn.close();
        } catch {
          // Ignore close error on stale connection.
        }
      }
      this.unreliableConn = conn;
      conn.on('data', (data) => {
        if (gen !== this.sessionGen) return;
        this.handleIncomingData(data);
      });
      conn.on('close', () => {
        if (gen !== this.sessionGen) return;
        if (this.unreliableConn === conn) this.unreliableConn = null;
      });
      conn.on('error', () => {
        if (gen !== this.sessionGen) return;
        if (this.unreliableConn === conn) this.unreliableConn = null;
      });
      return;
    }

    // Primary reliable channel (or default fallback label).
    if (this.reliableConn && this.reliableConn !== conn) {
      try {
        this.reliableConn.close();
      } catch {
        // Ignore close error on stale connection.
      }
    }
    this.reliableConn = conn;

    const markConnected = () => {
      if (gen !== this.sessionGen || this.reliableConn !== conn) return;
      if (this._status !== 'connected') {
        this.setStatus('connected', null);
        this.startHeartbeat();
        this.handlers.onConnected?.('host', this._roomCode ?? '');
      }
    };

    if (conn.open) {
      markConnected();
    } else {
      conn.on('open', markConnected);
    }

    conn.on('data', (data) => {
      if (gen !== this.sessionGen) return;
      this.handleIncomingData(data);
    });

    conn.on('close', () => {
      if (gen !== this.sessionGen || this.reliableConn !== conn) return;
      this.reliableConn = null;
      if (this.unreliableConn) {
        try {
          this.unreliableConn.close();
        } catch {
          // Ignore
        }
        this.unreliableConn = null;
      }
      this.remotePeerId = null;
      this.stopHeartbeat();
      this.updatePing(null);

      if (this.peer && !this.peer.destroyed) {
        this.setStatus('hosting', null);
      } else {
        this.setStatus('disconnected', null);
      }
      this.handlers.onDisconnected?.('Guest left the match.');
    });

    conn.on('error', (err) => {
      if (gen !== this.sessionGen || this.reliableConn !== conn) return;
      const msg = this.formatPeerError(err.type, err.message);
      this.setStatus('error', msg);
    });
  }

  private startPeerGuest(
    code: string,
    peerOptions: PeerJSOption | undefined,
    timeoutMs: number,
    gen: number
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (message: string) => {
        if (settled || gen !== this.sessionGen) return;
        settled = true;
        this.teardownTransport();
        this.setStatus('error', message);
        reject(new Error(message));
      };

      this.connectTimeoutTimer = setTimeout(() => {
        fail('Connection timed out. Verify the room code and host availability.');
      }, timeoutMs);

      const peer = peerOptions ? new Peer(peerOptions) : new Peer();
      this.peer = peer;

      peer.on('open', () => {
        if (gen !== this.sessionGen) return;

        const hostPeerId = `${PEER_ID_PREFIX}${code}`;
        const rel = peer.connect(hostPeerId, {
          label: 'reliable',
          reliable: true,
          serialization: 'json',
        });
        const unrel = peer.connect(hostPeerId, {
          label: 'unreliable',
          reliable: false,
          serialization: 'json',
        });

        this.reliableConn = rel;
        this.unreliableConn = unrel;
        this.remotePeerId = hostPeerId;

        const handleRelOpen = () => {
          if (gen !== this.sessionGen || settled) return;
          settled = true;
          this.clearConnectTimeout();
          this.setStatus('connected', null);
          this.startHeartbeat();
          this.handlers.onConnected?.('guest', code);
          resolve();
        };

        if (rel.open) {
          handleRelOpen();
        } else {
          rel.on('open', handleRelOpen);
        }

        rel.on('data', (data) => {
          if (gen !== this.sessionGen) return;
          this.handleIncomingData(data);
        });

        rel.on('close', () => {
          if (gen !== this.sessionGen) return;
          if (!settled) {
            fail('Host closed the connection.');
            return;
          }
          this.stopHeartbeat();
          this.updatePing(null);
          this.reliableConn = null;
          this.unreliableConn = null;
          this.setStatus('disconnected', null);
          this.handlers.onDisconnected?.('Disconnected from host.');
        });

        rel.on('error', (err) => {
          if (gen !== this.sessionGen) return;
          const msg = this.formatPeerError(err.type, err.message);
          if (!settled) {
            fail(msg);
          } else {
            this.setStatus('error', msg);
            this.handlers.onDisconnected?.(msg);
          }
        });

        unrel.on('data', (data) => {
          if (gen !== this.sessionGen) return;
          this.handleIncomingData(data);
        });

        unrel.on('close', () => {
          if (gen !== this.sessionGen) return;
          if (this.unreliableConn === unrel) this.unreliableConn = null;
        });

        unrel.on('error', () => {
          if (gen !== this.sessionGen) return;
          if (this.unreliableConn === unrel) this.unreliableConn = null;
        });
      });

      peer.on('error', (err) => {
        if (gen !== this.sessionGen) return;
        const msg = this.formatPeerError(err.type, err.message);
        if (!settled) {
          fail(msg);
        } else if (!this.reliableConn?.open) {
          this.stopHeartbeat();
          this.setStatus('error', msg);
          this.handlers.onDisconnected?.(msg);
        }
      });
    });
  }

  // ==========================================================================
  // Local BroadcastChannel Transport (?localnet / localOnly)
  // ==========================================================================

  private startLocalHost(code: string, gen: number): void {
    if (typeof BroadcastChannel === 'undefined') {
      const msg = 'BroadcastChannel is not available in this environment.';
      this.setStatus('error', msg);
      throw new Error(msg);
    }

    const ch = new BroadcastChannel(`${PEER_ID_PREFIX}net-${code}`);
    this.localChannel = ch;

    ch.onmessage = (event: MessageEvent<LocalEnvelope>) => {
      if (gen !== this.sessionGen) return;
      const env = event.data;
      if (!env || env.from === this.localInstanceId) return;

      if (env.kind === 'handshake-syn') {
        if (this.remoteLocalId && this.remoteLocalId !== env.from && this._status === 'connected') {
          return;
        }
        this.remoteLocalId = env.from;
        this.postLocal({
          kind: 'handshake-ack',
          from: this.localInstanceId,
          to: env.from,
        });
        if (this._status !== 'connected') {
          this.setStatus('connected', null);
          this.startHeartbeat();
          this.handlers.onConnected?.('host', code);
        }
        return;
      }

      if (env.kind === 'bye' && env.from === this.remoteLocalId) {
        this.remoteLocalId = null;
        this.stopHeartbeat();
        this.updatePing(null);
        this.setStatus('hosting', null);
        this.handlers.onDisconnected?.('Guest left the local session.');
        return;
      }

      if (env.kind === 'msg' && env.from === this.remoteLocalId && env.data !== undefined) {
        this.handleIncomingData(env.data);
      }
    };
  }

  private startLocalGuest(code: string, timeoutMs: number, gen: number): Promise<void> {
    if (typeof BroadcastChannel === 'undefined') {
      const msg = 'BroadcastChannel is not available in this environment.';
      this.setStatus('error', msg);
      return Promise.reject(new Error(msg));
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const ch = new BroadcastChannel(`${PEER_ID_PREFIX}net-${code}`);
      this.localChannel = ch;

      const fail = (message: string) => {
        if (settled || gen !== this.sessionGen) return;
        settled = true;
        this.teardownTransport();
        this.setStatus('error', message);
        reject(new Error(message));
      };

      this.connectTimeoutTimer = setTimeout(() => {
        fail('No local host tab responded for that room code.');
      }, timeoutMs);

      ch.onmessage = (event: MessageEvent<LocalEnvelope>) => {
        if (gen !== this.sessionGen) return;
        const env = event.data;
        if (!env || env.from === this.localInstanceId) return;

        if (env.kind === 'handshake-ack' && env.to === this.localInstanceId) {
          if (!settled) {
            settled = true;
            this.clearConnectTimeout();
            this.clearLocalHandshake();
            this.remoteLocalId = env.from;
            this.setStatus('connected', null);
            this.startHeartbeat();
            this.handlers.onConnected?.('guest', code);
            resolve();
          }
          return;
        }

        if (env.kind === 'bye' && env.from === this.remoteLocalId) {
          this.remoteLocalId = null;
          this.stopHeartbeat();
          this.updatePing(null);
          this.setStatus('disconnected', null);
          this.handlers.onDisconnected?.('Host closed the local session.');
          return;
        }

        if (env.kind === 'msg' && env.from === this.remoteLocalId && env.data !== undefined) {
          this.handleIncomingData(env.data);
        }
      };

      const sendSyn = () => {
        if (gen !== this.sessionGen || settled) return;
        this.postLocal({
          kind: 'handshake-syn',
          from: this.localInstanceId,
        });
      };

      sendSyn();
      this.localHandshakeTimer = setInterval(sendSyn, LOCAL_HANDSHAKE_RETRY_MS);
    });
  }

  private postLocal(env: LocalEnvelope): boolean {
    if (!this.localChannel) return false;
    try {
      this.localChannel.postMessage(env);
      return true;
    } catch {
      return false;
    }
  }

  // ==========================================================================
  // Message Dispatch & Heartbeat
  // ==========================================================================

  private handleIncomingData(raw: unknown): void {
    if (!isNetMessage(raw)) return;

    if (raw.kind === 'ping') {
      this.sendEvent({ kind: 'pong', t: raw.t });
      return;
    }

    if (raw.kind === 'pong') {
      const rtt = Math.max(0, Math.round(performance.now() - raw.t));
      this.updatePing(rtt);
      return;
    }

    if (raw.kind === 'pState' || raw.kind === 'eState') {
      this.handlers.onState?.(raw);
      this.handlers.onMessage?.(raw);
      return;
    }

    this.handlers.onEvent?.(raw);
    this.handlers.onMessage?.(raw);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const sendPing = () => {
      if (this._status === 'connected') {
        this.sendEvent({ kind: 'ping', t: performance.now() });
      }
    };
    sendPing();
    this.heartbeatTimer = setInterval(sendPing, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
  }

  private clearLocalHandshake(): void {
    if (this.localHandshakeTimer !== null) {
      clearInterval(this.localHandshakeTimer);
      this.localHandshakeTimer = null;
    }
  }

  private teardownTransport(): void {
    this.stopHeartbeat();
    this.clearConnectTimeout();
    this.clearLocalHandshake();

    if (this.reliableConn) {
      try {
        this.reliableConn.close();
      } catch {
        // Ignore
      }
      this.reliableConn = null;
    }
    if (this.unreliableConn) {
      try {
        this.unreliableConn.close();
      } catch {
        // Ignore
      }
      this.unreliableConn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
    if (this.localChannel) {
      try {
        this.localChannel.close();
      } catch {
        // Ignore
      }
      this.localChannel = null;
    }

    this.remotePeerId = null;
    this.remoteLocalId = null;
  }

  private setStatus(status: NetStatus, errorMessage: string | null): void {
    this._status = status;
    this._errorMessage = errorMessage;
    this.handlers.onStatusChange?.(status, errorMessage);
    for (const listener of this.statusListeners) {
      listener(status, errorMessage);
    }
  }

  private updatePing(pingMs: number | null): void {
    this._pingMs = pingMs;
    this.handlers.onPing?.(pingMs);
  }

  private formatPeerError(type: string | undefined, fallback: string): string {
    switch (type) {
      case 'peer-unavailable':
        return 'Room not found or host is offline.';
      case 'unavailable-id':
        return 'Room code is already in use.';
      case 'browser-incompatible':
        return 'WebRTC is not supported in this browser.';
      case 'network':
      case 'server-error':
      case 'socket-error':
      case 'socket-closed':
        return 'Signaling server connection failed.';
      default:
        return fallback || 'Peer connection error.';
    }
  }
}

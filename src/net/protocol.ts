/**
 * protocol.ts — Dual-mode 2-player networking types and message protocol.
 *
 * Shared by PeerSession, FpsEngine, RemotePlayer, and React UI overlays.
 * Keep this file free of Three.js / DOM / PeerJS runtime dependencies.
 */

export type GameMode = 'SOLO' | 'COOP_WAVES' | 'PVP_1V1';
export type NetRole = 'offline' | 'host' | 'guest';
export type NetStatus = 'disconnected' | 'hosting' | 'connecting' | 'connected' | 'error';

export type NetEnemyRole = 'rifleman' | 'assault' | 'flanker';
export type NetEnemyStateKind = 'CHASING' | 'DYING' | 'DEAD';
export type NetEnemyAIState = 'ADVANCE' | 'ENGAGE' | 'COVER' | 'RELOAD' | 'SEARCH';

/** High-rate player state snapshot sent over the unreliable channel (20-30 Hz). */
export interface NetPlayerState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vx: number;
  vz: number;
  isSprinting: boolean;
  isGrounded: boolean;
  adsBlend: number;
  isReloading: boolean;
  reloadProgress: number;
  hp: number;
  deaths: number;
  kills: number;
  headshots: number;
  score: number;
  alive: boolean;
  /** Seconds of spawn protection remaining (0 = none). */
  spawnProtection: number;
}

/** Authoritative enemy snapshot broadcast from Host to Guest in COOP_WAVES. */
export interface NetEnemyState {
  id: number;
  role: NetEnemyRole;
  skill: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  state: NetEnemyStateKind;
  aiState: NetEnemyAIState;
  crouchAmt: number;
  aimWanted: number;
  reloadProgress: number;
}

/** Synced pickup item state for Host -> Guest synchronization. */
export interface NetPickupItem {
  id: number;
  type: 'health' | 'ammo';
  x: number;
  y: number;
  z: number;
  active: boolean;
}

/** Unreliable-channel high-frequency state messages. */
export type NetStateMessage =
  | {
      kind: 'pState';
      state: NetPlayerState;
    }
  | {
      kind: 'eState';
      wave: number;
      enemiesRemaining: number;
      enemies: NetEnemyState[];
    };

/** Reliable-channel gameplay, lifecycle, and heartbeat messages. */
export type NetEventMessage =
  | {
      kind: 'hello';
      mode: GameMode;
      seed: number;
      targetKills: number;
      wave: number;
      hostName?: string;
    }
  | {
      kind: 'shotFired';
      fromX: number;
      fromY: number;
      fromZ: number;
      toX: number;
      toY: number;
      toZ: number;
      source: 'player' | 'enemy';
      enemyId?: number;
    }
  | {
      kind: 'playerHit';
      damage: number;
      isHeadshot: boolean;
      attackerX: number;
      attackerY: number;
      attackerZ: number;
      killerRole?: string;
    }
  | {
      kind: 'playerRespawn';
      x: number;
      y: number;
      z: number;
    }
  | {
      kind: 'enemyHit';
      enemyId: number;
      damage: number;
      isHeadshot: boolean;
      fromX: number;
      fromY: number;
      fromZ: number;
    }
  | {
      kind: 'enemyKilled';
      enemyId: number;
      isHeadshot: boolean;
      points: number;
      killerRole: 'host' | 'guest';
    }
  | {
      kind: 'waveBanner';
      wave: number;
      bannerText: string;
    }
  | {
      kind: 'pickupSync';
      pickups: NetPickupItem[];
    }
  | {
      kind: 'pickupClaim';
      pickupId: number;
      type: 'health' | 'ammo';
    }
  | {
      kind: 'matchEnd';
      winner: 'host' | 'guest' | 'draw' | 'coop_defeat';
      hostKills: number;
      guestKills: number;
      hostDeaths: number;
      guestDeaths: number;
      wave: number;
    }
  | {
      kind: 'rematch';
      mode: GameMode;
      seed: number;
      targetKills: number;
    }
  | {
      kind: 'ping';
      t: number;
    }
  | {
      kind: 'pong';
      t: number;
    };

export type NetMessage = NetStateMessage | NetEventMessage;

/** Application-level messages (everything except internal ping/pong heartbeats). */
export type NetAppEventMessage = Exclude<NetEventMessage, { kind: 'ping' | 'pong' }>;
export type NetAppMessage = NetStateMessage | NetAppEventMessage;

const STATE_KINDS = new Set<string>(['pState', 'eState']);
const EVENT_KINDS = new Set<string>([
  'hello',
  'shotFired',
  'playerHit',
  'playerRespawn',
  'enemyHit',
  'enemyKilled',
  'waveBanner',
  'pickupSync',
  'pickupClaim',
  'matchEnd',
  'rematch',
  'ping',
  'pong',
]);

export function isNetStateMessage(msg: unknown): msg is NetStateMessage {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'kind' in msg &&
    typeof (msg as { kind: unknown }).kind === 'string' &&
    STATE_KINDS.has((msg as { kind: string }).kind)
  );
}

export function isNetEventMessage(msg: unknown): msg is NetEventMessage {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    'kind' in msg &&
    typeof (msg as { kind: unknown }).kind === 'string' &&
    EVENT_KINDS.has((msg as { kind: string }).kind)
  );
}

export function isNetMessage(msg: unknown): msg is NetMessage {
  return isNetStateMessage(msg) || isNetEventMessage(msg);
}

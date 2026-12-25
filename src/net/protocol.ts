import type { BiomeId } from '../sim/biomes';
import type { RaceEvent, RosterEntry } from '../sim/director';
import { ITEMS, type Avalanche, type Ball, type BallKind } from '../sim/items';
import { STATE_BYTES, parseState, writeState, type RiderState } from '../sim/state';

export interface LobbyPlayer { id: string; name: string; outfit: number; host: boolean; ping: number }
export interface LobbySettings { biome: BiomeId | 'random'; seed: number; bots: boolean; skill: number }
export type Phase = 'lobby' | 'loading' | 'racing' | 'results';
export interface LobbyState { code: string; players: LobbyPlayer[]; settings: LobbySettings; phase: Phase }
export interface RaceSetup { biome: BiomeId; seed: number; roster: RosterEntry[]; raceId: number }

export type HostMsg =
  | { t: 'welcome'; id: string; version: number }
  | { t: 'refused'; why: string }
  | { t: 'lobby'; lobby: LobbyState }
  | { t: 'race'; setup: RaceSetup }
  | { t: 'go' }
  | { t: 'ev'; events: RaceEvent[] }
  | { t: 'pong'; c: number; h: number };
export type ClientMsg =
  | { t: 'hello'; name: string; outfit: number; version: number }
  | { t: 'profile'; name: string; outfit: number }
  | { t: 'loaded'; raceId: number }
  | { t: 'use'; aim: number }
  | { t: 'ping'; c: number };

export interface Snapshot { time: number; order: number[]; riders: RiderState[]; balls: SnapBall[]; avalanches: SnapAvalanche[] }
export type SnapBall = Pick<Ball, 'id' | 'kind' | 'owner' | 'target' | 'x' | 'y' | 'z' | 'lock'>;
export type SnapAvalanche = Pick<Avalanche, 'id' | 'owner' | 'd' | 'speed' | 'age' | 'life'>;

const KINDS: BallKind[] = ['green', 'red', 'blue'];
export function encodeState(s: RiderState): ArrayBuffer {
  const b = new ArrayBuffer(STATE_BYTES);
  writeState(new DataView(b), 0, s);
  return b;
}
export function decodeState(b: ArrayBuffer): RiderState | null {
  return b.byteLength === STATE_BYTES ? parseState(new DataView(b), 0) : null;
}
export function encodeSnapshot(s: Snapshot): ArrayBuffer {
  const nb = Math.min(s.balls.length, 40);
  const na = Math.min(s.avalanches.length, 8);
  const b = new ArrayBuffer(16 + s.riders.length * STATE_BYTES + nb * 22 + na * 20);
  const v = new DataView(b);
  v.setFloat32(0, s.time, true);
  v.setUint8(4, s.riders.length);
  v.setUint8(5, nb);
  v.setUint8(6, na);
  for (let i = 0; i < 8; i++) v.setUint8(8 + i, s.order[i] ?? 255);
  let o = 16;
  for (const r of s.riders) {
    writeState(v, o, r);
    o += STATE_BYTES;
  }
  for (let i = 0; i < nb; i++) {
    const q = s.balls[i];
    v.setUint16(o, q.id, true);
    v.setUint8(o + 2, KINDS.indexOf(q.kind));
    v.setUint8(o + 3, q.owner);
    v.setInt8(o + 4, q.target);
    v.setFloat32(o + 6, q.x, true);
    v.setFloat32(o + 10, q.y, true);
    v.setFloat32(o + 14, q.z, true);
    v.setFloat32(o + 18, q.lock, true);
    o += 22;
  }
  for (let i = 0; i < na; i++) {
    const a = s.avalanches[i];
    v.setUint16(o, a.id, true);
    v.setUint8(o + 2, a.owner);
    v.setFloat32(o + 4, a.d, true);
    v.setFloat32(o + 8, a.speed, true);
    v.setFloat32(o + 12, a.age, true);
    v.setFloat32(o + 16, a.life, true);
    o += 20;
  }
  return b;
}
export function decodeSnapshot(b: ArrayBuffer): Snapshot | null {
  if (b.byteLength < 16) return null;
  const v = new DataView(b);
  const n = v.getUint8(4);
  const nb = v.getUint8(5);
  const na = v.getUint8(6);
  if (b.byteLength !== 16 + n * STATE_BYTES + nb * 22 + na * 20) return null;
  const s: Snapshot = { time: v.getFloat32(0, true), order: [], riders: [], balls: [], avalanches: [] };
  for (let i = 0; i < 8; i++) if (v.getUint8(8 + i) < 255) s.order.push(v.getUint8(8 + i));
  let o = 16;
  for (let i = 0; i < n; i++, o += STATE_BYTES) s.riders.push(parseState(v, o));
  for (let i = 0; i < nb; i++, o += 22)
    s.balls.push({
      id: v.getUint16(o, true), kind: KINDS[v.getUint8(o + 2)] ?? 'green', owner: v.getUint8(o + 3), target: v.getInt8(o + 4),
      x: v.getFloat32(o + 6, true), y: v.getFloat32(o + 10, true), z: v.getFloat32(o + 14, true), lock: v.getFloat32(o + 18, true),
    });
  for (let i = 0; i < na; i++, o += 20)
    s.avalanches.push({
      id: v.getUint16(o, true), owner: v.getUint8(o + 2), d: v.getFloat32(o + 4, true), speed: v.getFloat32(o + 8, true),
      age: v.getFloat32(o + 12, true), life: v.getFloat32(o + 16, true),
    });
  return s;
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
export function makeCode(): string {
  const r = crypto.getRandomValues(new Uint32Array(5));
  return [...r].map((x) => ALPHABET[x % ALPHABET.length]).join('');
}
export const cleanCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
export const cleanName = (s: unknown) => (typeof s === 'string' ? s.replace(/[\p{C}]/gu, '').trim().slice(0, 14) : '') || 'Rider';
export const itemName = (i: number) => ITEMS[i] ?? 'none';

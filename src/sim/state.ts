import { Mode, type Rider } from './rider';

/** Everything other machines need to draw a rider and test hits against it. */
export interface RiderState {
  slot: number;
  t: number; // race clock, seconds
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  qx: number; qy: number; qz: number; qw: number;
  yaw: number;
  mode: Mode;
  flags: number;
  edge: number; load: number; tuck: number; brake: number;
  crashSpin: number;
  grab: number;
  boost: number;
  score: number;
  live: number;
  item: number; // index into ITEMS, filled in by the host
}
export const enum F {
  Switch = 1, Boosting = 2, Shield = 4, Yeti = 8, Surf = 16, Invuln = 32, Slip = 64, BigAir = 128, Finished = 256, Cocoa = 512,
}
export const blankState = (slot: number): RiderState => ({
  slot, t: -1e9, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, yaw: 0, mode: Mode.Ride, flags: 0,
  edge: 0, load: 0, tuck: 0, brake: 0, crashSpin: 0, grab: 0, boost: 0, score: 0, live: 0, item: 0,
});
export function readRider(r: Rider, s: RiderState, t: number, finished: boolean): RiderState {
  s.t = t;
  s.x = r.pos.x; s.y = r.pos.y; s.z = r.pos.z;
  s.vx = r.vel.x; s.vy = r.vel.y; s.vz = r.vel.z;
  s.qx = r.q.x; s.qy = r.q.y; s.qz = r.q.z; s.qw = r.q.w;
  s.yaw = r.mode === Mode.Air || r.mode === Mode.Grind ? Math.atan2(r.vel.x, -r.vel.z) : r.yaw + (r.switchStance ? Math.PI : 0);
  s.mode = r.mode;
  s.flags =
    (r.switchStance ? F.Switch : 0) | (r.boosting ? F.Boosting : 0) | (r.shieldT > 0 ? F.Shield : 0) | (r.yetiT > 0 ? F.Yeti : 0) |
    (r.surfT > 0 ? F.Surf : 0) | (r.invulnT > 0 ? F.Invuln : 0) | (r.slipT > 0 ? F.Slip : 0) | (r.bigAir && r.mode === Mode.Air ? F.BigAir : 0) |
    (finished ? F.Finished : 0) | (r.cocoaT > 0 ? F.Cocoa : 0);
  s.edge = r.edge; s.load = r.load; s.tuck = r.tuck; s.brake = r.brake;
  s.crashSpin = r.crashSpin;
  s.grab = r.grab;
  s.boost = r.boost;
  s.score = r.score;
  s.live = r.livePoints;
  return s;
}

/** 54 bytes per rider, little endian. */
export const STATE_BYTES = 54;
const i8 = (v: number) => Math.max(-127, Math.min(127, Math.round(v * 100)));
const i16 = (v: number, k: number) => Math.max(-32767, Math.min(32767, Math.round(v * k)));
export function writeState(v: DataView, o: number, s: RiderState) {
  v.setUint8(o, s.slot);
  v.setUint8(o + 1, s.mode | (s.grab << 4));
  v.setFloat32(o + 2, s.t, true);
  v.setFloat32(o + 6, s.x, true);
  v.setFloat32(o + 10, s.y, true);
  v.setFloat32(o + 14, s.z, true);
  v.setInt16(o + 18, i16(s.vx, 200), true);
  v.setInt16(o + 20, i16(s.vy, 200), true);
  v.setInt16(o + 22, i16(s.vz, 200), true);
  v.setInt16(o + 24, i16(s.qx, 32767), true);
  v.setInt16(o + 26, i16(s.qy, 32767), true);
  v.setInt16(o + 28, i16(s.qz, 32767), true);
  v.setInt16(o + 30, i16(s.qw, 32767), true);
  v.setInt16(o + 32, i16(Math.atan2(Math.sin(s.yaw), Math.cos(s.yaw)), 10000), true);
  v.setUint16(o + 34, s.flags, true);
  v.setInt8(o + 36, i8(s.edge));
  v.setInt8(o + 37, i8(s.load));
  v.setInt8(o + 38, i8(s.tuck));
  v.setInt8(o + 39, i8(s.brake));
  v.setInt8(o + 40, i8(s.boost));
  v.setUint8(o + 41, s.item);
  v.setFloat32(o + 42, s.crashSpin, true);
  v.setUint32(o + 46, Math.max(0, Math.round(s.score)), true);
  v.setUint32(o + 50, Math.max(0, Math.round(s.live)), true);
}
export function parseState(v: DataView, o: number): RiderState {
  return {
    slot: v.getUint8(o), mode: (v.getUint8(o + 1) & 15) as Mode, grab: v.getUint8(o + 1) >> 4, t: v.getFloat32(o + 2, true),
    x: v.getFloat32(o + 6, true), y: v.getFloat32(o + 10, true), z: v.getFloat32(o + 14, true),
    vx: v.getInt16(o + 18, true) / 200, vy: v.getInt16(o + 20, true) / 200, vz: v.getInt16(o + 22, true) / 200,
    qx: v.getInt16(o + 24, true) / 32767, qy: v.getInt16(o + 26, true) / 32767, qz: v.getInt16(o + 28, true) / 32767, qw: v.getInt16(o + 30, true) / 32767,
    yaw: v.getInt16(o + 32, true) / 10000, flags: v.getUint16(o + 34, true),
    edge: v.getInt8(o + 36) / 100, load: v.getInt8(o + 37) / 100, tuck: v.getInt8(o + 38) / 100, brake: v.getInt8(o + 39) / 100,
    boost: v.getInt8(o + 40) / 100, item: v.getUint8(o + 41), crashSpin: v.getFloat32(o + 42, true),
    score: v.getUint32(o + 46, true), live: v.getUint32(o + 50, true),
  };
}
/** Late packets are dropped, but a clock that jumped well back is a new timeline to follow. */
export const isStale = (t: number, last: number) => t < last && t > last - 1;
export const stateIsSane = (s: RiderState) =>
  Number.isFinite(s.x + s.y + s.z + s.t + s.crashSpin) && Math.abs(s.x) < 1e5 && Math.abs(s.y) < 1e4 && Math.abs(s.z) < 1e4;

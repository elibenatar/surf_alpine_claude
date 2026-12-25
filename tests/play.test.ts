import { describe, expect, it } from 'vitest';
import { cleanCode, decodeSnapshot, decodeState, encodeSnapshot, encodeState, makeCode } from '../src/net/protocol';
import { Course } from '../src/sim/course';
import { Director } from '../src/sim/director';
import { BLUE_DODGE_POINTS, ItemWorld, itemOdds, type Target } from '../src/sim/items';
import { Mode, Rider, noInput } from '../src/sim/rider';
import { F, blankState, readRider } from '../src/sim/state';

const course = new Course('alpine', 5);
const target = (slot: number, d: number, u = 0, over: Partial<Target> = {}): Target => {
  const { x, z } = course.toWorld(d, u);
  const y = course.heightAt(x, z);
  return { slot, x, y, z, px: x, py: y, pz: z, vx: 0, vz: -20, yaw: course.heading(d), live: 0, untouchable: false, racing: true, rank: slot, ...over } as Target;
};
const run = (w: ItemWorld, riders: Target[], secs: number) => {
  for (let i = 0; i < secs * 60; i++) {
    // Targets really travel at the velocity they report; reds aim ahead of them.
    for (const r of riders) {
      r.px = r.x;
      r.py = r.y;
      r.pz = r.z;
      r.x += r.vx / 60;
      r.z += r.vz / 60;
      r.y = course.heightAt(r.x, r.z);
    }
    w.step(1 / 60, riders, () => false);
  }
  return w.events;
};

describe('snowballs', () => {
  it('red homes in on the rider one place ahead', () => {
    const w = new ItemWorld(course);
    const a = target(0, 150, 3);
    const b = target(1, 100, -3);
    w.use('red', b, 1, [a, b]);
    expect(run(w, [a, b], 5)).toContainEqual(expect.objectContaining({ t: 'hit', slot: 0, by: 1, cause: 'red' }));
  });
  it('green stops on a dropped item instead of its victim', () => {
    const w = new ItemWorld(course);
    const a = target(0, 122, 0, { vz: 0 });
    const b = target(1, 100, 0, { vz: 0 });
    w.use('fake', a, -1, [a, b]);
    w.use('green', b, 1, [a, b]);
    const ev = run(w, [a, b], 1.2);
    expect(ev).toContainEqual(expect.objectContaining({ t: 'hazardGone' }));
    expect(ev.filter((e) => e.t === 'hit' && e.slot === 0)).toHaveLength(0);
  });
  it.each([[0, 'hit'], [BLUE_DODGE_POINTS + 20, 'dodged']] as const)('blue on a leader worth %i trick points: %s', (live, outcome) => {
    const w = new ItemWorld(course);
    const a = target(0, 220, 0, { live, rank: 0 });
    const b = target(1, 60, 0, { rank: 1 });
    w.use('blue', b, 1, [a, b]);
    const ev = run(w, [a, b], 14);
    expect(ev.some((e) => e.t === 'lock' && e.slot === 0)).toBe(true);
    expect(ev.some((e) => e.t === outcome && e.slot === 0)).toBe(true);
    expect(ev.some((e) => e.t === (outcome === 'hit' ? 'dodged' : 'hit') && e.slot === 0)).toBe(false);
  });
});

describe('riding', () => {
  const ride = (secs: number, drive: (r: Rider, t: number, i: ReturnType<typeof noInput>) => void, d = 10) => {
    const r = new Rider(course);
    r.place(d, 0, 12);
    const i = noInput();
    for (let t = 0; t < secs; t += 1 / 120) {
      drive(r, t, i);
      r.step(i);
    }
    return r;
  };
  it('steers right with positive input and left with negative', () => {
    const u = (s: number) => {
      const r = ride(1.2, (_, __, i) => (i.steer = s));
      return r.pos.x - course.centerX(r.d);
    };
    expect(u(1)).toBeGreaterThan(2);
    expect(u(-1)).toBeLessThan(-2);
  });
  it('tucking is faster than standing, braking is slower', () => {
    const v = (p: number) => ride(5, (r, _, i) => {
      i.pitch = p;
      i.steer = Math.max(-1, Math.min(1, (course.centerX(r.d + 15) - r.pos.x) / 12));
    }).vel.length();
    expect(v(1)).toBeGreaterThan(v(0));
    expect(v(0)).toBeGreaterThan(v(-1) + 4);
  });
  it('a spin off a jump scores when landed and fills boost', () => {
    let points = 0;
    const r = ride(6, (q, t, i) => {
      if (t < 0.01) q.boost = 0;
      i.jump = q.mode === Mode.Ride && points === 0 && t % 1.2 > 0.3;
      i.steer = q.mode === Mode.Air ? 1 : 0;
      for (const e of q.events) if (e.t === 'land' && e.trick) points += e.trick.points;
      q.events.length = 0;
    });
    expect(points).toBeGreaterThan(0);
    expect(r.score).toBeGreaterThanOrEqual(points);
    expect(r.boost).toBeGreaterThan(0);
  });
});

describe('protocol', () => {
  it('round-trips rider state and snapshots', () => {
    const r = new Rider(course);
    r.place(321, 4, 25);
    r.shieldT = 3;
    const s = readRider(r, blankState(6), 12.5, false);
    const back = decodeState(encodeState(s))!;
    expect(back.slot).toBe(6);
    expect(back.z).toBeCloseTo(s.z, 1);
    expect(back.vz).toBeCloseTo(s.vz, 1);
    expect(back.flags & F.Shield).toBeTruthy();
    const snap = decodeSnapshot(encodeSnapshot({
      time: 12.5, order: [6, 0], riders: [s, blankState(0)], balls: [{ id: 9, kind: 'red', owner: 0, target: 6, x: 1, y: 2, z: -3, lock: 0 }],
      avalanches: [{ id: 3, owner: 0, d: 200, speed: 30, age: 1, life: 9 }],
    }))!;
    expect(snap.riders).toHaveLength(2);
    expect(snap.order.slice(0, 2)).toEqual([6, 0]);
    expect(snap.balls[0]).toMatchObject({ id: 9, kind: 'red', target: 6 });
    expect(snap.avalanches[0].d).toBeCloseTo(200, 1);
  });
  it('rejects packets of the wrong size', () => {
    expect(decodeState(new ArrayBuffer(10))).toBeNull();
    expect(decodeSnapshot(new ArrayBuffer(3))).toBeNull();
  });
  it('codes survive being typed sloppily', () => {
    const c = makeCode();
    expect(c).toHaveLength(5);
    expect(cleanCode(` ${c.toLowerCase()} `)).toBe(c);
  });
});

it('strong catch-up items never go to the leader', () => {
  const lead = Object.fromEntries(itemOdds(0)) as Record<string, number>;
  const last = Object.fromEntries(itemOdds(1)) as Record<string, number>;
  expect(lead.yeti ?? 0).toBe(0);
  expect(lead.blue ?? 0).toBe(0);
  expect(last.yeti).toBeGreaterThan(0);
});

it('drops late updates but follows a rider whose clock was wound back', () => {
  const D = new Director(course, [{ slot: 0, id: 'p', name: 'P', bot: false, outfit: 0, skill: 0.5 }], 3);
  const send = (t: number, z: number) => D.receive({ ...blankState(0), t, z });
  send(58, -800);
  send(57.95, -790);
  expect(D.entries[0].st.z).toBe(-800);
  send(43, -850);
  expect(D.entries[0].st.z).toBe(-850);
});

it('a bot takes over when a player leaves', () => {
  const D = new Director(course, [{ slot: 0, id: 'p', name: 'P', bot: false, outfit: 0, skill: 0.5 }], 3);
  for (let i = 0; i < 60 * 6; i++) D.tick();
  const d0 = -D.entries[0].st.z;
  D.takeOver(0);
  for (let i = 0; i < 60 * 6; i++) D.tick();
  expect(-D.entries[0].st.z).toBeGreaterThan(d0 + 40);
});

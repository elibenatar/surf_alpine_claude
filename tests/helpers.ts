import type { BiomeId } from '../src/sim/biomes';
import { Course } from '../src/sim/course';
import { Director, type RaceEvent } from '../src/sim/director';

/** Runs an all-bot race to its results and tallies what happened. */
export function botRace(biome: BiomeId, seed: number) {
  const course = new Course(biome, seed);
  const D = new Director(course, Array.from({ length: 8 }, (_, i) => ({ slot: i, id: `b${i}`, name: `B${i}`, bot: true, outfit: i, skill: 0.3 + 0.1 * i })), seed);
  const seen = new Map<string, number>();
  let steps = 0;
  let last: RaceEvent[] = [];
  while (!D.done && steps++ < 60 * 320) {
    D.tick();
    for (const e of D.events) seen.set(e.t, (seen.get(e.t) ?? 0) + 1);
    last = D.events.splice(0);
  }
  return { D, seen, rows: D.results(), last };
}

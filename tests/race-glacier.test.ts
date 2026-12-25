import { expect, it } from 'vitest';
import { botRace } from './helpers';

it.each(['glacier', 'redrock'] as const)('eight bots finish a full race on %s', (biome) => {
  const { D, seen, rows } = botRace(biome, 11);
  expect(D.done).toBe(true);
  expect(rows).toHaveLength(8);
  expect(rows.map((r) => r.total)).toEqual(rows.map((r) => r.total).sort((a, b) => b - a));
  const times = rows.flatMap((r) => (r.time === null ? [] : [r.time]));
  expect(times.length).toBeGreaterThanOrEqual(6);
  expect(Math.min(...times)).toBeGreaterThan(75);
  expect(Math.min(...times)).toBeLessThan(150);
  expect(seen.get('box')).toBeGreaterThan(8);
  expect(seen.get('use')).toBeGreaterThan(8);
  expect(D.entries.every((e) => Number.isFinite(e.st.x + e.st.y + e.st.z))).toBe(true);
}, 60000);

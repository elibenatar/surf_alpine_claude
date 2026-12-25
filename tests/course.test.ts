import { describe, expect, it } from 'vitest';
import { BIOME_IDS } from '../src/sim/biomes';
import { COURSE_LENGTH, Course } from '../src/sim/course';
import { hashString } from '../src/core/math';

const digest = (c: Course) =>
  hashString([...c.H.filter((_, i) => i % 997 === 0)].join() + JSON.stringify([c.ramps, c.boxes, c.trees.length, c.rocks.length, c.props.length]));

describe.each(BIOME_IDS)('course %s', (id) => {
  it('is reproducible from its seed and differs between seeds', () => {
    const a = new Course(id, 4242);
    expect(digest(new Course(id, 4242))).toBe(digest(a));
    expect(digest(new Course(id, 4243))).not.toBe(digest(a));
  });
  it('is finite, descends, and has features and item boxes', () => {
    for (const seed of [1, 77, 90210]) {
      const c = new Course(id, seed);
      expect(c.H.every(Number.isFinite)).toBe(true);
      const top = c.heightAt(c.centerX(0), 0);
      const bottom = c.heightAt(c.centerX(COURSE_LENGTH), -COURSE_LENGTH);
      expect(top - bottom).toBeGreaterThan(700);
      expect(c.ramps.length).toBeGreaterThan(4);
      expect(c.rails.length).toBeGreaterThan(1);
      expect(c.boxes.length).toBeGreaterThan(30);
    }
  });
});

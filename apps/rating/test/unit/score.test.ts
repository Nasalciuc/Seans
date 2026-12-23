import { describe, expect, it } from 'vitest';
import { average, weighted } from '../../src/score.js';

const of = (votes: number, mean: number) => ({ votes, sum: votes * mean });

describe('the score films are sorted by', () => {
  it('does not let three friends put a film first', () => {
    expect(average(of(3, 10))).toBeGreaterThan(average(of(500, 8.6)));
    expect(weighted(of(3, 10))).toBeLessThan(weighted(of(500, 8.6)));
  });

  it('gets closer to the real average with every vote', () => {
    const distance = (votes: number) => Math.abs(weighted(of(votes, 9)) - 9);
    expect(distance(10)).toBeGreaterThan(distance(100));
    expect(distance(10_000)).toBeLessThan(0.01);
  });

  it('is zero without votes', () => {
    expect([average(of(0, 0)), weighted(of(0, 0))]).toEqual([0, 0]);
  });
});

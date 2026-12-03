import { describe, expect, it } from 'vitest';
import { cleanTeam, matchTeam } from '../src/robots/team';

describe('team version markers', () => {
  it('leave a version off the label shown in a match', () => {
    expect(matchTeam('2910 v2')).toBe('2910');
    expect(matchTeam('2910v3')).toBe('2910');
    expect(matchTeam('254 V1')).toBe('254');
    expect(matchTeam('1678 v2 alpha')).toBe('1678');
    expect(matchTeam('Kitbot v2')).toBe('Kitbot');
  });

  it('leave everything else as it is', () => {
    expect(matchTeam('2910')).toBe('2910');
    expect(matchTeam('Kitbot')).toBe('Kitbot');
    // A v inside a word, or with no digit after it, is not a version.
    expect(matchTeam('Dev2')).toBe('Dev2');
    expect(matchTeam('604 vex')).toBe('604 vex');
    // A label that is only a version keeps it, rather than showing nothing.
    expect(matchTeam('v2')).toBe('v2');
    expect(matchTeam(undefined)).toBeUndefined();
  });

  it('can be typed and saved with the team number', () => {
    expect(cleanTeam('2910 v2')).toBe('2910 v2');
  });
});

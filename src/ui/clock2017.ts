import type { MatchView } from './store';

/** Seconds left in the match when the 2017 clock turns from green to yellow. */
export const CLOCK_WARNING_SECONDS = 30;

/** The 2017 clock: whole seconds left (null without a clock), how full its bar is (0 to 1), and its color. */
export interface Clock2017 {
  seconds: number | null;
  fill: number;
  color: 'green' | 'yellow' | 'done';
}

/**
 * Like the 2017 audience display, the clock counts down whole seconds while
 * its bar fills over the period: auto, then the whole of teleop. It is green
 * until 30 seconds are left in the match, then yellow, and full and orange at 0.
 */
export function clock2017(match: Pick<MatchView, 'mode' | 'phaseId' | 'phaseRemaining' | 'remaining' | 'clockLength' | 'holdReason'>): Clock2017 {
  // Free practice has no clock: an empty bar.
  if (match.mode !== 'match') return { seconds: null, fill: 0, color: 'green' };
  // In the pause after auto, the clock stays where auto ran out until teleop starts.
  if (match.holdReason === 'pause') return { seconds: 0, fill: 1, color: 'done' };
  const whole = (time: number) => Math.max(0, Math.ceil(time - 1e-6));
  const left = match.phaseId === 'auto' ? match.phaseRemaining : match.remaining;
  const seconds = whole(left);
  if (seconds === 0) return { seconds, fill: 1, color: 'done' };
  const fill = match.clockLength > 0 ? Math.min(1, Math.max(0, 1 - left / match.clockLength)) : 0;
  // Judged on the seconds shown, so the color changes as the clock reads 30.
  return { seconds, fill, color: whole(match.remaining) <= CLOCK_WARNING_SECONDS ? 'yellow' : 'green' };
}

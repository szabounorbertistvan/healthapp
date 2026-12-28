// Which logged session a moment belongs to. Pure, and the one answer shared by
// logSet() (where does this set go), finishWorkout() (what is being finished)
// and getMyProgramGroups() (what is already logged): when they disagreed, a
// workout running past the server's midnight split in two and "Finish" found
// nothing.
import { localDay } from "@healthapp/shared";

/** A break longer than this ends a workout — close_stale_sessions()'s own limit (20261211110000). */
const SAME_WORKOUT_MS = 4 * 60 * 60 * 1000;

/** Sessions started this long before a moment can still be its session; a read needs no older ones. */
export const CURRENT_SESSION_LOOKBACK_MS = 48 * 60 * 60 * 1000;

type SetTime = { client_ts?: string | null; received_at?: string | null };
export type SessionTimes = { started_at: string; logged_sets: SetTime[] | null };

/** Something was done in the session within one break of `at`: its start, or a set. */
export function isRunning(session: SessionTimes, at: Date): boolean {
  if (Date.parse(session.started_at) > at.getTime()) return false;
  return [session.started_at, ...(session.logged_sets ?? []).map((s) => s.client_ts ?? s.received_at)]
    .some((stamp) => stamp != null && Math.abs(at.getTime() - Date.parse(stamp)) <= SAME_WORKOUT_MS);
}

/**
 * Among one program day's sessions: the one started on the same day as `at`,
 * on the person's own calendar, or else the one still running — begun last
 * evening, with a set in the last four hours. None means a new workout.
 */
export function sessionAt<T extends SessionTimes>(sessions: readonly T[], at: Date, timeZone: string): T | null {
  const newestFirst = [...sessions].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const day = localDay(at, timeZone);
  return newestFirst.find((s) => localDay(s.started_at, timeZone) === day) ?? newestFirst.find((s) => isRunning(s, at)) ?? null;
}

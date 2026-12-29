// Adherence engine — the single source of truth for "how is this client doing?".
//
// This file is mirrored by compute_adherence_snapshots() in
// supabase/migrations/20261228110000_adherence_grace.sql. The snapshot is computed
// server-side (plan §3.2); this module exists so mobile and web can explain and
// preview the same number without recomputing it differently.
//
// Weights and thresholds are PRODUCT_SPEC §7 v1 — still to be validated with the
// partner. Every change bumps FORMULA_VERSION so stored snapshots stay readable.

//
// v2 (2026-12-28): nobody is `at_risk` in their first GRACE_DAYS.

export const FORMULA_VERSION = 2;

/**
 * Days from the start during which a week is never `at_risk`: someone who joined
 * yesterday has nothing to restart. Seven, because the first calendar week is
 * almost never a whole one and its percentage is measured against a whole one.
 */
export const GRACE_DAYS = 7;

/** A solo client has no planned days, so consistency is measured against this. */
const SOLO_SESSIONS_PER_WEEK = 3;

const WEIGHTS = { workout: 0.4, nutrition: 0.3, habits: 0.15, checkin: 0.15 } as const;

/**
 * Full days a week needs before its score alone can say `at_risk`: one missed
 * day is not a trend. Until Thursday only inactivity can.
 */
export const SCORE_DAYS = 3;

export type AdherenceSignal = "on_track" | "needs_attention" | "at_risk";

export type AdherenceInputs = {
  /** Published program days for the week; 0 for a solo client. */
  plannedSessions: number;
  completedSessions: number;
  /** Distinct days with at least one food log, 0–7. */
  daysLogged: number;
  /** 0–1, from macroScore(). */
  macroScore: number;
  habitTicks: number;
  habitScheduled: number;
  checkinSubmitted: boolean;
  /** Days since the last set, food log or habit tick. 99 when never active. */
  inactiveDays: number;
  /** Whole days since coachingStart(); null when unknown, which means no grace. */
  daysSinceStart?: number | null;
  /** Full days of the week already over, today excluded: 0 on Monday, 6 on Sunday; 7 (default) for a finished week. */
  daysElapsed?: number;
  /** False while the person's check-in day has not passed yet; a finished week's is always due. */
  checkinDue?: boolean;
};

export type AdherenceResult = {
  workout: number;
  nutrition: number;
  habits: number;
  checkin: boolean;
  overall: number;
  signal: AdherenceSignal;
  /** Plain-language explanation — a signal a coach cannot justify is unusable. */
  reason: string;
  /** The numbers behind `reason`, for screens that say it in the reader's language. */
  facts: AdherenceFacts;
  formulaVersion: number;
};

/** `reason` as data. `stalledDays` is null unless 3..98 days passed with no log. */
export type AdherenceFacts = {
  completed: number;
  target: number;
  daysLogged: number;
  habitsPct: number;
  checkin: boolean;
  stalledDays: number | null;
};

export function computeAdherence(i: AdherenceInputs): AdherenceResult {
  const planned = Math.min(i.plannedSessions, 7);
  const workout = Math.min(
    i.completedSessions / (planned === 0 ? SOLO_SESSIONS_PER_WEEK : planned),
    1,
  );
  const nutrition = 0.6 * (i.daysLogged / 7) + 0.4 * i.macroScore;
  const habits = i.habitScheduled === 0 ? 0 : Math.min(i.habitTicks / i.habitScheduled, 1);

  // Components stay unrounded here and are rounded only for storage/display —
  // same as the SQL, which rounds on insert.
  const overall = round3(
    WEIGHTS.workout * workout +
      WEIGHTS.nutrition * nutrition +
      WEIGHTS.habits * habits +
      WEIGHTS.checkin * (i.checkinSubmitted ? 1 : 0),
  );

  return {
    workout: round3(workout),
    nutrition: round3(nutrition),
    habits: round3(habits),
    checkin: i.checkinSubmitted,
    overall,
    signal: signalFor(paceOf(i), i.checkinSubmitted || i.checkinDue === false, i.inactiveDays, i.daysSinceStart, i.daysElapsed),
    reason: explain(i, planned, habits),
    facts: factsOf(i, planned, habits),
    formulaVersion: FORMULA_VERSION,
  };
}

/**
 * The score measured against the days that are over, which is what the signal
 * reads: `overall` starts at 0 every Monday, and a client who trained all last
 * week needs no restart because a new one began. Nothing is owed for today or
 * for a day still to come; workouts are owed whole (4 a week: the first by
 * Wednesday). For a finished week (daysElapsed 7) this is `overall` itself, so
 * the weekly SQL snapshot needs no equivalent.
 */
export function paceOf(i: AdherenceInputs): number {
  const elapsed = Math.min(Math.max(i.daysElapsed ?? 7, 0), 7);
  const planned = Math.min(i.plannedSessions, 7) || SOLO_SESSIONS_PER_WEEK;
  const share = (done: number, owed: number) => (owed <= 0 ? 1 : Math.min(done / owed, 1));
  const macro = elapsed === 0 && i.daysLogged === 0 ? 1 : i.macroScore;
  return round3(
    WEIGHTS.workout * share(i.completedSessions, Math.floor((planned * elapsed) / 7)) +
      WEIGHTS.nutrition * (0.6 * share(i.daysLogged, elapsed) + 0.4 * macro) +
      WEIGHTS.habits * (i.habitScheduled === 0 ? 0 : share(i.habitTicks, (i.habitScheduled * elapsed) / 7)) +
      WEIGHTS.checkin * (i.checkinSubmitted || i.checkinDue === false ? 1 : 0),
  );
}

/**
 * Where `today` (yyyy-mm-dd, the person's own) stands in its week, for the
 * inputs above. The check-in is due once their check-in day (0 = Sunday … 6 =
 * Saturday, users.check_in_weekday) is over.
 */
export function weekProgress(today: string, checkInWeekday: number | null | undefined): { daysElapsed: number; checkinDue: boolean } {
  const daysElapsed = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  return { daysElapsed, checkinDue: daysElapsed > ((checkInWeekday ?? 1) + 6) % 7 };
}

/** Inactivity overrides the score: a perfect week that stopped five days ago is not on track. */
export function signalFor(
  overall: number,
  checkinSubmitted: boolean,
  inactiveDays: number,
  daysSinceStart: number | null = null,
  daysElapsed = 7,
): AdherenceSignal {
  const isNew = daysSinceStart !== null && daysSinceStart < GRACE_DAYS;
  if (!isNew && ((overall < 0.5 && daysElapsed >= SCORE_DAYS) || inactiveDays >= 5)) return "at_risk";
  if (overall < 0.8 || !checkinSubmitted || inactiveDays >= 3) return "needs_attention";
  return "on_track";
}

/**
 * When the person started, for the grace period: the later of the account and
 * the current coaching relationship — an old account with a new coach has a new
 * plan to get used to. Null when neither is known.
 */
export function coachingStart(accountCreated: string | null | undefined, coachSince: string | null | undefined): string | null {
  const known = [accountCreated, coachSince].filter((d): d is string => Boolean(d));
  return known.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
}

/** Days without a set, meal or habit tick after which a week counts as stalled (the `needs_attention` inactivity threshold). */
export const STALLED_DAYS = 3;

/**
 * Why a week is `at_risk`, so the copy can say the true thing: `stalled` when
 * nothing has been logged for STALLED_DAYS or more ("one set is enough to
 * restart"), `score` when the person is active but the week's percentage is
 * under 0.5 (a finished workout with food, habits and the check-in still open).
 * Null for any other signal.
 */
export function atRiskCause(
  signal: AdherenceSignal,
  inactiveDays: number,
): "stalled" | "score" | null {
  if (signal !== "at_risk") return null;
  return inactiveDays >= STALLED_DAYS ? "stalled" : "score";
}

/** Average per-day closeness to the kcal target, floored at 0 per day. */
export function macroScore(days: readonly { kcal: number }[], kcalTarget: number): number {
  if (days.length === 0 || kcalTarget <= 0) return 0;
  const total = days.reduce(
    (sum, day) => sum + Math.max(0, 1 - Math.abs(day.kcal - kcalTarget) / kcalTarget),
    0,
  );
  return round3(total / days.length);
}

function factsOf(i: AdherenceInputs, planned: number, habits: number): AdherenceFacts {
  return {
    completed: i.completedSessions,
    target: planned === 0 ? SOLO_SESSIONS_PER_WEEK : planned,
    daysLogged: i.daysLogged,
    habitsPct: Math.round(habits * 100),
    checkin: i.checkinSubmitted,
    stalledDays: i.inactiveDays >= 3 && i.inactiveDays < 99 ? i.inactiveDays : null,
  };
}

// English, as stored in adherence_snapshots.reason by the SQL engine; screens use `facts`.
function explain(i: AdherenceInputs, planned: number, habits: number): string {
  const f = factsOf(i, planned, habits);
  const stalled = f.stalledDays !== null ? ` · no logs for ${f.stalledDays} days` : "";
  return (
    `${f.completed}/${f.target} workouts · food logged ${f.daysLogged}/7 days · ` +
    `habits ${f.habitsPct}% · check-in ${f.checkin ? "done" : "missed"}${stalled}`
  );
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

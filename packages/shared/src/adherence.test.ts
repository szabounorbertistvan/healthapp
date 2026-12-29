import { describe, expect, test } from "vitest";
import { FORMULA_VERSION, GRACE_DAYS, atRiskCause, coachingStart, computeAdherence, macroScore, paceOf, signalFor, weekProgress } from "./adherence";

// These cases mirror supabase/migrations/20261228110000_adherence_grace.sql
// (compute_adherence_snapshots) and PRODUCT_SPEC §7. If SQL and TypeScript
// ever disagree, the coach dashboard and the client app show different numbers
// for the same week — the drift bug packages/shared exists to prevent.

describe("computeAdherence", () => {
  test("weights the four components 40/30/15/15", () => {
    const r = computeAdherence({
      plannedSessions: 4,
      completedSessions: 3,
      daysLogged: 6,
      macroScore: 0.9,
      habitTicks: 10,
      habitScheduled: 14,
      checkinSubmitted: true,
      inactiveDays: 1,
    });

    expect(r.workout).toBe(0.75);
    expect(r.nutrition).toBe(0.874);
    expect(r.habits).toBe(0.714);
    expect(r.overall).toBe(0.819);
    expect(r.signal).toBe("on_track");
  });

  test("scores a solo client against a 3-sessions-a-week heuristic", () => {
    const solo = computeAdherence(inputs({ plannedSessions: 0, completedSessions: 3 }));
    expect(solo.workout).toBe(1);

    const half = computeAdherence(inputs({ plannedSessions: 0, completedSessions: 1 }));
    expect(half.workout).toBe(0.333);
  });

  test("caps the workout ratio at 1 when more sessions are logged than planned", () => {
    const r = computeAdherence(inputs({ plannedSessions: 3, completedSessions: 6 }));
    expect(r.workout).toBe(1);
  });

  test("scores habits as zero when nothing is scheduled", () => {
    const r = computeAdherence(inputs({ habitTicks: 0, habitScheduled: 0 }));
    expect(r.habits).toBe(0);
  });

  test("forces at_risk after five days without logs even on a perfect week", () => {
    const r = computeAdherence({
      plannedSessions: 4,
      completedSessions: 4,
      daysLogged: 7,
      macroScore: 1,
      habitTicks: 14,
      habitScheduled: 14,
      checkinSubmitted: true,
      inactiveDays: 5,
    });

    expect(r.overall).toBe(1);
    expect(r.signal).toBe("at_risk");
  });

  test("drops to needs_attention when the check-in is missing", () => {
    const r = computeAdherence({
      plannedSessions: 4,
      completedSessions: 4,
      daysLogged: 7,
      macroScore: 1,
      habitTicks: 14,
      habitScheduled: 14,
      checkinSubmitted: false,
      inactiveDays: 1,
    });

    expect(r.signal).toBe("needs_attention");
  });

  test("explains the signal in plain language", () => {
    const r = computeAdherence({
      plannedSessions: 4,
      completedSessions: 1,
      daysLogged: 2,
      macroScore: 0.5,
      habitTicks: 7,
      habitScheduled: 14,
      checkinSubmitted: false,
      inactiveDays: 5,
    });

    expect(r.reason).toBe(
      "1/4 workouts · food logged 2/7 days · habits 50% · check-in missed · no logs for 5 days",
    );
    // the same numbers as data, for screens that say them in Romanian
    expect(r.facts).toEqual({ completed: 1, target: 4, daysLogged: 2, habitsPct: 50, checkin: false, stalledDays: 5 });
  });

  test("stamps the formula version so old snapshots stay interpretable", () => {
    expect(FORMULA_VERSION).toBe(2);
  });
});

describe("macroScore", () => {
  test("averages each logged day's distance from the kcal target", () => {
    expect(macroScore([{ kcal: 2000 }, { kcal: 2400 }], 2000)).toBe(0.9);
  });

  test("floors a wildly over-target day at zero instead of going negative", () => {
    expect(macroScore([{ kcal: 5000 }], 2000)).toBe(0);
  });

  test("scores zero when no day was logged", () => {
    expect(macroScore([], 2000)).toBe(0);
  });
});

describe("grace for a new client", () => {
  test("an empty first week needs attention, not a restart", () => {
    expect(signalFor(0, false, 99, 0)).toBe("needs_attention");
    expect(signalFor(0, false, 99, GRACE_DAYS - 1)).toBe("needs_attention");
  });

  test("the grace ends after a week", () => {
    expect(signalFor(0, false, 99, GRACE_DAYS)).toBe("at_risk");
    expect(signalFor(0.9, true, 5, GRACE_DAYS)).toBe("at_risk");
  });

  test("a good first week is still on track, and an unknown start gets no grace", () => {
    expect(signalFor(0.9, true, 0, 2)).toBe("on_track");
    expect(signalFor(0, false, 99, null)).toBe("at_risk");
  });

  test("the start is the later of the account and the coaching relationship", () => {
    expect(coachingStart("2026-01-01T00:00:00Z", "2026-12-20T00:00:00+02:00")).toBe("2026-12-20T00:00:00+02:00");
    expect(coachingStart("2026-12-20T00:00:00Z", null)).toBe("2026-12-20T00:00:00Z");
    expect(coachingStart(null, undefined)).toBeNull();
  });
});

describe("the signal follows the days that have passed", () => {
  const nothing = { completedSessions: 0, daysLogged: 0, macroScore: 0, habitTicks: 0, checkinSubmitted: false };

  test("Monday morning is not a restart for someone active on Sunday", () => {
    const r = computeAdherence(inputs({ ...nothing, inactiveDays: 1, ...weekProgress("2026-12-28", 1) }));
    expect(r.overall).toBe(0); // the week's own percentage still starts at zero
    expect(r.signal).toBe("on_track");
  });

  test("silence since last week still shows on Monday", () => {
    const monday = weekProgress("2026-12-28", 1);
    expect(computeAdherence(inputs({ ...nothing, inactiveDays: 3, ...monday })).signal).toBe("needs_attention");
    expect(computeAdherence(inputs({ ...nothing, inactiveDays: 5, ...monday })).signal).toBe("at_risk");
  });

  test("a low score alone waits until Thursday; before that only silence is at risk", () => {
    const low = inputs({ ...nothing, inactiveDays: 1 });
    expect(computeAdherence({ ...low, ...weekProgress("2026-12-29", 1) }).signal).toBe("needs_attention");
    expect(computeAdherence({ ...low, ...weekProgress("2026-12-30", 1) }).signal).toBe("needs_attention");
    expect(computeAdherence({ ...low, ...weekProgress("2026-12-31", 1) }).signal).toBe("at_risk");
    expect(computeAdherence({ ...low, inactiveDays: 5, ...weekProgress("2026-12-29", 1) }).signal).toBe("at_risk");
  });

  test("a week kept up with is on track on Thursday, an empty one is at risk", () => {
    const thursday = weekProgress("2026-12-31", 0);
    const kept = { completedSessions: 2, daysLogged: 3, macroScore: 0.9, habitTicks: 6, checkinSubmitted: false, inactiveDays: 0 };
    expect(computeAdherence(inputs({ ...kept, ...thursday })).signal).toBe("on_track");
    expect(computeAdherence(inputs({ ...nothing, inactiveDays: 3, ...thursday })).signal).toBe("at_risk");
  });

  test("the check-in is owed only after its day", () => {
    expect(weekProgress("2026-12-28", 1)).toEqual({ daysElapsed: 0, checkinDue: false });
    expect(weekProgress("2026-12-29", 1)).toEqual({ daysElapsed: 1, checkinDue: true });
    // Sunday is the last day of the week, so never owed while the week runs
    expect(weekProgress("2027-01-03", 0)).toEqual({ daysElapsed: 6, checkinDue: false });
    expect(weekProgress("2026-12-29", null).checkinDue).toBe(true);
  });

  test("a finished week's pace is its score, as the SQL snapshot computes it", () => {
    for (const over of [{}, nothing, { plannedSessions: 0 }, { habitScheduled: 0 }, { plannedSessions: 9, completedSessions: 7 }]) {
      const i = inputs(over);
      expect(paceOf(i)).toBe(computeAdherence(i).overall);
    }
  });
});

describe("atRiskCause", () => {
  test("a finished workout today with the rest of the week open is a score problem, not a stall", () => {
    // BUG-10: 1/1 workouts, nothing else logged, active today.
    const r = computeAdherence(inputs({ plannedSessions: 1, completedSessions: 1, daysLogged: 0, macroScore: 0, habitTicks: 0, checkinSubmitted: false, inactiveDays: 0 }));
    expect(r.signal).toBe("at_risk");
    expect(atRiskCause(r.signal, 0)).toBe("score");
  });

  test("three quiet days or more is a stall", () => {
    expect(atRiskCause("at_risk", 3)).toBe("stalled");
    expect(atRiskCause("at_risk", 99)).toBe("stalled");
  });

  test("only at_risk has a cause", () => {
    expect(atRiskCause("needs_attention", 10)).toBeNull();
    expect(atRiskCause("on_track", 0)).toBeNull();
  });
});

function inputs(over: Partial<Parameters<typeof computeAdherence>[0]>) {
  return {
    plannedSessions: 4,
    completedSessions: 2,
    daysLogged: 4,
    macroScore: 0.8,
    habitTicks: 7,
    habitScheduled: 14,
    checkinSubmitted: true,
    inactiveDays: 1,
    ...over,
  };
}

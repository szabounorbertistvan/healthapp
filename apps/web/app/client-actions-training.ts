"use server";
// Logging a set. The session and set ids are derived, never random, so a
// retry from a dropped connection cannot create a second row.
import { revalidatePath } from "next/cache";
import {
  estimated1RM, localDay, isPersonalRecord, MAX_SET_REPS, MAX_SET_SECONDS, MAX_SET_WEIGHT_KG,
  recomputePrFlags, validateSetEdit, type SetEdit, type SetEditError,
} from "@healthapp/shared";
import { fill } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";
import { liveUser, type LiveUser } from "@/lib/supabase/server";
import { dbFailure, mutated } from "@/lib/supabase/mutate";
import { sessionKeyFor, uuidFrom } from "@/lib/stable-id";
import { setsOfExercise } from "@/lib/pr-history";
import { sessionEndAt } from "@/lib/open-sessions";
import { CURRENT_SESSION_LOOKBACK_MS, sessionAt } from "@/lib/current-session";
import { myCalendar } from "@/lib/my-today";
import type { ActionResult } from "./actions";
import { notSignedIn } from "@/lib/action-result";
import { refuse } from "@/lib/refuse";



export type LogSetResult = ActionResult & { is_pr?: boolean; estimated_1rm?: number };



/**
 * Log one set. PR detection runs here against the best estimated 1RM so far —
 * the same isPersonalRecord() the mobile app calls the instant a set is
 * confirmed, so the two verdicts cannot disagree.
 */
export type LogSetInput = {
  dayId: string;
  dayName: string;
  exerciseName: string;
  /** exercises.id — required, since logged_sets.exercise_id is NOT NULL. */
  exerciseId?: string | null;
  /** program_exercises.id, so a set can be traced back to what was prescribed. */
  programExerciseId?: string | null;
  setIndex: number;
  weightKg: number;
  reps: number;
  /** Felt intensity 1..10 from the slider. */
  rpe: number | null;
  /** Reps in reserve as typed (RIR-mode programs), 0..10. */
  rir?: number | null;
  /** Free-text comment about the set. */
  notes?: string | null;
  /** Seconds, for a timed exercise (measure = time) — reps is 0 then. */
  durationSeconds?: number | null;
  /**
   * When the set was done, ISO. Only the offline outbox (lib/offline) sends
   * it: a set queued at 23:50 and synced after midnight still belongs to that
   * evening's session. Absent, implausible or too old, it is "now".
   */
  loggedAt?: string;
};



/** A replayed set's own time, within reason; otherwise now. */
function loggedAtOrNow(loggedAt: string | undefined): Date {
  const now = Date.now();
  const at = loggedAt ? Date.parse(loggedAt) : NaN;
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  return Number.isFinite(at) && at <= now + 5 * 60 * 1000 && at >= now - WEEK ? new Date(at) : new Date(now);
}



export async function logSet(input: LogSetInput): Promise<LogSetResult> {
  const rir = input.rir ?? null;
  const notes = input.notes?.trim().slice(0, 500) || null;
  // The same rules — and the same plausibility caps — an edit is held to, in
  // words the person can act on rather than the constraint name Postgres
  // would otherwise hand back.
  const durationSeconds = input.durationSeconds ?? null;
  const invalid = validateSetEdit({ weight_kg: input.weightKg, reps: input.reps, rpe: input.rpe, rir, notes, duration_seconds: durationSeconds });
  if (invalid) return { ok: false, message: await setErrorMessage(invalid) };

  const live = await liveUser();
  if (!live) return notSignedIn;
  const { supabase, userId } = live;

  if (!input.exerciseId) {
    // logged_sets.exercise_id is NOT NULL and there is no name lookup here on
    // purpose: guessing an exercise by name would silently log against the
    // wrong row. The program screens carry the id through instead.
    return { ok: false, message: (await getI18n()).t.clientWidgets.setLogger.errMissingExercise };
  }

  const at = loggedAtOrNow(input.loggedAt);
  const session = await openSession(supabase, userId, input.dayId, at);
  if ("ok" in session) return session;
  const sessionId = session.id;

  // The same PR check the mobile app runs, against the best estimated 1RM
  // already on record for this lift — over the whole history, exactly what
  // updateLoggedSet's recomputePrFlags() walks. A 200-set window here once
  // announced records the edit path then took back.
  const history = await setsOfExercise(supabase, userId, input.exerciseId);
  const best = history.reduce(
    (max, s) => Math.max(max, estimated1RM(Number(s.weight_kg ?? 0), s.reps ?? 0)),
    0,
  );
  const isPr = isPersonalRecord(
    { weight: input.weightKg, reps: input.reps },
    best > 0 ? best : null,
  );

  // Keyed on the prescribed row, not the library exercise: a day may program
  // the same lift twice (heavy, then a back-off block) and each keeps its own
  // set numbering.
  const setKey = uuidFrom(`${sessionId}:${input.programExerciseId ?? input.exerciseId}:${input.setIndex}`);
  const { error } = await supabase.from("logged_sets").insert({
    session_id: sessionId,
    user_id: userId,
    exercise_id: input.exerciseId,
    program_exercise_id: input.programExerciseId ?? null,
    set_index: input.setIndex,
    weight_kg: input.weightKg,
    reps: input.reps,
    duration_seconds: durationSeconds,
    rpe: input.rpe,
    rir,
    notes,
    is_pr: isPr,
    client_generated_id: setKey,
    client_ts: at.toISOString(),
  });
  if (error?.code === "23505") {
    // This set is already on record. Usually a replay: the outbox sent it, the
    // answer was lost with the signal, and it is sending it again — which is
    // success, not an error, or the set would retry for ever. A different set
    // under the same number (one deleted in between, say) is still refused.
    const { data: existing } = await supabase
      .from("logged_sets")
      .select("weight_kg, reps, duration_seconds, is_pr")
      .eq("client_generated_id", setKey)
      .maybeSingle();
    // weight_kg is numeric(6,2): a pound-converted weight comes back rounded.
    if (
      existing && Math.abs(Number(existing.weight_kg) - input.weightKg) < 0.006 && existing.reps === input.reps
      && (existing.duration_seconds ?? null) === durationSeconds
    ) {
      return { ok: true, is_pr: Boolean(existing.is_pr), estimated_1rm: estimated1RM(input.weightKg, input.reps) };
    }
  }
  if (error) {
    // A first set the database refused must not leave an empty session behind.
    if (session.created) await supabase.from("logged_sessions").delete().eq("id", sessionId).eq("user_id", userId);
    console.error("logSet", error);
    return { ok: false, message: (await getI18n()).t.clientWidgets.setLogger.couldNotLogSet };
  }

  revalidatePath("/today");
  revalidatePath(`/workout/${input.dayId}`);
  revalidatePath(`/workout/${input.dayId}/log`);
  return { ok: true, is_pr: isPr, estimated_1rm: estimated1RM(input.weightKg, input.reps) };
}



/** This program day's session at a moment — lib/current-session, the rule the set logger reads by. */
async function findSession(supabase: LiveUser["supabase"], userId: string, dayId: string, at: Date) {
  const [{ data, error }, { timeZone }] = await Promise.all([
    supabase
      .from("logged_sessions")
      .select("id, started_at, completed_at, logged_sets(client_ts, received_at)")
      .eq("user_id", userId)
      .eq("program_day_id", dayId)
      .gte("started_at", new Date(at.getTime() - CURRENT_SESSION_LOOKBACK_MS).toISOString()),
    myCalendar(),
  ]);
  type Row = { id: string; started_at: string; completed_at: string | null; logged_sets: { client_ts: string | null; received_at: string }[] | null };
  return { session: sessionAt((data ?? []) as Row[], at, timeZone), timeZone, error };
}



/**
 * The session a set done at `at` belongs to, creating it only if there is
 * none. An upsert would restamp `started_at` on every set, which is what the
 * session list and every "how long did that take" reading are ordered by.
 * Returns the id (and whether this call created it), or an ActionResult to
 * hand straight back to the caller.
 */
async function openSession(
  supabase: LiveUser["supabase"],
  userId: string,
  dayId: string,
  at: Date,
): Promise<{ id: string; created: boolean } | ActionResult> {
  const { session: existing, timeZone, error: readError } = await findSession(supabase, userId, dayId, at);
  // Unknown is not "none": a second session would split the workout.
  if (readError) return dbFailure(readError, "openSession");

  if (existing) {
    // Logging again after "Finish workout" reopens the session rather than
    // filing new sets under one already marked complete.
    if (existing.completed_at !== null) {
      await supabase
        .from("logged_sessions")
        .update({ completed_at: null })
        .eq("id", existing.id);
    }
    return { id: existing.id, created: false };
  }

  // client_generated_id is unique, and it is what makes a retry safe: derived
  // from the program day and the person's own date, two first sets sent at
  // once cannot open two sessions. The second key is for a date already taken
  // by another day's session — one keyed on the server's date before
  // 2026-12-28, or logged in another time zone.
  for (const key of [localDay(at, timeZone), at.toISOString()]) {
    const { data: created, error } = await supabase
      .from("logged_sessions")
      .insert({
        user_id: userId,
        program_day_id: dayId,
        client_generated_id: sessionKeyFor(userId, dayId, key),
        started_at: at.toISOString(),
      })
      .select("id")
      .single();
    if (!error) return { id: created.id as string, created: true };
    if (error.code !== "23505") return dbFailure(error, "openSession");

    // A concurrent first set won the insert — adopt the row it created.
    const { session: raced } = await findSession(supabase, userId, dayId, at);
    if (raced) return { id: raced.id, created: false };
  }
  return { ok: false, message: (await getI18n()).t.clientWidgets.setLogger.couldNotLogSet };
}



async function setErrorMessage(invalid: SetEditError): Promise<string> {
  const m = (await getI18n()).t.clientWidgets.setLogger;
  if (invalid === "weight") return fill(m.errWeight, { max: MAX_SET_WEIGHT_KG, unit: "kg" });
  if (invalid === "reps") return fill(m.errReps, { max: MAX_SET_REPS });
  if (invalid === "duration") return fill(m.errDuration, { max: MAX_SET_SECONDS });
  return invalid === "rpe" ? m.errRpe : m.errRir;
}



/**
 * Correct a set that was logged wrong. Only the owner reaches the row
 * (sets_owner: user_id = auth.uid(), re-checked with .eq below), the values
 * pass the same rules as logging, and the one stored derivative — is_pr — is
 * re-derived over the exercise's history so the flags move with the edit.
 * Volume, training load, the weekly summary, challenges and streaks are all
 * computed at read time from logged_sets, so they follow automatically.
 */
export async function updateLoggedSet(
  setId: string,
  edit: SetEdit,
  dayId?: string | null,
): Promise<ActionResult & { is_pr?: boolean }> {
  const invalid = validateSetEdit(edit);
  if (invalid) return { ok: false, message: await setErrorMessage(invalid) };

  const live = await liveUser();
  if (!live) return notSignedIn;
  const { supabase, userId } = live;

  const { data: row } = await supabase
    .from("logged_sets")
    .select("id, exercise_id")
    .eq("id", setId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!row) return refuse("setNotFound");

  const failed = await mutated(
    await supabase
      .from("logged_sets")
      .update(
        {
          weight_kg: edit.weight_kg, reps: edit.reps, rpe: edit.rpe, rir: edit.rir, notes: edit.notes?.trim().slice(0, 500) || null,
          // Only a timed set's edit carries it; a reps edit leaves the column alone.
          ...(edit.duration_seconds != null ? { duration_seconds: edit.duration_seconds } : {}),
        },
        { count: "exact" },
      )
      .eq("id", setId)
      .eq("user_id", userId),
  );
  if (failed) return failed;

  // The PR flags of this lift, re-derived in the order the sets arrived.
  const history = await setsOfExercise(supabase, userId, row.exercise_id as string);
  const changes = recomputePrFlags(
    history.map((s) => ({ ...s, weight_kg: Number(s.weight_kg ?? 0), reps: s.reps ?? 0 })),
    estimated1RM,
  );
  for (const c of changes) {
    await supabase.from("logged_sets").update({ is_pr: c.is_pr }).eq("id", c.id).eq("user_id", userId);
  }
  const isPr = changes.find((c) => c.id === setId)?.is_pr ?? history.find((s) => s.id === setId)?.is_pr ?? false;

  revalidatePath("/today");
  revalidatePath("/workout", "layout");
  revalidatePath("/progress");
  if (dayId) {
    revalidatePath(`/workout/${dayId}`);
    revalidatePath(`/workout/${dayId}/log`);
  }
  return { ok: true, is_pr: isPr };
}



/**
 * Completes the current session for this program day and hands back its id, so
 * the done screen can offer to share it. Only the one logSet() would add to now
 * (findSession) — never every unfinished session of that day: one
 * abandoned last week would otherwise be "finished" now, days long. A second
 * press (or Continue with nothing new logged) finds it already complete and
 * answers with the same id instead of a silent bounce to Today.
 */
export async function finishWorkout(dayId: string): Promise<ActionResult & { sessionId?: string }> {
  const live = await liveUser();
  if (!live) return notSignedIn;
  const { supabase, userId } = live;
  const m = (await getI18n()).t.clientWidgets.setLogger;
  const { session, error: readError } = await findSession(supabase, userId, dayId, new Date());
  if (readError) return { ok: false, message: m.couldNotFinish };
  if (!session) return { ok: false, message: m.nothingToFinish };
  if (session.completed_at === null) {
    const failed = await markFinished(supabase, userId, session.id as string, new Date().toISOString());
    if (failed) return failed;
  }
  revalidatePath("/today");
  revalidatePath("/workout", "layout");
  return { ok: true, sessionId: session.id as string };
}

/** The one write behind "Finish": completed_at on the caller's own session (mutated() turns an RLS no-op into an error). */
async function markFinished(
  supabase: LiveUser["supabase"],
  userId: string,
  sessionId: string,
  at: string,
): Promise<ActionResult | null> {
  return mutated(
    await supabase
      .from("logged_sessions")
      .update({ completed_at: at }, { count: "exact" })
      .eq("id", sessionId)
      .eq("user_id", userId),
  );
}

/**
 * "Finish" on a session left open on an earlier day — Today's notice
 * (getMyOpenSessions). The same write as finishWorkout(), stamped at the last
 * set's time rather than now (sessionEndAt, the engine's own rule in
 * close_stale_sessions), so the workout lands on the day it was trained and
 * does not last for days. Already finished answers ok with the same id.
 */
export async function finishOpenSession(sessionId: string): Promise<ActionResult & { sessionId?: string }> {
  const live = await liveUser();
  if (!live) return notSignedIn;
  const { supabase, userId } = live;
  const m = (await getI18n()).t.clientWidgets.setLogger;
  const { data: session, error: readError } = await supabase
    .from("logged_sessions")
    .select("id, started_at, completed_at, logged_sets(client_ts, received_at)")
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (readError) return { ok: false, message: m.couldNotFinish };
  if (!session) return { ok: false, message: m.nothingToFinish };
  if (session.completed_at === null) {
    const sets = (session.logged_sets ?? []) as { client_ts: string | null; received_at: string }[];
    const at = sessionEndAt(session.started_at as string, sets);
    if (!at) return { ok: false, message: m.nothingToFinish };
    const failed = await markFinished(supabase, userId, session.id as string, at);
    if (failed) return failed;
  }
  revalidatePath("/today");
  revalidatePath("/workout", "layout");
  revalidatePath("/progress");
  return { ok: true, sessionId: session.id as string };
}

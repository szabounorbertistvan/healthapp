// Today aggregate and the coach thread.
import { daysAgoIso } from "./dates";
import { myCalendar } from "./my-today";
import "server-only";
import { coachingStart } from "@healthapp/shared";
import { adherenceOf } from "./live-adherence";
import { foldActivity, nextWorkoutDay, type WeekActivity } from "./week-activity";
import { currentActorId } from "./actor";
import { liveUser } from "./supabase/server";
import { displayName, getProfile } from "./data";
import { getWorkoutStreak } from "./streak-data";
import { activeCoachId, activeCoaching, getMyOpenSessions, getMyProgramDays, getMyTrainingLoad } from "./client-training";
import { getMyDayNutrition } from "./client-nutrition";
import { getMyCheckInState, getMyHabits } from "./client-progress";
import type { ClientToday, MessageRow } from "./types";

/** True when the client has no coach, no program and no nutrition plan yet. */
export async function isEmptyAccount(): Promise<boolean> {
  const live = await liveUser();
  if (!live) return false;
  const { supabase, userId } = live;
  const [coach, programs, plans] = await Promise.all([
    activeCoachId(userId),
    supabase.from("programs").select("id", { count: "exact", head: true }).eq("client_id", userId),
    supabase.from("nutrition_plans").select("id", { count: "exact", head: true }).eq("client_id", userId),
  ]);
  // A failed count is unknown, not zero — treating it as "empty" would bounce a
  // client with a real program to /welcome on a transient database error.
  // activeCoachId() already throws for the same reason; be as loud here.
  const failed = programs.error ?? plans.error;
  if (failed) {
    throw new Error(`Failed to check whether account ${userId} is empty: ${failed.message}`);
  }
  return coach === null && (programs.count ?? 0) === 0 && (plans.count ?? 0) === 0;
}

/**
 * One read for the whole Today screen. The adherence figure comes from
 * computeAdherence in @healthapp/shared — the same function the SQL engine
 * mirrors — so the client sees the number their coach sees, with the same
 * plain-language reason attached.
 */
export async function getToday(): Promise<ClientToday | null> {
  const clientId = await currentActorId();
  if (!clientId) return null;


  // One wave: activity, streak and profile do not depend on the other reads.
  const [days, nutrition, habits, checkIn, training_load, activity, streak, profile, unreadFromCoach, coaching, openSessions, calendar] =
    await Promise.all([
      getMyProgramDays(),
      getMyDayNutrition(),
      getMyHabits(),
      getMyCheckInState(),
      getMyTrainingLoad(),
      liveActivity(),
      getWorkoutStreak(clientId),
      getProfile(),
      unreadCoachMessages(clientId),
      // Free: activeCoaching is request-cached and getMyProgramDays above has
      // already asked for it. Today needs it because the copy on an empty plan
      // differs — "your coach assigns one" is wrong for anyone training solo.
      activeCoaching(clientId),
      // Sessions left open on an earlier day — the notice on Today.
      getMyOpenSessions(),
      myCalendar(),
    ]);

  const plannedSessions = days.length;

  // lib/live-adherence: the same assembly the coach's dashboard uses for this
  // client, so the two screens show one number.
  const adherence = adherenceOf(activity, {
    plannedSessions,
    kcalTarget: nutrition.target.kcal,
    habits,
    checkinSubmitted: checkIn.submitted,
    startedAt: coachingStart(profile?.created_at, coaching?.started_at),
    today: calendar.today,
    checkInWeekday: profile?.check_in_weekday,
  });

  // Next workout = the first day with nothing logged this week (nextWorkoutDay,
  // the same rule the Training list marks).
  const next = nextWorkoutDay(days, activity.doneDays);

  return {
    client_id: clientId,
    full_name: displayName(profile),
    adherence,
    streak_days: streak.current,
    next_workout: next,
    sessions_done: activity.completedSessions,
    sessions_planned: plannedSessions,
    nutrition,
    habits,
    check_in: checkIn,
    last_activity: activity.lastActivity,
    has_coach: coaching !== null,
    unread_from_coach: unreadFromCoach,
    training_load,
    open_sessions: openSessions,
  };
}

/**
 * The day the next workout comes from, for the Training list's "next" marker:
 * the followed program's days (request-cached — the page already reads the
 * groups) folded against this week's completed sessions on the person's own
 * calendar, by the same foldActivity + nextWorkoutDay Today uses. One small
 * read: this week's sessions only, no food or habit rows.
 */
export async function getMyNextWorkoutDayId(): Promise<string | null> {
  const live = await liveUser();
  if (!live) return null;
  const { supabase, userId } = live;
  const [days, calendar, { data, error }] = await Promise.all([
    getMyProgramDays(),
    myCalendar(),
    supabase
      .from("logged_sessions")
      .select("program_day_id, completed_at, started_at")
      .eq("user_id", userId)
      .not("completed_at", "is", null)
      .gte("started_at", `${daysAgoIso(8)}T00:00:00`),
  ]);
  if (days.length === 0) return null;
  // A failed read marks nothing rather than guessing a day.
  if (error) {
    console.error(`next workout read failed: ${error.message}`);
    return null;
  }
  type SessionRow = { program_day_id: string | null; completed_at: string | null; started_at: string };
  const week = foldActivity(
    { sessions: (data ?? []) as SessionRow[], foods: [], habitLogs: [], setStamps: [] },
    calendar,
  );
  return nextWorkoutDay(days, week.doneDays)?.day_id ?? null;
}

/**
 * Messages waiting from the coach — in the thread where this person is the
 * client, which is not the same as everything RLS lets them read.
 */
async function unreadCoachMessages(clientId: string): Promise<number> {
  const live = await liveUser();
  if (!live) return 0;
  // Scoped to the conversation where *I* am the client, not to everything RLS
  // lets me read. For a client the two are the same set; for a coach training
  // themselves they are not — without the join this counted every unread
  // message from every client on the roster and put it on Today under "a word
  // from your coach", pointing at a thread that does not exist.
  // And scoped to the *active* coach: a coach who accepted a contact request
  // (20261104100000) has a thread with this person too, but is not "your
  // coach" yet. activeCoachId is request-cached and already in flight for
  // getMyProgramDays, so this adds no round trip of its own.
  const coachId = await activeCoachId(clientId);
  if (!coachId) return 0;
  const { count } = await live.supabase
    .from("messages")
    .select("id, conversations!inner(client_id, coach_id)", { count: "exact", head: true })
    .eq("conversations.client_id", clientId)
    .eq("conversations.coach_id", coachId)
    .neq("sender_id", clientId)
    .is("read_at", null);
  return count ?? 0;
}

/** This week on the client's own calendar (lib/my-today) — the coach folds the same rows on the same one. */
async function liveActivity(): Promise<WeekActivity> {
  const empty: WeekActivity = {
    completedSessions: 0,
    daysLogged: 0,
    weekKcal: [],
    lastActivity: null,
    doneDays: new Set<string>(),
  };
  const live = await liveUser();
  if (!live) return empty;
  const { supabase, userId } = live;

  // The inactivity check looks back 60 days; the week figures are a filter
  // over the same rows rather than four more round trips. (The workout streak
  // is its own read — lib/streak-data — so a long streak is never capped here.)
  const since = daysAgoIso(59);
  const [sessions, foods, habitLogs, lastSet] = await Promise.all([
    supabase
      .from("logged_sessions")
      .select("program_day_id, completed_at, started_at")
      .eq("user_id", userId)
      .gte("started_at", `${since}T00:00:00`),
    supabase
      .from("food_logs")
      .select("date, kcal, received_at")
      .eq("user_id", userId)
      .gte("date", since),
    supabase
      .from("habit_logs")
      .select("date, received_at")
      .eq("user_id", userId)
      .gte("date", since),
    supabase
      .from("logged_sets")
      .select("received_at")
      .eq("user_id", userId)
      .order("received_at", { ascending: false })
      .limit(1),
  ]);

  type SessionRow = { program_day_id: string | null; completed_at: string | null; started_at: string };
  type FoodRow = { date: string; kcal: number; received_at: string };
  type HabitRow = { date: string; received_at: string };

  return foldActivity(
    {
      sessions: (sessions.data ?? []) as unknown as SessionRow[],
      foods: (foods.data ?? []) as unknown as FoodRow[],
      habitLogs: (habitLogs.data ?? []) as unknown as HabitRow[],
      setStamps: ((lastSet.data ?? []) as { received_at: string }[]).map((s) => s.received_at),
    },
    // the profile behind it is already being read alongside (getToday), so no extra wave
    await myCalendar(),
  );
}

/**
 * The client side of the coach thread. getMessages already resolves `mine`
 * against the signed-in user.
 */
/**
 * Does the signed-in client have an active coach?
 *
 * Distinct from getMyCoachThread(), which answers "is there a conversation
 * row" — a client can be coached before either side has sent a message. The
 * Coach tab needs both: no coach at all is an invitation to join one, a coach
 * with no thread yet is simply an empty conversation.
 */
export async function hasActiveCoach(): Promise<boolean> {
  const userId = await currentActorId();
  if (!userId) return false;
  return (await activeCoachId(userId)) !== null;
}

export async function getMyCoachThread(): Promise<
  { id: string; coach_name: string; messages: MessageRow[] } | null
> {

  const live = await liveUser();
  if (!live) return null;
  const { supabase, userId } = live;
  // The active coach's thread. Not "any conversation where I am the client":
  // since 20261104100000 an accepted contact request has one too, and
  // limit(1) used to pick between them at random.
  const coachId = await activeCoachId(userId);
  if (!coachId) return null;
  const { data } = await supabase
    .from("conversations")
    .select("id, coach:users!conversations_coach_id_fkey(full_name), messages(id, body, created_at, sender_id, attachment_kind, attachment_seconds, attachment_width, attachment_height)")
    .eq("client_id", userId)
    .eq("coach_id", coachId)
    .maybeSingle();
  if (!data) return null;
  type Msg = {
    id: string; body: string | null; created_at: string; sender_id: string;
    attachment_kind: "image" | "audio" | null; attachment_seconds: number | null; attachment_width: number | null; attachment_height: number | null;
  };
  const messages = ((data.messages as unknown as Msg[]) ?? [])
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((m) => ({
      id: m.id, body: m.body ?? "", at: m.created_at, mine: m.sender_id === userId,
      attachment: m.attachment_kind
        ? { kind: m.attachment_kind, seconds: m.attachment_seconds === null ? null : Number(m.attachment_seconds), width: m.attachment_width, height: m.attachment_height }
        : null,
    }));
  return {
    id: data.id,
    coach_name: (data.coach as unknown as { full_name: string })?.full_name ?? "Your coach",
    messages,
  };
}

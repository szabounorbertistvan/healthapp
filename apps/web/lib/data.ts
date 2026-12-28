// Server-side data access. Everything goes through Supabase under RLS.
import "server-only";
import { cache } from "react";
import { liveUser, supabaseServer } from "./supabase/server";
import { effectiveTier, emailPrefsState, isExerciseMeasure, isLengthUnit, isWeightUnit, normalizeRestPrefs, pickProgram, planWeekDays, portionMacros, shiftDays, sumMacros } from "@healthapp/shared";
import { LOAD_SET_SELECT, loadOf, toLoadSet, type LoadSetJoin } from "./training-load";
import { liveAdherenceFor } from "./live-adherence";
import type {
  CheckInRow, ClientRow, ConversationContext, ConversationRow, DashboardRow,
  MessageRow, NutritionPlanDetail, NutritionPlanRow, PlanFoodRow, Profile, ProgramDetail, ProgramRow,
} from "./types";
import type { Role, Tier } from "./entitlements";
import { typedDb } from "./supabase/typed";
import { toPlanRecipe, type PlanRecipeJoin } from "./plan-recipe";

export const getProfile = cache(async (): Promise<Profile | null> => {
  const live = await liveUser();
  if (!live) return null;
  const { supabase, userId } = live;
  const db = typedDb(supabase);
  const [{ data: user }, { data: sub, error: planError }] = await Promise.all([
    db.from("users").select("id, full_name, username, consent_version, avatar_url, city, bio, sex, birth_year, timezone, check_in_weekday, leaderboard_visibility, weight_unit, length_unit, rest_prefs, notification_prefs, role, suspended_at, created_at").eq("id", userId).single(),
    // my_plan (migration 20260923120000): the effective tier including one
    // inherited from a Coach Pro, and whether the paywall applies — a
    // definer view, because the coach's subscription is a row this person
    // cannot read. Same wave as before; it replaced a subscriptions select.
    // `*` so a database that has not yet got trial_available still returns the
    // rest of the row. A named list would fail the whole read.
    db.from("my_plan").select("*").maybeSingle(),
  ]);
  if (!user) return null;
  if (planError) console.error(`my_plan read failed: ${planError.message}`);
  const role: Role = user.role;
  const tier = asTier(sub?.tier ?? null);
  const ownTier = asTier(sub?.own_tier ?? null);
  return {
    id: user.id,
    full_name: user.full_name ?? "Coach",
    username: user.username,
    consent_version: user.consent_version,
    avatar_url: user.avatar_url,
    city: user.city,
    bio: user.bio,
    sex: asSex(user.sex),
    birth_year: user.birth_year,
    timezone: user.timezone || "Europe/Bucharest",
    check_in_weekday: user.check_in_weekday,
    weight_unit: isWeightUnit(user.weight_unit) ? user.weight_unit : "kg",
    length_unit: isLengthUnit(user.length_unit) ? user.length_unit : "cm",
    leaderboard_visibility: asBoard(user.leaderboard_visibility),
    rest_prefs: normalizeRestPrefs(user.rest_prefs),
    email_prefs: emailPrefsState(user.notification_prefs),
    role,
    // Without the view (an unapplied migration, a failed read) the person is
    // on their role's free tier with the paywall off — every feature open,
    // exactly the app as it was before the paywall existed.
    tier: tier ?? effectiveTier(null, role),
    tier_via_coach: Boolean(tier && ownTier && tier !== ownTier),
    paywall: sub?.paywall ?? false,
    trial_ends_at: sub?.trial_ends_at ?? null,
    has_stripe: Boolean(sub?.has_stripe),
    trial_available: Boolean(sub?.trial_available),
    suspended_at: user.suspended_at,
    created_at: user.created_at,
  };
});

const TIERS = ["free", "premium", "coach_free", "coach_pro"] as const;

function asTier(value: string | null): Tier | null {
  return value !== null && (TIERS as readonly string[]).includes(value) ? (value as Tier) : null;
}

function asSex(value: string | null): Profile["sex"] {
  return value === "male" || value === "female" || value === "other" ? value : null;
}

function asBoard(value: string): Profile["leaderboard_visibility"] {
  return value === "followers" || value === "private" ? value : "public";
}

/**
 * What the shell shows for the signed-in person: their username, else the
 * first word of their name. `full_name` falls back to the email address in the
 * sign-up trigger, so an email-shaped name is cut at the @ — an address must
 * never be what greets someone.
 */
export function displayName(profile: Pick<Profile, "username" | "full_name"> | null): string {
  if (!profile) return "";
  if (profile.username) return profile.username;
  const name = profile.full_name.trim();
  if (name.includes("@")) return name.split("@")[0];
  return name.split(/\s+/)[0] || name;
}

/** Age in whole years from a birth year, or null when unknown. */
export function ageFrom(birthYear: number | null): number | null {
  if (!birthYear) return null;
  return new Date().getFullYear() - birthYear;
}

/**
 * The coach's queue. coach_dashboard() supplies the roster, last activity,
 * pending check-in and unread count; the signal, reason and % are this week's,
 * computed live by lib/live-adherence — the same assembly the client's Today
 * runs. The RPC's own figures come from adherence_snapshots, which the weekly
 * cron writes for the *previous* week, so on their own they told a coach that a
 * client who trained this morning had "no logs for 13 days" (BUG-17). They are
 * kept only as the fallback for a client whose live reads failed.
 *
 * Two waves: the RPC (it yields the client ids), then one batched wave for all
 * clients. Request-cached, since /clients and the client page both come here.
 */
export const getDashboard = cache(async (): Promise<DashboardRow[]> => {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.rpc("coach_dashboard");
  if (error) throw error;
  const rows = (data ?? []) as DashboardRow[];
  if (rows.length === 0) return rows;
  const live = await liveAdherenceFor(
    supabase,
    rows.map((r) => r.client_id),
    new Map(rows.map((r) => [r.client_id, r.last_activity])),
  );
  const rank = { at_risk: 0, needs_attention: 1, on_track: 2 } as const;
  return rows
    .map((r) => {
      const a = live.get(r.client_id);
      return a ? { ...r, signal: a.signal, reason: a.reason, facts: a.facts, overall_pct: a.overall } : r;
    })
    // The RPC's order was by the snapshot's signal; re-rank by the live one.
    .sort((a, b) => rank[a.signal] - rank[b.signal] || Number(b.pending_checkin) - Number(a.pending_checkin));
});

/**
 * The coach's active clients, id and name only — for pickers (copy a program
 * to a client) that need no signals or load. One query; coach_id filtered for
 * the same admin reason as getClients below.
 */
export async function getActiveClientNames(): Promise<{ id: string; name: string }[]> {
  const live = await liveUser();
  if (!live) return [];
  const { supabase, userId } = live;
  const { data, error } = await supabase
    .from("trainer_clients")
    .select("client:users!trainer_clients_client_id_fkey(id, full_name, username)")
    .eq("coach_id", userId)
    .eq("status", "active");
  if (error) return [];
  type Person = { id: string; full_name: string; username: string | null };
  return (data ?? [])
    .map((r) => r.client as unknown as Person | null)
    .filter((c): c is Person => Boolean(c))
    .map((c) => ({ id: c.id, name: displayName(c) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getClients(): Promise<ClientRow[]> {
  const live = await liveUser();
  if (!live) return [];
  const { supabase, userId } = live;
  // Three independent reads, one wave: the roster, the dashboard RPC and the
  // week's training load. None of them needs another's result.
  //
  // coach_id is filtered here rather than left to RLS: `tc_admin_read` opens
  // the whole table to an admin, and an admin who opens the coach area is not
  // every coach's coach — unscoped, they saw other coaches' clients and every
  // write for one was refused by `is_active_coach_of()`.
  const [{ data, error }, dash, load, upcoming] = await Promise.all([
    supabase
      .from("trainer_clients")
      .select("status, started_at, client:users!trainer_clients_client_id_fkey(id, full_name)")
      .eq("coach_id", userId)
      .in("status", ["invited", "active"]),
    getDashboard(),
    clientLoad7d(supabase),
    // the next session per client: one query, soonest first (the coach's own bookings; RLS agrees)
    supabase.from("bookings").select("client_id, start_at").eq("coach_id", userId)
      .in("status", ["pending", "confirmed"]).gt("start_at", new Date().toISOString()).order("start_at").limit(500),
  ]);
  if (error) throw error;
  const nextBooking = new Map<string, string>();
  for (const b of (upcoming.data ?? []) as { client_id: string; start_at: string }[]) {
    if (!nextBooking.has(b.client_id)) nextBooking.set(b.client_id, b.start_at);
  }
  const byId = new Map(dash.map((d) => [d.client_id, d]));
  return (data ?? []).map((r) => {
    const client = r.client as unknown as { id: string; full_name: string } | null;
    const d = client ? byId.get(client.id) : undefined;
    return {
      client_id: client?.id ?? "",
      full_name: client?.full_name ?? "(invite pending)",
      signal: d?.signal ?? "needs_attention",
      overall_pct: d?.overall_pct ?? 0,
      last_activity: d?.last_activity ?? null,
      status: r.status,
      started_at: r.started_at,
      load_7d: client ? (load.get(client.id) ?? 0) : 0,
      next_booking_at: client ? (nextBooking.get(client.id) ?? null) : null,
    };
  });
}

/**
 * Training load per client over the last seven days. One query: RLS
 * (sessions_coach_read) already narrows it to the coach's active clients, so
 * there is nothing to filter here beyond the window.
 */
async function clientLoad7d(
  supabase: Awaited<ReturnType<typeof supabaseServer>>,
): Promise<Map<string, number>> {
  const since = new Date();
  since.setDate(since.getDate() - 6);
  since.setHours(0, 0, 0, 0);
  const { data } = await supabase
    .from("logged_sessions")
    .select(`user_id, started_at, completed_at, logged_sets(${LOAD_SET_SELECT})`)
    .not("completed_at", "is", null)
    .gte("started_at", since.toISOString());
  type Row = { user_id: string; started_at: string; completed_at: string | null; logged_sets: LoadSetJoin[] | null };
  const totals = new Map<string, number>();
  for (const s of (data ?? []) as unknown as Row[]) {
    const score = loadOf((s.logged_sets ?? []).map(toLoadSet), s.started_at, s.completed_at).score;
    totals.set(s.user_id, (totals.get(s.user_id) ?? 0) + score);
  }
  return totals;
}

export async function getCheckIns(): Promise<CheckInRow[]> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("check_ins")
    .select("*, user:users(id, full_name), answers:check_in_answers(prompt, kind, value_num, value_bool, value_text, created_at)")
    .is("coach_reviewed_at", null)
    .order("submitted_at", { ascending: true });
  if (error) throw error;
  const rows = data ?? [];
  const previous = await previousCheckIns(
    supabase,
    rows.map((c) => ({ userId: (c.user as unknown as { id: string }).id, weekStart: c.week_start as string })),
  );
  return rows.map((c) => {
    const user = c.user as unknown as { id: string; full_name: string };
    return {
      id: c.id, client_id: user.id, full_name: user.full_name,
      week_start: c.week_start, weight_kg: c.weight_kg,
      sleep: c.sleep, energy: c.energy, stress: c.stress,
      hunger: c.hunger, recovery: c.recovery, note: c.note,
      submitted_at: c.submitted_at, coach_reviewed_at: c.coach_reviewed_at,
      previous: previous.get(`${user.id}|${c.week_start}`) ?? null,
      context: "",
      answers: ((c.answers ?? []) as (CheckInRow["answers"][number] & { created_at: string })[])
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map(({ prompt, kind, value_num, value_bool, value_text }) => ({
          prompt, kind, value_num: value_num === null ? null : Number(value_num), value_bool, value_text,
        })),
    };
  });
}

type CheckInFigures = NonNullable<CheckInRow["previous"]>;

/**
 * Each pending check-in's predecessor — the same client's latest earlier
 * check-in — in one query for all of them, so the review can show the week
 * over week change. Bounded to twelve weeks before the oldest pending one; a
 * client with nothing in that window has no comparison. A failed read leaves
 * every comparison out rather than failing the queue.
 */
async function previousCheckIns(
  supabase: Awaited<ReturnType<typeof supabaseServer>>,
  pending: { userId: string; weekStart: string }[],
): Promise<Map<string, CheckInFigures>> {
  const out = new Map<string, CheckInFigures>();
  if (pending.length === 0) return out;
  const oldest = pending.reduce((m, p) => (p.weekStart < m ? p.weekStart : m), pending[0]!.weekStart);
  const { data, error } = await supabase
    .from("check_ins")
    .select("user_id, week_start, weight_kg, sleep, energy, stress, hunger, recovery")
    .in("user_id", [...new Set(pending.map((p) => p.userId))])
    .gte("week_start", shiftDays(oldest, -84))
    .order("week_start", { ascending: false });
  if (error || !data) return out;
  for (const p of pending) {
    const prev = data.find((r) => r.user_id === p.userId && r.week_start < p.weekStart);
    if (prev) {
      out.set(`${p.userId}|${p.weekStart}`, {
        weight_kg: prev.weight_kg, sleep: prev.sleep, energy: prev.energy,
        stress: prev.stress, hunger: prev.hunger, recovery: prev.recovery,
      });
    }
  }
  return out;
}

export async function getPrograms(): Promise<ProgramRow[]> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("programs")
    .select("id, name, status, updated_at, client:users!programs_client_id_fkey(full_name), program_days(count)")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((p) => ({
    id: p.id, name: p.name, status: p.status, updated_at: p.updated_at,
    client_name: (p.client as unknown as { full_name: string })?.full_name ?? "—",
    days: (p.program_days as unknown as { count: number }[])?.[0]?.count ?? 0,
  }));
}

/**
 * Is this program the one its person follows — the one the next workout comes
 * from? The same pickProgram() Today runs, over the programs on the same side
 * that the reader can see: the solo owner's own published programs, or, for a
 * coach, the published programs they wrote for that client (an earlier
 * coach's leftovers are invisible to them, and lose to anything this coach
 * published, which stamps activated_at). A failed read answers "unknown"
 * (null) so the builder offers nothing it cannot back up.
 */
export async function getProgramActivation(programId: string): Promise<{ published: boolean; followed: boolean } | null> {
  const supabase = await supabaseServer();
  const { data: program, error } = await supabase
    .from("programs").select("id, client_id, coach_id, status").eq("id", programId)
    .maybeSingle<{ id: string; client_id: string; coach_id: string | null; status: string }>();
  if (error || !program) return null;
  if (program.status !== "published") return { published: false, followed: false };
  let siblings = supabase
    .from("programs").select("id, coach_id, updated_at, activated_at")
    .eq("client_id", program.client_id).eq("status", "published");
  siblings = program.coach_id === null ? siblings.is("coach_id", null) : siblings.not("coach_id", "is", null);
  // A coach's program is followed only while that coaching is active: a paused
  // or ended client's Today reads their own programs (pickProgram with no coach).
  const [{ data: rows, error: siblingsError }, coaching] = await Promise.all([
    siblings,
    program.coach_id === null
      ? Promise.resolve({ data: null, error: null })
      : supabase.from("trainer_clients").select("id").eq("coach_id", program.coach_id)
          .eq("client_id", program.client_id).eq("status", "active").maybeSingle(),
  ]);
  if (siblingsError || coaching.error) return null;
  if (program.coach_id !== null && !coaching.data) return { published: true, followed: false };
  type Row = { id: string; coach_id: string | null; updated_at: string; activated_at: string | null };
  const followed = pickProgram((rows ?? []) as Row[], program.coach_id !== null);
  return { published: true, followed: followed?.id === programId };
}

export async function getProgram(id: string): Promise<ProgramDetail | null> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("programs")
    .select(`id, name, status, intensity_mode, weeks,
      client:users!programs_client_id_fkey(full_name),
      program_days(id, name, week_index, day_index, muscle_groups,
        program_exercises(id, position, target_sets, target_reps, target_weight_kg, target_rpe, rest_seconds, circuit, set_type, measure, notes,
          exercise:exercises(name_en, name_ro)))`)
    .eq("id", id)
    .single();
  if (error) return null;
  return {
    id: data.id, name: data.name, status: data.status,
    intensity_mode: data.intensity_mode, week: 1, weeks: data.weeks,
    client_name: (data.client as unknown as { full_name: string })?.full_name ?? "—",
    days: (data.program_days as unknown as {
      id: string; name: string; week_index: number; day_index: number; muscle_groups: string[] | null;
      program_exercises: {
        id: string; position: number; target_sets: number; target_reps: string;
        target_weight_kg: number | null; target_rpe: number | null; rest_seconds: number | null; circuit: number | null; set_type: string | null;
        measure: string | null; notes: string | null;
        exercise: { name_en: string; name_ro: string | null };
      }[];
    }[])
      // PostgREST returns embedded rows in no guaranteed order.
      .sort((a, b) => a.week_index - b.week_index || a.day_index - b.day_index)
      .map((d) => ({
      id: d.id, name: d.name,
      muscle_groups: d.muscle_groups ?? [],
      exercises: d.program_exercises
        .sort((a, b) => a.position - b.position)
        .map((e) => ({
          id: e.id, exercise: e.exercise?.name_ro ?? e.exercise?.name_en ?? "—",
          sets: e.target_sets, reps: e.target_reps,
          weight: e.target_weight_kg ? `${e.target_weight_kg} kg` : "—",
          rpe: e.target_rpe?.toString() ?? "—",
          rest: e.rest_seconds ? `${e.rest_seconds}s` : "—",
          weight_kg: e.target_weight_kg,
          rpe_value: e.target_rpe,
          rest_seconds: e.rest_seconds,
          position: e.position,
          circuit: e.circuit ?? null,
          set_type: e.set_type ?? "normal",
          measure: isExerciseMeasure(e.measure) ? e.measure : "reps",
          notes: e.notes ?? null,
        })),
    })),
  };
}

export async function getNutritionPlans(): Promise<NutritionPlanRow[]> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("nutrition_plans")
    .select("id, name, status, kcal_target, protein_target_g, carbs_target_g, fat_target_g, client:users!nutrition_plans_client_id_fkey(full_name)")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((n) => ({
    id: n.id, name: n.name, status: n.status,
    kcal_target: n.kcal_target, protein_target_g: n.protein_target_g,
    carbs_target_g: n.carbs_target_g, fat_target_g: n.fat_target_g,
    client_name: (n.client as unknown as { full_name: string })?.full_name ?? "—",
  }));
}

/**
 * The coach's inbox (coach_conversations(), 20261104100000): threads where
 * the caller is the coach — coaching, accepted contact requests and history
 * — newest activity first, with the client's public name. An RPC rather than
 * a users join: the users policy shows a person only to their *active*
 * coach, so a request-only client came back as a null join and crashed this.
 */
export async function getConversations(): Promise<ConversationRow[]> {
  const live = await liveUser();
  if (!live) return [];
  const { data, error } = await live.supabase.rpc("coach_conversations");
  if (error) throw error;
  type Row = {
    id: string; client_id: string; client_name: string; client_avatar: string | null;
    last_message: string | null; last_at: string; unread: number; relationship: ConversationRow["relationship"]; open: boolean;
  };
  return ((data ?? []) as Row[]).map((c) => ({
    id: c.id, client_id: c.client_id, full_name: c.client_name, avatar_url: c.client_avatar,
    last_message: c.last_message ?? "", last_at: c.last_at, unread: c.unread,
    relationship: c.relationship, open: c.open,
  }));
}

/** A thread's header for either side, or null when the caller is not in it. */
export async function getConversationContext(conversationId: string): Promise<ConversationContext | null> {
  const live = await liveUser();
  if (!live) return null;
  const { data, error } = await live.supabase.rpc("conversation_context", { p_conversation: conversationId });
  if (error) throw error;
  return (data ?? null) as ConversationContext | null;
}

export async function getMessages(conversationId: string): Promise<MessageRow[]> {
  const live = await liveUser();
  if (!live) return [];
  const { supabase, userId } = live;
  const { data, error } = await supabase
    .from("messages")
    .select("id, body, created_at, sender_id, attachment_kind, attachment_seconds, attachment_width, attachment_height")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((m) => ({
    id: m.id, body: m.body ?? "", at: m.created_at,
    mine: m.sender_id === userId,
    attachment: m.attachment_kind
      ? { kind: m.attachment_kind as "image" | "audio", seconds: m.attachment_seconds === null ? null : Number(m.attachment_seconds),
          width: m.attachment_width, height: m.attachment_height }
      : null,
  }));
}

/**
 * Clients a program or plan can be assigned to — the signed-in coach's own.
 *
 * Scoped by coach_id for the same reason as getClients: RLS alone would hand an
 * admin the whole table, and every client it listed that the admin does not
 * coach produced a raw "new row violates row-level security policy" on create.
 */
export async function getRoster(): Promise<{ id: string; name: string }[]> {
  const live = await liveUser();
  if (!live) return [];
  const { supabase, userId } = live;
  const { data, error } = await supabase
    .from("trainer_clients")
    .select("client:users!trainer_clients_client_id_fkey(id, full_name)")
    .eq("coach_id", userId)
    .eq("status", "active");
  if (error) throw error;
  return (data ?? [])
    .map((row) => row.client as unknown as { id: string; full_name: string })
    .filter(Boolean)
    .map((c) => ({ id: c.id, name: c.full_name }));
}


export async function getNutritionPlan(id: string): Promise<NutritionPlanDetail | null> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("nutrition_plans")
    .select(`id, name, status, kcal_target, protein_target_g, carbs_target_g, fat_target_g,
      client:users!nutrition_plans_client_id_fkey(full_name),
      planned_meals(id, slot, name, position, day_index, extra,
        recipe_id, recipe:recipes(id, title, servings, serving_grams, prep_minutes, cook_minutes, steps, recipe_ingredients(position, label, grams)),
        planned_meal_foods(id, grams,
          food:foods(id, name_ro, name_en, kcal_100g, protein_100g, carbs_100g, fat_100g, portions)))`)
    .eq("id", id)
    .single();
  if (error) return null;

  type FoodJoin = {
    id: string; grams: number;
    food: { id: string; name_ro: string | null; name_en: string; kcal_100g: number;
      protein_100g: number; carbs_100g: number; fat_100g: number; portions: unknown } | null;
  };
  type MealJoin = {
    id: string; slot: PlanSlot; name: string; position: number; day_index: number; extra: boolean | null;
    recipe_id: string | null; recipe: PlanRecipeJoin; planned_meal_foods: FoodJoin[];
  };

  const meals = (data.planned_meals as unknown as MealJoin[])
    .sort((a, b) => a.position - b.position)
    .map((meal) => {
      const foods = meal.planned_meal_foods.map((row) => {
        // numeric columns can arrive as strings; the builder re-costs a row from
        // these while a grams edit is in flight, so they must be numbers.
        const per100g = {
          kcal: Number(row.food?.kcal_100g ?? 0), protein: Number(row.food?.protein_100g ?? 0),
          carbs: Number(row.food?.carbs_100g ?? 0), fat: Number(row.food?.fat_100g ?? 0),
        };
        const grams = Number(row.grams);
        return {
          id: row.id,
          food_id: row.food?.id ?? null,
          food_name: row.food?.name_ro ?? row.food?.name_en ?? "—",
          food_name_en: row.food?.name_en ?? "",
          grams,
          per100g,
          portions: Array.isArray(row.food?.portions) ? (row.food.portions as PlanFoodRow["portions"]) : [],
          macros: portionMacros(per100g, grams),
        };
      });
      return {
        id: meal.id, slot: meal.slot, name: meal.name, day_index: meal.day_index,
        position: meal.position, extra: meal.extra === true,
        // a reference only: the meal is still costed from its foods below
        recipe: toPlanRecipe(meal.recipe_id, meal.recipe),
        foods, totals: sumMacros(foods.map((f) => f.macros)),
      };
    });

  return {
    id: data.id, name: data.name, status: data.status,
    client_name: (data.client as unknown as { full_name: string })?.full_name ?? "—",
    kcal_target: data.kcal_target, protein_target_g: data.protein_target_g,
    carbs_target_g: data.carbs_target_g, fat_target_g: data.fat_target_g,
    // Per day, never the sum of every row: the list holds the everyday meals
    // AND each weekday's own versions, so adding them all up counted a slot
    // twice on any day with a version of its own (planWeekDays, shared/meal-days).
    meals, days: planWeekDays(meals),
  };
}

type PlanSlot = "breakfast" | "lunch" | "dinner" | "snack";


/**
 * A client's active goal, as they wrote it in the setup steps (onboarding's
 * goal step writes `goals`). A coach reads it under goals_coach_read — only
 * while the coaching is active. A failed read shows no goal rather than an error.
 */
export async function getClientGoal(clientId: string): Promise<string | null> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from("goals").select("title").eq("user_id", clientId).eq("status", "active").is("metric", null)
    .order("created_at", { ascending: false }).limit(1).maybeSingle<{ title: string }>();
  if (error) {
    console.error(`client goal: ${error.message}`);
    return null;
  }
  return data?.title ?? null;
}

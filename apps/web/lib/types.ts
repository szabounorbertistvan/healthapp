import type {
  AdherenceFacts, AdherenceResult, ChallengeCategory, ChallengeDifficulty, ChallengeStatus, ChallengeType, ChallengeUnit, LoadTrend, Macros, PostPayload, PostType,
  PhotoOverlay, PostVisibility, ReactionType, TrainingLoad,
} from "@healthapp/shared";
import type { ExerciseMeasure, ExerciseVideoSource, LengthUnit, RestPrefs, WeightUnit } from "@healthapp/shared";
import type { Role, Tier } from "./entitlements";
import type { ExerciseType } from "./exercise-types";
import type { PlanRecipe } from "./plan-recipe";

export type Signal = "on_track" | "needs_attention" | "at_risk";

export type Sex = "male" | "female" | "other";

export type Profile = {
  id: string;
  full_name: string;
  /**
   * What the app shows for "who is signed in" — never the email. Null only for
   * accounts created before the field existed or through Google, which cannot
   * carry sign-up metadata; both are sent to /complete-profile.
   */
  username: string | null;
  /** The Terms + health-data consent this account agreed to (lib/legal.ts); null = never asked. */
  consent_version: string | null;
  avatar_url: string | null;
  /** Free-text locality and short self-description, both optional; see /account. */
  city: string | null;
  bio: string | null;
  sex: Sex | null;
  birth_year: number | null;
  /** IANA zone. The scheduled reminder jobs fire on this clock, not on UTC. */
  timezone: string;
  /** 0 = Sunday … 6 = Saturday. detect_checkin_due() fires on this day. */
  check_in_weekday: number;
  /** Display units. Everything is stored metric; these convert at the edges. */
  weight_unit: WeightUnit;
  length_unit: LengthUnit;
  /** Who may see this person on a leaderboard. Defaults to public in SQL. */
  leaderboard_visibility: "public" | "followers" | "private";
  /** Rest timer between sets: default, per-lift overrides, notifications. Normalised on read. */
  rest_prefs: RestPrefs;
  /** Email switch per marketplace category (users.notification_prefs.email), defaults applied. */
  email_prefs: Record<string, boolean>;
  role: Role;
  /** Effective tier — includes a started 30-day trial and Premium inherited from a Coach Pro. */
  tier: Tier;
  /** True when `tier` is Premium only because the person's active coach pays for Coach Pro. */
  tier_via_coach: boolean;
  /** Whether the paywall applies to this person (app_flags.paywall, or they are a preview user). */
  paywall: boolean;
  /** End of the trial the person started; null when they never started one. */
  trial_ends_at: string | null;
  /** True once a Stripe customer exists (shows "Manage billing"). */
  has_stripe: boolean;
  /** "Try Premium free for 30 days" may be offered: paywall on, free tier, never trialled (my_plan, 20261129100000). */
  trial_available: boolean;
  /** Set by an admin (admin_set_suspended); the layouts refuse a suspended account. */
  suspended_at: string | null;
  /** Account creation; starts the adherence grace period (coachingStart). */
  created_at: string;
};


export type DashboardRow = {
  client_id: string;
  full_name: string;
  avatar_url: string | null;
  signal: Signal;
  /** English, from the weekly snapshot — shown only when the live read below failed. */
  reason: string;
  /** This week's numbers behind the signal, live; screens render them in the reader's language. */
  facts?: AdherenceFacts;
  overall_pct: number;
  last_activity: string | null;
  pending_checkin: boolean;
  unread_messages: number;
};

export type ClientRow = {
  /** The next pending or confirmed booking with this client (20261108100000), if any. */
  next_booking_at?: string | null;
  client_id: string;
  full_name: string;
  signal: Signal;
  overall_pct: number;
  last_activity: string | null;
  status: "invited" | "active" | "ended";
  started_at: string | null;
  /** Sum of session training-load scores over the last 7 days (0 when nothing was logged). */
  load_7d: number;
};

export type CheckInRow = {
  id: string;
  client_id: string;
  full_name: string;
  week_start: string;
  weight_kg: number | null;
  sleep: number | null;
  energy: number | null;
  stress: number | null;
  hunger: number | null;
  recovery: number | null;
  note: string | null;
  submitted_at: string;
  coach_reviewed_at: string | null;
  previous: {
    weight_kg: number | null;
    sleep: number | null;
    energy: number | null;
    stress: number | null;
    hunger: number | null;
    recovery: number | null;
  } | null;
  context: string;
  /** Answers to the coach's own questions (20261207120000), in the order asked. */
  answers: { prompt: string; kind: "scale" | "number" | "yes_no" | "text"; value_num: number | null; value_bool: boolean | null; value_text: string | null }[];
};

export type ProgramRow = {
  id: string;
  name: string;
  client_name: string;
  status: "draft" | "published" | "archived";
  days: number;
  updated_at: string;
};

export type ProgramExerciseRow = {
  id: string;
  /**
   * The exercises row this targets. logged_sets.exercise_id is NOT NULL, so
   * the client app has to carry it from the program through to the log.
   */
  exercise_id?: string | null;
  exercise: string;
  sets: number;
  reps: string;
  // Display strings for the read-only view; the raw values below are what the
  // builder edits and what program_exercises actually stores.
  weight: string;
  rpe: string;
  rest: string;
  weight_kg: number | null;
  rpe_value: number | null;
  rest_seconds: number | null;
  /** Order inside the day; the builders swap neighbours on it. */
  position: number;
  /** Circuit / superset number this row belongs to (1 = A …), null when standalone. */
  circuit: number | null;
  /** How the sets are performed (SET_TYPES). Absent on reads that do not ask for it. */
  set_type?: string;
  /** reps, or time — then `reps` is seconds (EXERCISE_MEASURES). Absent reads as reps. */
  measure?: ExerciseMeasure;
  /** The coach's own cue for this exercise (program_exercises.notes). */
  notes?: string | null;
  /** Visual type of the exercise (exerciseTypeOf), for its thumbnail; client reads only. */
  type?: ExerciseType | null;
  /** The resolved demo (lib/exercise-video-links); client reads only. */
  video_url?: string | null;
  video_source?: ExerciseVideoSource | null;
};

export type ProgramDetail = {
  id: string;
  name: string;
  client_name: string;
  status: "draft" | "published" | "archived";
  intensity_mode: "rpe" | "rir" | "simple";
  week: number;
  weeks: number;
  days: { id: string; name: string; muscle_groups: string[]; exercises: ProgramExerciseRow[] }[];
};

export type NutritionPlanRow = {
  id: string;
  name: string;
  client_name: string;
  status: "draft" | "published" | "archived";
  kcal_target: number;
  protein_target_g: number;
  carbs_target_g: number;
  fat_target_g: number;
};

export type PlanFoodRow = {
  id: string;
  food_id: string | null;
  food_name: string;
  /** For portionsFor's keyword fallback (lib/food-portions). */
  food_name_en: string;
  /** Always canonical edible grams; a practical unit ("2 × M") is derived from it for display. */
  grams: number;
  per100g: Macros;
  /** Serving presets stored on the food row (curated or imported); may be empty. */
  portions: { label: string; grams: number; note: string }[];
  /** Computed from per-100g values by @healthapp/shared, never stored twice. */
  macros: { kcal: number; protein: number; carbs: number; fat: number };
};

export type PlanMealRow = {
  id: string;
  slot: "breakfast" | "lunch" | "dinner" | "snack";
  name: string;
  /** 0 = every day, 1..7 = that ISO weekday only (1 = Monday). */
  day_index: number;
  position: number;
  /** An extra meal on its weekday, on top of the slot meals (20261204100000). */
  extra: boolean;
  /** The linked recipe — a reference only, never costed; "unavailable" = a link the reader cannot follow. */
  recipe: PlanRecipe | "none" | "unavailable";
  foods: PlanFoodRow[];
  totals: { kcal: number; protein: number; carbs: number; fat: number };
};

export type NutritionPlanDetail = {
  id: string;
  name: string;
  client_name: string;
  status: "draft" | "published" | "archived";
  kcal_target: number;
  protein_target_g: number;
  carbs_target_g: number;
  fat_target_g: number;
  meals: PlanMealRow[];
  /**
   * Monday..Sunday (index 0 = ISO weekday 1): what the meals each day resolves
   * to add up to. There is deliberately no plan-wide sum to compare with a
   * daily target — that sum counted every weekday version on top of the
   * everyday meal it replaces.
   */
  days: { kcal: number; protein: number; carbs: number; fat: number }[];
};

/** Where a thread stands (20261104100000): coaching, an accepted request, or history only. */
export type ConversationRelationship = "active" | "request" | "ended";

export type ConversationRow = {
  id: string;
  client_id: string;
  full_name: string;
  avatar_url: string | null;
  last_message: string;
  last_at: string;
  unread: number;
  relationship: ConversationRelationship;
  /** The pair may still write: no block, both accounts live, coaching or an accepted request. */
  open: boolean;
};

/** A thread's header (conversation_context()): who is on the other side, and why the thread exists. */
export type ConversationContext = {
  id: string;
  side: "coach" | "client";
  other_id: string;
  other_name: string;
  other_avatar: string | null;
  coach_slug: string | null;
  open: boolean;
  relationship: ConversationRelationship;
  request: {
    id: string;
    service_name: string | null;
    message: string | null;
    goal: string | null;
    preferred_format: "online" | "in_person" | "hybrid" | null;
    created_at: string;
    resolved_at: string | null;
    started: boolean;
  } | null;
};

export type MessageRow = {
  id: string;
  mine: boolean;
  /** "" for a message that is only a picture or a voice note. */
  body: string;
  at: string;
  /** One picture or voice note (20261207130000), streamed by /api/messages/<id>/attachment. */
  attachment?: { kind: "image" | "audio"; seconds: number | null; width: number | null; height: number | null } | null;
};

// ---------- client (trainee) surface ----------


export type MealSlot = "breakfast" | "lunch" | "dinner" | "snack";

export type LoggedSetRow = {
  id: string;
  /**
   * program_exercises.id this set answers. Null for history that predates the
   * link, which is why readers fall back to the name.
   */
  program_exercise_id: string | null;
  /** exercises.id — links a name to its exercise page. Optional: not every reader selects it. */
  exercise_id?: string | null;
  exercise: string;
  set_index: number;
  weight_kg: number;
  reps: number;
  /** Seconds, on a timed set (reps is 0 then); null for a reps set. */
  duration_seconds?: number | null;
  /** Felt intensity 1..10 (the slider). */
  rpe: number | null;
  /** Reps in reserve as typed, RIR-mode programs only. */
  rir: number | null;
  /** Free-text comment about this set. */
  notes: string | null;
  is_pr: boolean;
  at: string;
  /** Logged against a warm-up prescription — no volume (totalVolume's rule). Absent when not read. */
  warmup?: boolean;
};

/** One training day as the client sees it: the plan, plus what is already logged. */
export type ClientWorkoutDay = {
  day_id: string;
  day_name: string;
  program_id: string;
  program_name: string;
  /** True when the client built this program themselves (coach_id null). */
  is_own: boolean;
  intensity_mode: "rpe" | "rir" | "simple";
  /** What the day trains, for its athlete photo (dayTypeOf); null when nothing maps. */
  type: ExerciseType | null;
  exercises: ProgramExerciseRow[];
  logged: LoggedSetRow[];
  session_id: string | null;
  completed: boolean;
};

/** A published program with its days — Training lists every one the client holds. */
export type ClientProgramGroup = {
  program_id: string;
  program_name: string;
  is_own: boolean;
  /** True for the one program Today and adherence follow (pickProgram). */
  followed: boolean;
  days: ClientWorkoutDay[];
};

/** One past session of a training day, with every set grouped under its exercise. */
export type WorkoutHistorySession = {
  id: string;
  at: string;
  sets: number;
  volume_kg: number;
  prs: number;
  /** Computed from the sets and timestamps by @healthapp/shared at read time. */
  load: TrainingLoad;
  exercises: {
    name: string;
    /** For the link to /exercises/[id]; null when the set predates the column being read. */
    exercise_id?: string | null;
    sets: Pick<LoggedSetRow, "id" | "set_index" | "weight_kg" | "reps" | "duration_seconds" | "rpe" | "rir" | "notes" | "is_pr">[];
  }[];
};

/** One row of the Training history list — a completed session in brief. */
export type SessionSummaryRow = {
  id: string;
  day_id: string | null;
  day_name: string;
  at: string;
  sets: number;
  /** Rounded for display. */
  volume_kg: number;
  /** Unrounded — what totals add up. */
  volume_exact_kg: number;
  prs: number;
  load: TrainingLoad;
};

/** Week-over-week training load for the Today dashboard. */
export type TrainingLoadSummary = {
  /** Monday-to-today of the current calendar week. */
  this_week: number;
  /** The full previous calendar week. */
  last_week: number;
  /** Rolling: today and the six days before it. */
  last_7_days: number;
  trend: LoadTrend;
  /** One bar per day, oldest first — the last 14 days. */
  daily: { day: string; load: number }[];
};

/** A challenge as one person sees it: the definition plus their own standing in it. */
export type ChallengeCard = {
  id: string;
  title: string;
  description: string | null;
  type: ChallengeType;
  /** What the number counts — derived from the type. */
  unit: ChallengeUnit;
  category: ChallengeCategory;
  difficulty: ChallengeDifficulty | null;
  /** The lift an exercise / strength challenge is about, in the reader's language. */
  exercise_name: string | null;
  target: number;
  start_date: string;
  end_date: string;
  visibility: "public" | "private";
  participants: number;
  joined: boolean;
  /** Stamped by the database the first time the target was reached; null until then. */
  completed_at: string | null;
  /** Progress in the challenge unit, exact, computed in SQL; 0 when not joined. */
  progress: number;
  /** progress / target × 100, exact and unclamped; 0 when not joined. */
  pct: number;
  /** 25 / 50 / 75 / 100 steps the database has stamped. */
  milestones: number[];
  status: ChallengeStatus;
  days_remaining: number;
  can_join: boolean;
  /** True when the viewer created it — only then is deleting offered. */
  mine: boolean;
  /** creator_id null: a Voinic challenge nobody can edit. */
  is_platform: boolean;
};

/** A board row: rank (ties share it), username and total — never an id. */
export type LeaderboardRow = {
  rank: number;
  name: string;
  value: number;
  me: boolean;
  completed: boolean;
};

export type ChallengeDetail = ChallengeCard & {
  /** Null for a private challenge with a single participant — nothing to rank. */
  leaderboard: LeaderboardRow[] | null;
};

/** One client of the coach inside a challenge. */
export type CoachChallengeRow = {
  challenge: ChallengeCard;
  clients: { client_id: string; name: string; progress: number; pct: number; completed: boolean }[];
};

// ---------- social ----------

/** One feed item, author and counts folded in — served by social_feed(). */
export type FeedPost = {
  id: string;
  user_id: string;
  author_name: string;
  author_avatar: string | null;
  type: PostType;
  text: string | null;
  payload: PostPayload;
  visibility: PostVisibility;
  created_at: string;
  activity_id: string | null;
  challenge_id: string | null;
  /** Flexed arms. */
  kudos_count: number;
  /** Peaches. */
  love_count: number;
  comment_count: number;
  /** What the viewer pressed on this post, if anything. */
  my_reaction: ReactionType | null;
  /** The first one or two people who reacted, whatever they pressed, for "Norbert, Maria and 12 others". */
  kudos_names: string[];
  /** People named in the caption, resolved at posting time. Rendering links only these. */
  mentions: { user_id: string; username: string }[];
  /** Set by the database when the author changed the caption. */
  edited_at: string | null;
  mine: boolean;
  /** In the viewer's own saved list. Private: never counted, never shown to the author. */
  saved: boolean;
  /**
   * On a share (type 'shared_post'): the original, exactly as this reader may
   * see it right now — or null when they may not (deleted, hidden, author
   * suspended). Never a copy kept from when it was shared.
   */
  shared: SharedOriginal | null;
  /**
   * Up to two top-level comments, newest first — social_comment_preview(),
   * carried inside the feed row. Empty when there are none, when the reader
   * may not see them, or on a page that does not carry previews.
   */
  comment_preview: CommentPreviewItem[];
  /** The viewer has muted the author (only reachable on their profile, /saved or a post page). */
  author_muted: boolean;
  /**
   * The post's pictures, in order (20261016100000). Empty for a post without
   * any, and for every post made before them — those keep their one legacy
   * photo in the payload (postPhotoOf).
   */
  media: PostMediaItem[];
};

/**
 * One picture on a post, as a page gets it: short-lived links to this app's
 * /api/media route (never a Cloudinary address), minted for this reader only
 * because their read returned the row. Width and height are known before any
 * byte loads, so the card reserves the space.
 */
export type PostMediaItem = {
  id: string;
  kind: "image" | "video";
  /** Card / post page size (≤1080 wide). */
  url: string;
  /** Thumbnail size (≤320 wide), for notifications and small tiles. */
  thumb_url: string;
  width: number;
  height: number;
  alt: string | null;
  overlay: PhotoOverlay | null;
};

/** One comment in a card's preview: only what the preview shows. */
export type CommentPreviewItem = {
  id: string;
  user_id: string;
  author_name: string;
  author_avatar: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  mentions: { user_id: string; username: string }[];
};

/** The original post inside a share, as social_shared_original() returns it. */
export type SharedOriginal = {
  id: string;
  user_id: string;
  author_name: string;
  author_avatar: string | null;
  type: PostType;
  text: string | null;
  payload: PostPayload;
  visibility: PostVisibility;
  created_at: string;
  mentions: { user_id: string; username: string }[];
  media: PostMediaItem[];
};

export type FeedPage = { items: FeedPost[]; next_cursor: string | null };

/** One row of "who reacted" — served by social_post_kudos(). */
export type KudosGiver = {
  user_id: string;
  name: string;
  avatar_url: string | null;
  type: ReactionType;
  created_at: string;
};

export type KudosPage = { items: KudosGiver[]; next_cursor: string | null };

export type PostComment = {
  id: string;
  /** The comment this one answers. Null for a top-level comment; one level only. */
  parent_id: string | null;
  user_id: string;
  author_name: string;
  author_username: string | null;
  author_avatar: string | null;
  body: string;
  created_at: string;
  /** Set when the author changed the body after posting. */
  edited_at: string | null;
  /** The people named in the body, resolved. Rendering links only these. */
  mentions: { user_id: string; username: string }[];
  reply_count: number;
  mine: boolean;
};

/** A top-level comment with the replies hanging off it. */
export type CommentThread = PostComment & { replies: PostComment[] };

export type CommentPage = { items: CommentThread[]; next_cursor: string | null };

/**
 * A person's public face. Follow counts are always there (the graph is
 * public); the activity numbers are null unless the person's stats_visibility
 * lets this reader see them, and the Fitness Score is null unless they opted
 * in. Nothing about sets, food, measurements or coaching, ever.
 */
export type SocialProfile = {
  id: string;
  name: string;
  username: string | null;
  avatar_url: string | null;
  /** Free text the person wrote about themselves; already public on /account. */
  city: string | null;
  bio: string | null;
  followers: number;
  following: number;
  /** Posts this reader may actually open — never a count of hidden things. */
  posts: number;
  /** False when the numbers below are hidden from this reader. */
  stats_visible: boolean;
  workouts: number | null;
  prs: number | null;
  challenges: number | null;
  streak_days: number | null;
  longest_streak: number | null;
  badges: number | null;
  /** The snapshot the owner published, if they let this reader see it. */
  fitness_score: number | null;
  fitness_score_at: string | null;
  is_following: boolean;
  follows_me: boolean;
  /** The owner's own settings — null for anybody else. */
  stats_visibility: "public" | "followers" | "private" | null;
  fitness_score_visibility: "public" | "followers" | "private" | null;
  me: boolean;
  /** The viewer blocked this person: the page opens only so they can unblock. */
  blocked: boolean;
  /** The viewer muted this person. */
  muted: boolean;
};

/** One earned badge, as the profile shows it. `shared` is only ever true for the owner. */
export type ProfileBadge = {
  slug: string;
  name_en: string;
  name_ro: string;
  icon: string | null;
  awarded_at: string;
  shared: boolean;
  category: string;
  rarity: string;
  kind: string;
  metric: string;
  target: number;
};

/**
 * One catalog entry with the signed-in person's own progress, from
 * achievement_progress(). `current_value` is computed in the database from
 * their rows; nothing in the app ever writes it.
 */
export type AchievementRow = {
  slug: string;
  name_en: string;
  name_ro: string;
  icon: string | null;
  category: string;
  rarity: string;
  kind: string;
  metric: string;
  target: number;
  current_value: number;
  awarded_at: string | null;
  shared: boolean;
  sort: number;
};

/** The owner's privacy settings and published score, for the account screen. */
export type SocialPrivacy = {
  stats_visibility: "public" | "followers" | "private";
  fitness_score_visibility: "public" | "followers" | "private";
  fitness_score_public: number | null;
  fitness_score_public_at: string | null;
};

/** "Followed by Maria and 3 others" — people I follow who also follow them. */
export type MutualFollowers = { people: PersonRow[]; total: number };

export type PersonRow = {
  id: string;
  name: string;
  username: string | null;
  avatar_url: string | null;
  is_following: boolean;
  /** They follow the viewer — on the follow lists, from the same query. */
  follows_me?: boolean;
  city?: string | null;
  /** How many people I follow also follow them — only on suggestions. */
  mutuals?: number;
  /** Follower count — only on suggestions, to explain the fallback ones. */
  followers?: number;
};

/** What the "Workout completed" screen offers to share — aggregates plus the PRs of that session. */
export type ShareableSession = {
  session_id: string;
  name: string;
  date: string;
  duration_min: number | null;
  exercises: number;
  sets: number;
  volume_kg: number;
  load: number;
  prs: { set_id: string; exercise: string; weight_kg: number; reps: number; estimated_1rm: number; shared: boolean }[];
  already_shared: boolean;
};

export type ClientFoodEntry = {
  id: string;
  slot: MealSlot;
  food_name: string;
  grams: number;
  macros: Macros;
  /** DishFinder ingredient id of the logged food, when it has one — feeds the recipe links. */
  dishfinder_id?: number | null;
};

export type ClientDayNutrition = {
  day: string;
  plan_name: string | null;
  /** Who set today's targets: the coach's published plan, the client's own, or nobody. */
  plan_owner: "coach" | "self" | null;
  target: Macros;
  totals: Macros;
  entries: ClientFoodEntry[];
};

export type ClientHabitRow = {
  id: string;
  name: string;
  target_per_week: number;
  done_today: boolean;
  done_this_week: number;
};

export type ClientMeasurementRow = {
  id: string;
  taken_on: string;
  weight_kg: number | null;
  waist_cm: number | null;
  /** Every circumference logged that day, in cm — the jsonb bag, numeric values only. */
  circumferences: Record<string, number>;
};

export type ClientPrRow = {
  exercise: string;
  exercise_id: string | null;
  best: number;
  at: string;
};

export type ClientCheckInState = {
  week_start: string;
  submitted: boolean;
  last: {
    week_start: string;
    weight_kg: number | null;
    note: string | null;
    coach_feedback: string | null;
    reviewed: boolean;
  } | null;
};

/** Everything the Today screen needs, in one round trip. */
export type ClientToday = {
  client_id: string;
  full_name: string;
  adherence: AdherenceResult;
  streak_days: number;
  next_workout: ClientWorkoutDay | null;
  sessions_done: number;
  sessions_planned: number;
  nutrition: ClientDayNutrition;
  habits: ClientHabitRow[];
  check_in: ClientCheckInState;
  last_activity: string | null;
  /** Whether an active coach stands behind the plan, or the person trains solo. */
  has_coach: boolean;
  unread_from_coach: number;
  training_load: TrainingLoadSummary;
  /** Sessions with sets from an earlier day that were never finished (getMyOpenSessions). */
  open_sessions: OpenSession[];
};

/**
 * A session with logged sets, started on an earlier day of the person's own
 * calendar, that nobody tapped "Finish" on. Statistics count a session only
 * once it is finished; the engine closes these after the day has ended
 * (close_stale_sessions, 20261211110000) and Today offers to finish them now.
 */
export type OpenSession = {
  id: string;
  /** The program day it was logged under; null for an ad-hoc session. */
  day_id: string | null;
  day_name: string | null;
  started_at: string;
  /** started_at's day on the person's calendar, YYYY-MM-DD. */
  day: string;
  set_count: number;
};

/** A food one tap from being logged again — recently logged, or starred. */
export type QuickFood = {
  /** foods.id when known; null for a name-only product. */
  food_id: string | null;
  name: string;
  per_100g: Macros;
  /** Serving presets carried on the row, when any. */
  portions?: { label: string; grams: number; note: string }[];
  /** Grams of the most recent log of this food, so re-logging lands on the same portion. */
  last_grams: number | null;
  favorite: boolean;
  /** Food group for the icon when the table knows it; null means "guess from the name". */
  group: string | null;
};

export type QuickFoods = { recent: QuickFood[]; favorites: QuickFood[] };

// ---------- stories ----------

/** One author in the stories row — social_story_tray(). */
export type StoryTrayItem = {
  user_id: string;
  name: string;
  avatar_url: string | null;
  is_me: boolean;
  /** Live stories the viewer may see. */
  stories: number;
  /** Of those, not yet opened by the viewer (always 0 on your own). */
  unseen: number;
  latest_at: string;
};

/** One live story — social_user_stories(). */
export type Story = {
  id: string;
  body: string;
  background: "gold" | "night" | "paper";
  created_at: string;
  expires_at: string;
  seen: boolean;
  /** Only on your own stories; null on everyone else's. */
  view_count: number | null;
};

/** Who opened one of your stories — social_story_viewers(). */
export type StoryViewerRow = { user_id: string; name: string; avatar_url: string | null; viewed_at: string };

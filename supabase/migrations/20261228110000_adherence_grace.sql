-- A new client is not "at risk" (adherence formula v2).
--
-- Someone who joined on Sunday had a 0% week on Monday morning: the weekly job
-- marked them at_risk and told their coach so. For the first seven days since the
-- account was made, or since the current coach started if that is later, the
-- signal stops at needs_attention, and no client_at_risk notification is written.
--
-- Mirrors signalFor() / GRACE_DAYS in packages/shared/src/adherence.ts. Everything
-- else in the function is as in 20260823000900; grants are kept by `or replace`.

create or replace function public.compute_adherence_snapshots(p_week_start date default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_week date := coalesce(p_week_start, date_trunc('week', now() - interval '7 days')::date);
  v_count int := 0;
  r record;
  v_workout numeric; v_nutrition numeric; v_habits numeric;
  v_checkin boolean; v_overall numeric;
  v_signal adherence_signal; v_reason text;
  v_planned int; v_done int; v_days_logged int; v_macro numeric;
  v_ticks int; v_scheduled int; v_last date; v_inactive_days int;
  v_since date; v_new boolean;
begin
  for r in
    select distinct u.id as user_id
    from public.users u
    where exists (select 1 from public.trainer_clients tc
                  where tc.client_id = u.id and tc.status = 'active')
       or exists (select 1 from public.logged_sessions s
                  where s.user_id = u.id and s.started_at >= v_week - 28)
  loop
    -- workout: completed sessions / planned days this week (solo: self-scheduled)
    select count(distinct d.id) into v_planned
    from public.program_days d
    join public.programs p on p.id = d.program_id
    where p.client_id = r.user_id and p.status = 'published';
    select count(*) into v_done
    from public.logged_sessions s
    where s.user_id = r.user_id and s.completed_at is not null
      and s.started_at >= v_week and s.started_at < v_week + 7;
    v_workout := case when coalesce(v_planned, 0) = 0
                      then least(v_done / 3.0, 1.0)               -- solo heuristic: 3/wk = 100%
                      else least(v_done::numeric / least(v_planned, 7), 1.0) end;

    -- nutrition: 0.6·coverage + 0.4·macro score vs plan kcal target
    select count(distinct date) into v_days_logged
    from public.food_logs where user_id = r.user_id and date >= v_week and date < v_week + 7;
    select coalesce(avg(greatest(0, 1 - abs(day_kcal - t.kcal_target) / t.kcal_target)), 0)
    into v_macro
    from (select date, sum(kcal) as day_kcal from public.food_logs
          where user_id = r.user_id and date >= v_week and date < v_week + 7
          group by date) days
    cross join lateral (
      select kcal_target from public.nutrition_plans
      where client_id = r.user_id and status = 'published'
      order by updated_at desc limit 1
    ) t;
    v_nutrition := 0.6 * (v_days_logged / 7.0) + 0.4 * coalesce(v_macro, 0);

    -- habits
    select count(*) into v_ticks from public.habit_logs
    where user_id = r.user_id and date >= v_week and date < v_week + 7;
    select coalesce(sum(cardinality(weekdays)), 0) into v_scheduled
    from public.habits where user_id = r.user_id and active;
    v_habits := case when v_scheduled = 0 then 0
                     else least(v_ticks::numeric / v_scheduled, 1.0) end;

    -- check-in
    v_checkin := exists (select 1 from public.check_ins
                         where user_id = r.user_id and week_start = v_week);

    v_overall := round(0.40 * v_workout + 0.30 * v_nutrition
               + 0.15 * v_habits + 0.15 * (v_checkin::int), 3);

    -- inactivity override + signal thresholds (spec §7)
    select max(d) into v_last from (
      select max(received_at)::date as d from public.logged_sets  where user_id = r.user_id
      union all
      select max(received_at)::date from public.food_logs where user_id = r.user_id
      union all
      select max(received_at)::date from public.habit_logs where user_id = r.user_id
    ) x;
    v_inactive_days := coalesce(current_date - v_last, 99);

    -- grace: the later of the account and the current coaching relationship
    select greatest(u.created_at, (select max(tc.started_at) from public.trainer_clients tc
                                   where tc.client_id = u.id and tc.status = 'active'))::date
    into v_since from public.users u where u.id = r.user_id;
    v_new := coalesce(current_date - v_since < 7, false);

    if not v_new and (v_overall < 0.50 or v_inactive_days >= 5) then
      v_signal := 'at_risk';
    elsif v_overall < 0.80 or not v_checkin or v_inactive_days >= 3 then
      v_signal := 'needs_attention';
    else
      v_signal := 'on_track';
    end if;

    v_reason := format('%s/%s workouts · food logged %s/7 days · habits %s%% · check-in %s%s',
      v_done, coalesce(nullif(least(v_planned,7),0), 3), v_days_logged,
      round(v_habits * 100),
      case when v_checkin then 'done' else 'missed' end,
      case when v_inactive_days >= 3 and v_inactive_days < 99
           then format(' · no logs for %s days', v_inactive_days) else '' end);

    insert into public.adherence_snapshots
      (user_id, week_start, workout_pct, nutrition_pct, habit_pct,
       checkin_done, overall_pct, signal, reason, inputs, formula_version)
    values
      (r.user_id, v_week, round(v_workout,3), round(v_nutrition,3), round(v_habits,3),
       v_checkin, v_overall, v_signal, v_reason,
       jsonb_build_object('planned', v_planned, 'done', v_done,
         'days_logged', v_days_logged, 'macro_score', round(coalesce(v_macro,0),3),
         'habit_ticks', v_ticks, 'habit_scheduled', v_scheduled,
         'inactive_days', v_inactive_days,
         'days_since_start', current_date - v_since), 2)
    on conflict (user_id, week_start) do update set
      workout_pct = excluded.workout_pct, nutrition_pct = excluded.nutrition_pct,
      habit_pct = excluded.habit_pct, checkin_done = excluded.checkin_done,
      overall_pct = excluded.overall_pct, signal = excluded.signal,
      reason = excluded.reason, inputs = excluded.inputs,
      formula_version = excluded.formula_version, computed_at = now();

    -- alert the coach when a client transitions to at_risk
    if v_signal = 'at_risk' then
      insert into public.notifications (user_id, category, title, body, payload)
      select tc.coach_id, 'client_at_risk',
             coalesce(u.full_name, 'A client') || ' is At Risk', v_reason,
             jsonb_build_object('client_id', r.user_id)
      from public.trainer_clients tc join public.users u on u.id = r.user_id
      where tc.client_id = r.user_id and tc.status = 'active'
        and not exists (select 1 from public.notifications n
              where n.user_id = tc.coach_id and n.category = 'client_at_risk'
                and n.payload ->> 'client_id' = r.user_id::text
                and n.created_at > now() - interval '6 days');
    end if;

    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- SEC1 part 1: indexes for 52 foreign keys, and 56 row-level-security rules that check the
-- signed-in user once per query instead of once per row (run by the owner in the SQL editor).
--
-- Nothing here changes who can read or write what:
--   * Indexes only make lookups and deletes faster (a delete on a parent row no longer scans the
--     child table). The biggest table here has about 7,000 rows, so each index builds in well
--     under a second; plain CREATE INDEX is fine (CONCURRENTLY can't run inside the editor's
--     transaction).
--   * Each ALTER POLICY keeps its rule word for word and only wraps auth.uid() as
--     (select auth.uid()). Postgres then works it out once per query, not once per row
--     (Supabase advisor auth_rls_initplan). Same rows allowed, same rows refused.
-- The text below was generated from the live pg_policies on 2026-12-17; a rule changed since then
-- would be put back to the 12-17 wording, so re-run the check at the bottom first if in doubt.
--
-- Section B covers the Cordia Assistant's own tables (schema assistant). They share this database
-- but their migrations live with the Assistant; the edits are the same kind, and safe to run.
--
-- Check before and after (each should drop to 0 after):
--   Advisors: Database > Advisors > Performance: unindexed_foreign_keys 52, auth_rls_initplan 56.
--   Undo: drop index <name>; and alter policy with the old wording (auth.uid() unwrapped).

begin;
set local search_path = public, extensions;

-- A. Cordia Classroom (schema public) ---------------------------------------------------------

create index if not exists canvas_connections_school_id_fk_idx on public.canvas_connections (school_id);
create index if not exists canvas_courses_class_id_fk_idx on public.canvas_courses (class_id);
create index if not exists canvas_courses_school_id_fk_idx on public.canvas_courses (school_id);
create index if not exists canvas_school_policy_updated_by_fk_idx on public.canvas_school_policy (updated_by);
create index if not exists class_merge_proposals_from_class_id_fk_idx on public.class_merge_proposals (from_class_id);
create index if not exists class_merge_proposals_into_class_id_fk_idx on public.class_merge_proposals (into_class_id);
create index if not exists class_merge_proposals_reviewed_by_fk_idx on public.class_merge_proposals (reviewed_by);
create index if not exists class_merge_proposals_school_id_fk_idx on public.class_merge_proposals (school_id);
create index if not exists class_share_defaults_class_id_fk_idx on public.class_share_defaults (class_id);
create index if not exists classroom_activity_actor_id_fk_idx on public.classroom_activity (actor_id);
create index if not exists classroom_invites_created_by_fk_idx on public.classroom_invites (created_by);
create index if not exists classroom_invites_invitee_id_fk_idx on public.classroom_invites (invitee_id);
create index if not exists classroom_items_added_by_fk_idx on public.classroom_items (added_by);
create index if not exists classrooms_class_term_id_fk_idx on public.classrooms (class_term_id);
create index if not exists classrooms_school_id_fk_idx on public.classrooms (school_id);
create index if not exists copyright_takedowns_actioned_by_fk_idx on public.copyright_takedowns (actioned_by);
create index if not exists copyright_takedowns_confirmed_by_fk_idx on public.copyright_takedowns (confirmed_by);
create index if not exists copyright_takedowns_held_by_fk_idx on public.copyright_takedowns (held_by);
create index if not exists decision_events_policy_version_id_fk_idx on public.decision_events (policy_version_id);
create index if not exists decision_outcomes_learning_event_id_fk_idx on public.decision_outcomes (learning_event_id);
create index if not exists feedback_reviewed_by_fk_idx on public.feedback (reviewed_by);
create index if not exists folders_class_id_fk_idx on public.folders (class_id);
create index if not exists generation_jobs_folder_id_fk_idx on public.generation_jobs (folder_id);
create index if not exists generation_jobs_study_set_id_fk_idx on public.generation_jobs (study_set_id);
create index if not exists guide_visuals_guide_id_fk_idx on public.guide_visuals (guide_id);
create index if not exists learning_events_decision_id_fk_idx on public.learning_events (decision_id);
create index if not exists lecture_todos_lecture_id_fk_idx on public.lecture_todos (lecture_id);
create index if not exists mcp_tool_calls_user_id_fk_idx on public.mcp_tool_calls (user_id);
create index if not exists quiz_attempts_guide_id_fk_idx on public.quiz_attempts (guide_id);
create index if not exists retain_misses_guide_id_fk_idx on public.retain_misses (guide_id);
create index if not exists shared_set_studiers_user_id_fk_idx on public.shared_set_studiers (user_id);
create index if not exists shared_sets_owner_id_fk_idx on public.shared_sets (owner_id);
create index if not exists study_aids_guide_id_fk_idx on public.study_aids (guide_id);
create index if not exists study_blocks_step_id_fk_idx on public.study_blocks (step_id);
create index if not exists study_guides_folder_id_fk_idx on public.study_guides (folder_id);
create index if not exists study_guides_linked_set_id_fk_idx on public.study_guides (linked_set_id);
create index if not exists study_guides_source_guide_id_fk_idx on public.study_guides (source_guide_id);
create index if not exists study_sessions_guide_id_fk_idx on public.study_sessions (guide_id);
create index if not exists tutor_chats_guide_id_fk_idx on public.tutor_chats (guide_id);
create index if not exists visual_cache_user_id_fk_idx on public.visual_cache (user_id);

alter policy "Users read own canvas activity" on public.canvas_activity
  using ((user_id = (select auth.uid())));
alter policy "Users read own canvas assignments" on public.canvas_assignments
  using ((user_id = (select auth.uid())));
alter policy "Users read own canvas connection" on public.canvas_connections
  using ((user_id = (select auth.uid())));
alter policy "Users read own canvas courses" on public.canvas_courses
  using ((user_id = (select auth.uid())));
alter policy "Users read own memberships" on public.class_memberships
  using ((user_id = (select auth.uid())));
alter policy "Users read own share defaults" on public.class_share_defaults
  using ((user_id = (select auth.uid())));
alter policy classroom_activity_members_read on public.classroom_activity
  using (public.is_classroom_member(classroom_id, (select auth.uid())));
alter policy classroom_items_members_read on public.classroom_items
  using (public.is_classroom_member(classroom_id, (select auth.uid())));
alter policy classroom_members_members_read on public.classroom_members
  using (public.is_classroom_member(classroom_id, (select auth.uid())));
alter policy classrooms_members_read on public.classrooms
  using (public.is_classroom_member(id, (select auth.uid())));
alter policy "Users can view own folders" on public.folders
  using (((select auth.uid()) = user_id));
alter policy "Students read their own jobs" on public.generation_jobs
  using (((select auth.uid()) = user_id));
alter policy "Students read their own learner settings" on public.learner_settings
  using (((select auth.uid()) = user_id));
alter policy "Connected apps log the student's answers" on public.learning_events
  with check ((((select auth.uid()) = user_id) and (mode = 'mcp'::text) and (decision_id is null)));
alter policy "Connected apps read the student's answers" on public.learning_events
  using (((select auth.uid()) = user_id));
alter policy "Connected apps read the student's lecture to-dos" on public.lecture_todos
  using (((select auth.uid()) = user_id));
alter policy "Students read their own lectures" on public.lectures
  using (((select auth.uid()) = user_id));
alter policy "Users read own connected-app activity" on public.mcp_connection_activity
  using (((select auth.uid()) = user_id));
alter policy "Admins read connected-app calls" on public.mcp_tool_calls
  using ((exists (select 1 from public.app_admins a where (a.user_id = (select auth.uid())))));
alter policy "Users can view own usage" on public.monthly_usage
  using (((select auth.uid()) = user_id));
alter policy "Read own notifications" on public.notifications
  using ((user_id = (select auth.uid())));
alter policy "Users can view own attempts" on public.quiz_attempts
  using (((select auth.uid()) = user_id));
alter policy "Connected apps read the student's retain misses" on public.retain_misses
  using (((select auth.uid()) = user_id));
alter policy "Students manage their own retain misses" on public.retain_misses
  using (((select auth.uid()) = user_id))
  with check ((((select auth.uid()) = user_id) and (exists (select 1 from public.study_guides g
    where ((g.id = retain_misses.guide_id) and (g.user_id = (select auth.uid())))))));
alter policy "Users read own reports" on public.shared_set_reports
  using ((reporter_id = (select auth.uid())));
alter policy "Users read own studier rows" on public.shared_set_studiers
  using ((user_id = (select auth.uid())));
alter policy "Owners and class members read shared sets" on public.shared_sets
  using (((owner_id = (select auth.uid())) or ((visibility = 'public'::text) and (status = 'visible'::text))
    or ((visibility = 'class'::text) and (status = 'visible'::text) and public.is_class_member(class_id))));
alter policy "Users read own sharing settings" on public.sharing_settings
  using ((user_id = (select auth.uid())));
alter policy "Students read their own notes" on public.smart_notes
  using (((select auth.uid()) = user_id));
alter policy "Students forget their own memory" on public.student_memory
  using (((select auth.uid()) = user_id));
alter policy "Students read their own memory" on public.student_memory
  using (((select auth.uid()) = user_id));
alter policy "Connected apps read the student's study days" on public.study_days
  using (((select auth.uid()) = user_id));
alter policy "Students manage their own study days" on public.study_days
  using (((select auth.uid()) = user_id))
  with check (((select auth.uid()) = user_id));
alter policy "Users can view own guides" on public.study_guides
  using (((select auth.uid()) = user_id));
alter policy "Users can view own sessions" on public.study_sessions
  using (((select auth.uid()) = user_id));
alter policy "Users can read own profile" on public.user_profiles
  using (((select auth.uid()) = id));
alter policy "Users insert own profile" on public.user_profiles
  with check (((select auth.uid()) = id));
alter policy "Users can view own streaks" on public.user_streaks
  using (((select auth.uid()) = user_id));
alter policy own on public.user_subscriptions
  using (((select auth.uid()) = user_id));

-- B. Cordia Assistant (schema assistant) -------------------------------------------------------

create index if not exists checkins_goal_id_fk_idx on assistant.checkins (goal_id);
create index if not exists checkins_user_id_fk_idx on assistant.checkins (user_id);
create index if not exists consents_user_id_fk_idx on assistant.consents (user_id);
create index if not exists conversations_user_id_fk_idx on assistant.conversations (user_id);
create index if not exists goals_user_id_fk_idx on assistant.goals (user_id);
create index if not exists legacy_accounts_claimed_by_fk_idx on assistant.legacy_accounts (claimed_by);
create index if not exists memory_episodes_user_id_fk_idx on assistant.memory_episodes (user_id);
create index if not exists messages_conversation_id_fk_idx on assistant.messages (conversation_id);
create index if not exists nudge_outcomes_user_id_fk_idx on assistant.nudge_outcomes (user_id);
create index if not exists scheduled_messages_user_id_fk_idx on assistant.scheduled_messages (user_id);
create index if not exists survey_sessions_user_id_fk_idx on assistant.survey_sessions (user_id);
create index if not exists users_chapter_id_fk_idx on assistant.users (chapter_id);

alter policy calibration_self on assistant.calibration using ((user_id = (select auth.uid())));
alter policy checkins_self on assistant.checkins
  using ((user_id = (select auth.uid()))) with check ((user_id = (select auth.uid())));
alter policy connections_self on assistant.connections using ((user_id = (select auth.uid())));
alter policy consents_self on assistant.consents using ((user_id = (select auth.uid())));
alter policy conversations_self on assistant.conversations using ((user_id = (select auth.uid())));
alter policy goals_self on assistant.goals
  using ((user_id = (select auth.uid()))) with check ((user_id = (select auth.uid())));
alter policy episodes_self on assistant.memory_episodes using ((user_id = (select auth.uid())));
alter policy facts_delete_self on assistant.memory_facts using ((user_id = (select auth.uid())));
alter policy facts_self on assistant.memory_facts using ((user_id = (select auth.uid())));
alter policy messages_self on assistant.messages using ((user_id = (select auth.uid())));
alter policy outcomes_self on assistant.nudge_outcomes using ((user_id = (select auth.uid())));
alter policy personality_self on assistant.personality_profiles using ((user_id = (select auth.uid())));
alter policy reminders_self on assistant.reminders using ((user_id = (select auth.uid())));
alter policy scheduled_self on assistant.scheduled_messages using ((user_id = (select auth.uid())));
alter policy survey_self on assistant.survey_sessions using ((user_id = (select auth.uid())));
alter policy usage_self on assistant.usage_ledger using ((user_id = (select auth.uid())));
alter policy users_self on assistant.users using ((id = (select auth.uid())));

commit;

-- After: both lines should say 0.
-- select count(*) as unwrapped_rules from pg_policies
--   where schemaname in ('public', 'assistant')
--     and coalesce(qual, '') || coalesce(with_check, '') ~ 'auth\.uid\(\)'
--     and coalesce(qual, '') || coalesce(with_check, '') !~ 'SELECT auth\.uid\(\) AS uid';

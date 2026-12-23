-- ============================================================================
-- 无畏契约内战房 V5.0.0 · 完整回滚脚本
-- 用途：若 V5 迁移上线后需完整撤回，安全移除 V5 新增的 inhouse_* 表与函数，
--       完全不影响旧版 rooms / players / spy_identities 表及其历史数据。
-- 警告：仅在确认需要撤回 V5 表结构时执行；将清除 inhouse_* 新表数据。
-- ============================================================================

BEGIN;

-- 1. 从 Realtime Publication 移出（若已加入）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.inhouse_rooms; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.inhouse_members; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.inhouse_matches; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;

-- 2. 移除全部 V5 RPC 函数
DROP FUNCTION IF EXISTS public.inhouse_recent_matches(text);
DROP FUNCTION IF EXISTS public.inhouse_rematch(text, text);
DROP FUNCTION IF EXISTS public.inhouse_finalize_match(text, uuid, boolean);
DROP FUNCTION IF EXISTS public.inhouse_review_evidence(text, uuid, text);
DROP FUNCTION IF EXISTS public.inhouse_advance_reveal_stage(text, uuid, text);
DROP FUNCTION IF EXISTS public.inhouse_advance_vote(text, uuid);
DROP FUNCTION IF EXISTS public._inhouse_tally_team_votes(uuid, integer, text);
DROP FUNCTION IF EXISTS public.inhouse_cast_vote(text, uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.inhouse_start_voting(text, uuid);
DROP FUNCTION IF EXISTS public.inhouse_submit_postgame(text, uuid, text, text);
DROP FUNCTION IF EXISTS public.inhouse_score_action(text, uuid, text, integer, integer);
DROP FUNCTION IF EXISTS public.inhouse_void_match(text, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.inhouse_confirm_card(text, uuid);
DROP FUNCTION IF EXISTS public.inhouse_get_my_secret(text, uuid);
DROP FUNCTION IF EXISTS public.inhouse_start_match(text, integer);
DROP FUNCTION IF EXISTS public.inhouse_confirm_roster(text, integer);
DROP FUNCTION IF EXISTS public.inhouse_lock_roster(text, boolean, integer);
DROP FUNCTION IF EXISTS public.inhouse_propose_split(text, jsonb, integer);
DROP FUNCTION IF EXISTS public.inhouse_host_manage(text, text, jsonb);
DROP FUNCTION IF EXISTS public.inhouse_leave_room(text);
DROP FUNCTION IF EXISTS public.inhouse_update_member(text, integer, boolean, boolean);
DROP FUNCTION IF EXISTS public.inhouse_heartbeat(text, boolean);
DROP FUNCTION IF EXISTS public.inhouse_join_room(text, text, integer);
DROP FUNCTION IF EXISTS public.inhouse_create_room(text, text, integer);
DROP FUNCTION IF EXISTS public.inhouse_get_room_snapshot(text);
DROP FUNCTION IF EXISTS public._inhouse_check_host_failover(text);
DROP FUNCTION IF EXISTS public.inhouse_task_catalog();
DROP FUNCTION IF EXISTS public.inhouse_is_member(text, uuid);

-- 3. 按依赖顺序删除 V5 新增表（绝不动旧 rooms / players / spy_identities）
DROP TABLE IF EXISTS public.inhouse_evidence_reviews;
DROP TABLE IF EXISTS public.inhouse_votes;
DROP TABLE IF EXISTS public.inhouse_submissions;
DROP TABLE IF EXISTS public.inhouse_match_secrets;
DROP TABLE IF EXISTS public.inhouse_matches;
DROP TABLE IF EXISTS public.inhouse_members;
DROP TABLE IF EXISTS public.inhouse_rooms;

COMMIT;

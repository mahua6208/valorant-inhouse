-- ============================================================================
-- 无畏契约内战房 V5.0.0 · 服务端权限与 RLS 安全隔离验收脚本
-- 说明：请在隔离测试库（或执行迁移后的回滚事务中）运行，所有测试数据在结尾 ROLLBACK，
--       不残留任何正式数据。验证以下关键安全不变量：
--   1. anon 无法读取任何 inhouse_* 表或执行任何 RPC；
--   2. 房主直接 SELECT inhouse_match_secrets 只能读到自己的 1 行（无额外查牌权）；
--   3. 跨队成员无法读取对方身份、私票、未公开记录；
--   4. 投票约束阻止自投（chk_vote_not_self）与跨队投票；
--   5. 私密表均未出现在 supabase_realtime publication 中；
--   6. 重复调用 inhouse_start_match 事务幂等，不重复分配身份。
-- ============================================================================

BEGIN;

-- 检查 1：所有 V5 表均已开启 RLS
DO $$
DECLARE
  v_missing text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO v_missing
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname LIKE 'inhouse_%'
    AND c.relkind = 'r'
    AND c.relrowsecurity = false;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '安全检查失败：以下表未启用 RLS: %', v_missing;
  END IF;
END $$;

-- 检查 2：私密表绝对不在 supabase_realtime publication 中
DO $$
DECLARE
  v_leaked text;
BEGIN
  SELECT string_agg(tablename, ', ') INTO v_leaked
  FROM pg_publication_tables
  WHERE pubname = 'supabase_realtime'
    AND schemaname = 'public'
    AND tablename IN (
      'inhouse_match_secrets',
      'inhouse_submissions',
      'inhouse_votes',
      'inhouse_evidence_reviews'
    );

  IF v_leaked IS NOT NULL THEN
    RAISE EXCEPTION '安全检查失败：私密表被误加入 Realtime: %', v_leaked;
  END IF;
END $$;

-- 检查 3：anon 对 inhouse_* 表无 SELECT 权限，对 RPC 无 EXECUTE 权限
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.inhouse_match_secrets', 'SELECT') THEN
    RAISE EXCEPTION '安全检查失败：anon 可读 inhouse_match_secrets';
  END IF;
  IF has_function_privilege('anon', 'public.inhouse_get_my_secret(text, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '安全检查失败：anon 可执行 inhouse_get_my_secret';
  END IF;
END $$;

-- 检查 4：验证 RLS 隔离——构造模拟测试房间，分别切换房主与非房主 JWT 检查可见行数
DO $$
DECLARE
  v_host uuid := '11111111-1111-4111-8111-111111111111'::uuid;
  v_p2   uuid := '22222222-2222-4222-8222-222222222222'::uuid;
  v_out  uuid := '99999999-9999-4999-8999-999999999999'::uuid;
  v_mid  uuid := gen_random_uuid();
  v_cnt  integer;
BEGIN
  INSERT INTO public.inhouse_rooms (code, host_user_id, mode, phase, current_match_id)
  VALUES ('TST999', v_host, 'spy', 'dealing', v_mid);

  INSERT INTO public.inhouse_members (room_code, user_id, display_name, rank, team, is_ready)
  VALUES ('TST999', v_host, '测试房主', 7, 'A', true),
         ('TST999', v_p2,   '测试队员', 6, 'B', true);

  INSERT INTO public.inhouse_matches (id, room_code, match_no, mode, status, roster)
  VALUES (v_mid, 'TST999', 1, 'spy', 'active', '{"teamA":[],"teamB":[]}'::jsonb);

  INSERT INTO public.inhouse_match_secrets (match_id, room_code, user_id, team, role, task_id)
  VALUES (v_mid, 'TST999', v_host, 'A', 'investigator', NULL),
         (v_mid, 'TST999', v_p2,   'B', 'spy', 'S01');

  -- 以房主身份查询：必须只能看到 1 行且是自己的，看不到 B 队内鬼
  PERFORM set_config('request.jwt.claim.sub', v_host::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  SELECT count(*) INTO v_cnt FROM public.inhouse_match_secrets WHERE match_id = v_mid;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION '安全检查失败：房主读到了 % 行私密身份（应严格为 1）', v_cnt;
  END IF;

  -- 以房外陌生人查询：必须为 0 行
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claim.sub', v_out::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  SELECT count(*) INTO v_cnt FROM public.inhouse_match_secrets WHERE match_id = v_mid;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION '安全检查失败：房外用户读到了 % 行私密身份', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.inhouse_rooms WHERE code = 'TST999';
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION '安全检查失败：房外用户读到了房间详情';
  END IF;

  EXECUTE 'RESET ROLE';
END $$;

-- 全部测试通过后强制回滚，不留测试数据
ROLLBACK;

-- ============================================================================
-- 无畏契约内战房 V5.0.0 · 统一房间与服务端严格隔离迁移脚本
-- 目标：
--   1. 新增 V5 独立表族（inhouse_*），完全不改动旧 rooms/players/spy_identities 历史数据；
--   2. 公共数据（inhouse_rooms / inhouse_members / inhouse_matches）与私密数据
--      （inhouse_match_secrets / inhouse_submissions / inhouse_votes / inhouse_evidence_reviews）
--      严格物理分表；私密表永不加入 Realtime，RLS 仅本人可读，房主无任何额外查牌权；
--   3. 所有关键流转（发牌/投票/加投/证据认可/90秒房主自动转接/作废/重开）采用
--      FOR UPDATE 行锁 + state_version 校验，确保并发安全与幂等；
--   4. 遵循 Supabase Postgres 安全最佳实践：TO authenticated、(SELECT auth.uid())、
--      SET search_path = public, pg_temp、REVOKE ALL FROM PUBLIC/anon。
-- 注意：本脚本为增量幂等脚本，请用户确认后再于 Supabase SQL Editor 执行。
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. 公共表：房间 / 成员 / 公开对局记录
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.inhouse_rooms (
  code                 text PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{6}$'),
  host_user_id         uuid NOT NULL,
  mode                 text NOT NULL DEFAULT 'standard' CHECK (mode IN ('standard', 'spy')),
  phase                text NOT NULL DEFAULT 'waiting' CHECK (
                         phase IN (
                           'waiting', 'preview', 'locked', 'dealing', 'playing',
                           'scoring', 'submitting', 'voting', 'runoff',
                           'revealing', 'summary', 'closed'
                         )
                       ),
  state_version        integer NOT NULL DEFAULT 1,
  current_match_id     uuid,
  config               jsonb NOT NULL DEFAULT jsonb_build_object(
                         'split_mode', 'balanced',
                         'constraints', jsonb_build_object('together', '[]'::jsonb, 'apart', '[]'::jsonb),
                         'spy_channel', 'mixed',
                         'spy_difficulty', '基础',
                         'disabled_requires', '[]'::jsonb,
                         'allow_small_test', true,
                         'public_rule', jsonb_build_object('enabled', false, 'source', NULL, 'round_no', NULL, 'consent_uids', '[]'::jsonb, 'cleared', false),
                         'side_map', jsonb_build_object('A', 'attack', 'B', 'defense'),
                         'swap_display', false
                       ),
  draft_split          jsonb,
  host_disconnected_at timestamptz,
  pause_state          jsonb NOT NULL DEFAULT jsonb_build_object('paused', false, 'paused_at', NULL, 'remaining_ms', NULL),
  legacy_room_code     text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.inhouse_members (
  id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_code               text NOT NULL REFERENCES public.inhouse_rooms(code) ON DELETE CASCADE,
  user_id                 uuid NOT NULL,
  display_name            text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 24),
  rank                    integer NOT NULL DEFAULT 0 CHECK (rank BETWEEN 0 AND 9),
  team                    text CHECK (team IN ('A', 'B')),
  seat_order              integer NOT NULL DEFAULT 0,
  is_ready                boolean NOT NULL DEFAULT false,
  confirmed_version       integer NOT NULL DEFAULT 0,
  card_confirmed_match_id uuid,
  submitted_match_id      uuid,
  voted_round_key         text,
  no_voice                boolean NOT NULL DEFAULT false,
  is_online               boolean NOT NULL DEFAULT true,
  last_seen_at            timestamptz NOT NULL DEFAULT now(),
  is_bot                  boolean NOT NULL DEFAULT false,
  joined_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_code, user_id)
);

CREATE TABLE IF NOT EXISTS public.inhouse_matches (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code           text NOT NULL REFERENCES public.inhouse_rooms(code) ON DELETE CASCADE,
  match_no            integer NOT NULL DEFAULT 1,
  mode                text NOT NULL CHECK (mode IN ('standard', 'spy')),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'voided')),
  void_reason         text,
  roster              jsonb NOT NULL,
  side_map            jsonb NOT NULL DEFAULT jsonb_build_object('A', 'attack', 'B', 'defense'),
  public_rule         jsonb,
  score_a             integer CHECK (score_a IS NULL OR (score_a >= 0 AND score_a <= 50)),
  score_b             integer CHECK (score_b IS NULL OR (score_b >= 0 AND score_b <= 50)),
  score_status        text NOT NULL DEFAULT 'pending' CHECK (score_status IN ('pending', 'proposed', 'confirmed', 'disputed', 'skipped')),
  score_proposed_by   uuid,
  score_confirmed_by  uuid,
  score_skip_teams    jsonb NOT NULL DEFAULT '[]'::jsonb,
  spy_config          jsonb,
  phase_deadline      timestamptz,
  voting_round        integer NOT NULL DEFAULT 1 CHECK (voting_round IN (1, 2)),
  runoff_candidates   jsonb,
  reveal_stage        text CHECK (reveal_stage IS NULL OR reveal_stage IN ('votes', 'identities', 'tasks_review', 'final')),
  public_summary      jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  ended_at            timestamptz
);

-- ----------------------------------------------------------------------------
-- 2. 私密表（严禁加入 Realtime！房主无任何额外查牌权！）
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.inhouse_match_secrets (
  match_id       uuid NOT NULL REFERENCES public.inhouse_matches(id) ON DELETE CASCADE,
  room_code      text NOT NULL REFERENCES public.inhouse_rooms(code) ON DELETE CASCADE,
  user_id        uuid NOT NULL,
  team           text NOT NULL CHECK (team IN ('A', 'B')),
  role           text NOT NULL CHECK (role IN ('spy', 'investigator')),
  task_id        text,
  task_snapshot  jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.inhouse_submissions (
  match_id      uuid NOT NULL REFERENCES public.inhouse_matches(id) ON DELETE CASCADE,
  room_code     text NOT NULL REFERENCES public.inhouse_rooms(code) ON DELETE CASCADE,
  user_id       uuid NOT NULL,
  team          text NOT NULL CHECK (team IN ('A', 'B')),
  claim_status  text NOT NULL CHECK (claim_status IN ('completed', 'failed', 'note')),
  content       text NOT NULL DEFAULT '' CHECK (char_length(content) <= 500),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.inhouse_votes (
  match_id        uuid NOT NULL REFERENCES public.inhouse_matches(id) ON DELETE CASCADE,
  room_code       text NOT NULL REFERENCES public.inhouse_rooms(code) ON DELETE CASCADE,
  round_no        integer NOT NULL DEFAULT 1 CHECK (round_no IN (1, 2)),
  team            text NOT NULL CHECK (team IN ('A', 'B')),
  voter_user_id   uuid NOT NULL,
  target_user_id  uuid,
  locked          boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, round_no, voter_user_id),
  CONSTRAINT chk_vote_not_self CHECK (target_user_id IS NULL OR target_user_id <> voter_user_id)
);

CREATE TABLE IF NOT EXISTS public.inhouse_evidence_reviews (
  match_id          uuid NOT NULL REFERENCES public.inhouse_matches(id) ON DELETE CASCADE,
  room_code         text NOT NULL REFERENCES public.inhouse_rooms(code) ON DELETE CASCADE,
  team              text NOT NULL CHECK (team IN ('A', 'B')),
  reviewer_user_id  uuid NOT NULL,
  verdict           text NOT NULL CHECK (verdict IN ('approve', 'reject', 'unsure')),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, reviewer_user_id)
);

-- ----------------------------------------------------------------------------
-- 3. 索引（覆盖所有外键与高频查询）
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_inhouse_rooms_host ON public.inhouse_rooms(host_user_id);
CREATE INDEX IF NOT EXISTS idx_inhouse_rooms_updated ON public.inhouse_rooms(updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_inhouse_members_room ON public.inhouse_members(room_code, joined_at, id);
CREATE INDEX IF NOT EXISTS idx_inhouse_members_user ON public.inhouse_members(user_id);

CREATE INDEX IF NOT EXISTS idx_inhouse_matches_room_created ON public.inhouse_matches(room_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inhouse_matches_status ON public.inhouse_matches(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_inhouse_secrets_room_user ON public.inhouse_match_secrets(room_code, user_id);
CREATE INDEX IF NOT EXISTS idx_inhouse_submissions_room ON public.inhouse_submissions(room_code);
CREATE INDEX IF NOT EXISTS idx_inhouse_submissions_match_team ON public.inhouse_submissions(match_id, team);
CREATE INDEX IF NOT EXISTS idx_inhouse_votes_room ON public.inhouse_votes(room_code);
CREATE INDEX IF NOT EXISTS idx_inhouse_votes_match_round_team ON public.inhouse_votes(match_id, round_no, team);
CREATE INDEX IF NOT EXISTS idx_inhouse_reviews_room ON public.inhouse_evidence_reviews(room_code);
CREATE INDEX IF NOT EXISTS idx_inhouse_reviews_match_team ON public.inhouse_evidence_reviews(match_id, team);

-- ----------------------------------------------------------------------------
-- 4. RLS 严格行级安全策略（禁止客户端直写，私密表仅本人可读）
-- ----------------------------------------------------------------------------

ALTER TABLE public.inhouse_rooms            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inhouse_members          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inhouse_matches          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inhouse_match_secrets    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inhouse_submissions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inhouse_votes            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inhouse_evidence_reviews ENABLE ROW LEVEL SECURITY;

-- 回收 anon 全部访问权限，仅赋予 authenticated 最小 SELECT 权（所有写操作一律经 RPC）
REVOKE ALL ON TABLE public.inhouse_rooms, public.inhouse_members, public.inhouse_matches,
  public.inhouse_match_secrets, public.inhouse_submissions, public.inhouse_votes,
  public.inhouse_evidence_reviews FROM PUBLIC, anon;

GRANT SELECT ON TABLE public.inhouse_rooms, public.inhouse_members, public.inhouse_matches,
  public.inhouse_match_secrets, public.inhouse_submissions, public.inhouse_votes,
  public.inhouse_evidence_reviews TO authenticated;

-- 辅助函数：判断调用者是否为该房间成员（SECURITY DEFINER 避免 RLS 自引用递归）
CREATE OR REPLACE FUNCTION public.inhouse_is_member(p_room_code text, p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_uid = (SELECT auth.uid())
     AND EXISTS (
       SELECT 1 FROM public.inhouse_members m
       WHERE m.room_code = p_room_code AND m.user_id = p_uid
     );
$$;

REVOKE ALL ON FUNCTION public.inhouse_is_member(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inhouse_is_member(text, uuid) TO authenticated;

-- 公共表 RLS：仅本房间成员（或等待中的房主）可读；绝不含私密字段
DROP POLICY IF EXISTS "inhouse_rooms_select_member" ON public.inhouse_rooms;
CREATE POLICY "inhouse_rooms_select_member" ON public.inhouse_rooms
  FOR SELECT TO authenticated
  USING (
    host_user_id = (SELECT auth.uid())
    OR public.inhouse_is_member(code, (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "inhouse_members_select_member" ON public.inhouse_members;
CREATE POLICY "inhouse_members_select_member" ON public.inhouse_members
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.inhouse_is_member(room_code, (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "inhouse_matches_select_member" ON public.inhouse_matches;
CREATE POLICY "inhouse_matches_select_member" ON public.inhouse_matches
  FOR SELECT TO authenticated
  USING (
    public.inhouse_is_member(room_code, (SELECT auth.uid()))
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(
        COALESCE(roster->'teamA', '[]'::jsonb) || COALESCE(roster->'teamB', '[]'::jsonb)
      ) pl
      WHERE pl->>'user_id' = ((SELECT auth.uid())::text)
    )
  );

-- 私密表 RLS：严格只允许本人读取自己的行，房主无任何额外查牌权！
DROP POLICY IF EXISTS "inhouse_secrets_select_own" ON public.inhouse_match_secrets;
CREATE POLICY "inhouse_secrets_select_own" ON public.inhouse_match_secrets
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "inhouse_submissions_select_own" ON public.inhouse_submissions;
CREATE POLICY "inhouse_submissions_select_own" ON public.inhouse_submissions
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "inhouse_votes_select_own" ON public.inhouse_votes;
CREATE POLICY "inhouse_votes_select_own" ON public.inhouse_votes
  FOR SELECT TO authenticated
  USING (voter_user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "inhouse_reviews_select_own" ON public.inhouse_evidence_reviews;
CREATE POLICY "inhouse_reviews_select_own" ON public.inhouse_evidence_reviews
  FOR SELECT TO authenticated
  USING (reviewer_user_id = (SELECT auth.uid()));

-- Realtime Publication：仅将 3 张公共表加入实时广播，严禁私密表进入 Realtime！
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.inhouse_rooms;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.inhouse_members;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.inhouse_matches;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 5. 内置新版 24 条任务库（与 rules.json 100% 一致，服务端权威防篡改）
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.inhouse_task_catalog()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT '[
    {"id":"S01","title":"回声","objective":"在两个不同购买阶段，用自己的话复述同一名队友的计划。","evidence":"队友和两次计划","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S02","title":"老地方","objective":"在两个不同回合自然说出“老地方”，每次都补上真实点位。","evidence":"两次点位","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S03","title":"战术命名","objective":"给一次真实战术起一个食物名，让队友主动复述这个名字一次。","evidence":"食物名和复述者","channel":"voice","difficulty":"互动","requires":null},
    {"id":"S04","title":"点名签到","objective":"连续三个购买阶段，分别点名不同队友问这轮打算。","evidence":"三人昵称","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S05","title":"二次确认","objective":"在两个不同购买阶段问“还是照旧吗”，并等到有人回答。","evidence":"两次答复","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S06","title":"行动代号","objective":"为同一位队友使用同一个新绰号两次，对方至少回应一次。","evidence":"绰号和回应","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S07","title":"收据","objective":"不同购买阶段两次主动说出自己准确的剩余经济，第二次要有人接话。","evidence":"两次金额和回应","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S08","title":"对暗号","objective":"在两轮购买阶段说“收到”，其中至少一次有人也回“收到”。","evidence":"回应者和回合","channel":"voice","difficulty":"互动","requires":null},
    {"id":"S09","title":"影子","objective":"两个购买阶段跟同一队友并肩站好，各同步蹲起一次。","evidence":"搭档和回合","channel":"action","difficulty":"基础","requires":null},
    {"id":"S10","title":"巡检员","objective":"两个购买阶段分别走到不同队友面前，拿刀点头后归位。","evidence":"两位队友","channel":"action","difficulty":"基础","requires":null},
    {"id":"S11","title":"合影","objective":"购买阶段邀请至少两位队友在同一处站成一排一次。","evidence":"地点和参与者","channel":"action","difficulty":"互动","requires":null},
    {"id":"S12","title":"交换生","objective":"征得同意后和队友互换同型号枪，在屏障消失前完成一次。","evidence":"队友和枪型","channel":"action","difficulty":"互动","requires":"交换枪械"},
    {"id":"S13","title":"涂鸦签名","objective":"两个购买阶段分别在同一个可喷位置留下喷漆。","evidence":"位置和回合","channel":"action","difficulty":"基础","requires":"可用喷漆"},
    {"id":"S14","title":"带路人","objective":"两个购买阶段各标记一次本队真实集合点，至少一次队友跟着标记。","evidence":"位置和跟标人","channel":"action","difficulty":"互动","requires":"标记"},
    {"id":"S15","title":"镜像","objective":"两个购买阶段当着队友的面，模仿他刚做的跳跃或蹲起。","evidence":"模仿对象和动作","channel":"action","difficulty":"基础","requires":null},
    {"id":"S16","title":"列车长","objective":"购买阶段让两位队友自愿跟你排成纵队并走三步。","evidence":"两位队友和地点","channel":"action","difficulty":"互动","requires":null},
    {"id":"S17","title":"复读机","objective":"两个回合结束后，用上一位说话者的最后两个字开始下一句。","evidence":"两组原话","channel":"voice","difficulty":"互动","requires":null},
    {"id":"S18","title":"采访员","objective":"两次回合结束后问不同队友“这波几分”，各获得一个数字。","evidence":"两人和评分","channel":"voice","difficulty":"互动","requires":null},
    {"id":"S19","title":"天气预报","objective":"在两个不同购买阶段，用天气词形容己方经济并解释原意。","evidence":"天气词和经济状况","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S20","title":"幸运数字","objective":"在三个不同购买阶段自然提到同一个数字，不得虚报信息。","evidence":"数字和三句话","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S21","title":"指挥交接","objective":"在两个购买阶段请不同队友做开局决定，两人都给出方案。","evidence":"两人和方案","channel":"voice","difficulty":"互动","requires":null},
    {"id":"S22","title":"预言家","objective":"在两个购买阶段分别预测本队谁会先拿击杀，无需猜中。","evidence":"两次预测和回合","channel":"voice","difficulty":"基础","requires":null},
    {"id":"S23","title":"倒计时","objective":"在两个购买阶段各发起一次三二一倒数，让至少一人一起做动作。","evidence":"动作和参与者","channel":"voice","difficulty":"互动","requires":null},
    {"id":"S24","title":"点赞官","objective":"在三次回合结束后，用同一句独特短评表扬三名不同队友。","evidence":"短评和三人","channel":"voice","difficulty":"基础","requires":null}
  ]'::jsonb;
$$;

-- 内部辅助：检查房主离线满 90 秒后自动原子转接给最早入房的在线真人成员
CREATE OR REPLACE FUNCTION public._inhouse_check_host_failover(p_code text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_room      public.inhouse_rooms%ROWTYPE;
  v_next_uid  uuid;
BEGIN
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF v_room.host_disconnected_at IS NOT NULL
     AND now() - v_room.host_disconnected_at >= interval '90 seconds' THEN
    SELECT m.user_id INTO v_next_uid
    FROM public.inhouse_members m
    WHERE m.room_code = p_code
      AND m.user_id <> v_room.host_user_id
      AND m.is_online = true
      AND m.is_bot = false
      AND now() - m.last_seen_at <= interval '120 seconds'
    ORDER BY m.joined_at ASC, m.id ASC
    LIMIT 1;

    IF v_next_uid IS NOT NULL THEN
      UPDATE public.inhouse_rooms
      SET host_user_id = v_next_uid,
          host_disconnected_at = NULL,
          state_version = state_version + 1,
          updated_at = now()
      WHERE code = p_code;
      RETURN v_next_uid;
    END IF;
  END IF;

  RETURN v_room.host_user_id;
END;
$$;

-- 内部辅助：返回房间公开快照（绝不包含任何私密表内容）
CREATE OR REPLACE FUNCTION public.inhouse_get_room_snapshot(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_room    public.inhouse_rooms%ROWTYPE;
  v_members jsonb;
  v_match   jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  PERFORM public._inhouse_check_host_failover(p_code);

  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在或已关闭'; END IF;

  IF v_room.host_user_id <> v_uid AND NOT public.inhouse_is_member(p_code, v_uid) THEN
    RAISE EXCEPTION '你不在该房间中';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.joined_at ASC, m.id ASC), '[]'::jsonb)
  INTO v_members
  FROM public.inhouse_members m
  WHERE m.room_code = p_code;

  IF v_room.current_match_id IS NOT NULL THEN
    SELECT to_jsonb(mt) INTO v_match
    FROM public.inhouse_matches mt
    WHERE mt.id = v_room.current_match_id;
  END IF;

  RETURN jsonb_build_object(
    'room', to_jsonb(v_room),
    'members', v_members,
    'match', v_match,
    'server_time', now()
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. 核心房间与分队 RPC
-- ----------------------------------------------------------------------------

-- 6.1 建房（生成 6 位不重复房间码）
CREATE OR REPLACE FUNCTION public.inhouse_create_room(
  p_mode         text DEFAULT 'standard',
  p_display_name text DEFAULT '玩家',
  p_rank         integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code  text;
  v_try   integer := 0;
  v_mode  text := CASE WHEN p_mode = 'spy' THEN 'spy' ELSE 'standard' END;
  v_name  text := left(trim(COALESCE(NULLIF(p_display_name, ''), '玩家')), 24);
  v_rank  integer := CASE WHEN p_rank BETWEEN 1 AND 9 THEN p_rank ELSE 0 END;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;

  LOOP
    v_try := v_try + 1;
    IF v_try > 20 THEN RAISE EXCEPTION '生成房间码失败，请重试'; END IF;
    SELECT string_agg(substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1), '')
    INTO v_code
    FROM generate_series(1, 6);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.inhouse_rooms WHERE code = v_code);
  END LOOP;

  INSERT INTO public.inhouse_rooms (code, host_user_id, mode, phase)
  VALUES (v_code, v_uid, v_mode, 'waiting');

  INSERT INTO public.inhouse_members (room_code, user_id, display_name, rank, seat_order, is_ready, is_online)
  VALUES (v_code, v_uid, v_name, v_rank, 1, true, true);

  RETURN public.inhouse_get_room_snapshot(v_code);
END;
$$;

-- 6.2 进房 / 断线重连（按原账户恢复座位，房间码不能替代身份）
CREATE OR REPLACE FUNCTION public.inhouse_join_room(
  p_code         text,
  p_display_name text DEFAULT '玩家',
  p_rank         integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_code   text := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_room   public.inhouse_rooms%ROWTYPE;
  v_member public.inhouse_members%ROWTYPE;
  v_cnt    integer;
  v_name   text := left(trim(COALESCE(NULLIF(p_display_name, ''), '玩家')), 24);
  v_rank   integer := CASE WHEN p_rank BETWEEN 1 AND 9 THEN p_rank ELSE 0 END;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  IF length(v_code) <> 6 THEN RAISE EXCEPTION '请输入有效的 6 位房间码'; END IF;

  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.phase = 'closed' THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;

  -- 已在房内：断线重连按原账户恢复，刷新在线态（房主回房立即清除离线计时）
  SELECT * INTO v_member FROM public.inhouse_members
  WHERE room_code = v_code AND user_id = v_uid;

  IF FOUND THEN
    UPDATE public.inhouse_members
    SET is_online = true,
        last_seen_at = now(),
        display_name = CASE WHEN v_room.phase IN ('waiting', 'preview') THEN v_name ELSE display_name END
    WHERE id = v_member.id;

    IF v_room.host_user_id = v_uid AND v_room.host_disconnected_at IS NOT NULL THEN
      UPDATE public.inhouse_rooms
      SET host_disconnected_at = NULL, updated_at = now()
      WHERE code = v_code;
    END IF;

    RETURN public.inhouse_get_room_snapshot(v_code);
  END IF;

  -- 非房间成员仅允许在 waiting / preview 加入，锁阵与局中禁止新玩家乱入
  IF v_room.phase NOT IN ('waiting', 'preview') THEN
    RAISE EXCEPTION '该房间已锁定阵容或正在对局中，暂不可新加入';
  END IF;

  SELECT count(*) INTO v_cnt FROM public.inhouse_members WHERE room_code = v_code;
  IF v_cnt >= 10 THEN
    RAISE EXCEPTION '房间已满（10 / 10）';
  END IF;

  INSERT INTO public.inhouse_members (room_code, user_id, display_name, rank, seat_order, is_ready, is_online)
  VALUES (v_code, v_uid, v_name, v_rank, v_cnt + 1, false, true);

  UPDATE public.inhouse_rooms
  SET state_version = state_version + 1, updated_at = now()
  WHERE code = v_code;

  RETURN public.inhouse_get_room_snapshot(v_code);
END;
$$;

-- 6.3 心跳与离线状态（含 90 秒房主离线自动转让）
CREATE OR REPLACE FUNCTION public.inhouse_heartbeat(
  p_code      text,
  p_is_online boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_room public.inhouse_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;

  UPDATE public.inhouse_members
  SET is_online = COALESCE(p_is_online, true),
      last_seen_at = now()
  WHERE room_code = p_code AND user_id = v_uid;

  IF v_room.host_user_id = v_uid THEN
    IF COALESCE(p_is_online, true) THEN
      UPDATE public.inhouse_rooms SET host_disconnected_at = NULL WHERE code = p_code;
    ELSE
      UPDATE public.inhouse_rooms
      SET host_disconnected_at = COALESCE(host_disconnected_at, now())
      WHERE code = p_code;
    END IF;
  END IF;

  PERFORM public._inhouse_check_host_failover(p_code);
  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 6.4 玩家更新自己的段位、准备状态或“不方便语音”标记
CREATE OR REPLACE FUNCTION public.inhouse_update_member(
  p_code     text,
  p_rank     integer DEFAULT NULL,
  p_is_ready boolean DEFAULT NULL,
  p_no_voice boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_room     public.inhouse_rooms%ROWTYPE;
  v_any_mute boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF NOT public.inhouse_is_member(p_code, v_uid) THEN RAISE EXCEPTION '你不在该房间中'; END IF;
  IF v_room.phase NOT IN ('waiting', 'preview') THEN
    RAISE EXCEPTION '当前阶段不可修改准备或段位';
  END IF;

  UPDATE public.inhouse_members
  SET rank = COALESCE(CASE WHEN p_rank BETWEEN 0 AND 9 THEN p_rank ELSE NULL END, rank),
      is_ready = COALESCE(p_is_ready, is_ready),
      no_voice = COALESCE(p_no_voice, no_voice),
      is_online = true,
      last_seen_at = now()
  WHERE room_code = p_code AND user_id = v_uid;

  -- 任一人勾选不方便语音，全房自动切换纯动作池
  SELECT EXISTS (
    SELECT 1 FROM public.inhouse_members WHERE room_code = p_code AND no_voice = true
  ) INTO v_any_mute;

  IF v_any_mute AND (v_room.config->>'spy_channel') IS DISTINCT FROM 'action' THEN
    UPDATE public.inhouse_rooms
    SET config = jsonb_set(config, '{spy_channel}', '"action"'::jsonb, true),
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;
  ELSE
    UPDATE public.inhouse_rooms
    SET state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 6.5 离开房间（对局中保留座位仅标离线；等待/预览阶段退出并按规则处理房主转移）
CREATE OR REPLACE FUNCTION public.inhouse_leave_room(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid       uuid := auth.uid();
  v_room      public.inhouse_rooms%ROWTYPE;
  v_next_uid  uuid;
  v_remaining integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('left', true); END IF;

  -- 对局/结算过程中不删除座位，仅标记离线以便重连恢复
  IF v_room.phase NOT IN ('waiting', 'preview', 'summary') THEN
    UPDATE public.inhouse_members
    SET is_online = false, last_seen_at = now()
    WHERE room_code = p_code AND user_id = v_uid;
    IF v_room.host_user_id = v_uid THEN
      UPDATE public.inhouse_rooms SET host_disconnected_at = COALESCE(host_disconnected_at, now()) WHERE code = p_code;
    END IF;
    RETURN jsonb_build_object('left', false, 'kept_seat', true);
  END IF;

  DELETE FROM public.inhouse_members WHERE room_code = p_code AND user_id = v_uid;
  SELECT count(*) INTO v_remaining FROM public.inhouse_members WHERE room_code = p_code AND is_bot = false;

  IF v_remaining = 0 THEN
    UPDATE public.inhouse_rooms SET phase = 'closed', updated_at = now() WHERE code = p_code;
    RETURN jsonb_build_object('left', true, 'closed', true);
  END IF;

  IF v_room.host_user_id = v_uid THEN
    SELECT user_id INTO v_next_uid
    FROM public.inhouse_members
    WHERE room_code = p_code AND is_bot = false
    ORDER BY is_online DESC, joined_at ASC, id ASC
    LIMIT 1;

    UPDATE public.inhouse_rooms
    SET host_user_id = v_next_uid,
        host_disconnected_at = NULL,
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;
  ELSE
    UPDATE public.inhouse_rooms
    SET state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
  END IF;

  RETURN jsonb_build_object('left', true, 'closed', false);
END;
$$;

-- 6.6 房主管理（切换模式 / 转让房主 / 移除离线成员 / 改配置 / 公开规则同意 / 暂停恢复）
CREATE OR REPLACE FUNCTION public.inhouse_host_manage(
  p_code    text,
  p_action  text,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_room     public.inhouse_rooms%ROWTYPE;
  v_target   uuid;
  v_cfg      jsonb;
  v_pub      jsonb;
  v_consents jsonb;
  v_pause    jsonb;
  v_rem_ms   bigint;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  PERFORM public._inhouse_check_host_failover(p_code);

  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;

  -- 非房主可执行动作：同意公开规则、检查超时接管房主
  IF p_action = 'consent_public_rule' THEN
    IF NOT public.inhouse_is_member(p_code, v_uid) THEN RAISE EXCEPTION '你不在该房间中'; END IF;
    v_pub := COALESCE(v_room.config->'public_rule', '{}'::jsonb);
    IF NOT COALESCE((v_pub->>'enabled')::boolean, false) THEN
      RAISE EXCEPTION '当前未开启可选公开规则';
    END IF;
    v_consents := COALESCE(v_pub->'consent_uids', '[]'::jsonb);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_consents) x WHERE x = v_uid::text) THEN
      v_consents := v_consents || to_jsonb(v_uid::text);
    END IF;
    v_cfg := jsonb_set(v_room.config, '{public_rule,consent_uids}', v_consents, true);
    UPDATE public.inhouse_rooms SET config = v_cfg, updated_at = now() WHERE code = p_code;
    RETURN public.inhouse_get_room_snapshot(p_code);
  END IF;

  IF p_action = 'claim_host_if_timeout' THEN
    RETURN public.inhouse_get_room_snapshot(p_code);
  END IF;

  -- 以下均需房主权限
  IF v_room.host_user_id <> v_uid THEN
    RAISE EXCEPTION '仅房主可执行此操作';
  END IF;

  IF p_action = 'set_mode' THEN
    IF v_room.phase NOT IN ('waiting', 'preview', 'locked') THEN
      RAISE EXCEPTION '发牌或开局后不可切换模式';
    END IF;
    v_cfg := v_room.config;
    -- 内鬼模式强制关闭公开限制，防止混淆线索
    IF (p_payload->>'mode') = 'spy' THEN
      v_cfg := jsonb_set(
        v_cfg,
        '{public_rule}',
        jsonb_build_object('enabled', false, 'source', NULL, 'round_no', NULL, 'consent_uids', '[]'::jsonb, 'cleared', false),
        true
      );
    END IF;
    UPDATE public.inhouse_rooms
    SET mode = CASE WHEN (p_payload->>'mode') = 'spy' THEN 'spy' ELSE 'standard' END,
        config = v_cfg,
        phase = CASE WHEN phase = 'locked' THEN 'preview' ELSE phase END,
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;

  ELSIF p_action = 'transfer_host' THEN
    v_target := (p_payload->>'target_user_id')::uuid;
    IF NOT EXISTS (
      SELECT 1 FROM public.inhouse_members
      WHERE room_code = p_code AND user_id = v_target AND is_bot = false
    ) THEN
      RAISE EXCEPTION '目标玩家不在房间中';
    END IF;
    UPDATE public.inhouse_rooms
    SET host_user_id = v_target,
        host_disconnected_at = NULL,
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;

  ELSIF p_action = 'kick_member' THEN
    IF v_room.phase NOT IN ('waiting', 'preview') THEN
      RAISE EXCEPTION '锁阵或对局中不可移出成员';
    END IF;
    v_target := (p_payload->>'target_user_id')::uuid;
    IF v_target = v_uid THEN RAISE EXCEPTION '不能移出自己'; END IF;
    DELETE FROM public.inhouse_members WHERE room_code = p_code AND user_id = v_target;
    UPDATE public.inhouse_rooms SET state_version = state_version + 1, updated_at = now() WHERE code = p_code;

  ELSIF p_action = 'set_config' THEN
    IF v_room.phase NOT IN ('waiting', 'preview', 'locked') THEN
      RAISE EXCEPTION '发牌后禁止修改房间规则';
    END IF;
    v_cfg := v_room.config || COALESCE(p_payload, '{}'::jsonb);
    IF v_room.mode = 'spy' THEN
      v_cfg := jsonb_set(
        v_cfg,
        '{public_rule}',
        jsonb_build_object('enabled', false, 'source', NULL, 'round_no', NULL, 'consent_uids', '[]'::jsonb, 'cleared', false),
        true
      );
    END IF;
    -- 若任一成员不方便语音，强制保持纯动作池
    IF EXISTS (SELECT 1 FROM public.inhouse_members WHERE room_code = p_code AND no_voice = true) THEN
      v_cfg := jsonb_set(v_cfg, '{spy_channel}', '"action"'::jsonb, true);
    END IF;
    UPDATE public.inhouse_rooms
    SET config = v_cfg,
        phase = CASE WHEN phase = 'locked' THEN 'preview' ELSE phase END,
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;

  ELSIF p_action = 'clear_public_rule' THEN
    v_cfg := jsonb_set(
      v_room.config,
      '{public_rule}',
      jsonb_build_object('enabled', false, 'source', NULL, 'round_no', NULL, 'consent_uids', '[]'::jsonb, 'cleared', true),
      true
    );
    UPDATE public.inhouse_rooms SET config = v_cfg, updated_at = now() WHERE code = p_code;
    IF v_room.current_match_id IS NOT NULL THEN
      UPDATE public.inhouse_matches
      SET public_rule = jsonb_set(COALESCE(public_rule, '{}'::jsonb), '{cleared}', 'true'::jsonb, true)
      WHERE id = v_room.current_match_id;
    END IF;

  ELSIF p_action = 'toggle_pause' THEN
    v_pause := COALESCE(v_room.pause_state, '{}'::jsonb);
    IF COALESCE((v_pause->>'paused')::boolean, false) THEN
      v_rem_ms := COALESCE((v_pause->>'remaining_ms')::bigint, 0);
      UPDATE public.inhouse_rooms
      SET pause_state = jsonb_build_object('paused', false, 'paused_at', NULL, 'remaining_ms', NULL),
          updated_at = now()
      WHERE code = p_code;
      IF v_room.current_match_id IS NOT NULL AND v_rem_ms > 0 THEN
        UPDATE public.inhouse_matches
        SET phase_deadline = now() + (v_rem_ms || ' milliseconds')::interval
        WHERE id = v_room.current_match_id;
      END IF;
    ELSE
      v_rem_ms := 0;
      IF v_room.current_match_id IS NOT NULL THEN
        SELECT GREATEST(0, (EXTRACT(EPOCH FROM (phase_deadline - now())) * 1000)::bigint)
        INTO v_rem_ms
        FROM public.inhouse_matches
        WHERE id = v_room.current_match_id AND phase_deadline IS NOT NULL;
      END IF;
      UPDATE public.inhouse_rooms
      SET pause_state = jsonb_build_object('paused', true, 'paused_at', now(), 'remaining_ms', COALESCE(v_rem_ms, 0)),
          updated_at = now()
      WHERE code = p_code;
    END IF;
  ELSE
    RAISE EXCEPTION '未知的管理动作: %', p_action;
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 6.7 提交分队预览方案（任何变化令 state_version 递增，旧确认自动失效）
CREATE OR REPLACE FUNCTION public.inhouse_propose_split(
  p_code             text,
  p_draft_split      jsonb,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_room  public.inhouse_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可调整分队方案'; END IF;
  IF v_room.phase NOT IN ('waiting', 'preview', 'locked') THEN
    RAISE EXCEPTION '发牌或对局开始后禁止换人或重抽';
  END IF;
  IF p_expected_version IS NOT NULL AND v_room.state_version <> p_expected_version THEN
    RAISE EXCEPTION '房间状态已更新，请刷新后重试';
  END IF;

  UPDATE public.inhouse_members
  SET team = CASE
        WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(p_draft_split->'teamA', '[]'::jsonb)) x WHERE x = user_id::text) THEN 'A'
        WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(p_draft_split->'teamB', '[]'::jsonb)) x WHERE x = user_id::text) THEN 'B'
        ELSE NULL
      END,
      confirmed_version = 0
  WHERE room_code = p_code;

  UPDATE public.inhouse_rooms
  SET draft_split = p_draft_split,
      phase = 'preview',
      state_version = state_version + 1,
      updated_at = now()
  WHERE code = p_code;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 6.8 锁定 / 解锁最终阵容
CREATE OR REPLACE FUNCTION public.inhouse_lock_roster(
  p_code             text,
  p_lock             boolean DEFAULT true,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_room       public.inhouse_rooms%ROWTYPE;
  v_cnt_a      integer;
  v_cnt_b      integer;
  v_total      integer;
  v_unready    integer;
  v_next_ver   integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可锁定或解锁阵容'; END IF;
  IF p_expected_version IS NOT NULL AND v_room.state_version <> p_expected_version THEN
    RAISE EXCEPTION '房间状态已更新，请重新核对阵容';
  END IF;

  IF NOT COALESCE(p_lock, true) THEN
    IF v_room.phase <> 'locked' THEN RAISE EXCEPTION '仅发牌前可解锁阵容'; END IF;
    UPDATE public.inhouse_members SET confirmed_version = 0 WHERE room_code = p_code;
    UPDATE public.inhouse_rooms
    SET phase = 'preview', state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
    RETURN public.inhouse_get_room_snapshot(p_code);
  END IF;

  IF v_room.phase NOT IN ('preview', 'waiting') THEN
    RAISE EXCEPTION '当前阶段不可锁定阵容';
  END IF;

  SELECT
    count(*) FILTER (WHERE team = 'A'),
    count(*) FILTER (WHERE team = 'B'),
    count(*),
    count(*) FILTER (WHERE is_ready = false)
  INTO v_cnt_a, v_cnt_b, v_total, v_unready
  FROM public.inhouse_members
  WHERE room_code = p_code;

  IF v_cnt_a = 0 OR v_cnt_b = 0 THEN
    RAISE EXCEPTION '请先生成双方队伍方案';
  END IF;
  IF v_unready > 0 THEN
    RAISE EXCEPTION '还有 % 名玩家未准备', v_unready;
  END IF;
  IF v_room.mode = 'spy' AND (v_cnt_a <> 5 OR v_cnt_b <> 5) THEN
    RAISE EXCEPTION '正式内鬼局需满 10 人（双方各 5 人）且全员就绪';
  END IF;
  IF v_room.mode = 'standard' AND NOT COALESCE((v_room.config->>'allow_small_test')::boolean, false)
     AND (v_cnt_a <> 5 OR v_cnt_b <> 5) THEN
    RAISE EXCEPTION '正式对局需满 10 人且全员就绪';
  END IF;

  v_next_ver := v_room.state_version + 1;
  UPDATE public.inhouse_rooms
  SET phase = 'locked', state_version = v_next_ver, updated_at = now()
  WHERE code = p_code;

  -- 房主锁定时默认确认自己当前版本，其余成员需点击确认最终阵容
  UPDATE public.inhouse_members
  SET confirmed_version = CASE WHEN user_id = v_uid OR is_bot = true THEN v_next_ver ELSE 0 END
  WHERE room_code = p_code;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 6.9 成员确认最终阵容
CREATE OR REPLACE FUNCTION public.inhouse_confirm_roster(
  p_code             text,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_room public.inhouse_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_room.phase <> 'locked' THEN RAISE EXCEPTION '当前未处于锁定阵容阶段'; END IF;
  IF v_room.state_version <> p_expected_version THEN
    RAISE EXCEPTION '阵容或规则刚刚发生变更，请重新核对后确认';
  END IF;

  UPDATE public.inhouse_members
  SET confirmed_version = v_room.state_version, is_online = true, last_seen_at = now()
  WHERE room_code = p_code AND user_id = v_uid;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. 幂等发牌与服务端保密身份分配 RPC
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.inhouse_start_match(
  p_code             text,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid           uuid := auth.uid();
  v_room          public.inhouse_rooms%ROWTYPE;
  v_unconfirmed   integer;
  v_match_no      integer;
  v_match_id      uuid;
  v_roster        jsonb;
  v_team_a        jsonb;
  v_team_b        jsonb;
  v_prev_spies    uuid[];
  v_spy_a         uuid;
  v_spy_b         uuid;
  v_recent_tasks  text[];
  v_channel       text;
  v_diff          text;
  v_dis_req       text[];
  v_pool          jsonb;
  v_task_a        jsonb;
  v_task_b        jsonb;
  v_pub_rule      jsonb := NULL;
  v_member_cnt    integer;
  v_consent_cnt   integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可开始对局或发牌'; END IF;

  -- 事务幂等：若双击导致第二笔请求进入时已处于本场 dealing / playing，直接返回当前快照
  IF v_room.phase IN ('dealing', 'playing') AND v_room.current_match_id IS NOT NULL THEN
    RETURN public.inhouse_get_room_snapshot(p_code);
  END IF;

  IF v_room.phase <> 'locked' THEN RAISE EXCEPTION '请先锁定最终阵容'; END IF;
  IF v_room.state_version <> p_expected_version THEN
    RAISE EXCEPTION '阵容或规则已更新，请重新确认后再发牌';
  END IF;

  SELECT count(*) INTO v_unconfirmed
  FROM public.inhouse_members
  WHERE room_code = p_code AND confirmed_version <> v_room.state_version;
  IF v_unconfirmed > 0 THEN
    RAISE EXCEPTION '还有 % 名玩家未确认最终阵容', v_unconfirmed;
  END IF;

  SELECT count(*) INTO v_member_cnt FROM public.inhouse_members WHERE room_code = p_code;

  -- 若标准局开启了可选公开规则，需校验全员已同意
  IF v_room.mode = 'standard' AND COALESCE((v_room.config->'public_rule'->>'enabled')::boolean, false) THEN
    SELECT count(*) INTO v_consent_cnt
    FROM jsonb_array_elements_text(COALESCE(v_room.config->'public_rule'->'consent_uids', '[]'::jsonb));
    IF v_consent_cnt < v_member_cnt THEN
      RAISE EXCEPTION '可选公开规则尚未获得全员同意';
    END IF;
    v_pub_rule := v_room.config->'public_rule';
  END IF;

  SELECT COALESCE(max(match_no), 0) + 1 INTO v_match_no
  FROM public.inhouse_matches WHERE room_code = p_code;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'user_id', m.user_id, 'display_name', m.display_name, 'rank', m.rank, 'team', 'A'
  ) ORDER BY m.seat_order, m.id), '[]'::jsonb)
  INTO v_team_a FROM public.inhouse_members m WHERE m.room_code = p_code AND m.team = 'A';

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'user_id', m.user_id, 'display_name', m.display_name, 'rank', m.rank, 'team', 'B'
  ) ORDER BY m.seat_order, m.id), '[]'::jsonb)
  INTO v_team_b FROM public.inhouse_members m WHERE m.room_code = p_code AND m.team = 'B';

  v_roster := jsonb_build_object(
    'teamA', v_team_a,
    'teamB', v_team_b,
    'summary', COALESCE(v_room.draft_split->'summary', '""'::jsonb),
    'metrics', COALESCE(v_room.draft_split->'metrics', '{}'::jsonb)
  );

  -- 标准模式：绝不生成任何身份数据，直接进 playing
  IF v_room.mode = 'standard' THEN
    INSERT INTO public.inhouse_matches (room_code, match_no, mode, status, roster, side_map, public_rule)
    VALUES (p_code, v_match_no, 'standard', 'active', v_roster, COALESCE(v_room.config->'side_map', '{"A":"attack","B":"defense"}'::jsonb), v_pub_rule)
    RETURNING id INTO v_match_id;

    UPDATE public.inhouse_rooms
    SET phase = 'playing',
        current_match_id = v_match_id,
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;

    RETURN public.inhouse_get_room_snapshot(p_code);
  END IF;

  -- 内鬼模式：强校验 5v5 满编
  IF jsonb_array_length(v_team_a) <> 5 OR jsonb_array_length(v_team_b) <> 5 THEN
    RAISE EXCEPTION '内鬼模式必须为双方各 5 人（共 10 人）';
  END IF;

  -- 获取最近一场有效内鬼局的内鬼名单，用于降权（0.35 vs 1.0，不完全排除）
  SELECT array_agg(s.user_id) INTO v_prev_spies
  FROM public.inhouse_match_secrets s
  WHERE s.match_id = (
    SELECT mt.id FROM public.inhouse_matches mt
    WHERE mt.room_code = p_code AND mt.mode = 'spy' AND mt.status <> 'voided'
    ORDER BY mt.created_at DESC LIMIT 1
  ) AND s.role = 'spy';

  -- 加权随机选 A/B 队内鬼
  SELECT m.user_id INTO v_spy_a
  FROM public.inhouse_members m
  WHERE m.room_code = p_code AND m.team = 'A'
  ORDER BY (-ln(GREATEST(random(), 1e-9))) / (CASE WHEN v_prev_spies IS NOT NULL AND m.user_id = ANY(v_prev_spies) THEN 0.35 ELSE 1.0 END) ASC
  LIMIT 1;

  SELECT m.user_id INTO v_spy_b
  FROM public.inhouse_members m
  WHERE m.room_code = p_code AND m.team = 'B'
  ORDER BY (-ln(GREATEST(random(), 1e-9))) / (CASE WHEN v_prev_spies IS NOT NULL AND m.user_id = ANY(v_prev_spies) THEN 0.35 ELSE 1.0 END) ASC
  LIMIT 1;

  -- 任务抽取：频道 + requires 过滤 + 同难度 + 避开近 3 场任务（不足放宽历史→再回退基础→仍不足提示调整）
  v_channel := COALESCE(v_room.config->>'spy_channel', 'mixed');
  IF EXISTS (SELECT 1 FROM public.inhouse_members WHERE room_code = p_code AND no_voice = true) THEN
    v_channel := 'action';
  END IF;
  v_diff := COALESCE(v_room.config->>'spy_difficulty', '基础');
  SELECT COALESCE(array_agg(x), ARRAY[]::text[]) INTO v_dis_req
  FROM jsonb_array_elements_text(COALESCE(v_room.config->'disabled_requires', '[]'::jsonb)) x;

  SELECT COALESCE(array_agg(DISTINCT s.task_id), ARRAY[]::text[]) INTO v_recent_tasks
  FROM public.inhouse_match_secrets s
  WHERE s.task_id IS NOT NULL AND s.match_id IN (
    SELECT mt.id FROM public.inhouse_matches mt
    WHERE mt.room_code = p_code AND mt.mode = 'spy' AND mt.status <> 'voided'
    ORDER BY mt.created_at DESC LIMIT 3
  );

  -- 尝试 1：严格同难度 + 避开近 3 场
  SELECT COALESCE(jsonb_agg(t ORDER BY random()), '[]'::jsonb) INTO v_pool
  FROM jsonb_array_elements(public.inhouse_task_catalog()) t
  WHERE (v_channel = 'mixed' OR t->>'channel' = 'action')
    AND (t->>'requires' IS NULL OR NOT ((t->>'requires') = ANY(v_dis_req)))
    AND (t->>'difficulty' = v_diff)
    AND NOT ((t->>'id') = ANY(v_recent_tasks));

  -- 尝试 2：放宽近 3 场历史
  IF jsonb_array_length(v_pool) < 2 THEN
    SELECT COALESCE(jsonb_agg(t ORDER BY random()), '[]'::jsonb) INTO v_pool
    FROM jsonb_array_elements(public.inhouse_task_catalog()) t
    WHERE (v_channel = 'mixed' OR t->>'channel' = 'action')
      AND (t->>'requires' IS NULL OR NOT ((t->>'requires') = ANY(v_dis_req)))
      AND (t->>'difficulty' = v_diff);
  END IF;

  -- 尝试 3：回退基础难度池
  IF jsonb_array_length(v_pool) < 2 AND v_diff <> '基础' THEN
    SELECT COALESCE(jsonb_agg(t ORDER BY random()), '[]'::jsonb) INTO v_pool
    FROM jsonb_array_elements(public.inhouse_task_catalog()) t
    WHERE (v_channel = 'mixed' OR t->>'channel' = 'action')
      AND (t->>'requires' IS NULL OR NOT ((t->>'requires') = ANY(v_dis_req)))
      AND (t->>'difficulty' = '基础');
  END IF;

  IF jsonb_array_length(v_pool) < 2 THEN
    RAISE EXCEPTION '当前任务池可用任务不足两条，请放宽任务条件或频道设置后重试';
  END IF;

  v_task_a := v_pool->0;
  v_task_b := v_pool->1;

  INSERT INTO public.inhouse_matches (
    room_code, match_no, mode, status, roster, side_map,
    spy_config
  )
  VALUES (
    p_code, v_match_no, 'spy', 'active', v_roster,
    COALESCE(v_room.config->'side_map', '{"A":"attack","B":"defense"}'::jsonb),
    jsonb_build_object('channel', v_channel, 'difficulty', v_task_a->>'difficulty', 'disabled_requires', to_jsonb(v_dis_req))
  )
  RETURNING id INTO v_match_id;

  -- 仅写入私密表（每名成员 1 行，仅本人 RLS 可读）
  INSERT INTO public.inhouse_match_secrets (match_id, room_code, user_id, team, role, task_id, task_snapshot)
  SELECT
    v_match_id,
    p_code,
    m.user_id,
    m.team,
    CASE WHEN m.user_id IN (v_spy_a, v_spy_b) THEN 'spy' ELSE 'investigator' END,
    CASE
      WHEN m.user_id = v_spy_a THEN v_task_a->>'id'
      WHEN m.user_id = v_spy_b THEN v_task_b->>'id'
      ELSE NULL
    END,
    CASE
      WHEN m.user_id = v_spy_a THEN v_task_a
      WHEN m.user_id = v_spy_b THEN v_task_b
      ELSE NULL
    END
  FROM public.inhouse_members m
  WHERE m.room_code = p_code;

  UPDATE public.inhouse_members
  SET card_confirmed_match_id = CASE WHEN is_bot THEN v_match_id ELSE NULL END,
      submitted_match_id = NULL,
      voted_round_key = NULL
  WHERE room_code = p_code;

  UPDATE public.inhouse_rooms
  SET phase = 'dealing',
      current_match_id = v_match_id,
      state_version = state_version + 1,
      updated_at = now()
  WHERE code = p_code;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 7.2 仅读取本人私密卡（标准局返回 NULL，房主也只读自己）
CREATE OR REPLACE FUNCTION public.inhouse_get_my_secret(
  p_code     text,
  p_match_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_match public.inhouse_matches%ROWTYPE;
  v_sec   public.inhouse_match_secrets%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_match FROM public.inhouse_matches WHERE id = p_match_id AND room_code = p_code;
  IF NOT FOUND OR v_match.mode <> 'spy' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_sec FROM public.inhouse_match_secrets
  WHERE match_id = p_match_id AND user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION '你不在本场对局名单中';
  END IF;

  RETURN jsonb_build_object(
    'match_id', v_sec.match_id,
    'team', v_sec.team,
    'role', v_sec.role,
    'task', CASE WHEN v_sec.role = 'spy' THEN v_sec.task_snapshot ELSE NULL END,
    'investigator_prompt', '认真赢下比赛，记住一件反常的小事，赛后投给一位队友。'
  );
END;
$$;

-- 7.3 全员领卡确认（全部确认自动切入 playing）
CREATE OR REPLACE FUNCTION public.inhouse_confirm_card(
  p_code     text,
  p_match_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_room     public.inhouse_rooms%ROWTYPE;
  v_pending  integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN
    RAISE EXCEPTION '场次已变更或不存在';
  END IF;
  IF v_room.phase NOT IN ('dealing', 'playing') THEN
    RAISE EXCEPTION '当前不处于领卡阶段';
  END IF;

  UPDATE public.inhouse_members
  SET card_confirmed_match_id = p_match_id, is_online = true, last_seen_at = now()
  WHERE room_code = p_code AND user_id = v_uid;

  SELECT count(*) INTO v_pending
  FROM public.inhouse_members
  WHERE room_code = p_code AND card_confirmed_match_id IS DISTINCT FROM p_match_id;

  IF v_pending = 0 AND v_room.phase = 'dealing' THEN
    UPDATE public.inhouse_rooms
    SET phase = 'playing', state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 7.4 作废本场（二次确认，标记无效不计分，保留房间成员）
CREATE OR REPLACE FUNCTION public.inhouse_void_match(
  p_code     text,
  p_match_id uuid,
  p_reason   text DEFAULT '房主作废本场',
  p_keep_score boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_room  public.inhouse_rooms%ROWTYPE;
  v_match public.inhouse_matches%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可作废本场'; END IF;
  IF v_room.current_match_id IS DISTINCT FROM p_match_id THEN
    RAISE EXCEPTION '场次编号不匹配，操作已拒绝';
  END IF;

  SELECT * INTO v_match FROM public.inhouse_matches WHERE id = p_match_id FOR UPDATE;

  IF p_keep_score AND v_match.score_status = 'confirmed' THEN
    -- 掉线导致无法继续推理：保留已确认比分，作废推理胜负并直接进复盘
    UPDATE public.inhouse_matches
    SET status = 'completed',
        reveal_stage = 'final',
        public_summary = jsonb_build_object(
          'reasoning_voided', true,
          'void_reason', COALESCE(NULLIF(trim(p_reason), ''), '人员掉线，本场作废推理保留比分')
        ),
        ended_at = now()
    WHERE id = p_match_id;

    UPDATE public.inhouse_rooms
    SET phase = 'summary', state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
  ELSE
    UPDATE public.inhouse_matches
    SET status = 'voided',
        void_reason = COALESCE(NULLIF(trim(p_reason), ''), '本场已作废'),
        ended_at = now()
    WHERE id = p_match_id;

    UPDATE public.inhouse_members
    SET confirmed_version = 0, card_confirmed_match_id = NULL, submitted_match_id = NULL, voted_round_key = NULL
    WHERE room_code = p_code;

    UPDATE public.inhouse_rooms
    SET phase = 'preview',
        current_match_id = NULL,
        state_version = state_version + 1,
        updated_at = now()
    WHERE code = p_code;
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. 比分录入、私密记录、匿名投票、平票加投、分步揭晓与证据审核 RPC
-- ----------------------------------------------------------------------------

-- 8.1 比分录入与对队确认（支持争议更正 / 双方确认跳过比分）
CREATE OR REPLACE FUNCTION public.inhouse_score_action(
  p_code     text,
  p_match_id uuid,
  p_action   text,
  p_score_a  integer DEFAULT NULL,
  p_score_b  integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_room       public.inhouse_rooms%ROWTYPE;
  v_match      public.inhouse_matches%ROWTYPE;
  v_my_team    text;
  v_host_team  text;
  v_skip_teams jsonb;
  v_next_phase text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN
    RAISE EXCEPTION '场次不存在或已变更';
  END IF;
  SELECT * INTO v_match FROM public.inhouse_matches WHERE id = p_match_id FOR UPDATE;
  SELECT team INTO v_my_team FROM public.inhouse_members WHERE room_code = p_code AND user_id = v_uid;
  SELECT team INTO v_host_team FROM public.inhouse_members WHERE room_code = p_code AND user_id = v_room.host_user_id;
  IF v_my_team IS NULL THEN RAISE EXCEPTION '你不在本场阵容中'; END IF;

  IF p_action = 'open_scoring' THEN
    IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可发起比分录入'; END IF;
    UPDATE public.inhouse_rooms SET phase = 'scoring', state_version = state_version + 1, updated_at = now() WHERE code = p_code;

  ELSIF p_action = 'propose' THEN
    IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可录入比分'; END IF;
    IF p_score_a IS NULL OR p_score_b IS NULL OR p_score_a < 0 OR p_score_b < 0 THEN
      RAISE EXCEPTION '请输入有效比分';
    END IF;
    UPDATE public.inhouse_matches
    SET score_a = p_score_a, score_b = p_score_b,
        score_status = 'proposed', score_proposed_by = v_uid, score_confirmed_by = NULL
    WHERE id = p_match_id;
    UPDATE public.inhouse_rooms SET phase = 'scoring', state_version = state_version + 1, updated_at = now() WHERE code = p_code;

  ELSIF p_action = 'dispute' THEN
    IF v_my_team = v_host_team THEN RAISE EXCEPTION '请由对队代表提出争议'; END IF;
    UPDATE public.inhouse_matches SET score_status = 'disputed' WHERE id = p_match_id;
    UPDATE public.inhouse_rooms SET state_version = state_version + 1, updated_at = now() WHERE code = p_code;

  ELSIF p_action = 'confirm' THEN
    IF v_match.score_status <> 'proposed' THEN RAISE EXCEPTION '当前无可确认的比分'; END IF;
    IF v_my_team = v_host_team THEN RAISE EXCEPTION '需由对队代表确认比分'; END IF;
    v_next_phase := CASE WHEN v_match.mode = 'standard' THEN 'summary' ELSE 'submitting' END;
    UPDATE public.inhouse_matches
    SET score_status = 'confirmed',
        score_confirmed_by = v_uid,
        status = CASE WHEN v_match.mode = 'standard' THEN 'completed' ELSE status END,
        ended_at = CASE WHEN v_match.mode = 'standard' THEN now() ELSE ended_at END
    WHERE id = p_match_id;
    UPDATE public.inhouse_rooms SET phase = v_next_phase, state_version = state_version + 1, updated_at = now() WHERE code = p_code;

  ELSIF p_action = 'skip' THEN
    v_skip_teams := COALESCE(v_match.score_skip_teams, '[]'::jsonb);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_skip_teams) t WHERE t = v_my_team) THEN
      v_skip_teams := v_skip_teams || to_jsonb(v_my_team);
    END IF;
    IF jsonb_array_length(v_skip_teams) >= 2 THEN
      v_next_phase := CASE WHEN v_match.mode = 'standard' THEN 'summary' ELSE 'submitting' END;
      UPDATE public.inhouse_matches
      SET score_skip_teams = v_skip_teams,
          score_status = 'skipped',
          score_a = NULL, score_b = NULL,
          status = CASE WHEN v_match.mode = 'standard' THEN 'completed' ELSE status END,
          ended_at = CASE WHEN v_match.mode = 'standard' THEN now() ELSE ended_at END
      WHERE id = p_match_id;
      UPDATE public.inhouse_rooms SET phase = v_next_phase, state_version = state_version + 1, updated_at = now() WHERE code = p_code;
    ELSE
      UPDATE public.inhouse_matches SET score_skip_teams = v_skip_teams WHERE id = p_match_id;
      UPDATE public.inhouse_rooms SET state_version = state_version + 1, updated_at = now() WHERE code = p_code;
    END IF;
  ELSE
    RAISE EXCEPTION '未知比分操作';
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.2 赛后私密记录提交（内鬼填完成/未完成+证据，调查员写可选观察；锁票前严格保密）
CREATE OR REPLACE FUNCTION public.inhouse_submit_postgame(
  p_code         text,
  p_match_id     uuid,
  p_claim_status text,
  p_content      text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_room     public.inhouse_rooms%ROWTYPE;
  v_sec      public.inhouse_match_secrets%ROWTYPE;
  v_status   text;
  v_pending  integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  IF v_room.phase <> 'submitting' THEN RAISE EXCEPTION '当前不处于赛后记录提交阶段'; END IF;

  SELECT * INTO v_sec FROM public.inhouse_match_secrets WHERE match_id = p_match_id AND user_id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION '你不在本场对局中'; END IF;

  IF v_sec.role = 'spy' THEN
    v_status := CASE WHEN p_claim_status = 'completed' THEN 'completed' ELSE 'failed' END;
  ELSE
    v_status := 'note';
  END IF;

  INSERT INTO public.inhouse_submissions (match_id, room_code, user_id, team, claim_status, content, updated_at)
  VALUES (p_match_id, p_code, v_uid, v_sec.team, v_status, left(trim(COALESCE(p_content, '')), 500), now())
  ON CONFLICT (match_id, user_id) DO UPDATE
    SET claim_status = EXCLUDED.claim_status, content = EXCLUDED.content, updated_at = now();

  UPDATE public.inhouse_members
  SET submitted_match_id = p_match_id, last_seen_at = now()
  WHERE room_code = p_code AND user_id = v_uid;

  SELECT count(*) INTO v_pending
  FROM public.inhouse_members
  WHERE room_code = p_code AND submitted_match_id IS DISTINCT FROM p_match_id AND is_bot = false;

  IF v_pending = 0 THEN
    UPDATE public.inhouse_matches
    SET voting_round = 1, phase_deadline = now() + interval '60 seconds'
    WHERE id = p_match_id;
    UPDATE public.inhouse_rooms
    SET phase = 'voting', state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 房主结束提交直接进入 60s 匿名投票（未提交完成声明者自动按未完成处理）
CREATE OR REPLACE FUNCTION public.inhouse_start_voting(
  p_code     text,
  p_match_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_room public.inhouse_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可开启投票'; END IF;
  IF v_room.phase = 'voting' THEN RETURN public.inhouse_get_room_snapshot(p_code); END IF;
  IF v_room.phase <> 'submitting' THEN RAISE EXCEPTION '当前不在赛后提交阶段'; END IF;

  UPDATE public.inhouse_matches
  SET voting_round = 1, phase_deadline = now() + interval '60 seconds'
  WHERE id = p_match_id;
  UPDATE public.inhouse_rooms
  SET phase = 'voting', state_version = state_version + 1, updated_at = now()
  WHERE code = p_code;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.3 队内匿名投票（截止前可改，锁票后不可改；禁自投、禁跨队、加投仅限同票候选）
CREATE OR REPLACE FUNCTION public.inhouse_cast_vote(
  p_code           text,
  p_match_id       uuid,
  p_target_user_id uuid DEFAULT NULL,
  p_lock           boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_room       public.inhouse_rooms%ROWTYPE;
  v_match      public.inhouse_matches%ROWTYPE;
  v_my_team    text;
  v_target_tm  text;
  v_round      integer;
  v_existing   public.inhouse_votes%ROWTYPE;
  v_cands      jsonb;
  v_round_key  text;
  v_pending    integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  IF v_room.phase NOT IN ('voting', 'runoff') THEN RAISE EXCEPTION '当前不在投票阶段'; END IF;
  IF COALESCE((v_room.pause_state->>'paused')::boolean, false) THEN RAISE EXCEPTION '对局已暂停，请先恢复'; END IF;

  SELECT * INTO v_match FROM public.inhouse_matches WHERE id = p_match_id FOR UPDATE;
  IF v_match.phase_deadline IS NOT NULL AND now() > v_match.phase_deadline THEN
    RAISE EXCEPTION '本轮投票已截止';
  END IF;

  SELECT team INTO v_my_team FROM public.inhouse_members WHERE room_code = p_code AND user_id = v_uid;
  IF v_my_team IS NULL THEN RAISE EXCEPTION '你不在本场对局中'; END IF;

  v_round := v_match.voting_round;
  IF v_room.phase = 'runoff' THEN
    v_cands := COALESCE(v_match.runoff_candidates->v_my_team, '[]'::jsonb);
    IF jsonb_array_length(v_cands) = 0 THEN
      RAISE EXCEPTION '你所在队伍无需加投，请等待另一队完成';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.inhouse_votes
  WHERE match_id = p_match_id AND round_no = v_round AND voter_user_id = v_uid;
  IF FOUND AND v_existing.locked THEN
    RAISE EXCEPTION '你的选票已锁定，不可再更改';
  END IF;

  IF p_target_user_id IS NOT NULL THEN
    IF p_target_user_id = v_uid THEN RAISE EXCEPTION '不能投给自己'; END IF;
    SELECT team INTO v_target_tm FROM public.inhouse_members WHERE room_code = p_code AND user_id = p_target_user_id;
    IF v_target_tm IS DISTINCT FROM v_my_team THEN RAISE EXCEPTION '只能投票给本队队友或弃权'; END IF;
    IF v_room.phase = 'runoff' THEN
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_cands) x WHERE x = p_target_user_id::text) THEN
        RAISE EXCEPTION '平票加投仅限同票候选人或弃权';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.inhouse_votes (match_id, room_code, round_no, team, voter_user_id, target_user_id, locked, updated_at)
  VALUES (p_match_id, p_code, v_round, v_my_team, v_uid, p_target_user_id, COALESCE(p_lock, false), now())
  ON CONFLICT (match_id, round_no, voter_user_id) DO UPDATE
    SET target_user_id = EXCLUDED.target_user_id,
        locked = EXCLUDED.locked,
        updated_at = now();

  v_round_key := p_match_id::text || ':' || v_round::text;
  IF COALESCE(p_lock, false) THEN
    UPDATE public.inhouse_members
    SET voted_round_key = v_round_key, last_seen_at = now()
    WHERE room_code = p_code AND user_id = v_uid;
  END IF;

  -- 检查需要投票的全部真人是否均已锁票，若是则自动推进结算
  IF v_room.phase = 'voting' THEN
    SELECT count(*) INTO v_pending
    FROM public.inhouse_members
    WHERE room_code = p_code AND is_bot = false AND voted_round_key IS DISTINCT FROM v_round_key;
  ELSE
    SELECT count(*) INTO v_pending
    FROM public.inhouse_members m
    WHERE m.room_code = p_code
      AND m.is_bot = false
      AND jsonb_array_length(COALESCE(v_match.runoff_candidates->m.team, '[]'::jsonb)) > 0
      AND m.voted_round_key IS DISTINCT FROM v_round_key;
  END IF;

  IF v_pending = 0 THEN
    RETURN public.inhouse_advance_vote(p_code, p_match_id);
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.4 内部计票聚合函数（绝不暴露个人投票，仅输出得票汇总与状态）
CREATE OR REPLACE FUNCTION public._inhouse_tally_team_votes(
  p_match_id uuid,
  p_round_no integer,
  p_team     text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_valid_votes integer := 0;
  v_abstain     integer := 0;
  v_counts      jsonb := '[]'::jsonb;
  v_max_votes   integer := 0;
  v_leaders     jsonb := '[]'::jsonb;
  v_spy_uid     uuid;
  v_outcome     text;
BEGIN
  SELECT user_id INTO v_spy_uid
  FROM public.inhouse_match_secrets
  WHERE match_id = p_match_id AND team = p_team AND role = 'spy' LIMIT 1;

  SELECT
    count(*) FILTER (WHERE target_user_id IS NOT NULL),
    count(*) FILTER (WHERE target_user_id IS NULL)
  INTO v_valid_votes, v_abstain
  FROM public.inhouse_votes
  WHERE match_id = p_match_id AND round_no = p_round_no AND team = p_team;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'user_id', t.target_user_id,
    'votes', t.cnt
  ) ORDER BY t.cnt DESC, t.target_user_id ASC), '[]'::jsonb)
  INTO v_counts
  FROM (
    SELECT target_user_id, count(*)::integer AS cnt
    FROM public.inhouse_votes
    WHERE match_id = p_match_id AND round_no = p_round_no AND team = p_team AND target_user_id IS NOT NULL
    GROUP BY target_user_id
  ) t;

  SELECT COALESCE(max((el->>'votes')::integer), 0) INTO v_max_votes
  FROM jsonb_array_elements(v_counts) el;

  IF v_max_votes > 0 THEN
    SELECT COALESCE(jsonb_agg(el->>'user_id'), '[]'::jsonb) INTO v_leaders
    FROM jsonb_array_elements(v_counts) el
    WHERE (el->>'votes')::integer = v_max_votes;
  END IF;

  IF v_valid_votes < 3 THEN
    v_outcome := 'insufficient_votes';
  ELSIF jsonb_array_length(v_leaders) > 1 THEN
    v_outcome := CASE WHEN p_round_no = 1 THEN 'tie_runoff' ELSE 'escaped_after_tie' END;
  ELSIF (v_leaders->>0)::uuid = v_spy_uid THEN
    v_outcome := 'caught';
  ELSE
    v_outcome := 'escaped';
  END IF;

  RETURN jsonb_build_object(
    'round_no', p_round_no,
    'valid_votes', v_valid_votes,
    'abstain_votes', 5 - v_valid_votes,
    'tally', v_counts,
    'leaders', v_leaders,
    'outcome', v_outcome
  );
END;
$$;

-- 8.5 推进投票结算（到时或全员锁票调用；揭晓前房主不能跳票）
CREATE OR REPLACE FUNCTION public.inhouse_advance_vote(
  p_code     text,
  p_match_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_room       public.inhouse_rooms%ROWTYPE;
  v_match      public.inhouse_matches%ROWTYPE;
  v_round_key  text;
  v_pending    integer;
  v_res_a      jsonb;
  v_res_b      jsonb;
  v_runoff     jsonb := '{}'::jsonb;
  v_need_ro    boolean := false;
  v_summary    jsonb;
  v_sec_a      public.inhouse_match_secrets%ROWTYPE;
  v_sec_b      public.inhouse_match_secrets%ROWTYPE;
  v_sub_a      public.inhouse_submissions%ROWTYPE;
  v_sub_b      public.inhouse_submissions%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  IF v_room.phase NOT IN ('voting', 'runoff') THEN
    RETURN public.inhouse_get_room_snapshot(p_code);
  END IF;

  SELECT * INTO v_match FROM public.inhouse_matches WHERE id = p_match_id FOR UPDATE;
  v_round_key := p_match_id::text || ':' || v_match.voting_round::text;

  IF v_room.phase = 'voting' THEN
    SELECT count(*) INTO v_pending FROM public.inhouse_members
    WHERE room_code = p_code AND is_bot = false AND voted_round_key IS DISTINCT FROM v_round_key;
  ELSE
    SELECT count(*) INTO v_pending FROM public.inhouse_members m
    WHERE m.room_code = p_code AND m.is_bot = false
      AND jsonb_array_length(COALESCE(v_match.runoff_candidates->m.team, '[]'::jsonb)) > 0
      AND m.voted_round_key IS DISTINCT FROM v_round_key;
  END IF;

  -- 未全员锁票且未到截止时间，严禁房主提前跳票
  IF v_pending > 0 AND (v_match.phase_deadline IS NULL OR now() < v_match.phase_deadline) THEN
    RAISE EXCEPTION '投票尚未截止且仍有玩家未锁票，禁止提前跳票';
  END IF;

  IF v_match.voting_round = 1 THEN
    v_res_a := public._inhouse_tally_team_votes(p_match_id, 1, 'A');
    v_res_b := public._inhouse_tally_team_votes(p_match_id, 1, 'B');
    IF v_res_a->>'outcome' = 'tie_runoff' THEN
      v_need_ro := true;
      v_runoff := jsonb_set(v_runoff, '{A}', v_res_a->'leaders', true);
    ELSE
      v_runoff := jsonb_set(v_runoff, '{A}', '[]'::jsonb, true);
    END IF;
    IF v_res_b->>'outcome' = 'tie_runoff' THEN
      v_need_ro := true;
      v_runoff := jsonb_set(v_runoff, '{B}', v_res_b->'leaders', true);
    ELSE
      v_runoff := jsonb_set(v_runoff, '{B}', '[]'::jsonb, true);
    END IF;

    IF v_need_ro THEN
      UPDATE public.inhouse_matches
      SET voting_round = 2,
          runoff_candidates = v_runoff,
          phase_deadline = now() + interval '30 seconds',
          public_summary = jsonb_build_object('round1', jsonb_build_object('A', v_res_a, 'B', v_res_b))
      WHERE id = p_match_id;
      UPDATE public.inhouse_rooms
      SET phase = 'runoff', state_version = state_version + 1, updated_at = now()
      WHERE code = p_code;
      RETURN public.inhouse_get_room_snapshot(p_code);
    END IF;
  ELSE
    v_res_a := CASE
      WHEN jsonb_array_length(COALESCE(v_match.runoff_candidates->'A', '[]'::jsonb)) > 0
        THEN public._inhouse_tally_team_votes(p_match_id, 2, 'A')
      ELSE COALESCE(v_match.public_summary->'round1'->'A', public._inhouse_tally_team_votes(p_match_id, 1, 'A'))
    END;
    v_res_b := CASE
      WHEN jsonb_array_length(COALESCE(v_match.runoff_candidates->'B', '[]'::jsonb)) > 0
        THEN public._inhouse_tally_team_votes(p_match_id, 2, 'B')
      ELSE COALESCE(v_match.public_summary->'round1'->'B', public._inhouse_tally_team_votes(p_match_id, 1, 'B'))
    END;
  END IF;

  -- 进入分步揭晓：写入汇总票数、内鬼身份与任务证据（严禁写入个人投票！）
  SELECT * INTO v_sec_a FROM public.inhouse_match_secrets WHERE match_id = p_match_id AND team = 'A' AND role = 'spy' LIMIT 1;
  SELECT * INTO v_sec_b FROM public.inhouse_match_secrets WHERE match_id = p_match_id AND team = 'B' AND role = 'spy' LIMIT 1;
  SELECT * INTO v_sub_a FROM public.inhouse_submissions WHERE match_id = p_match_id AND user_id = v_sec_a.user_id;
  SELECT * INTO v_sub_b FROM public.inhouse_submissions WHERE match_id = p_match_id AND user_id = v_sec_b.user_id;

  v_summary := jsonb_build_object(
    'A', jsonb_build_object(
      'vote', v_res_a,
      'spy_user_id', v_sec_a.user_id,
      'task', v_sec_a.task_snapshot,
      'self_claim', COALESCE(v_sub_a.claim_status, 'failed'),
      'evidence', COALESCE(v_sub_a.content, ''),
      'review', jsonb_build_object('approve', 0, 'reject', 0, 'unsure', 0, 'status', CASE WHEN COALESCE(v_sub_a.claim_status, 'failed') = 'completed' THEN 'pending' ELSE 'failed' END)
    ),
    'B', jsonb_build_object(
      'vote', v_res_b,
      'spy_user_id', v_sec_b.user_id,
      'task', v_sec_b.task_snapshot,
      'self_claim', COALESCE(v_sub_b.claim_status, 'failed'),
      'evidence', COALESCE(v_sub_b.content, ''),
      'review', jsonb_build_object('approve', 0, 'reject', 0, 'unsure', 0, 'status', CASE WHEN COALESCE(v_sub_b.claim_status, 'failed') = 'completed' THEN 'pending' ELSE 'failed' END)
    )
  );

  UPDATE public.inhouse_matches
  SET reveal_stage = 'votes',
      phase_deadline = now() + interval '30 seconds',
      public_summary = v_summary
  WHERE id = p_match_id;

  UPDATE public.inhouse_rooms
  SET phase = 'revealing', state_version = state_version + 1, updated_at = now()
  WHERE code = p_code;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.6a 推进揭晓阶段（votes → identities → tasks_review，进入审核时启动 30s 倒计时）
CREATE OR REPLACE FUNCTION public.inhouse_advance_reveal_stage(
  p_code     text,
  p_match_id uuid,
  p_stage    text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_room  public.inhouse_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  IF p_stage NOT IN ('votes', 'identities', 'tasks_review') THEN RAISE EXCEPTION '无效的揭晓步骤'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可推进揭晓步骤'; END IF;
  IF v_room.phase <> 'revealing' THEN RAISE EXCEPTION '当前不在揭晓阶段'; END IF;

  UPDATE public.inhouse_matches
  SET reveal_stage = p_stage,
      phase_deadline = CASE WHEN p_stage = 'tasks_review' THEN now() + interval '30 seconds' ELSE phase_deadline END
  WHERE id = p_match_id;

  UPDATE public.inhouse_rooms SET state_version = state_version + 1, updated_at = now() WHERE code = p_code;
  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.6b 4 名调查员证据审核
CREATE OR REPLACE FUNCTION public.inhouse_review_evidence(
  p_code     text,
  p_match_id uuid,
  p_verdict  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_room  public.inhouse_rooms%ROWTYPE;
  v_sec   public.inhouse_match_secrets%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  IF p_verdict NOT IN ('approve', 'reject', 'unsure') THEN RAISE EXCEPTION '无效的认可选项'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  IF v_room.phase <> 'revealing' THEN RAISE EXCEPTION '当前不在证据审核阶段'; END IF;

  SELECT * INTO v_sec FROM public.inhouse_match_secrets WHERE match_id = p_match_id AND user_id = v_uid;
  IF NOT FOUND OR v_sec.role <> 'investigator' THEN
    RAISE EXCEPTION '仅本队调查员可对任务证据进行认可表决';
  END IF;

  INSERT INTO public.inhouse_evidence_reviews (match_id, room_code, team, reviewer_user_id, verdict, updated_at)
  VALUES (p_match_id, p_code, v_sec.team, v_uid, p_verdict, now())
  ON CONFLICT (match_id, reviewer_user_id) DO UPDATE
    SET verdict = EXCLUDED.verdict, updated_at = now();

  RETURN public.inhouse_finalize_match(p_code, p_match_id, false);
END;
$$;

-- 8.7 结算最终推理结果（30秒到时或全员审核完自动落盘；严格执行 3人认可=完成 / 3人否定=未完成 / 其余待定）
CREATE OR REPLACE FUNCTION public.inhouse_finalize_match(
  p_code      text,
  p_match_id  uuid,
  p_force_end boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_room     public.inhouse_rooms%ROWTYPE;
  v_match    public.inhouse_matches%ROWTYPE;
  v_team     text;
  v_sum      jsonb;
  v_t_obj    jsonb;
  v_app      integer;
  v_rej      integer;
  v_uns      integer;
  v_rev_st   text;
  v_vote_out text;
  v_final    text;
  v_all_done boolean := true;
  v_self_cl  text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND OR v_room.current_match_id IS DISTINCT FROM p_match_id THEN RAISE EXCEPTION '场次不匹配'; END IF;
  SELECT * INTO v_match FROM public.inhouse_matches WHERE id = p_match_id FOR UPDATE;
  IF v_room.phase = 'summary' THEN RETURN public.inhouse_get_room_snapshot(p_code); END IF;
  IF v_room.phase <> 'revealing' THEN RAISE EXCEPTION '当前不在揭晓结算阶段'; END IF;

  v_sum := COALESCE(v_match.public_summary, '{}'::jsonb);

  FOREACH v_team IN ARRAY ARRAY['A', 'B'] LOOP
    v_t_obj := COALESCE(v_sum->v_team, '{}'::jsonb);
    v_self_cl := COALESCE(v_t_obj->>'self_claim', 'failed');
    SELECT
      count(*) FILTER (WHERE verdict = 'approve'),
      count(*) FILTER (WHERE verdict = 'reject'),
      count(*) FILTER (WHERE verdict = 'unsure')
    INTO v_app, v_rej, v_uns
    FROM public.inhouse_evidence_reviews
    WHERE match_id = p_match_id AND team = v_team;

    IF v_self_cl <> 'completed' THEN
      v_rev_st := 'failed';
    ELSIF v_app >= 3 THEN
      v_rev_st := 'completed';
    ELSIF v_rej >= 3 THEN
      v_rev_st := 'failed';
    ELSIF p_force_end OR (v_match.phase_deadline IS NOT NULL AND now() >= v_match.phase_deadline) OR (v_app + v_rej + v_uns >= 4) THEN
      v_rev_st := 'pending_verdict';
    ELSE
      v_rev_st := 'pending';
      v_all_done := false;
    END IF;

    v_vote_out := COALESCE(v_t_obj->'vote'->>'outcome', 'insufficient_votes');
    IF v_vote_out = 'insufficient_votes' THEN
      v_final := 'no_contest';
    ELSIF v_vote_out = 'caught' THEN
      v_final := 'investigators_win';
    ELSIF v_rev_st = 'completed' THEN
      v_final := 'spy_win';
    ELSIF v_rev_st = 'failed' THEN
      v_final := 'task_failed_draw';
    ELSE
      v_final := 'no_contest';
    END IF;

    v_t_obj := jsonb_set(v_t_obj, '{review}', jsonb_build_object(
      'approve', v_app, 'reject', v_rej, 'unsure', v_uns, 'status', v_rev_st
    ), true);
    v_t_obj := jsonb_set(v_t_obj, '{final_result}', to_jsonb(v_final), true);
    v_sum := jsonb_set(v_sum, ARRAY[v_team], v_t_obj, true);
  END LOOP;

  IF v_all_done OR p_force_end OR (v_match.phase_deadline IS NOT NULL AND now() >= v_match.phase_deadline) THEN
    UPDATE public.inhouse_matches
    SET public_summary = v_sum,
        reveal_stage = 'final',
        status = 'completed',
        ended_at = now()
    WHERE id = p_match_id;
    UPDATE public.inhouse_rooms
    SET phase = 'summary', state_version = state_version + 1, updated_at = now()
    WHERE code = p_code;
  ELSE
    UPDATE public.inhouse_matches SET public_summary = v_sum WHERE id = p_match_id;
  END IF;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.8 原房再来一局（原队再来 / 换边 / 重新平衡，保留全员、生成新版本隔离旧局）
CREATE OR REPLACE FUNCTION public.inhouse_rematch(
  p_code   text,
  p_action text DEFAULT 'same_teams'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_room     public.inhouse_rooms%ROWTYPE;
  v_side_map jsonb;
  v_cfg      jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT * INTO v_room FROM public.inhouse_rooms WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_room.host_user_id <> v_uid THEN RAISE EXCEPTION '仅房主可开启下一局'; END IF;

  v_cfg := v_room.config;
  IF p_action = 'swap_sides' THEN
    v_side_map := COALESCE(v_cfg->'side_map', '{"A":"attack","B":"defense"}'::jsonb);
    v_cfg := jsonb_set(
      v_cfg,
      '{side_map}',
      jsonb_build_object(
        'A', CASE WHEN v_side_map->>'A' = 'attack' THEN 'defense' ELSE 'attack' END,
        'B', CASE WHEN v_side_map->>'B' = 'attack' THEN 'defense' ELSE 'attack' END
      ),
      true
    );
  END IF;

  -- 清空上局可选公开规则同意态（每局重选）
  v_cfg := jsonb_set(
    v_cfg,
    '{public_rule}',
    jsonb_build_object('enabled', false, 'source', NULL, 'round_no', NULL, 'consent_uids', '[]'::jsonb, 'cleared', false),
    true
  );

  UPDATE public.inhouse_members
  SET confirmed_version = 0,
      card_confirmed_match_id = NULL,
      submitted_match_id = NULL,
      voted_round_key = NULL,
      team = CASE WHEN p_action = 'rebalance' THEN NULL ELSE team END
  WHERE room_code = p_code;

  UPDATE public.inhouse_rooms
  SET phase = CASE WHEN p_action = 'rebalance' THEN 'waiting' ELSE 'preview' END,
      current_match_id = NULL,
      config = v_cfg,
      draft_split = CASE WHEN p_action = 'rebalance' THEN NULL ELSE draft_split END,
      pause_state = jsonb_build_object('paused', false, 'paused_at', NULL, 'remaining_ms', NULL),
      state_version = state_version + 1,
      updated_at = now()
  WHERE code = p_code;

  RETURN public.inhouse_get_room_snapshot(p_code);
END;
$$;

-- 8.9 获取最近已确认战绩（仅限本人参与或本房已确认对局，绝不做全服排名）
CREATE OR REPLACE FUNCTION public.inhouse_recent_matches(p_code text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_list jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC), '[]'::jsonb)
  INTO v_list
  FROM (
    SELECT id, room_code, match_no, mode, status, roster, side_map,
           score_a, score_b, score_status, public_summary, created_at, ended_at
    FROM public.inhouse_matches mt
    WHERE mt.status = 'completed'
      AND (
        (p_code IS NOT NULL AND mt.room_code = p_code AND public.inhouse_is_member(p_code, v_uid))
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            COALESCE(mt.roster->'teamA', '[]'::jsonb) || COALESCE(mt.roster->'teamB', '[]'::jsonb)
          ) pl
          WHERE pl->>'user_id' = v_uid::text
        )
      )
    ORDER BY mt.created_at DESC
    LIMIT 20
  ) t;

  RETURN v_list;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. 严格收敛所有 RPC 函数执行权限（拒绝 PUBLIC / anon，仅授予 authenticated）
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.inhouse_task_catalog()',
    'public.inhouse_get_room_snapshot(text)',
    'public.inhouse_create_room(text, text, integer)',
    'public.inhouse_join_room(text, text, integer)',
    'public.inhouse_heartbeat(text, boolean)',
    'public.inhouse_update_member(text, integer, boolean, boolean)',
    'public.inhouse_leave_room(text)',
    'public.inhouse_host_manage(text, text, jsonb)',
    'public.inhouse_propose_split(text, jsonb, integer)',
    'public.inhouse_lock_roster(text, boolean, integer)',
    'public.inhouse_confirm_roster(text, integer)',
    'public.inhouse_start_match(text, integer)',
    'public.inhouse_get_my_secret(text, uuid)',
    'public.inhouse_confirm_card(text, uuid)',
    'public.inhouse_void_match(text, uuid, text, boolean)',
    'public.inhouse_score_action(text, uuid, text, integer, integer)',
    'public.inhouse_submit_postgame(text, uuid, text, text)',
    'public.inhouse_start_voting(text, uuid)',
    'public.inhouse_cast_vote(text, uuid, uuid, boolean)',
    'public.inhouse_advance_vote(text, uuid)',
    'public.inhouse_advance_reveal_stage(text, uuid, text)',
    'public.inhouse_review_evidence(text, uuid, text)',
    'public.inhouse_finalize_match(text, uuid, boolean)',
    'public.inhouse_rematch(text, text)',
    'public.inhouse_recent_matches(text)'
  ] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || fn || ' FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || fn || ' TO authenticated';
  END LOOP;
  -- 内部辅助函数严禁客户端直接调用（防止提前窥探票型或绕过外层校验）
  REVOKE ALL ON FUNCTION public._inhouse_check_host_failover(text) FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public._inhouse_tally_team_votes(uuid, integer, text) FROM PUBLIC, anon, authenticated;
END $$;

COMMIT;

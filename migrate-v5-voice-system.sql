-- ==========================================================================
-- 无畏契约内战房 V5.0 · 独立实时语音系统 Supabase 数据库迁移与 RLS 权限脚本
-- 文件：migrate-v5-voice-system.sql
-- 特性：
-- 1. 100% 幂等、零破坏性：不删除、不修改任何现有用户、rooms、players、spy_identities 数据；
-- 2. 严格遵循 Supabase 官方安全与 Postgres 17 最佳实践：
--    - 全面启用 RLS，采用 `TO authenticated` + `(select auth.uid())` 高性能谓词（弃用 auth.role()）；
--    - 内部频道随机盐与未揭晓选票完全隔离在无前端读权限的保密表；
--    - 普通用户绝不能直接篡改费用账本、白名单、管理员阈值或已统计的语音时长；
--    - 所有 SECURITY DEFINER 函数锁定 search_path，显式 REVOKE PUBLIC / anon。
-- ==========================================================================

BEGIN;

-- ==========================================================================
-- 1. 全局语音管理员配置表 (voice_admin_settings) — 单行配置 id = 1
-- ==========================================================================
CREATE TABLE IF NOT EXISTS public.voice_admin_settings (
  id                    integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  service_enabled       boolean NOT NULL DEFAULT false,
  allow_mock_fallback   boolean NOT NULL DEFAULT false,
  whitelist_enforced    boolean NOT NULL DEFAULT true,
  monthly_free_minutes  integer NOT NULL DEFAULT 10000 CHECK (monthly_free_minutes >= 0),
  audio_unit_price      numeric(10, 4) NOT NULL DEFAULT 0.0070 CHECK (audio_unit_price >= 0),
  warning_threshold     integer NOT NULL DEFAULT 80 CHECK (warning_threshold BETWEEN 1 AND 100),
  critical_threshold    integer NOT NULL DEFAULT 90 CHECK (critical_threshold BETWEEN 1 AND 100),
  hard_stop_threshold   integer NOT NULL DEFAULT 95 CHECK (hard_stop_threshold BETWEEN 1 AND 100),
  paid_budget           numeric(10, 2) NOT NULL DEFAULT 0.00 CHECK (paid_budget >= 0),
  max_concurrent_rooms  integer NOT NULL DEFAULT 1 CHECK (max_concurrent_rooms >= 1),
  max_concurrent_users  integer NOT NULL DEFAULT 10 CHECK (max_concurrent_users >= 1),
  token_ttl_seconds     integer NOT NULL DEFAULT 600 CHECK (token_ttl_seconds BETWEEN 120 AND 86400),
  updated_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.voice_admin_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.voice_admin_settings ENABLE ROW LEVEL SECURITY;

-- ==========================================================================
-- 2. 语音白名单与管理员角色表 (voice_permissions)
-- ==========================================================================
CREATE TABLE IF NOT EXISTS public.voice_permissions (
  user_id           uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  nickname_snapshot text,
  role              text NOT NULL DEFAULT 'player' CHECK (role IN ('super_admin', 'admin', 'player')),
  allowed           boolean NOT NULL DEFAULT false,
  suspended_until   timestamptz,
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_permissions_role ON public.voice_permissions (role) WHERE role IN ('super_admin', 'admin');
CREATE INDEX IF NOT EXISTS idx_voice_permissions_allowed ON public.voice_permissions (allowed) WHERE allowed = true;

ALTER TABLE public.voice_permissions ENABLE ROW LEVEL SECURITY;

-- 辅助鉴权函数：判断当前登录用户是否为语音管理员
CREATE OR REPLACE FUNCTION public.is_voice_admin(p_uid uuid DEFAULT (select auth.uid()))
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.voice_permissions vp
    WHERE vp.user_id = p_uid
      AND vp.role IN ('super_admin', 'admin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_voice_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_voice_admin(uuid) TO authenticated;

-- RLS: voice_permissions 玩家只能查看自己的白名单行，管理员可查看全部；禁止前端直接写表（统一走审计 RPC）
DROP POLICY IF EXISTS "voice_permissions_select_self_or_admin" ON public.voice_permissions;
CREATE POLICY "voice_permissions_select_self_or_admin"
  ON public.voice_permissions
  FOR SELECT
  TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR public.is_voice_admin((select auth.uid()))
  );

-- RLS: voice_admin_settings 仅管理员可直接 SELECT，普通玩家通过受控 RPC 读取基础公开状态
DROP POLICY IF EXISTS "voice_admin_settings_select_admin" ON public.voice_admin_settings;
CREATE POLICY "voice_admin_settings_select_admin"
  ON public.voice_admin_settings
  FOR SELECT
  TO authenticated
  USING (public.is_voice_admin((select auth.uid())));

-- ==========================================================================
-- 3. 房间语音控制设置表 (voice_room_settings) + 房间频道随机盐机密表 (voice_room_secrets)
-- ==========================================================================
CREATE TABLE IF NOT EXISTS public.voice_room_settings (
  room_code              text PRIMARY KEY REFERENCES public.rooms(code) ON DELETE CASCADE,
  room_id                bigint,
  voice_enabled          boolean NOT NULL DEFAULT true,
  voice_paused           boolean NOT NULL DEFAULT false,
  voice_mode             text NOT NULL DEFAULT 'ALL' CHECK (voice_mode IN ('ALL', 'TEAM_SPLIT')),
  match_phase            text NOT NULL DEFAULT 'waiting' CHECK (match_phase IN ('waiting', 'ready', 'in_match', 'spy_assign', 'spy_match', 'spy_discuss', 'spy_vote', 'post_match', 'closed')),
  auto_split             boolean NOT NULL DEFAULT true,
  auto_merge             boolean NOT NULL DEFAULT true,
  auto_reconnect_channel boolean NOT NULL DEFAULT true,
  auto_sync_on_swap      boolean NOT NULL DEFAULT true,
  show_voice_status      boolean NOT NULL DEFAULT true,
  vote_silent_mode       boolean NOT NULL DEFAULT false,
  discuss_duration_sec   integer NOT NULL DEFAULT 60 CHECK (discuss_duration_sec BETWEEN 10 AND 600),
  discuss_ends_at        timestamptz,
  muted_user_ids         jsonb NOT NULL DEFAULT '[]'::jsonb,
  kicked_voice_users     jsonb NOT NULL DEFAULT '{}'::jsonb,
  session_version        integer NOT NULL DEFAULT 1 CHECK (session_version >= 1),
  sync_seq               integer NOT NULL DEFAULT 0,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_room_settings_room_id ON public.voice_room_settings (room_id);

ALTER TABLE public.voice_room_settings ENABLE ROW LEVEL SECURITY;

-- 房间成员可读本房间的语音配置（用于 Realtime 订阅同步），禁止前端直接写表（走房主校验 RPC）
DROP POLICY IF EXISTS "voice_room_settings_select_members" ON public.voice_room_settings;
CREATE POLICY "voice_room_settings_select_members"
  ON public.voice_room_settings
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rooms r
      WHERE r.code = voice_room_settings.room_code
        AND (
          r.host_user_id = (select auth.uid())
          OR EXISTS (
            SELECT 1 FROM public.players p
            WHERE p.room_code = r.code AND p.user_id = (select auth.uid())
          )
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(r.spy_state->'players', '[]'::jsonb)) pl
            WHERE pl->>'user_id' = (select auth.uid())::text
          )
        )
    )
    OR public.is_voice_admin((select auth.uid()))
  );

-- 房间频道随机盐机密表：绝不暴露给 anon 或 authenticated，仅服务端 Edge Function (service_role) 可读写
CREATE TABLE IF NOT EXISTS public.voice_room_secrets (
  room_code    text PRIMARY KEY REFERENCES public.rooms(code) ON DELETE CASCADE,
  channel_salt text NOT NULL DEFAULT encode(gen_random_bytes(6), 'hex'),
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.voice_room_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.voice_room_secrets FROM PUBLIC, anon, authenticated;

-- ==========================================================================
-- 4. 语音在线会话与精确时长账本表 (voice_sessions)
-- ==========================================================================
CREATE TABLE IF NOT EXISTS public.voice_sessions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code        text NOT NULL,
  room_id          bigint,
  user_id          uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  logical_channel  text NOT NULL CHECK (logical_channel IN ('ALL', 'TEAM_A', 'TEAM_B', 'SPECTATOR')),
  rtc_room_id      text NOT NULL,
  session_version  integer NOT NULL DEFAULT 1,
  provider         text NOT NULL DEFAULT 'volcengine' CHECK (provider IN ('volcengine', 'mock')),
  tab_instance_id  text,
  joined_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  left_at          timestamptz,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'expired', 'kicked', 'quota_stopped')),
  duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0)
);

CREATE INDEX IF NOT EXISTS idx_voice_sessions_active ON public.voice_sessions (status, provider) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_voice_sessions_user_status ON public.voice_sessions (user_id, status);
CREATE INDEX IF NOT EXISTS idx_voice_sessions_room_code ON public.voice_sessions (room_code);
CREATE INDEX IF NOT EXISTS idx_voice_sessions_joined_at ON public.voice_sessions (joined_at);

ALTER TABLE public.voice_sessions ENABLE ROW LEVEL SECURITY;

-- 普通玩家只能读取自己的会话记录，管理员可读全站；任何前端角色禁止直接 INSERT/UPDATE/DELETE
DROP POLICY IF EXISTS "voice_sessions_select_self_or_admin" ON public.voice_sessions;
CREATE POLICY "voice_sessions_select_self_or_admin"
  ON public.voice_sessions
  FOR SELECT
  TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR public.is_voice_admin((select auth.uid()))
  );

-- ==========================================================================
-- 5. 月度与每日语音消耗汇总表 (voice_usage_monthly & voice_usage_daily)
-- ==========================================================================
CREATE TABLE IF NOT EXISTS public.voice_usage_monthly (
  month             text PRIMARY KEY, -- 格式 'YYYY-MM'
  total_seconds     bigint NOT NULL DEFAULT 0,
  estimated_minutes integer NOT NULL DEFAULT 0,
  free_minutes      integer NOT NULL DEFAULT 10000,
  estimated_cost    numeric(10, 2) NOT NULL DEFAULT 0.00,
  hard_stopped_at   timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.voice_usage_daily (
  day                   date PRIMARY KEY,
  month                 text NOT NULL,
  total_seconds         bigint NOT NULL DEFAULT 0,
  estimated_minutes     integer NOT NULL DEFAULT 0,
  peak_concurrent_users integer NOT NULL DEFAULT 0,
  session_count         integer NOT NULL DEFAULT 0,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_usage_daily_month ON public.voice_usage_daily (month, day DESC);

ALTER TABLE public.voice_usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_usage_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "voice_usage_monthly_select_admin" ON public.voice_usage_monthly;
CREATE POLICY "voice_usage_monthly_select_admin"
  ON public.voice_usage_monthly
  FOR SELECT
  TO authenticated
  USING (public.is_voice_admin((select auth.uid())));

DROP POLICY IF EXISTS "voice_usage_daily_select_admin" ON public.voice_usage_daily;
CREATE POLICY "voice_usage_daily_select_admin"
  ON public.voice_usage_daily
  FOR SELECT
  TO authenticated
  USING (public.is_voice_admin((select auth.uid())));

-- ==========================================================================
-- 6. 内鬼匿名投票保密表 (voice_spy_votes) — 揭晓前严格禁止任何客户端读取
-- ==========================================================================
CREATE TABLE IF NOT EXISTS public.voice_spy_votes (
  room_code       text NOT NULL REFERENCES public.rooms(code) ON DELETE CASCADE,
  voter_user_id   uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  voter_team      text NOT NULL CHECK (voter_team IN ('A', 'B')),
  suspect_user_id text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_code, voter_user_id)
);

CREATE INDEX IF NOT EXISTS idx_voice_spy_votes_room ON public.voice_spy_votes (room_code);

ALTER TABLE public.voice_spy_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.voice_spy_votes FROM PUBLIC, anon, authenticated;

-- 显式授予公开只读表在 RLS 保护下的 SELECT 权限（确保不同 Supabase Data API 设置下均可正常受控查询）
GRANT SELECT ON TABLE
  public.voice_admin_settings,
  public.voice_permissions,
  public.voice_room_settings,
  public.voice_sessions,
  public.voice_usage_monthly,
  public.voice_usage_daily
TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON TABLE
  public.voice_admin_settings,
  public.voice_permissions,
  public.voice_room_settings,
  public.voice_sessions,
  public.voice_usage_monthly,
  public.voice_usage_daily
FROM PUBLIC, anon, authenticated;

-- 将 voice_room_settings 加入 Supabase Realtime 发布列表（幂等安全）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'voice_room_settings'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.voice_room_settings;
    END IF;
  END IF;
END
$$;

-- ==========================================================================
-- 7. 服务端计费收敛与僵死会话自动清理核心函数
-- ==========================================================================
CREATE OR REPLACE FUNCTION public.voice_reconcile_usage(p_month text DEFAULT to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM'))
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_cfg              public.voice_admin_settings%ROWTYPE;
  v_today            date := (now() AT TIME ZONE 'Asia/Shanghai')::date;
  v_month_start      timestamptz := date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
  v_next_month_start timestamptz := (date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') + interval '1 month') AT TIME ZONE 'Asia/Shanghai';
  v_day_start        timestamptz := date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
  v_settled_sec      bigint := 0;
  v_active_sec       bigint := 0;
  v_today_sec        bigint := 0;
  v_online_users     integer := 0;
  v_active_rooms     integer := 0;
  v_total_sec        bigint := 0;
  v_est_minutes      integer := 0;
  v_reserved_minutes integer := 0;
  v_over_minutes     integer := 0;
  v_est_cost         numeric(10, 2) := 0.00;
  v_daily_json       jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_cfg FROM public.voice_admin_settings WHERE id = 1;

  -- 1) 自动收敛超过 95 秒无心跳的失联会话（按最后一次心跳 + 30 秒封顶结算，防止浏览器崩溃后无限虚增时长）
  UPDATE public.voice_sessions
  SET
    left_at = LEAST(now(), last_seen_at + interval '30 seconds'),
    status = 'expired',
    duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (LEAST(now(), last_seen_at + interval '30 seconds') - joined_at)))::integer
  WHERE status = 'active'
    AND last_seen_at < (now() - interval '95 seconds');

  -- 2) 仅统计真实火山引擎 ('volcengine') 会话计入免费额度消耗（模拟模式 'mock' 零费用不混淆账本）
  SELECT COALESCE(SUM(duration_seconds), 0)
  INTO v_settled_sec
  FROM public.voice_sessions
  WHERE provider = 'volcengine'
    AND status <> 'active'
    AND joined_at >= v_month_start
    AND joined_at < v_next_month_start;

  SELECT
    COALESCE(SUM(GREATEST(0, EXTRACT(EPOCH FROM (now() - joined_at)))::bigint), 0),
    COUNT(DISTINCT user_id),
    COUNT(DISTINCT room_code)
  INTO v_active_sec, v_online_users, v_active_rooms
  FROM public.voice_sessions
  WHERE provider = 'volcengine'
    AND status = 'active';

  SELECT COALESCE(SUM(
    CASE
      WHEN status = 'active' THEN GREATEST(0, EXTRACT(EPOCH FROM (now() - GREATEST(joined_at, v_day_start))))::bigint
      ELSE duration_seconds::bigint
    END
  ), 0)
  INTO v_today_sec
  FROM public.voice_sessions
  WHERE provider = 'volcengine'
    AND joined_at >= v_day_start;

  v_total_sec := v_settled_sec + v_active_sec;
  v_est_minutes := CEIL(v_total_sec::numeric / 60.0)::integer;
  -- 为每位当前在线的真实语音用户预留 2 分钟停服收敛缓冲，杜绝临界点超额
  v_reserved_minutes := v_online_users * 2;
  v_over_minutes := GREATEST(0, v_est_minutes - v_cfg.monthly_free_minutes);
  v_est_cost := ROUND((v_over_minutes::numeric * v_cfg.audio_unit_price), 2);

  INSERT INTO public.voice_usage_monthly (month, total_seconds, estimated_minutes, free_minutes, estimated_cost, updated_at)
  VALUES (p_month, v_total_sec, v_est_minutes, v_cfg.monthly_free_minutes, v_est_cost, now())
  ON CONFLICT (month) DO UPDATE
    SET total_seconds     = EXCLUDED.total_seconds,
        estimated_minutes = EXCLUDED.estimated_minutes,
        free_minutes      = EXCLUDED.free_minutes,
        estimated_cost    = EXCLUDED.estimated_cost,
        updated_at        = now();

  INSERT INTO public.voice_usage_daily (day, month, total_seconds, estimated_minutes, peak_concurrent_users, updated_at)
  VALUES (v_today, p_month, v_today_sec, CEIL(v_today_sec::numeric / 60.0)::integer, v_online_users, now())
  ON CONFLICT (day) DO UPDATE
    SET total_seconds         = EXCLUDED.total_seconds,
        estimated_minutes     = EXCLUDED.estimated_minutes,
        peak_concurrent_users = GREATEST(public.voice_usage_daily.peak_concurrent_users, EXCLUDED.peak_concurrent_users),
        updated_at            = now();

  SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.day DESC), '[]'::jsonb)
  INTO v_daily_json
  FROM (
    SELECT day, estimated_minutes, peak_concurrent_users
    FROM public.voice_usage_daily
    WHERE month = p_month
    ORDER BY day DESC
    LIMIT 31
  ) d;

  RETURN jsonb_build_object(
    'month', p_month,
    'total_seconds', v_total_sec,
    'estimated_minutes', v_est_minutes,
    'reserved_minutes', v_reserved_minutes,
    'today_minutes', CEIL(v_today_sec::numeric / 60.0)::integer,
    'online_users', v_online_users,
    'active_rooms', v_active_rooms,
    'estimated_cost', v_est_cost,
    'settings', to_jsonb(v_cfg),
    'daily_records', v_daily_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.voice_reconcile_usage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.voice_reconcile_usage(text) TO service_role;

-- ==========================================================================
-- 8. 前端受控业务 RPC 函数集
-- ==========================================================================

-- 8a. 查询当前登录用户的语音白名单与管理员状态
CREATE OR REPLACE FUNCTION public.voice_get_my_permission()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid        uuid := (select auth.uid());
  v_cfg        public.voice_admin_settings%ROWTYPE;
  v_perm       public.voice_permissions%ROWTYPE;
  v_has_super  boolean;
  v_nick       text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT * INTO v_cfg FROM public.voice_admin_settings WHERE id = 1;
  SELECT EXISTS (SELECT 1 FROM public.voice_permissions WHERE role = 'super_admin') INTO v_has_super;

  SELECT COALESCE(raw_user_meta_data->>'display_name', split_part(email, '@', 1))
  INTO v_nick
  FROM auth.users
  WHERE id = v_uid;

  SELECT * INTO v_perm FROM public.voice_permissions WHERE user_id = v_uid;

  IF v_perm.user_id IS NOT NULL AND v_nick IS NOT NULL AND v_perm.nickname_snapshot IS DISTINCT FROM v_nick THEN
    UPDATE public.voice_permissions SET nickname_snapshot = v_nick WHERE user_id = v_uid;
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_uid,
    'role', COALESCE(v_perm.role, 'player'),
    'allowed', COALESCE(v_perm.allowed, false) OR COALESCE(v_perm.role, 'player') IN ('super_admin', 'admin'),
    'suspended_until', v_perm.suspended_until,
    'whitelist_enforced', v_cfg.whitelist_enforced,
    'service_enabled', v_cfg.service_enabled,
    'can_claim_bootstrap', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.voice_get_my_permission() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_get_my_permission() TO authenticated;

-- 首位管理员只能通过可信 SQL 控制台指定。
DROP FUNCTION IF EXISTS public.voice_claim_bootstrap_super_admin();

-- 8c. 获取用量概览（管理员返回完整每日明细；普通成员仅返回是否触发全站额度硬停的非敏感阈值状态）
CREATE OR REPLACE FUNCTION public.voice_get_usage_overview()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid  uuid := (select auth.uid());
  v_snap jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  v_snap := public.voice_reconcile_usage();

  IF public.is_voice_admin(v_uid) THEN
    RETURN v_snap;
  END IF;

  -- 非管理员脱敏返回，保护站点整体经营隐私，同时允许客户端感知 95% 硬停锁
  RETURN jsonb_build_object(
    'month', v_snap->>'month',
    'estimated_minutes', (v_snap->>'estimated_minutes')::integer,
    'reserved_minutes', (v_snap->>'reserved_minutes')::integer,
    'online_users', (v_snap->>'online_users')::integer,
    'active_rooms', (v_snap->>'active_rooms')::integer,
    'settings', jsonb_build_object(
      'monthly_free_minutes', (v_snap->'settings'->>'monthly_free_minutes')::integer,
      'warning_threshold', (v_snap->'settings'->>'warning_threshold')::integer,
      'critical_threshold', (v_snap->'settings'->>'critical_threshold')::integer,
      'hard_stop_threshold', (v_snap->'settings'->>'hard_stop_threshold')::integer,
      'service_enabled', (v_snap->'settings'->>'service_enabled')::boolean
    ),
    'daily_records', '[]'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public.voice_get_usage_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_get_usage_overview() TO authenticated;

-- 8d. 初始化或读取房间语音设置
CREATE OR REPLACE FUNCTION public.voice_ensure_room_settings(p_room_code text)
RETURNS public.voice_room_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid       uuid := (select auth.uid());
  v_room      public.rooms%ROWTYPE;
  v_is_member boolean := false;
  v_row       public.voice_room_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE code = p_room_code;
  IF v_room.id IS NULL THEN
    RAISE EXCEPTION '房间不存在';
  END IF;

  v_is_member := (v_room.host_user_id = v_uid)
    OR EXISTS (SELECT 1 FROM public.players p WHERE p.room_code = p_room_code AND p.user_id = v_uid)
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(v_room.spy_state->'players', '[]'::jsonb)) pl
      WHERE pl->>'user_id' = v_uid::text
    )
    OR public.is_voice_admin(v_uid);

  IF NOT v_is_member THEN
    RAISE EXCEPTION '你不在当前房间中';
  END IF;

  INSERT INTO public.voice_room_secrets (room_code)
  VALUES (p_room_code)
  ON CONFLICT (room_code) DO NOTHING;

  INSERT INTO public.voice_room_settings (room_code, room_id)
  VALUES (p_room_code, v_room.id)
  ON CONFLICT (room_code) DO UPDATE
    SET room_id = COALESCE(public.voice_room_settings.room_id, EXCLUDED.room_id)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.voice_ensure_room_settings(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_ensure_room_settings(text) TO authenticated;

-- 8e. 房主（或本局内鬼裁判）更新房间语音控制参数
CREATE OR REPLACE FUNCTION public.voice_update_room_settings(
  p_room_code text,
  p_patch     jsonb
)
RETURNS public.voice_room_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid        uuid := (select auth.uid());
  v_room       public.rooms%ROWTYPE;
  v_is_referee boolean := false;
  v_row        public.voice_room_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE code = p_room_code FOR UPDATE;
  IF v_room.id IS NULL THEN
    RAISE EXCEPTION '房间不存在';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(v_room.spy_state->'players', '[]'::jsonb)) pl
    WHERE pl->>'user_id' = v_uid::text AND pl->>'team' = 'REF'
  ) INTO v_is_referee;

  IF v_room.host_user_id <> v_uid AND NOT v_is_referee AND NOT public.is_voice_admin(v_uid) THEN
    RAISE EXCEPTION '仅房主或本局裁判可修改房间语音控制';
  END IF;

  PERFORM public.voice_ensure_room_settings(p_room_code);

  UPDATE public.voice_room_settings
  SET
    voice_enabled          = COALESCE((p_patch->>'voice_enabled')::boolean, voice_enabled),
    voice_paused           = COALESCE((p_patch->>'voice_paused')::boolean, voice_paused),
    voice_mode             = CASE WHEN (p_patch->>'voice_mode') IN ('ALL', 'TEAM_SPLIT') THEN p_patch->>'voice_mode' ELSE voice_mode END,
    match_phase            = CASE WHEN (p_patch->>'match_phase') IN ('waiting', 'ready', 'in_match', 'spy_assign', 'spy_match', 'spy_discuss', 'spy_vote', 'post_match', 'closed') THEN p_patch->>'match_phase' ELSE match_phase END,
    auto_split             = COALESCE((p_patch->>'auto_split')::boolean, auto_split),
    auto_merge             = COALESCE((p_patch->>'auto_merge')::boolean, auto_merge),
    auto_reconnect_channel = COALESCE((p_patch->>'auto_reconnect_channel')::boolean, auto_reconnect_channel),
    auto_sync_on_swap      = COALESCE((p_patch->>'auto_sync_on_swap')::boolean, auto_sync_on_swap),
    show_voice_status      = COALESCE((p_patch->>'show_voice_status')::boolean, show_voice_status),
    vote_silent_mode       = COALESCE((p_patch->>'vote_silent_mode')::boolean, vote_silent_mode),
    discuss_duration_sec   = COALESCE((p_patch->>'discuss_duration_sec')::integer, discuss_duration_sec),
    discuss_ends_at        = CASE
                               WHEN p_patch ? 'discuss_ends_at' THEN
                                 CASE WHEN p_patch->'discuss_ends_at' = 'null'::jsonb OR p_patch->>'discuss_ends_at' IS NULL THEN NULL
                                      ELSE (p_patch->>'discuss_ends_at')::timestamptz
                                 END
                               ELSE discuss_ends_at
                             END,
    muted_user_ids         = CASE WHEN p_patch ? 'muted_user_ids' AND jsonb_typeof(p_patch->'muted_user_ids') = 'array' THEN p_patch->'muted_user_ids' ELSE muted_user_ids END,
    kicked_voice_users     = CASE WHEN p_patch ? 'kicked_voice_users' AND jsonb_typeof(p_patch->'kicked_voice_users') = 'object' THEN p_patch->'kicked_voice_users' ELSE kicked_voice_users END,
    session_version        = GREATEST(session_version, COALESCE((p_patch->>'session_version')::integer, session_version)),
    sync_seq               = COALESCE((p_patch->>'sync_seq')::integer, sync_seq),
    updated_at             = now()
  WHERE room_code = p_room_code
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.voice_update_room_settings(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_update_room_settings(text, jsonb) TO authenticated;

-- 8f. 内鬼队内匿名投票提交与赛后揭晓计票（未揭晓前严格禁止任何接口读取）
CREATE OR REPLACE FUNCTION public.voice_submit_spy_vote(
  p_room_code       text,
  p_suspect_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid        uuid := (select auth.uid());
  v_room       public.rooms%ROWTYPE;
  v_my_team    text := NULL;
  v_susp_team  text := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE code = p_room_code;
  IF v_room.id IS NULL THEN
    RAISE EXCEPTION '房间不存在';
  END IF;

  IF COALESCE(v_room.spy_state->>'phase', '') = 'revealed' THEN
    RAISE EXCEPTION '身份已揭晓，投票已锁定';
  END IF;

  -- 查找投票者与被指认者队伍（兼容独立内鬼 Lobby 与分队桥接内鬼两种数据结构）
  IF v_room.status = 'lobby' THEN
    SELECT pl->>'team' INTO v_my_team
    FROM jsonb_array_elements(COALESCE(v_room.spy_state->'players', '[]'::jsonb)) pl
    WHERE pl->>'user_id' = v_uid::text LIMIT 1;

    SELECT pl->>'team' INTO v_susp_team
    FROM jsonb_array_elements(COALESCE(v_room.spy_state->'players', '[]'::jsonb)) pl
    WHERE pl->>'user_id' = p_suspect_user_id LIMIT 1;
  ELSE
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_room.spy_state->'split'->'teamA', '[]'::jsonb)) pl WHERE pl->>'user_id' = v_uid::text) THEN
      v_my_team := 'A';
    ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_room.spy_state->'split'->'teamB', '[]'::jsonb)) pl WHERE pl->>'user_id' = v_uid::text) THEN
      v_my_team := 'B';
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_room.spy_state->'split'->'teamA', '[]'::jsonb)) pl WHERE pl->>'user_id' = p_suspect_user_id) THEN
      v_susp_team := 'A';
    ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_room.spy_state->'split'->'teamB', '[]'::jsonb)) pl WHERE pl->>'user_id' = p_suspect_user_id) THEN
      v_susp_team := 'B';
    END IF;
  END IF;

  IF v_my_team IS NULL OR v_my_team NOT IN ('A', 'B') THEN
    RAISE EXCEPTION '仅参赛阵营队员可参与队内匿名投票';
  END IF;
  IF v_susp_team IS DISTINCT FROM v_my_team THEN
    RAISE EXCEPTION '只能对本队成员进行匿名指认投票';
  END IF;

  INSERT INTO public.voice_spy_votes (room_code, voter_user_id, voter_team, suspect_user_id, created_at)
  VALUES (p_room_code, v_uid, v_my_team, p_suspect_user_id, now())
  ON CONFLICT (room_code, voter_user_id) DO UPDATE
    SET suspect_user_id = EXCLUDED.suspect_user_id,
        created_at = now();

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_submit_spy_vote(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_submit_spy_vote(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.voice_get_revealed_spy_votes(p_room_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid   uuid := (select auth.uid());
  v_room  public.rooms%ROWTYPE;
  v_tally jsonb := '{}'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE code = p_room_code;
  IF v_room.id IS NULL THEN
    RAISE EXCEPTION '房间不存在';
  END IF;

  -- 核心防剧透门禁：未到 revealed 阶段一律拒绝读取任何计票结果！
  IF COALESCE(v_room.spy_state->>'phase', '') <> 'revealed' AND COALESCE((v_room.spy_state->>'revealed')::boolean, false) <> true THEN
    RAISE EXCEPTION '身份尚未揭晓，匿名投票结果处于加密锁定状态';
  END IF;

  SELECT COALESCE(jsonb_object_agg(suspect_user_id, cnt), '{}'::jsonb)
  INTO v_tally
  FROM (
    SELECT suspect_user_id, COUNT(*)::integer AS cnt
    FROM public.voice_spy_votes
    WHERE room_code = p_room_code
    GROUP BY suspect_user_id
  ) t;

  RETURN jsonb_build_object('room_code', p_room_code, 'tally', v_tally);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_get_revealed_spy_votes(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_get_revealed_spy_votes(text) TO authenticated;

-- ==========================================================================
-- 9. 管理员专用管控 RPC（更新额度配置、白名单管理、活跃连接监控）
-- ==========================================================================
CREATE OR REPLACE FUNCTION public.voice_admin_update_settings(p_patch jsonb)
RETURNS public.voice_admin_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_row public.voice_admin_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_voice_admin(v_uid) THEN
    RAISE EXCEPTION '无管理员权限';
  END IF;

  UPDATE public.voice_admin_settings
  SET
    service_enabled      = COALESCE((p_patch->>'service_enabled')::boolean, service_enabled),
    allow_mock_fallback  = COALESCE((p_patch->>'allow_mock_fallback')::boolean, allow_mock_fallback),
    whitelist_enforced   = COALESCE((p_patch->>'whitelist_enforced')::boolean, whitelist_enforced),
    monthly_free_minutes = COALESCE((p_patch->>'monthly_free_minutes')::integer, monthly_free_minutes),
    audio_unit_price     = COALESCE((p_patch->>'audio_unit_price')::numeric, audio_unit_price),
    warning_threshold    = COALESCE((p_patch->>'warning_threshold')::integer, warning_threshold),
    critical_threshold   = COALESCE((p_patch->>'critical_threshold')::integer, critical_threshold),
    hard_stop_threshold  = COALESCE((p_patch->>'hard_stop_threshold')::integer, hard_stop_threshold),
    paid_budget          = COALESCE((p_patch->>'paid_budget')::numeric, paid_budget),
    max_concurrent_rooms = COALESCE((p_patch->>'max_concurrent_rooms')::integer, max_concurrent_rooms),
    max_concurrent_users = COALESCE((p_patch->>'max_concurrent_users')::integer, max_concurrent_users),
    updated_by           = v_uid,
    updated_at           = now()
  WHERE id = 1
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.voice_admin_update_settings(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_admin_update_settings(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.voice_admin_list_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid      uuid := (select auth.uid());
  v_users    jsonb;
  v_sessions jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.is_voice_admin(v_uid) THEN
    RAISE EXCEPTION '无管理员权限';
  END IF;

  PERFORM public.voice_reconcile_usage();

  SELECT COALESCE(jsonb_agg(row_to_json(u) ORDER BY u.role_rank ASC, u.created_at ASC), '[]'::jsonb)
  INTO v_users
  FROM (
    SELECT
      au.id AS user_id,
      COALESCE(au.raw_user_meta_data->>'display_name', split_part(au.email, '@', 1)) AS display_name,
      COALESCE(vp.role, 'player') AS role,
      COALESCE(vp.allowed, false) AS allowed,
      vp.suspended_until,
      au.created_at,
      CASE COALESCE(vp.role, 'player') WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END AS role_rank
    FROM auth.users au
    LEFT JOIN public.voice_permissions vp ON vp.user_id = au.id
    ORDER BY au.created_at ASC
    LIMIT 200
  ) u;

  SELECT COALESCE(jsonb_agg(row_to_json(s) ORDER BY s.joined_at DESC), '[]'::jsonb)
  INTO v_sessions
  FROM (
    SELECT
      vs.id,
      vs.room_code,
      vs.user_id,
      COALESCE(au.raw_user_meta_data->>'display_name', '玩家') AS nickname,
      vs.logical_channel,
      vs.provider,
      vs.joined_at,
      GREATEST(0, EXTRACT(EPOCH FROM (now() - vs.joined_at)))::integer AS elapsed_seconds
    FROM public.voice_sessions vs
    LEFT JOIN auth.users au ON au.id = vs.user_id
    WHERE vs.status = 'active'
  ) s;

  RETURN jsonb_build_object(
    'users', v_users,
    'active_sessions', v_sessions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.voice_admin_list_dashboard() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_admin_list_dashboard() TO authenticated;

CREATE OR REPLACE FUNCTION public.voice_admin_set_user_permission(
  p_target_user_id  uuid,
  p_allowed         boolean,
  p_suspended_until timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid         uuid := (select auth.uid());
  v_target_role text;
  v_nick        text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_voice_admin(v_uid) THEN
    RAISE EXCEPTION '无管理员权限';
  END IF;

  SELECT role INTO v_target_role FROM public.voice_permissions WHERE user_id = p_target_user_id;
  IF v_target_role = 'super_admin' THEN
    RAISE EXCEPTION '不能修改超级管理员的语音权限';
  END IF;

  SELECT COALESCE(raw_user_meta_data->>'display_name', split_part(email, '@', 1))
  INTO v_nick
  FROM auth.users WHERE id = p_target_user_id;

  IF v_nick IS NULL THEN
    RAISE EXCEPTION '目标用户不存在';
  END IF;

  INSERT INTO public.voice_permissions (user_id, nickname_snapshot, role, allowed, suspended_until, updated_at)
  VALUES (p_target_user_id, v_nick, COALESCE(v_target_role, 'player'), p_allowed, p_suspended_until, now())
  ON CONFLICT (user_id) DO UPDATE
    SET allowed = EXCLUDED.allowed,
        suspended_until = EXCLUDED.suspended_until,
        nickname_snapshot = EXCLUDED.nickname_snapshot,
        updated_at = now();

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_admin_set_user_permission(uuid, boolean, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_admin_set_user_permission(uuid, boolean, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.voice_admin_set_whitelist_by_nickname(
  p_nickname text,
  p_allowed  boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid        uuid := (select auth.uid());
  v_target_uid uuid;
BEGIN
  IF v_uid IS NULL OR NOT public.is_voice_admin(v_uid) THEN
    RAISE EXCEPTION '无管理员权限';
  END IF;

  SELECT id INTO v_target_uid
  FROM auth.users
  WHERE lower(trim(COALESCE(raw_user_meta_data->>'display_name', ''))) = lower(trim(COALESCE(p_nickname, '')))
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_target_uid IS NULL THEN
    RAISE EXCEPTION '未找到昵称为「%」的已注册用户，请让对方先在网站完成账号注册', p_nickname;
  END IF;

  RETURN public.voice_admin_set_user_permission(v_target_uid, p_allowed, NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.voice_admin_set_whitelist_by_nickname(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voice_admin_set_whitelist_by_nickname(text, boolean) TO authenticated;

-- 清理重置内鬼房间时同步清空该房间上一局的匿名选票
CREATE OR REPLACE FUNCTION public.voice_clear_spy_votes_on_reset()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF (OLD.spy_state->>'phase') IS DISTINCT FROM (NEW.spy_state->>'phase')
     AND COALESCE(NEW.spy_state->>'phase', '') IN ('lobby', 'assigning') THEN
    DELETE FROM public.voice_spy_votes WHERE room_code = NEW.code;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_voice_clear_spy_votes ON public.rooms;
CREATE TRIGGER trg_voice_clear_spy_votes
  AFTER UPDATE OF spy_state ON public.rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.voice_clear_spy_votes_on_reset();

COMMIT;

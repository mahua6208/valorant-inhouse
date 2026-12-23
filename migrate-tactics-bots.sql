-- ============================================================
-- V4.7.0 迁移脚本：模拟假人 + 房间随机地图/随机特工同步
-- 覆盖模块：内战分队（teamsplit） & 内鬼模式（spy-mode）
-- 特点：幂等可重复执行；SECURITY DEFINER + search_path 锁定 + 仅 authenticated 可调
-- ============================================================

-- ------------------------------------------------------------
-- 1. 内战分队：房主一键添加模拟假人（默认补满到 10 人，可指定数量）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.teamsplit_add_bots(
  p_room_code text,
  p_count     integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status    text;
  v_host      uuid;
  v_cur_count integer;
  v_need      integer;
  v_idx       integer := 1;
  v_name      text;
  v_bot_uid   uuid;
  v_rank      integer;
  v_i         integer;
  v_players   jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT status, host_user_id INTO v_status, v_host
  FROM public.rooms
  WHERE code = p_room_code
  FOR UPDATE;

  IF v_host IS NULL THEN
    RAISE EXCEPTION '房间不存在';
  END IF;
  IF v_host <> auth.uid() THEN
    RAISE EXCEPTION '仅房主可添加模拟假人';
  END IF;
  IF v_status <> 'waiting' THEN
    RAISE EXCEPTION '请先返回大厅再添加模拟假人';
  END IF;

  SELECT count(*) INTO v_cur_count
  FROM public.players
  WHERE room_code = p_room_code;

  IF v_cur_count >= 10 THEN
    RAISE EXCEPTION '房间已满（最多10人）';
  END IF;

  IF p_count IS NULL OR p_count <= 0 THEN
    v_need := 10 - v_cur_count;
  ELSE
    v_need := LEAST(p_count, 10 - v_cur_count);
  END IF;

  FOR v_i IN 1..v_need LOOP
    LOOP
      v_name := '模拟玩家' || v_idx;
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.players
        WHERE room_code = p_room_code AND lower(name) = lower(v_name)
      );
      v_idx := v_idx + 1;
    END LOOP;

    v_bot_uid := ('00000000-0000-4b07-8000-' || substr(md5(random()::text || clock_timestamp()::text || v_i::text || v_idx::text), 1, 12))::uuid;
    v_rank := 1 + floor(random() * 9)::integer;

    INSERT INTO public.players (room_code, name, rank, user_id)
    VALUES (p_room_code, v_name, v_rank, v_bot_uid);

    v_idx := v_idx + 1;
  END LOOP;

  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.id), '[]'::jsonb)
  INTO v_players
  FROM public.players p
  WHERE p.room_code = p_room_code;

  RETURN v_players;
END;
$$;

-- ------------------------------------------------------------
-- 2. 内战分队：房主一键清除全部模拟假人
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.teamsplit_clear_bots(
  p_room_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status  text;
  v_host    uuid;
  v_players jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT status, host_user_id INTO v_status, v_host
  FROM public.rooms
  WHERE code = p_room_code
  FOR UPDATE;

  IF v_host IS NULL THEN
    RAISE EXCEPTION '房间不存在';
  END IF;
  IF v_host <> auth.uid() THEN
    RAISE EXCEPTION '仅房主可清除模拟假人';
  END IF;
  IF v_status <> 'waiting' THEN
    RAISE EXCEPTION '请先返回大厅再清除模拟假人';
  END IF;

  DELETE FROM public.players
  WHERE room_code = p_room_code
    AND user_id::text LIKE '00000000-0000-4b07-8000-%';

  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.id), '[]'::jsonb)
  INTO v_players
  FROM public.players p
  WHERE p.room_code = p_room_code;

  RETURN v_players;
END;
$$;

-- ------------------------------------------------------------
-- 3. 内鬼模式 Lobby：房主一键添加模拟假人（默认补满到 10 人）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lobby_add_bots(
  p_code  text,
  p_count integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_state     jsonb;
  v_host      uuid;
  v_players   jsonb;
  v_cur_count integer;
  v_need      integer;
  v_idx       integer := 1;
  v_name      text;
  v_bot_uid   text;
  v_rank      integer;
  v_i         integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT spy_state, host_user_id INTO v_state, v_host
  FROM public.rooms
  WHERE code = p_code AND status = 'lobby'
  FOR UPDATE;

  IF v_state IS NULL THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;
  IF v_host <> auth.uid() THEN
    RAISE EXCEPTION '仅房主可添加模拟假人';
  END IF;
  IF (v_state->>'phase') IS DISTINCT FROM 'lobby' THEN
    RAISE EXCEPTION '仅在大厅阶段可添加模拟假人';
  END IF;

  v_players := COALESCE(v_state->'players', '[]'::jsonb);
  v_cur_count := jsonb_array_length(v_players);

  IF v_cur_count >= 10 THEN
    RAISE EXCEPTION '房间已满（最多10人）';
  END IF;

  IF p_count IS NULL OR p_count <= 0 THEN
    v_need := 10 - v_cur_count;
  ELSE
    v_need := LEAST(p_count, 10 - v_cur_count);
  END IF;

  FOR v_i IN 1..v_need LOOP
    LOOP
      v_name := '模拟玩家' || v_idx;
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_players) pl
        WHERE lower(pl->>'name') = lower(v_name)
      );
      v_idx := v_idx + 1;
    END LOOP;

    v_bot_uid := '00000000-0000-4b07-8000-' || substr(md5(random()::text || clock_timestamp()::text || v_i::text || v_idx::text), 1, 12);
    v_rank := 1 + floor(random() * 9)::integer;

    v_players := v_players || jsonb_build_object(
      'name', v_name,
      'user_id', v_bot_uid,
      'team', NULL,
      'rank', v_rank,
      'is_bot', true
    );
    v_idx := v_idx + 1;
  END LOOP;

  v_state := jsonb_set(v_state, '{players}', v_players, true);

  UPDATE public.rooms
  SET spy_state = v_state
  WHERE code = p_code
  RETURNING spy_state INTO v_state;

  RETURN v_state;
END;
$$;

-- ------------------------------------------------------------
-- 4. 内鬼模式 Lobby：房主一键清除全部模拟假人
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lobby_clear_bots(
  p_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_state     jsonb;
  v_host      uuid;
  v_remaining jsonb;
  v_bot_ids   text[];
  v_agents    jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT spy_state, host_user_id INTO v_state, v_host
  FROM public.rooms
  WHERE code = p_code AND status = 'lobby'
  FOR UPDATE;

  IF v_state IS NULL THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;
  IF v_host <> auth.uid() THEN
    RAISE EXCEPTION '仅房主可清除模拟假人';
  END IF;
  IF (v_state->>'phase') IS DISTINCT FROM 'lobby' THEN
    RAISE EXCEPTION '仅在大厅阶段可清除模拟假人';
  END IF;

  SELECT array_agg(pl->>'user_id')
  INTO v_bot_ids
  FROM jsonb_array_elements(COALESCE(v_state->'players', '[]'::jsonb)) pl
  WHERE COALESCE((pl->>'is_bot')::boolean, false) = true
     OR (pl->>'user_id') LIKE '00000000-0000-4b07-8000-%';

  SELECT COALESCE(jsonb_agg(pl), '[]'::jsonb)
  INTO v_remaining
  FROM jsonb_array_elements(COALESCE(v_state->'players', '[]'::jsonb)) pl
  WHERE COALESCE((pl->>'is_bot')::boolean, false) = false
    AND (pl->>'user_id') NOT LIKE '00000000-0000-4b07-8000-%';

  v_state := jsonb_set(v_state, '{players}', v_remaining, true);

  IF v_bot_ids IS NOT NULL AND (v_state ? 'tactics') AND ((v_state->'tactics') ? 'agents') THEN
    v_agents := COALESCE(v_state->'tactics'->'agents', '{}'::jsonb) - v_bot_ids;
    v_state := jsonb_set(v_state, '{tactics,agents}', v_agents, true);
  END IF;

  UPDATE public.rooms
  SET spy_state = v_state
  WHERE code = p_code
  RETURNING spy_state INTO v_state;

  RETURN v_state;
END;
$$;

-- ------------------------------------------------------------
-- 5. 内鬼模式 Lobby：房主一键自动分 A/B 队（支持随机 / 段位平衡）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lobby_auto_assign_teams(
  p_code text,
  p_mode text DEFAULT 'random'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_state   jsonb;
  v_host    uuid;
  v_players jsonb;
  v_result  jsonb := '[]'::jsonb;
  v_cnt_a   integer := 0;
  v_cnt_b   integer := 0;
  v_sum_a   integer := 0;
  v_sum_b   integer := 0;
  v_rec     record;
  v_team    text;
  v_rank    integer;
  v_tactics jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT spy_state, host_user_id INTO v_state, v_host
  FROM public.rooms
  WHERE code = p_code AND status = 'lobby'
  FOR UPDATE;

  IF v_state IS NULL THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;
  IF v_host <> auth.uid() THEN
    RAISE EXCEPTION '仅房主可分配队伍';
  END IF;
  IF (v_state->>'phase') IS DISTINCT FROM 'lobby' THEN
    RAISE EXCEPTION '仅在大厅阶段可分配队伍';
  END IF;

  v_players := COALESCE(v_state->'players', '[]'::jsonb);
  IF jsonb_array_length(v_players) < 2 THEN
    RAISE EXCEPTION '至少需要2人才能自动分队';
  END IF;

  IF p_mode = 'rank' THEN
    FOR v_rec IN
      SELECT pl
      FROM jsonb_array_elements(v_players) pl
      ORDER BY COALESCE((pl->>'rank')::integer, 0) DESC, random()
    LOOP
      v_rank := COALESCE((v_rec.pl->>'rank')::integer, 0);
      IF v_cnt_a > v_cnt_b THEN
        v_team := 'B'; v_cnt_b := v_cnt_b + 1; v_sum_b := v_sum_b + v_rank;
      ELSIF v_cnt_a < v_cnt_b THEN
        v_team := 'A'; v_cnt_a := v_cnt_a + 1; v_sum_a := v_sum_a + v_rank;
      ELSIF v_sum_a <= v_sum_b THEN
        v_team := 'A'; v_cnt_a := v_cnt_a + 1; v_sum_a := v_sum_a + v_rank;
      ELSE
        v_team := 'B'; v_cnt_b := v_cnt_b + 1; v_sum_b := v_sum_b + v_rank;
      END IF;
      v_result := v_result || jsonb_set(v_rec.pl, '{team}', to_jsonb(v_team), true);
    END LOOP;
  ELSE
    FOR v_rec IN
      SELECT pl
      FROM jsonb_array_elements(v_players) pl
      ORDER BY random()
    LOOP
      IF v_cnt_a <= v_cnt_b THEN
        v_team := 'A'; v_cnt_a := v_cnt_a + 1;
      ELSE
        v_team := 'B'; v_cnt_b := v_cnt_b + 1;
      END IF;
      v_result := v_result || jsonb_set(v_rec.pl, '{team}', to_jsonb(v_team), true);
    END LOOP;
  END IF;

  v_state := jsonb_set(v_state, '{players}', v_result, true);

  -- 重新分队后清空已抽特工，防止换队后同队撞特工（保留地图与 Ban 图）
  IF v_state ? 'tactics' THEN
    v_tactics := COALESCE(v_state->'tactics', '{}'::jsonb);
    v_tactics := jsonb_set(v_tactics, '{agents}', '{}'::jsonb, true);
    v_tactics := jsonb_set(v_tactics, '{team_modes}', '{}'::jsonb, true);
    v_state := jsonb_set(v_state, '{tactics}', v_tactics, true);
  END IF;

  UPDATE public.rooms
  SET spy_state = v_state
  WHERE code = p_code
  RETURNING spy_state INTO v_state;

  RETURN v_state;
END;
$$;

-- ------------------------------------------------------------
-- 6. 通用房间战术同步 RPC：随机地图 + 个人/整队随机英雄（支持内战分队与内鬼模式）
-- 权限：
--   - 仅当前房间成员可调用
--   - set_map / set_team_agents / clear_agents / clear_all：仅房主可调
--   - set_player_agent：房主可为任意成员抽取，普通成员仅可为自己抽取
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.room_update_tactics(
  p_code    text,
  p_action  text,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_status     text;
  v_host       uuid;
  v_state      jsonb;
  v_is_host    boolean;
  v_is_member  boolean := false;
  v_tactics    jsonb;
  v_agents     jsonb;
  v_modes      jsonb;
  v_target_uid text;
  v_team_key   text;
  v_rm_arr     text[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT status, host_user_id, COALESCE(spy_state, '{}'::jsonb)
  INTO v_status, v_host, v_state
  FROM public.rooms
  WHERE code = p_code
  FOR UPDATE;

  IF v_host IS NULL THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;

  v_is_host := (v_host = v_uid);
  IF v_is_host THEN
    v_is_member := true;
  ELSIF v_status = 'lobby' THEN
    SELECT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(v_state->'players', '[]'::jsonb)) pl
      WHERE pl->>'user_id' = v_uid::text
    ) INTO v_is_member;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM public.players p
      WHERE p.room_code = p_code AND p.user_id = v_uid
    ) INTO v_is_member;
  END IF;

  IF NOT v_is_member THEN
    RAISE EXCEPTION '你不在该房间中';
  END IF;

  v_tactics := COALESCE(v_state->'tactics', '{}'::jsonb);

  IF p_action = 'set_map' THEN
    IF NOT v_is_host THEN
      RAISE EXCEPTION '仅房主可操作随机地图';
    END IF;
    IF p_payload ? 'map' THEN
      IF p_payload->'map' IS NULL OR p_payload->'map' = 'null'::jsonb THEN
        v_tactics := v_tactics - 'map';
      ELSE
        v_tactics := jsonb_set(v_tactics, '{map}', p_payload->'map', true);
      END IF;
    END IF;
    IF p_payload ? 'banned' THEN
      v_tactics := jsonb_set(v_tactics, '{banned}', COALESCE(p_payload->'banned', '[]'::jsonb), true);
    END IF;

  ELSIF p_action = 'set_player_agent' THEN
    v_target_uid := NULLIF(p_payload->>'user_id', '');
    IF v_target_uid IS NULL THEN
      RAISE EXCEPTION '缺少目标玩家标识';
    END IF;
    IF NOT v_is_host AND v_target_uid <> v_uid::text THEN
      RAISE EXCEPTION '你只能为自己随机抽取特工';
    END IF;
    v_agents := COALESCE(v_tactics->'agents', '{}'::jsonb);
    IF p_payload ? 'agent' AND p_payload->'agent' IS NOT NULL AND p_payload->'agent' <> 'null'::jsonb THEN
      v_agents := jsonb_set(v_agents, ARRAY[v_target_uid], p_payload->'agent', true);
    ELSE
      v_agents := v_agents - v_target_uid;
    END IF;
    v_tactics := jsonb_set(v_tactics, '{agents}', v_agents, true);

    v_team_key := NULLIF(p_payload->>'team_key', '');
    IF v_team_key IS NOT NULL THEN
      v_modes := COALESCE(v_tactics->'team_modes', '{}'::jsonb);
      v_modes := jsonb_set(v_modes, ARRAY[v_team_key], '"custom"'::jsonb, true);
      v_tactics := jsonb_set(v_tactics, '{team_modes}', v_modes, true);
    END IF;

  ELSIF p_action = 'set_team_agents' THEN
    IF NOT v_is_host THEN
      RAISE EXCEPTION '仅房主可为整队抽取特工';
    END IF;
    v_agents := COALESCE(v_tactics->'agents', '{}'::jsonb);
    IF p_payload ? 'remove_uids' AND jsonb_typeof(p_payload->'remove_uids') = 'array' THEN
      SELECT array_agg(val) INTO v_rm_arr
      FROM jsonb_array_elements_text(p_payload->'remove_uids') val;
      IF v_rm_arr IS NOT NULL THEN
        v_agents := v_agents - v_rm_arr;
      END IF;
    END IF;
    IF p_payload ? 'agents_patch' AND jsonb_typeof(p_payload->'agents_patch') = 'object' THEN
      v_agents := v_agents || (p_payload->'agents_patch');
    END IF;
    v_tactics := jsonb_set(v_tactics, '{agents}', v_agents, true);

    IF p_payload ? 'team_modes_patch' AND jsonb_typeof(p_payload->'team_modes_patch') = 'object' THEN
      v_modes := COALESCE(v_tactics->'team_modes', '{}'::jsonb) || (p_payload->'team_modes_patch');
      v_tactics := jsonb_set(v_tactics, '{team_modes}', v_modes, true);
    END IF;

  ELSIF p_action = 'clear_agents' THEN
    IF NOT v_is_host THEN
      RAISE EXCEPTION '仅房主可清空特工分配';
    END IF;
    v_tactics := jsonb_set(v_tactics, '{agents}', '{}'::jsonb, true);
    v_tactics := jsonb_set(v_tactics, '{team_modes}', '{}'::jsonb, true);

  ELSIF p_action = 'clear_all' THEN
    IF NOT v_is_host THEN
      RAISE EXCEPTION '仅房主可清空战术配置';
    END IF;
    v_tactics := (v_tactics - 'map')
      || jsonb_build_object('agents', '{}'::jsonb, 'team_modes', '{}'::jsonb);

  ELSE
    RAISE EXCEPTION '未知的战术操作类型: %', p_action;
  END IF;

  v_state := jsonb_set(v_state, '{tactics}', v_tactics, true);

  UPDATE public.rooms
  SET spy_state = v_state
  WHERE code = p_code
  RETURNING spy_state INTO v_state;

  RETURN v_state;
END;
$$;

-- ------------------------------------------------------------
-- 7. 增强 lobby_remove_player：房主离开时跳过假人转移给真人；并清理离开者特工
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lobby_remove_player(
  p_code    text,
  p_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_state      jsonb;
  v_host       uuid;
  v_remaining  jsonb;
  v_next_human jsonb;
  v_new_host   uuid;
  v_agents     jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT spy_state, host_user_id INTO v_state, v_host
  FROM public.rooms
  WHERE code = p_code AND status = 'lobby'
  FOR UPDATE;

  IF v_state IS NULL THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;
  IF p_user_id <> auth.uid()::text AND v_host <> auth.uid() THEN
    RAISE EXCEPTION '无权限移除该玩家';
  END IF;

  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_remaining
  FROM jsonb_array_elements(COALESCE(v_state->'players', '[]'::jsonb)) p
  WHERE p->>'user_id' <> p_user_id;

  v_state := jsonb_set(v_state, '{players}', v_remaining);

  -- 同步清理该玩家已抽取的特工
  IF (v_state ? 'tactics') AND ((v_state->'tactics') ? 'agents') THEN
    v_agents := COALESCE(v_state->'tactics'->'agents', '{}'::jsonb) - p_user_id;
    v_state := jsonb_set(v_state, '{tactics,agents}', v_agents, true);
  END IF;

  IF v_host::text = p_user_id THEN
    SELECT p INTO v_next_human
    FROM jsonb_array_elements(v_remaining) p
    WHERE COALESCE((p->>'is_bot')::boolean, false) = false
      AND (p->>'user_id') NOT LIKE '00000000-0000-4b07-8000-%'
    LIMIT 1;

    IF v_next_human IS NOT NULL THEN
      v_new_host := (v_next_human->>'user_id')::uuid;
      v_state := jsonb_set(v_state, '{host_user_id}', to_jsonb(v_new_host::text));
      v_state := jsonb_set(v_state, '{host_name}', to_jsonb(v_next_human->>'name'));
      UPDATE public.rooms
      SET spy_state = v_state, host_user_id = v_new_host
      WHERE code = p_code
      RETURNING spy_state INTO v_state;
    ELSE
      v_state := jsonb_set(v_state, '{phase}', '"closed"');
      UPDATE public.rooms SET spy_state = v_state WHERE code = p_code RETURNING spy_state INTO v_state;
    END IF;
  ELSE
    UPDATE public.rooms SET spy_state = v_state WHERE code = p_code RETURNING spy_state INTO v_state;
  END IF;

  RETURN jsonb_build_object(
    'spy_state', v_state,
    'host_user_id', COALESCE(v_new_host, v_host)::text,
    'transferred', v_new_host IS NOT NULL
  );
END;
$$;

-- ------------------------------------------------------------
-- 8. 增强 lobby_reset_spy：开启下一局时重置特工和当前地图（保留 Ban 图偏好）
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lobby_reset_spy(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_state   jsonb;
  v_host    uuid;
  v_tactics jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  SELECT spy_state, host_user_id INTO v_state, v_host
  FROM public.rooms
  WHERE code = p_code AND status = 'lobby'
  FOR UPDATE;

  IF v_state IS NULL THEN
    RAISE EXCEPTION '房间不存在或已关闭';
  END IF;
  IF v_host <> auth.uid() THEN
    RAISE EXCEPTION '仅房主可重置内鬼';
  END IF;

  v_state := v_state - 'team_a_spy_name' - 'team_b_spy_name';
  v_state := jsonb_set(v_state, '{phase}', '"lobby"');
  v_state := jsonb_set(v_state, '{team_a}', '[]'::jsonb);
  v_state := jsonb_set(v_state, '{team_b}', '[]'::jsonb);
  v_state := jsonb_set(v_state, '{tasks}', '{}'::jsonb);
  v_state := jsonb_set(v_state, '{players}',
    COALESCE((SELECT jsonb_agg(jsonb_set(p, '{team}', 'null'::jsonb))
     FROM jsonb_array_elements(COALESCE(v_state->'players', '[]'::jsonb)) p), '[]'::jsonb)
  );

  IF v_state ? 'tactics' THEN
    v_tactics := (COALESCE(v_state->'tactics', '{}'::jsonb) - 'map')
      || jsonb_build_object('agents', '{}'::jsonb, 'team_modes', '{}'::jsonb);
    v_state := jsonb_set(v_state, '{tactics}', v_tactics, true);
  END IF;

  UPDATE public.rooms SET spy_state = v_state WHERE code = p_code RETURNING spy_state INTO v_state;
  DELETE FROM public.spy_identities WHERE room_code = p_code;
  RETURN v_state;
END;
$$;

-- ------------------------------------------------------------
-- 9. 显式收紧函数执行权限：拒绝 PUBLIC 与 anon，仅授予 authenticated
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.teamsplit_add_bots(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teamsplit_add_bots(text, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.teamsplit_clear_bots(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teamsplit_clear_bots(text) TO authenticated;

REVOKE ALL ON FUNCTION public.lobby_add_bots(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_add_bots(text, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.lobby_clear_bots(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_clear_bots(text) TO authenticated;

REVOKE ALL ON FUNCTION public.lobby_auto_assign_teams(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_auto_assign_teams(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.room_update_tactics(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.room_update_tactics(text, text, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.lobby_remove_player(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_remove_player(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.lobby_reset_spy(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_reset_spy(text) TO authenticated;


-- ------------------------------------------------------------
-- 10. V4.8.1 新增：房主修改模拟假人名字与段位（内战分队 & 内鬼模式）
--     已通过 Supabase 迁移 v481_bot_edit_rpc 同步至生产库
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.teamsplit_update_bot(
  p_room_code text,
  p_player_id integer,
  p_name      text,
  p_rank      integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status   text;
  v_host     uuid;
  v_bot_uid  uuid;
  v_name     text;
  v_players  jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT status, host_user_id INTO v_status, v_host FROM public.rooms WHERE code = p_room_code FOR UPDATE;
  IF v_host IS NULL THEN RAISE EXCEPTION '房间不存在'; END IF;
  IF v_host <> auth.uid() THEN RAISE EXCEPTION '仅房主可修改模拟玩家'; END IF;
  IF v_status <> 'waiting' THEN RAISE EXCEPTION '请先返回大厅再修改模拟玩家'; END IF;
  SELECT user_id INTO v_bot_uid FROM public.players WHERE id = p_player_id AND room_code = p_room_code;
  IF v_bot_uid IS NULL THEN RAISE EXCEPTION '目标玩家不存在'; END IF;
  IF v_bot_uid::text NOT LIKE '00000000-0000-4b07-8000-%' THEN RAISE EXCEPTION '只能修改模拟玩家，不能修改真人信息'; END IF;
  v_name := trim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 12 THEN RAISE EXCEPTION '名字长度需在 1 ~ 12 个字符之间'; END IF;
  IF p_rank IS NULL OR p_rank < 1 OR p_rank > 9 THEN RAISE EXCEPTION '段位必须在 1 ~ 9（黑铁~赋能）之间'; END IF;
  IF EXISTS (SELECT 1 FROM public.players WHERE room_code = p_room_code AND id <> p_player_id AND lower(name) = lower(v_name)) THEN
    RAISE EXCEPTION '房间内已存在同名玩家「%」', v_name;
  END IF;
  UPDATE public.players SET name = v_name, rank = p_rank WHERE id = p_player_id AND room_code = p_room_code;
  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.id), '[]'::jsonb) INTO v_players FROM public.players p WHERE p.room_code = p_room_code;
  RETURN v_players;
END;
$$;

CREATE OR REPLACE FUNCTION public.lobby_update_bot(
  p_code    text,
  p_user_id text,
  p_name    text,
  p_rank    integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_state   jsonb;
  v_host    uuid;
  v_players jsonb;
  v_target  jsonb;
  v_is_bot  boolean;
  v_name    text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '请先登录'; END IF;
  SELECT spy_state, host_user_id INTO v_state, v_host FROM public.rooms WHERE code = p_code AND status = 'lobby' FOR UPDATE;
  IF v_state IS NULL THEN RAISE EXCEPTION '房间不存在或已关闭'; END IF;
  IF v_host <> auth.uid() THEN RAISE EXCEPTION '仅房主可修改模拟玩家'; END IF;
  IF (v_state->>'phase') IS DISTINCT FROM 'lobby' THEN RAISE EXCEPTION '仅在大厅阶段可修改模拟玩家'; END IF;
  v_players := COALESCE(v_state->'players', '[]'::jsonb);
  SELECT pl INTO v_target FROM jsonb_array_elements(v_players) pl WHERE pl->>'user_id' = p_user_id LIMIT 1;
  IF v_target IS NULL THEN RAISE EXCEPTION '目标模拟玩家不在房间内'; END IF;
  v_is_bot := COALESCE((v_target->>'is_bot')::boolean, false) OR (p_user_id LIKE '00000000-0000-4b07-8000-%');
  IF NOT v_is_bot THEN RAISE EXCEPTION '只能修改模拟玩家，不能修改真人信息'; END IF;
  v_name := trim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 12 THEN RAISE EXCEPTION '名字长度需在 1 ~ 12 个字符之间'; END IF;
  IF p_rank IS NULL OR p_rank < 1 OR p_rank > 9 THEN RAISE EXCEPTION '段位必须在 1 ~ 9（黑铁~赋能）之间'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_players) pl WHERE pl->>'user_id' <> p_user_id AND lower(pl->>'name') = lower(v_name)) THEN
    RAISE EXCEPTION '房间内已存在同名成员「%」', v_name;
  END IF;
  v_state := jsonb_set(v_state, '{players}', COALESCE((
    SELECT jsonb_agg(CASE WHEN pl->>'user_id' = p_user_id THEN jsonb_set(jsonb_set(pl, '{name}', to_jsonb(v_name), true), '{rank}', to_jsonb(p_rank), true) ELSE pl END)
    FROM jsonb_array_elements(v_players) pl
  ), '[]'::jsonb), true);
  UPDATE public.rooms SET spy_state = v_state WHERE code = p_code RETURNING spy_state INTO v_state;
  RETURN v_state;
END;
$$;

REVOKE ALL ON FUNCTION public.teamsplit_update_bot(text, integer, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.teamsplit_update_bot(text, integer, text, integer) TO authenticated;
REVOKE ALL ON FUNCTION public.lobby_update_bot(text, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_update_bot(text, text, text, integer) TO authenticated;

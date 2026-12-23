-- ============================================================
-- V4.8.0 迁移脚本：内鬼模式裁判席（OB/上帝视角）+ 房主转让 + 延迟播报控场
-- 覆盖模块：仅独立内鬼模式（spy-mode），不动内战分队（teamsplit）
-- 特点：幂等可重复执行；SECURITY DEFINER + search_path 锁定 + 仅 authenticated 可调
-- 说明：已通过 Supabase 迁移 v480_spy_referee_and_host_transfer 同步至生产库
-- ============================================================

-- 1. 扩展 spy_identities 机密表
ALTER TABLE public.spy_identities
  ADD COLUMN IF NOT EXISTS referee_id       text,
  ADD COLUMN IF NOT EXISTS referee_name     text,
  ADD COLUMN IF NOT EXISTS spy_a_done       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS spy_b_done       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS spy_a_penalty    text,
  ADD COLUMN IF NOT EXISTS spy_b_penalty    text,
  ADD COLUMN IF NOT EXISTS spy_a_announced  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS spy_b_announced  boolean NOT NULL DEFAULT false;

-- 2. lobby_add_player：上限 11 人（10 选手 + 1 裁判）
-- 3. lobby_set_player_team：支持 A / B / REF（唯一裁判席，仅真人，仅 lobby 阶段可调）
-- 4. lobby_add_bots：按参赛选手补满 10 人（不占裁判席）
-- 5. lobby_auto_assign_teams：保留裁判席不动，仅对选手分队
-- 6. lobby_transfer_host(p_code, p_target_user_id)：房主转让给房间内真人成员
-- 7. lobby_start_spy：锁定裁判席，仅对 A/B 队选手抽内鬼与发任务（17 项任务池）
-- 8. lobby_get_my_spy：裁判返回上帝视角机密数据；普通参赛选手严格隔离
-- 9. lobby_referee_action(p_code, p_team, p_action, p_penalty)：标记完成/抽惩罚/延迟播报
-- 10. lobby_reveal_spy：房主或本局裁判均可揭晓，并同步公开裁判复盘摘要
-- 11. lobby_reset_spy：开下一局保留裁判席，清空公告与复盘摘要
-- 完整 SQL 见 Supabase migration: v480_spy_referee_and_host_transfer

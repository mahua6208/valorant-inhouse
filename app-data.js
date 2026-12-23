// ========== 无畏契约内战房 · 基础数据与 Supabase 单例 (V5.0.0) ==========
// 保留现有 Supabase 实例单例与 1-9 段位体系，移除随机地图/特工/旧 52 条挑战首屏资源。

const RANKS = [
  { id: 0, name: '未定级', short: '未定级', weight: null, icon: '' },
  { id: 1, name: '黑铁', short: '黑铁', weight: 1, icon: 'assets/ranks/1.webp' },
  { id: 2, name: '青铜', short: '青铜', weight: 2, icon: 'assets/ranks/2.webp' },
  { id: 3, name: '白银', short: '白银', weight: 3, icon: 'assets/ranks/3.webp' },
  { id: 4, name: '黄金', short: '黄金', weight: 4, icon: 'assets/ranks/4.webp' },
  { id: 5, name: '铂金', short: '铂金', weight: 5, icon: 'assets/ranks/5.webp' },
  { id: 6, name: '钻石', short: '钻石', weight: 6, icon: 'assets/ranks/6.webp' },
  { id: 7, name: '超凡', short: '超凡', weight: 7, icon: 'assets/ranks/7.webp' },
  { id: 8, name: '神话', short: '神话', weight: 8, icon: 'assets/ranks/8.webp' },
  { id: 9, name: '赋能', short: '赋能', weight: 9, icon: 'assets/ranks/9.webp' }
];

function getRankMeta(rank) {
  const n = parseInt(rank, 10);
  if (!Number.isFinite(n) || n < 1 || n > 9) return RANKS[0];
  return RANKS[n];
}

function getRankName(rank) {
  const m = getRankMeta(rank);
  return m.id > 0 ? m.name : '未定级';
}

function getRankIcon(rank) {
  const m = getRankMeta(rank);
  return m.icon || '';
}

function isRanked(rank) {
  const n = parseInt(rank, 10);
  return Number.isFinite(n) && n >= 1 && n <= 9;
}

// 仅用于兼容极少数升级前已在进行的旧版内鬼房间（绝不进入新局默认任务池）
const LEGACY_SPY_TASK_TITLES = [
  '旧版任务 #1', '旧版任务 #2', '旧版任务 #3', '旧版任务 #4',
  '旧版任务 #5', '旧版任务 #6', '旧版任务 #7', '旧版任务 #8',
  '旧版任务 #9', '旧版任务 #10', '旧版任务 #11', '旧版任务 #12'
];

window.INHOUSE_RANKS = RANKS;
window.getRankMeta = getRankMeta;
window.getRankName = getRankName;
window.getRankIcon = getRankIcon;
window.isRanked = isRanked;
window.LEGACY_SPY_TASK_TITLES = LEGACY_SPY_TASK_TITLES;

// ===== Supabase 单例（保持现有账号体系与项目配置完全兼容）=====
const SUPABASE_URL = 'https://bxocayczhgxqnxexydlx.supabase.co';
const SUPABASE_KEY = 'sb_publishable_FJ89iPnzzyIYblprD_DJpw_2MtEtWcx';

function getSupabase() {
  if (window.__sbPromise) return window.__sbPromise;
  window.__sbPromise = (async () => {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/+esm');
    return createClient(SUPABASE_URL, SUPABASE_KEY);
  })();
  return window.__sbPromise;
}

window._getSupabase = getSupabase;
window.INHOUSE_SUPABASE_URL = SUPABASE_URL;

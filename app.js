// ========== 无畏契约内战房 V5.0.0 · 统一房间主控制器 ==========
// 严守原则：
//   - 所有私密数据（mySecret / myVote / mySubmission / myReview）仅存于模块私有内存，
//     绝不写入 localStorage / URL / 日志 / window 全局变量；
//   - 内鬼模式身份与投票完全由服务端隔离与校验，前端绝不以隐藏 CSS 冒充保密；
//   - 覆盖全生命周期：大厅 → 等人 → 预览分队 → 锁定阵容 → 领卡/对局 → 比分 → 私密记录 → 匿名投票/加投 → 分步揭晓与审核 → 复盘 → 原房再来。

import {
  INVESTIGATOR_CARD,
  SPY_PUBLIC_EXAMPLES,
  REQUIRE_OPTIONS,
  PUBLIC_RULES,
  getPublicRuleBySource
} from './inhouse-rules.js';

import {
  getRankLabel,
  computeSplitSolutions,
  swapPlayersInSplit,
  formatRosterForCopy,
  buildCombinedHeadline,
  parseIncomingRoute
} from './inhouse-engine.js';

import {
  createInhouseBackend,
  isSandboxEnabled,
  SANDBOX_TEST_USERS
} from './inhouse-backend.js';

const backend = createInhouseBackend();

// ---------- 应用私有状态（私密字段绝不暴露到 window / localStorage） ----------
const state = {
  view: 'lobby', // 'lobby' | 'room' | 'history'
  presetMode: 'standard',
  backendStatus: { ready: true, mode: backend.kind, reason: '' },
  activeRoomSummary: null,
  roomCode: null,
  snapshot: null, // { room, members, match, server_time }
  recentMatches: [],
  legacyRoom: null,
  pendingInviteCode: null,
  pendingActionAfterAuth: null,

  // 仅本人私密内存（退出/换号/换局立即置 null）
  mySecret: null,
  myVote: null,
  mySubmission: null,
  myReview: null,
  draftVoteTarget: undefined, // undefined=未改，null=弃权，uid=人名

  // 密封卡防窥状态
  cardOpen: false,
  cardMode: null, // 'hold' | 'timed'
  cardRemainSec: 0,
  cardTimerId: null,
  cardTickId: null,

  // 分队方案浏览器与撤销栈
  splitSolutions: [],
  splitSolutionIdx: 0,
  splitError: null,
  swapSelectedUid: null,
  undoStack: [],

  // UI 局部态
  busy: false,
  tickTimer: null,
  heartbeatTimer: null,
  advancingGuard: '',
  toastTimer: null,
  notices: {}, // key -> { msg, isDanger }
  sandboxUserIdx: 0
};

// ---------- 基础工具 ----------
function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

function extractRoomCode(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/[?&#](?:room|join|code)=([A-Za-z0-9]{6})/i);
  if (m) return m[1].toUpperCase();
  const clean = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean.slice(0, 6);
}

function meUid() {
  return window._currentUser ? String(window._currentUser.id) : '';
}

function meName() {
  return window._currentUserDisplayName || '玩家';
}

function meRank() {
  return window._currentUserRank || 0;
}

function isHost() {
  const uid = meUid();
  return !!(uid && state.snapshot && state.snapshot.room && String(state.snapshot.room.host_user_id) === uid);
}

function myMember() {
  const uid = meUid();
  if (!uid || !state.snapshot) return null;
  return (state.snapshot.members || []).find(m => String(m.user_id) === uid) || null;
}

function phaseLabel(phase) {
  const map = {
    waiting: '等人准备',
    preview: '预览分队',
    locked: '锁定确认',
    dealing: '全员领卡',
    playing: '对局进行中',
    scoring: '比分确认',
    submitting: '赛后私密记录',
    voting: '队内匿名投票',
    runoff: '平票加投',
    revealing: '揭晓与证据审核',
    summary: '复盘结算',
    closed: '已关闭'
  };
  return map[phase] || phase || '-';
}

function rankHtml(rank) {
  const r = parseInt(rank, 10) || 0;
  if (r >= 1 && r <= 9) {
    return `<span class="p-rank"><img src="assets/ranks/${r}.webp" alt="" loading="lazy"><span>${esc(getRankLabel(r))}</span></span>`;
  }
  return '<span class="p-rank is-unranked">未定级</span>';
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch (e) { return ''; }
}

function showToast(msg, duration = 2600) {
  const el = document.getElementById('globalToast');
  if (!el) return;
  if (state.toastTimer) { clearTimeout(state.toastTimer); state.toastTimer = null; }
  el.innerHTML = `<span>${esc(msg)}</span><button type="button" class="toast-close" aria-label="关闭">&times;</button>`;
  el.querySelector('.toast-close').onclick = hideToast;
  el.classList.add('visible');
  state.toastTimer = setTimeout(hideToast, duration);
}
function hideToast() {
  const el = document.getElementById('globalToast');
  if (el) el.classList.remove('visible');
  if (state.toastTimer) { clearTimeout(state.toastTimer); state.toastTimer = null; }
}
window.showToast = showToast;

function showNotice(msg, isDanger = false, key = 'general') {
  const slot = document.getElementById('globalNoticeSlot');
  if (!slot) return;
  if (!msg) delete state.notices[key];
  else state.notices[key] = { msg, isDanger: !!isDanger };
  const entries = Object.entries(state.notices);
  if (!entries.length) {
    slot.hidden = true;
    slot.innerHTML = '';
    return;
  }
  slot.hidden = false;
  slot.innerHTML = entries.map(([k, item]) => `
    <div class="notice-item${item.isDanger ? ' is-danger' : ''}" data-notice-key="${esc(k)}">
      <span>${esc(item.msg)}</span>
      <button type="button" class="notice-close" data-close-notice="${esc(k)}" aria-label="关闭提示">&times;</button>
    </div>
  `).join('');
  slot.querySelectorAll('[data-close-notice]').forEach(btn => {
    btn.onclick = () => showNotice('', false, btn.dataset.closeNotice);
  });
}

function openModal({ title, bodyHtml, buttons = [] }) {
  const ov = document.getElementById('appModalOverlay');
  const t = document.getElementById('appModalTitle');
  const b = document.getElementById('appModalBody');
  const f = document.getElementById('appModalFoot');
  if (!ov) return;
  t.textContent = title || '提示';
  b.innerHTML = bodyHtml || '';
  f.innerHTML = '';
  for (const cfg of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cfg.cls || 'btn-outline btn-sm';
    btn.textContent = cfg.label;
    btn.onclick = async () => {
      if (cfg.closeOnClick !== false) closeModal();
      if (cfg.onClick) await cfg.onClick();
    };
    f.appendChild(btn);
  }
  ov.hidden = false;
}
function closeModal() {
  const ov = document.getElementById('appModalOverlay');
  if (ov) ov.hidden = true;
}

function copyText(text, okMsg = '已复制到剪贴板') {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast(okMsg)).catch(() => fallbackCopy(text, okMsg));
  } else {
    fallbackCopy(text, okMsg);
  }
}
function fallbackCopy(text, okMsg) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); showToast(okMsg); } catch (e) { showToast('复制失败，请手动复制'); }
  document.body.removeChild(ta);
}

// ---------- 主题切换 ----------
function setTheme(useDark) {
  document.documentElement.classList.toggle('theme-dark', useDark);
  document.documentElement.classList.toggle('theme-light', !useDark);
  const b = document.getElementById('themeToggle');
  if (!b) return;
  b.title = useDark ? '切换为浅色主题' : '切换为深色主题';
  b.innerHTML = useDark
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>';
}

// ---------- 密封卡防窥控制（任何失焦/切后台/松手秒盖） ----------
function hideSecretCard(skipRender = false) {
  const wasOpen = state.cardOpen;
  state.cardOpen = false;
  state.cardMode = null;
  state.cardRemainSec = 0;
  if (state.cardTimerId) { clearTimeout(state.cardTimerId); state.cardTimerId = null; }
  if (state.cardTickId) { clearInterval(state.cardTickId); state.cardTickId = null; }
  if (wasOpen && !skipRender && state.view === 'room') {
    updateSecretCardDom();
  }
}

function openSecretCard(mode) {
  if (!state.mySecret) return;
  hideSecretCard(true);
  state.cardOpen = true;
  state.cardMode = mode;
  if (mode === 'timed') {
    state.cardRemainSec = 8;
    state.cardTickId = setInterval(() => {
      state.cardRemainSec = Math.max(0, state.cardRemainSec - 1);
      const pill = document.getElementById('secretTimerPill');
      if (pill) pill.textContent = `${state.cardRemainSec} 秒后自动遮住`;
      if (state.cardRemainSec <= 0) hideSecretCard();
    }, 1000);
    state.cardTimerId = setTimeout(() => hideSecretCard(), 8000);
  }
  updateSecretCardDom();
}

function updateSecretCardDom() {
  const backBtn = document.getElementById('sealedCardTrigger');
  const openPanel = document.getElementById('secretOpenPanel');
  if (!backBtn || !openPanel) return;
  backBtn.hidden = state.cardOpen;
  openPanel.hidden = !state.cardOpen;
  const pill = document.getElementById('secretTimerPill');
  if (pill) {
    pill.textContent = state.cardMode === 'hold'
      ? '松开即遮住'
      : `${state.cardRemainSec} 秒后自动遮住`;
  }
}

// ---------- 视图切换与浏览器后退防误退房 ----------
function switchView(view, opts = {}) {
  hideSecretCard(true);
  state.view = view;
  ['lobby', 'room', 'history'].forEach(v => {
    const sec = document.getElementById('view-' + v);
    if (sec) {
      sec.hidden = v !== view;
      sec.classList.toggle('active', v === view);
    }
  });
  document.querySelectorAll('.nav-tab').forEach(tab => {
    const on = tab.dataset.view === view;
    tab.classList.toggle('active', on);
    if (on) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });

  if (view === 'room' && state.roomCode && !opts.fromPopstate) {
    try {
      const url = new URL(location.href);
      url.searchParams.set('room', state.roomCode);
      history.pushState({ inhouseView: 'room', roomCode: state.roomCode }, '', url.toString());
    } catch (e) {}
  }

  if (view === 'lobby') {
    renderLobby();
    setMobileAction(null);
  } else if (view === 'room') {
    renderRoom();
  } else if (view === 'history') {
    setMobileAction(null);
    loadAndRenderHistory();
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function updateNavRoomPill() {
  const pill = document.getElementById('navRoomPill');
  const code = state.roomCode || (state.activeRoomSummary && state.activeRoomSummary.code) || (state.legacyRoom && state.legacyRoom.code);
  if (!pill) return;
  if (code) {
    pill.textContent = code;
    pill.hidden = false;
  } else {
    pill.hidden = true;
    pill.textContent = '';
  }
}

function setMobileAction(cfg) {
  const bar = document.getElementById('mobileActionBar');
  if (!bar) return;
  if (!cfg) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML = `<button type="button" class="${esc(cfg.cls || 'btn-hot')}"${cfg.disabled ? ' disabled' : ''}>${esc(cfg.label)}</button>`;
  bar.querySelector('button').onclick = cfg.onClick;
}

// ---------- 登录守卫与私密清理 ----------
function requireSignedIn(afterAction) {
  if (meUid()) return true;
  state.pendingActionAfterAuth = afterAction || null;
  if (typeof window.openAuthModal === 'function') window.openAuthModal('signin');
  showToast('请先登录账号，登录后自动继续');
  return false;
}

function clearPrivateMatchCache() {
  hideSecretCard(true);
  state.mySecret = null;
  state.myVote = null;
  state.mySubmission = null;
  state.myReview = null;
  state.draftVoteTarget = undefined;
}

window.resetInhouseSession = function () {
  backend.unsubscribeRoom();
  stopRoomTimers();
  clearPrivateMatchCache();
  state.roomCode = null;
  state.snapshot = null;
  state.legacyRoom = null;
  state.activeRoomSummary = null;
  state.recentMatches = [];
  state.splitSolutions = [];
  state.undoStack = [];
  updateNavRoomPill();
  switchView('lobby', { fromPopstate: true });
};

window.onInhouseRankUpdated = async function (newRank) {
  if (state.roomCode && state.snapshot && ['waiting', 'preview'].includes(state.snapshot.room.phase)) {
    try {
      const snap = await backend.updateMember(state.roomCode, { rank: newRank });
      applySnapshot(snap);
    } catch (e) {}
  }
};

// ---------- 房间心跳、实时刷新与私密单点同步 ----------
function stopRoomTimers() {
  if (state.heartbeatTimer) { clearInterval(state.heartbeatTimer); state.heartbeatTimer = null; }
  if (state.tickTimer) { clearInterval(state.tickTimer); state.tickTimer = null; }
}

function startRoomTimers() {
  stopRoomTimers();
  state.heartbeatTimer = setInterval(async () => {
    if (!state.roomCode || !meUid() || document.hidden) return;
    try {
      const snap = await backend.heartbeat(state.roomCode, true);
      applySnapshot(snap, true);
    } catch (e) {}
  }, 25000);

  state.tickTimer = setInterval(() => {
    if (!state.snapshot || state.view !== 'room') return;
    updateLiveCountdowns();
  }, 1000);
}

async function refreshRoomSnapshot() {
  if (!state.roomCode || !meUid()) return;
  try {
    const snap = await backend.getRoomSnapshot(state.roomCode);
    await applySnapshot(snap);
  } catch (e) {
    if (/不存在|已关闭|不在该房间/.test(e.message || '')) {
      showToast(e.message);
      backend.unsubscribeRoom();
      stopRoomTimers();
      state.roomCode = null;
      state.snapshot = null;
      clearPrivateMatchCache();
      updateNavRoomPill();
      switchView('lobby', { fromPopstate: true });
    }
  }
}

async function applySnapshot(snap, silent = false) {
  if (!snap || !snap.room) return;
  const prevMatchId = state.snapshot?.room?.current_match_id || null;
  const prevPhase = state.snapshot?.room?.phase || null;
  const prevVersion = state.snapshot?.room?.state_version || 0;
  const nextMatchId = snap.room.current_match_id || null;
  const nextPhase = snap.room.phase;

  state.snapshot = snap;
  state.roomCode = snap.room.code;
  state.activeRoomSummary = snap.room.phase === 'closed' ? null : {
    code: snap.room.code,
    mode: snap.room.mode,
    phase: snap.room.phase
  };
  lsSet('inhouse_last_room_code', snap.room.code);
  updateNavRoomPill();

  // 场次切换或返回预览时立即清空上一场私密内存，杜绝串局残留
  if (prevMatchId !== nextMatchId || ['waiting', 'preview', 'locked'].includes(nextPhase)) {
    clearPrivateMatchCache();
  }
  if (prevVersion !== snap.room.state_version) {
    state.swapSelectedUid = null;
  }

  // 仅内鬼局且进入发牌/对局/赛后阶段时单点向服务端拉取本人私密信息（标准局绝不取身份数据）
  if (snap.match && snap.match.mode === 'spy' && nextMatchId) {
    if (!state.mySecret || state.mySecret.match_id !== nextMatchId) {
      try {
        state.mySecret = await backend.getMySecret(snap.room.code, nextMatchId);
      } catch (e) {
        state.mySecret = null;
      }
    }
    if (nextPhase === 'submitting') {
      try { state.mySubmission = await backend.getMySubmission(nextMatchId); } catch (e) {}
    }
    if (nextPhase === 'voting' || nextPhase === 'runoff') {
      const rNo = snap.match.voting_round || 1;
      if (prevPhase !== nextPhase) state.draftVoteTarget = undefined;
      try { state.myVote = await backend.getMyVote(nextMatchId, rNo); } catch (e) {}
    }
    if (nextPhase === 'revealing') {
      try { state.myReview = await backend.getMyReview(nextMatchId); } catch (e) {}
    }
  }

  if (state.view === 'room') {
    if (!silent || prevPhase !== nextPhase || prevVersion !== snap.room.state_version) {
      renderRoom();
    } else {
      updateLiveCountdowns();
    }
  } else if (state.view === 'lobby') {
    renderLobby();
  }
}

async function runBusy(fn) {
  if (state.busy) return;
  state.busy = true;
  try {
    return await fn();
  } catch (e) {
    showToast(e.message || '操作失败，请稍后重试', 3200);
  } finally {
    state.busy = false;
  }
}

// ---------- 大厅操作 ----------
async function handleCreateRoom(forceMode) {
  const mode = forceMode || state.presetMode || 'standard';
  if (!requireSignedIn(() => handleCreateRoom(mode))) return;
  if (!state.backendStatus.ready && backend.kind === 'supabase') {
    showNotice(state.backendStatus.reason, true);
    showToast('需先在 Supabase 部署 V5 安全迁移脚本后再建房', 3600);
    return;
  }
  await runBusy(async () => {
    const snap = await backend.createRoom({ mode, displayName: meName(), rank: meRank() });
    state.legacyRoom = null;
    state.splitSolutions = [];
    state.undoStack = [];
    await applySnapshot(snap);
    backend.subscribeRoom(snap.room.code, () => refreshRoomSnapshot());
    startRoomTimers();
    switchView('room');
    showToast(`房间 ${snap.room.code} 已创建`);
  });
}

async function handleJoinRoomByCode(rawInput) {
  const code = extractRoomCode(rawInput);
  if (code.length !== 6) {
    showToast('请输入有效的 6 位房间码或粘贴邀请链接');
    return;
  }
  if (!requireSignedIn(() => handleJoinRoomByCode(code))) {
    state.pendingInviteCode = code;
    return;
  }
  await runBusy(async () => {
    try {
      const snap = await backend.joinRoom({ code, displayName: meName(), rank: meRank() });
      state.legacyRoom = null;
      state.pendingInviteCode = null;
      await applySnapshot(snap);
      backend.subscribeRoom(snap.room.code, () => refreshRoomSnapshot());
      startRoomTimers();
      switchView('room');
      showToast(`已进入房间 ${snap.room.code}`);
    } catch (err) {
      // 温和检查是否是升级前进行中的旧 V4.7.0 房间，避免打断正在玩的旧局
      const legacy = await backend.checkLegacyRoom(code);
      if (legacy) {
        state.legacyRoom = legacy;
        state.roomCode = null;
        state.snapshot = null;
        updateNavRoomPill();
        switchView('room');
        showToast('检测到进行中的旧版房间，将按原规则收尾', 3200);
        return;
      }
      throw err;
    }
  });
}

function openSpyExamplesModal() {
  openModal({
    title: '内鬼内战 · 通用玩法说明',
    bodyHtml: `
      <p style="margin-bottom:10px;">仅用于所有人知情同意的好友自定义内战。每队 5 人中由服务端随机选 1 名潜伏内鬼，其余 4 名为调查员。</p>
      <div class="alert-box is-ok">
        <strong>核心原则：每个人都认真赢枪、下拆与如实报点！</strong><br>
        比赛比分与隐藏身份结果完全独立，绝不鼓励送分或故意演队友。
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;margin:12px 0;">
        ${SPY_PUBLIC_EXAMPLES.map(ex => `
          <div style="padding:10px 12px;border:1px solid var(--border-card);background:var(--bg-elev);">
            <div style="font-size:12px;color:var(--team-a);font-weight:700;">${esc(ex.channel)} · ${esc(ex.title)}</div>
            <div style="font-size:13px;color:var(--text-sub);margin-top:4px;">${esc(ex.desc)}</div>
          </div>
        `).join('')}
      </div>
      <p style="font-size:12px;color:var(--text-muted);">※ 以上为通用玩法示例，正式发牌前绝不公开本场抽中的任务候选池。</p>
    `,
    buttons: [{ label: '我知道了', cls: 'btn-hot btn-sm' }]
  });
}

function renderLobby() {
  const banner = document.getElementById('activeRoomBanner');
  if (banner) {
    const active = state.activeRoomSummary;
    if (active && active.code) {
      banner.hidden = false;
      banner.innerHTML = `
        <div class="return-room-info">
          <div class="return-room-title">你正在房间 <span style="font-family:monospace;letter-spacing:2px;color:var(--accent-hi);">${esc(active.code)}</span> 中</div>
          <div class="return-room-sub">${active.mode === 'spy' ? '内鬼内战' : '标准 5v5'} · 当前阶段：${esc(phaseLabel(active.phase))}</div>
        </div>
        <button type="button" class="btn-hot btn-sm" id="btnReturnActiveRoom">返回房间 →</button>
      `;
      banner.querySelector('#btnReturnActiveRoom').onclick = () => {
        if (state.snapshot && state.roomCode === active.code) switchView('room');
        else handleJoinRoomByCode(active.code);
      };
    } else {
      banner.hidden = true;
      banner.innerHTML = '';
    }
  }

  const presetBadge = document.getElementById('lobbyPresetBadge');
  if (presetBadge) presetBadge.hidden = state.presetMode !== 'spy';
}

// ---------- 房间渲染总控 ----------
function renderRoom() {
  const container = document.getElementById('roomContainer');
  if (!container) return;

  if (state.legacyRoom) {
    renderLegacyRoomView(container);
    return;
  }

  if (!state.snapshot || !state.snapshot.room) {
    container.innerHTML = `
      <div class="panel-card" style="text-align:center;padding:42px 20px;">
        <h2>尚未加入房间</h2>
        <p style="color:var(--text-sub);margin:10px auto 20px;max-width:420px;">你可以回到大厅创建新房间，或粘贴朋友发来的 6 位房间码加入对局。</p>
        <button type="button" class="btn-hot" id="btnEmptyBackLobby">返回大厅</button>
      </div>
    `;
    container.querySelector('#btnEmptyBackLobby').onclick = () => switchView('lobby');
    setMobileAction(null);
    return;
  }

  const { room, members, match } = state.snapshot;
  const host = isHost();
  const me = myMember();
  const isSpyMode = room.mode === 'spy';

  // 顶部阶段步进器
  const steps = isSpyMode
    ? [
        { k: 'waiting', l: '等人' },
        { k: 'preview', l: '分队' },
        { k: 'locked', l: '锁阵' },
        { k: 'dealing', l: '领卡' },
        { k: 'playing', l: '对局' },
        { k: 'scoring', l: '比分' },
        { k: 'submitting', l: '记录' },
        { k: 'voting', l: '投票' },
        { k: 'revealing', l: '揭晓' },
        { k: 'summary', l: '复盘' }
      ]
    : [
        { k: 'waiting', l: '等人' },
        { k: 'preview', l: '分队' },
        { k: 'locked', l: '锁阵' },
        { k: 'playing', l: '对局' },
        { k: 'scoring', l: '比分' },
        { k: 'summary', l: '复盘' }
      ];
  const curIdx = Math.max(0, steps.findIndex(s => s.k === (room.phase === 'runoff' ? 'voting' : room.phase)));
  const stepperHtml = steps.map((s, i) => {
    const cls = i < curIdx ? 'is-done' : (i === curIdx ? 'is-now' : '');
    return `<span class="phase-step ${cls}">${esc(s.l)}</span>`;
  }).join('');

  // 房主离线 90s 接管横幅
  let hostFailoverHtml = '';
  if (room.host_disconnected_at) {
    const hostMember = members.find(m => String(m.user_id) === String(room.host_user_id));
    hostFailoverHtml = `
      <div class="alert-box is-warn" id="hostFailoverAlert" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span>房主「${esc(hostMember?.display_name || '房主')}」已离线，<strong id="hostFailoverClock">90</strong> 秒后将由服务端自动转给最早入房的在线成员。</span>
        <button type="button" class="btn-outline btn-xs" id="btnClaimHostCheck">检查自动接管</button>
      </div>
    `;
  }

  // 暂停横幅
  const isPaused = !!(room.pause_state && room.pause_state.paused);
  const pauseBannerHtml = isPaused
    ? `<div class="alert-box is-warn" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span><strong>对局已暂停</strong> · 当前倒计时已冻结。</span>
        ${host ? '<button type="button" class="btn-hot btn-xs" id="btnResumePauseTop">恢复对局</button>' : ''}
      </div>`
    : '';

  // 后端未就绪提示（生产模式下内鬼发牌安全守卫）
  const backendGuardHtml = (!state.backendStatus.ready && backend.kind === 'supabase')
    ? `<div class="alert-box is-danger"><strong>在线保密发牌暂未启用：</strong>${esc(state.backendStatus.reason)}</div>`
    : '';

  const canPause = host && ['playing', 'voting', 'runoff', 'revealing'].includes(room.phase);
  const canLeaveClean = ['waiting', 'preview', 'summary'].includes(room.phase);

  const headerHtml = `
    <div class="room-header-bar">
      <div class="room-header-top">
        <div class="room-code-group">
          <button type="button" class="room-code-badge" id="btnCopyRoomCode" title="点击复制 6 位房间码">
            <span>${esc(room.code)}</span>
            <img src="assets/inhouse/copy.svg" alt="" width="15" height="15">
          </button>
          <button type="button" class="btn-outline btn-xs" id="btnCopyInviteLink">复制邀请链接</button>
          <span class="badge ${isSpyMode ? 'badge-spy' : 'badge-standard'}">${isSpyMode ? '内鬼内战' : '标准 5v5'}</span>
          <span class="badge">${members.length} / 10 人</span>
          ${host ? '<span class="badge badge-warn">你是房主</span>' : ''}
        </div>
        <div class="room-header-actions">
          ${canPause ? `<button type="button" class="btn-outline btn-xs" id="btnTogglePause">${isPaused ? '恢复计时' : '暂停计时'}</button>` : ''}
          <button type="button" class="btn-outline btn-xs" id="btnRoomLeave">${canLeaveClean ? '退出房间' : '暂离（保留座位）'}</button>
        </div>
      </div>
      <div class="phase-stepper" aria-label="对局阶段">${stepperHtml}</div>
    </div>
    ${backendGuardHtml}
    ${hostFailoverHtml}
    ${pauseBannerHtml}
  `;

  container.innerHTML = headerHtml + '<div id="roomStageBody"></div>';

  // 绑定顶栏事件
  container.querySelector('#btnCopyRoomCode').onclick = () => copyText(room.code, `房间码 ${room.code} 已复制`);
  container.querySelector('#btnCopyInviteLink').onclick = () => {
    const inviteUrl = `${location.origin}${location.pathname}?room=${room.code}`;
    copyText(inviteUrl, '邀请链接已复制，朋友点开登录后将直接进房');
  };
  const claimBtn = container.querySelector('#btnClaimHostCheck');
  if (claimBtn) {
    claimBtn.onclick = () => runBusy(async () => {
      const snap = await backend.hostManage(room.code, 'claim_host_if_timeout', {});
      await applySnapshot(snap);
    });
  }
  const togglePause = () => runBusy(async () => {
    const snap = await backend.hostManage(room.code, 'toggle_pause', {});
    await applySnapshot(snap);
    showToast(snap.room.pause_state?.paused ? '已暂停倒计时' : '已恢复倒计时');
  });
  const pauseBtn = container.querySelector('#btnTogglePause');
  if (pauseBtn) pauseBtn.onclick = togglePause;
  const resumeTop = container.querySelector('#btnResumePauseTop');
  if (resumeTop) resumeTop.onclick = togglePause;

  container.querySelector('#btnRoomLeave').onclick = () => {
    const msg = canLeaveClean
      ? '确定退出当前房间吗？如果你是房主，房主权限会自动交给下一位在线成员。'
      : '当前对局正在进行，离开页面不会删除你的座位；之后凭原账号进入同一房间码即可重连恢复。确认先返回大厅吗？';
    openModal({
      title: canLeaveClean ? '退出房间' : '暂离房间（保留座位）',
      bodyHtml: `<p>${esc(msg)}</p>`,
      buttons: [
        { label: '取消', cls: 'btn-outline btn-sm' },
        {
          label: canLeaveClean ? '确认退出' : '暂离回大厅',
          cls: 'btn-danger btn-sm',
          onClick: async () => {
            await runBusy(async () => {
              const res = await backend.leaveRoom(room.code);
              backend.unsubscribeRoom();
              stopRoomTimers();
              if (res && res.left) {
                clearPrivateMatchCache();
                state.roomCode = null;
                state.snapshot = null;
                state.activeRoomSummary = null;
                lsDel('inhouse_last_room_code');
                showToast('已退出房间');
              } else {
                showToast('已保留座位，可随时在大厅点击返回房间');
              }
              updateNavRoomPill();
              switchView('lobby', { fromPopstate: true });
            });
          }
        }
      ]
    });
  };

  const body = container.querySelector('#roomStageBody');
  switch (room.phase) {
    case 'waiting':
      renderWaitingStage(body, room, members, me, host);
      break;
    case 'preview':
    case 'locked':
      renderSplitStage(body, room, members, me, host);
      break;
    case 'dealing':
      renderDealingStage(body, room, members, match, me, host);
      break;
    case 'playing':
      renderPlayingStage(body, room, members, match, me, host);
      break;
    case 'scoring':
      renderScoringStage(body, room, members, match, me, host);
      break;
    case 'submitting':
      renderSubmittingStage(body, room, members, match, me, host);
      break;
    case 'voting':
    case 'runoff':
      renderVotingStage(body, room, members, match, me, host);
      break;
    case 'revealing':
      renderRevealingStage(body, room, members, match, me, host);
      break;
    case 'summary':
      renderSummaryStage(body, room, members, match, me, host);
      break;
    default:
      body.innerHTML = `<div class="panel-card"><p>房间已结束。</p></div>`;
      setMobileAction(null);
  }
  updateLiveCountdowns();
}

// ---------- 阶段 1：waiting（等人准备） ----------
function renderWaitingStage(body, room, members, me, host) {
  const missingCount = Math.max(0, 10 - members.length);
  const unreadyList = members.filter(m => !m.is_ready);
  const allReady = members.length >= 2 && unreadyList.length === 0;
  const fullReady = members.length === 10 && unreadyList.length === 0;
  const isSpy = room.mode === 'spy';
  const cfg = room.config || {};
  const anyNoVoice = members.some(m => m.no_voice);
  const effChannel = anyNoVoice ? 'action' : (cfg.spy_channel || 'mixed');
  const pub = cfg.public_rule || { enabled: false, source: null, round_no: null, consent_uids: [] };

  // 10 个席位
  const seatsHtml = [];
  for (let i = 0; i < 10; i++) {
    const m = members[i];
    if (!m) {
      seatsHtml.push(`
        <div class="player-row is-empty">
          <span class="seat-idx">0${i + 1}</span>
          <span class="p-avatar" aria-hidden="true">+</span>
          <div class="p-main"><span style="color:var(--text-muted);font-size:13px;">空缺席位 · 等待朋友加入</span></div>
        </div>
      `);
      continue;
    }
    const isMe = String(m.user_id) === meUid();
    const isRowHost = String(m.user_id) === String(room.host_user_id);
    const manageBtns = (host && !isMe)
      ? `<div style="display:flex;gap:4px;">
          ${m.is_online && !m.is_bot ? `<button type="button" class="btn-outline btn-xs" data-transfer="${esc(m.user_id)}" title="转让房主">转房主</button>` : ''}
          ${!m.is_online ? `<button type="button" class="btn-danger btn-xs" data-kick="${esc(m.user_id)}" title="移除离线者">移离线</button>` : ''}
        </div>`
      : '';
    seatsHtml.push(`
      <div class="player-row${isMe ? ' is-self' : ''}${!m.is_online ? ' is-offline' : ''}">
        <span class="seat-idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="p-avatar" aria-hidden="true">${esc((m.display_name || 'P').charAt(0).toUpperCase())}</span>
        <div class="p-main">
          <div class="p-name-line">
            <span class="online-dot${m.is_online ? '' : ' is-off'}" title="${m.is_online ? '在线' : '离线'}"></span>
            <span class="p-name">${esc(m.display_name)}</span>
            ${isRowHost ? '<span class="mini-tag mini-tag-host">房主</span>' : ''}
            ${isMe ? '<span class="mini-tag mini-tag-me">我</span>' : ''}
            ${m.no_voice ? '<span class="mini-tag mini-tag-mute">不便开麦</span>' : ''}
          </div>
          ${rankHtml(m.rank)}
        </div>
        <span class="p-state ${!m.is_online ? 'off' : (m.is_ready ? 'ok' : 'wait')}">
          ${!m.is_online ? '离线保留' : (m.is_ready ? '✓ 已准备' : '未准备')}
        </span>
        ${manageBtns}
      </div>
    `);
  }

  // 缺人/未准备摘要
  const readyBanner = fullReady
    ? '<div class="alert-box is-ok"><strong>满 10 人且全员就绪！</strong> 房主可以进入分队预览并开启正式 5v5 对局。</div>'
    : `<div class="alert-box is-warn">
        ${missingCount > 0 ? `还差 <strong>${missingCount}</strong> 人满 10 人` : '人数已满 10 人'}
        ${unreadyList.length > 0 ? ` · 未准备（${unreadyList.length}）：<strong>${esc(unreadyList.map(u => u.display_name).join('、'))}</strong>` : ' · 当前在房成员均已准备'}
        ${missingCount > 0 && members.length >= 2 && !isSpy ? '（标准模式可先试分预览；正式 5v5 建议凑齐 10 人）' : ''}
      </div>`;

  // 本人段位与准备控制
  const myControlsHtml = me
    ? `<div class="panel-card">
        <div class="toolbar-row" style="margin-bottom:0;">
          <div class="toolbar-group">
            <label class="field-label" for="roomMyRankSelect">我的段位</label>
            <select id="roomMyRankSelect" class="tac-select" style="padding:7px 10px;">
              <option value="0"${me.rank === 0 ? ' selected' : ''}>未定级</option>
              ${[1,2,3,4,5,6,7,8,9].map(r => `<option value="${r}"${me.rank === r ? ' selected' : ''}>${esc(getRankLabel(r))}</option>`).join('')}
            </select>
            <label class="check-line">
              <input type="checkbox" id="chkMyNoVoice"${me.no_voice ? ' checked' : ''}>
              <span>本局我不方便开麦（开启后双方任务池自动切纯动作）</span>
            </label>
          </div>
          <div class="toolbar-group">
            <button type="button" class="${me.is_ready ? 'btn-ok' : 'btn-hot'}" id="btnToggleReady">
              ${me.is_ready ? '✓ 已准备（点击取消）' : '点击准备就绪'}
            </button>
          </div>
        </div>
      </div>`
    : '';

  // 房主模式与规则配置
  let settingsHtml = '';
  if (host) {
    const spyCfgHtml = isSpy
      ? `<div class="config-grid">
          <div class="field-group">
            <span class="field-label">任务频道池${anyNoVoice ? '（因有成员不便开麦已锁定纯动作）' : ''}</span>
            <select id="cfgSpyChannel" class="tac-select" ${anyNoVoice ? 'disabled' : ''}>
              <option value="mixed"${effChannel === 'mixed' ? ' selected' : ''}>语音 + 动作混合池（推荐）</option>
              <option value="action"${effChannel === 'action' ? ' selected' : ''}>纯动作池（无需语音）</option>
            </select>
          </div>
          <div class="field-group">
            <span class="field-label">双方统一难度</span>
            <select id="cfgSpyDiff" class="tac-select">
              <option value="基础"${(cfg.spy_difficulty || '基础') === '基础' ? ' selected' : ''}>基础（门槛低，推荐首局）</option>
              <option value="互动"${cfg.spy_difficulty === '互动' ? ' selected' : ''}>互动（需队友呼应，更有破绽）</option>
            </select>
          </div>
          <div class="field-group">
            <span class="field-label">排除不具备条件的任务</span>
            ${REQUIRE_OPTIONS.map(opt => {
              const dis = (cfg.disabled_requires || []).includes(opt.key);
              return `<label class="check-line"><input type="checkbox" class="chk-dis-req" value="${esc(opt.key)}"${dis ? ' checked' : ''}><span>排除「${esc(opt.key)}」类任务</span></label>`;
            }).join('')}
          </div>
        </div>
        <div style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <span style="font-size:12px;color:var(--text-muted);">双方同难度不同任务，自动避开近 3 场任务；发牌前绝不展示当局候选。</span>
          <button type="button" class="btn-ghost-link" id="btnRoomSpyExamples">查看通用玩法示例</button>
        </div>`
      : `<details class="disclosure-box"${pub.enabled ? ' open' : ''}>
          <summary>高级设置：可选单回合公开娱乐规则（默认关闭 · 仅标准局可用）</summary>
          <div class="disclosure-inner">
            <label class="check-line" style="margin-bottom:10px;">
              <input type="checkbox" id="chkPubRuleEnabled"${pub.enabled ? ' checked' : ''}>
              <span>启用 1 条单回合公开娱乐规则（需全员同意，内鬼模式禁用）</span>
            </label>
            ${pub.enabled ? `
              <div class="config-grid">
                <div class="field-group">
                  <span class="field-label">手选一条规则（来自新版 22 条精选）</span>
                  <select id="cfgPubRuleSource" class="tac-select">
                    <option value="">请选择一条规则</option>
                    ${PUBLIC_RULES.map(r => `<option value="${esc(r.source)}"${pub.source === r.source ? ' selected' : ''}>[${esc(r.source)}] ${esc(r.title)} — ${esc(r.rule)}</option>`).join('')}
                  </select>
                </div>
                <div class="field-group">
                  <span class="field-label">指定常规回合（房主手动声明）</span>
                  <input type="number" id="cfgPubRuleRound" class="tac-input" min="1" max="24" value="${pub.round_no || 4}" placeholder="如第 4 回合">
                </div>
              </div>
              <p style="font-size:12px;color:var(--warn);margin-top:8px;">紧急沟通、下拆永远优先；条件不满足整轮自动跳过，回合结束即清除。</p>
            ` : ''}
          </div>
        </details>`;

    settingsHtml = `
      <div class="panel-card">
        <div class="toolbar-row">
          <div>
            <h3 style="margin-bottom:2px;">房主模式与对局配置</h3>
            <span style="font-size:12px;color:var(--text-muted);">标准 5v5 与内鬼内战共用同一房间，无需换房。</span>
          </div>
          <div class="seg-group" role="group" aria-label="切换房间模式">
            <button type="button" class="seg-btn${!isSpy ? ' active' : ''}" data-set-mode="standard">标准 5v5</button>
            <button type="button" class="seg-btn${isSpy ? ' active' : ''}" data-set-mode="spy">内鬼内战</button>
          </div>
        </div>
        ${spyCfgHtml}
      </div>
    `;
  } else {
    settingsHtml = `
      <div class="panel-card">
        <div class="toolbar-row" style="margin-bottom:0;">
          <div>
            <strong>当前模式：${isSpy ? '内鬼内战' : '标准 5v5'}</strong>
            <div style="font-size:13px;color:var(--text-sub);margin-top:4px;">
              ${isSpy
                ? `任务池：${effChannel === 'action' ? '纯动作池' : '语音 + 动作混合池'} · 难度：${esc(cfg.spy_difficulty || '基础')}（发牌前不展示候选）`
                : '按段位平衡或随机分队，锁定后进入游戏自定义房。'}
            </div>
          </div>
          ${isSpy ? '<button type="button" class="btn-ghost-link" id="btnRoomSpyExamples">查看玩法示例</button>' : ''}
        </div>
      </div>
    `;
  }

  // 若标准局启用了公开规则，展示全员同意栏
  let pubConsentHtml = '';
  if (!isSpy && pub.enabled && pub.source) {
    const ruleObj = getPublicRuleBySource(pub.source);
    const consented = (pub.consent_uids || []).includes(meUid());
    pubConsentHtml = `
      <div class="alert-box is-warn" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div>
          <strong>单回合公开规则提案（第 ${pub.round_no || 4} 回合）：</strong>
          ${ruleObj ? `【${esc(ruleObj.title)}】${esc(ruleObj.rule)}` : ''}
          <div style="font-size:12px;margin-top:4px;">已有 ${(pub.consent_uids || []).length} / ${members.length} 人同意 · 紧急沟通与下拆永远优先</div>
        </div>
        ${consented
          ? '<span class="badge badge-ok">✓ 你已同意</span>'
          : '<button type="button" class="btn-ok btn-sm" id="btnConsentPubRule">我同意该规则</button>'}
      </div>
    `;
  }

  const canEnterFormal = fullReady;
  const canEnterSmallTest = !isSpy && members.length >= 2 && allReady;

  body.innerHTML = `
    ${readyBanner}
    ${pubConsentHtml}
    ${myControlsHtml}
    ${settingsHtml}
    <div class="panel-card">
      <div class="toolbar-row">
        <div>
          <h2 style="margin-bottom:2px;">房间席位（${members.length} / 10）</h2>
          <span style="font-size:12px;color:var(--text-muted);">断线保留座位，重连按原账户自动恢复。</span>
        </div>
        ${host ? `
          <div class="toolbar-group">
            ${canEnterFormal
              ? '<button type="button" class="btn-hot" id="btnGoSplit">进入 10 人分队预览 →</button>'
              : (canEnterSmallTest
                ? '<button type="button" class="btn-hot" id="btnGoSplit">小人数试分预览 →</button>'
                : `<button type="button" class="btn-hot" id="btnGoSplit" disabled>${isSpy ? '需满 10 人且全员就绪' : '需至少 2 人且全员就绪'}</button>`)}
          </div>
        ` : '<span style="font-size:13px;color:var(--text-sub);">等待房主开启分队预览…</span>'}
      </div>
      <div class="seat-grid">${seatsHtml.join('')}</div>
    </div>
  `;

  // 绑定事件
  const rankSel = body.querySelector('#roomMyRankSelect');
  if (rankSel) {
    rankSel.onchange = () => runBusy(async () => {
      const r = parseInt(rankSel.value, 10) || 0;
      const snap = await backend.updateMember(room.code, { rank: r });
      await applySnapshot(snap);
      showToast(`段位已更新为：${getRankLabel(r)}`);
    });
  }
  const muteChk = body.querySelector('#chkMyNoVoice');
  if (muteChk) {
    muteChk.onchange = () => runBusy(async () => {
      const snap = await backend.updateMember(room.code, { no_voice: muteChk.checked });
      await applySnapshot(snap);
      if (muteChk.checked) showToast('已标记不便开麦，本房内鬼任务池自动切为纯动作');
    });
  }
  const readyBtn = body.querySelector('#btnToggleReady');
  if (readyBtn && me) {
    readyBtn.onclick = () => runBusy(async () => {
      const snap = await backend.updateMember(room.code, { is_ready: !me.is_ready });
      await applySnapshot(snap);
    });
  }
  body.querySelectorAll('[data-transfer]').forEach(btn => {
    btn.onclick = () => {
      const tid = btn.dataset.transfer;
      const target = members.find(m => String(m.user_id) === tid);
      openModal({
        title: '转让房主',
        bodyHtml: `<p>确定将房主权限转让给「<strong>${esc(target?.display_name || '')}</strong>」吗？</p>`,
        buttons: [
          { label: '取消', cls: 'btn-outline btn-sm' },
          {
            label: '确认转让',
            cls: 'btn-hot btn-sm',
            onClick: () => runBusy(async () => {
              const snap = await backend.hostManage(room.code, 'transfer_host', { target_user_id: tid });
              await applySnapshot(snap);
              showToast(`已将房主转让给 ${target?.display_name}`);
            })
          }
        ]
      });
    };
  });
  body.querySelectorAll('[data-kick]').forEach(btn => {
    btn.onclick = () => {
      const tid = btn.dataset.kick;
      const target = members.find(m => String(m.user_id) === tid);
      openModal({
        title: '移除离线成员',
        bodyHtml: `<p>确定将离线成员「<strong>${esc(target?.display_name || '')}</strong>」移出房间释放席位吗？</p>`,
        buttons: [
          { label: '取消', cls: 'btn-outline btn-sm' },
          {
            label: '确认移除',
            cls: 'btn-danger btn-sm',
            onClick: () => runBusy(async () => {
              const snap = await backend.hostManage(room.code, 'kick_member', { target_user_id: tid });
              await applySnapshot(snap);
              showToast(`已移除离线成员 ${target?.display_name}`);
            })
          }
        ]
      });
    };
  });

  body.querySelectorAll('[data-set-mode]').forEach(btn => {
    btn.onclick = () => runBusy(async () => {
      const snap = await backend.hostManage(room.code, 'set_mode', { mode: btn.dataset.setMode });
      await applySnapshot(snap);
    });
  });

  const saveSpyCfg = () => runBusy(async () => {
    const ch = body.querySelector('#cfgSpyChannel')?.value || 'mixed';
    const diff = body.querySelector('#cfgSpyDiff')?.value || '基础';
    const dis = Array.from(body.querySelectorAll('.chk-dis-req:checked')).map(el => el.value);
    const snap = await backend.hostManage(room.code, 'set_config', {
      spy_channel: ch,
      spy_difficulty: diff,
      disabled_requires: dis
    });
    await applySnapshot(snap);
  });
  const chEl = body.querySelector('#cfgSpyChannel');
  const dfEl = body.querySelector('#cfgSpyDiff');
  if (chEl) chEl.onchange = saveSpyCfg;
  if (dfEl) dfEl.onchange = saveSpyCfg;
  body.querySelectorAll('.chk-dis-req').forEach(el => { el.onchange = saveSpyCfg; });

  const savePubCfg = () => runBusy(async () => {
    const enabled = !!body.querySelector('#chkPubRuleEnabled')?.checked;
    const source = body.querySelector('#cfgPubRuleSource')?.value || (enabled ? PUBLIC_RULES[0].source : null);
    const roundNo = Math.max(1, Math.min(24, parseInt(body.querySelector('#cfgPubRuleRound')?.value, 10) || 4));
    const snap = await backend.hostManage(room.code, 'set_config', {
      public_rule: enabled
        ? { enabled: true, source, round_no: roundNo, consent_uids: [meUid()], cleared: false }
        : { enabled: false, source: null, round_no: null, consent_uids: [], cleared: false }
    });
    await applySnapshot(snap);
  });
  const pubChk = body.querySelector('#chkPubRuleEnabled');
  const pubSrc = body.querySelector('#cfgPubRuleSource');
  const pubRnd = body.querySelector('#cfgPubRuleRound');
  if (pubChk) pubChk.onchange = savePubCfg;
  if (pubSrc) pubSrc.onchange = savePubCfg;
  if (pubRnd) pubRnd.onchange = savePubCfg;

  const consentBtn = body.querySelector('#btnConsentPubRule');
  if (consentBtn) {
    consentBtn.onclick = () => runBusy(async () => {
      const snap = await backend.hostManage(room.code, 'consent_public_rule', {});
      await applySnapshot(snap);
      showToast('已记录你的同意');
    });
  }
  const exBtn = body.querySelector('#btnRoomSpyExamples');
  if (exBtn) exBtn.onclick = openSpyExamplesModal;

  const goSplitBtn = body.querySelector('#btnGoSplit');
  if (goSplitBtn) {
    goSplitBtn.onclick = () => runAutoSplit(room.config?.split_mode || 'balanced');
  }

  // 移动端底部唯一主操作
  if (me && !me.is_ready) {
    setMobileAction({
      label: '点击准备就绪',
      cls: 'btn-hot',
      onClick: () => readyBtn && readyBtn.click()
    });
  } else if (host && (canEnterFormal || canEnterSmallTest)) {
    setMobileAction({
      label: canEnterFormal ? '进入 10 人分队预览 →' : '小人数试分预览 →',
      cls: 'btn-hot',
      onClick: () => goSplitBtn && goSplitBtn.click()
    });
  } else {
    setMobileAction({
      label: me?.is_ready ? '已准备 · 等待开局' : '等待队友加入',
      cls: 'btn-outline',
      disabled: true
    });
  }
}

// ---------- 分队核心触发（126 枚举 + 冲突提示 + 未定级提醒） ----------
async function runAutoSplit(mode) {
  if (!state.snapshot) return;
  const { room, members } = state.snapshot;
  let recent = [];
  try { recent = await backend.recentMatches(room.code); } catch (e) {}

  const res = computeSplitSolutions(members, {
    mode: mode === 'random' ? 'random' : 'balanced',
    constraints: room.config?.constraints || { together: [], apart: [] },
    recentMatches: recent
  });

  if (!res.ok) {
    state.splitError = res;
    state.splitSolutions = [];
    renderRoom();
    showToast(res.message, 3600);
    return;
  }

  state.splitError = null;
  state.splitSolutions = res.solutions;
  state.splitSolutionIdx = 0;
  state.undoStack = [];
  const chosen = res.solutions[0];

  await runBusy(async () => {
    const snap = await backend.proposeSplit(room.code, {
      teamA: chosen.teamA,
      teamB: chosen.teamB,
      mode: res.mode,
      metrics: chosen.metrics,
      summary: chosen.summary,
      totalEnumerated: res.totalEnumerated,
      feasibleCount: res.feasibleCount,
      solutionIndex: 0
    }, room.state_version);
    await applySnapshot(snap);
  });
}

// ---------- 阶段 2 & 3：preview（预览分队） & locked（锁定确认） ----------
function renderSplitStage(body, room, members, me, host) {
  const isLocked = room.phase === 'locked';
  const isSpy = room.mode === 'spy';
  const cfg = room.config || {};
  const sideMap = cfg.side_map || { A: 'attack', B: 'defense' };
  const swapDisplay = !!cfg.swap_display;
  const draft = room.draft_split || { teamA: [], teamB: [], summary: '', metrics: {} };
  const byId = new Map(members.map(m => [String(m.user_id), m]));

  const teamA = (draft.teamA && draft.teamA.length ? draft.teamA : members.filter(m => m.team === 'A').map(m => String(m.user_id)))
    .map(id => byId.get(String(id))).filter(Boolean);
  const teamB = (draft.teamB && draft.teamB.length ? draft.teamB : members.filter(m => m.team === 'B').map(m => String(m.user_id)))
    .map(id => byId.get(String(id))).filter(Boolean);

  const confirmedCount = members.filter(m => m.confirmed_version === room.state_version).length;
  const allConfirmed = confirmedCount === members.length && members.length >= 2;
  const meConfirmed = !!(me && me.confirmed_version === room.state_version);

  const sideText = (k) => (sideMap[k] === 'defense' ? '防守方' : '进攻方');
  const summaryLine = draft.summary || `TEAM A ${teamA.length} 人 vs TEAM B ${teamB.length} 人`;
  const enumBadge = draft.totalEnumerated
    ? `枚举 ${draft.totalEnumerated} 种 · 可行 ${draft.feasibleCount} 种${draft.solutionIndex != null ? ` · 方案 ${draft.solutionIndex + 1}` : ''}`
    : '';

  // 渲染错误提示（约束无解冲突清单 / 未定级提醒）
  let splitErrHtml = '';
  if (state.splitError) {
    if (state.splitError.reason === 'unranked_members') {
      splitErrHtml = `
        <div class="alert-box is-warn">
          <strong>存在未定级成员，平衡模式绝不将未定级当作黑铁：</strong>
          <div style="margin-top:4px;">${esc(state.splitError.message)}</div>
          ${host ? '<div style="margin-top:8px;"><button type="button" class="btn-outline btn-xs" id="btnFallbackRandom">改用完全随机分队</button></div>' : ''}
        </div>
      `;
    } else if (state.splitError.reason === 'unsatisfiable_constraints') {
      splitErrHtml = `
        <div class="alert-box is-danger">
          <strong>约束无解（系统不会私自解除你的约束）：</strong>
          <ul>${(state.splitError.conflicts || []).map(c => `<li>${esc(c)}</li>`).join('')}</ul>
        </div>
      `;
    }
  }
  if (draft.violatedConstraints && draft.violatedConstraints.length) {
    splitErrHtml += `
      <div class="alert-box is-warn">
        <strong>当前手动互换后存在以下约束未满足：</strong>
        <ul>${draft.violatedConstraints.map(c => `<li>${esc(c)}</li>`).join('')}</ul>
      </div>
    `;
  }

  // 渲染左右各 5 行
  function renderTeamCol(teamKey, list) {
    const rows = [];
    const totalRows = Math.max(5, list.length);
    for (let i = 0; i < totalRows; i++) {
      const m = list[i];
      if (!m) {
        rows.push(`<div class="player-row is-empty"><span class="seat-idx">0${i + 1}</span><span style="color:var(--text-muted);font-size:13px;">空缺席位</span></div>`);
        continue;
      }
      const uid = String(m.user_id);
      const isMe = uid === meUid();
      const canSwap = host && !isLocked;
      const isSelected = state.swapSelectedUid === uid;
      const confirmed = m.confirmed_version === room.state_version;
      rows.push(`
        <div class="player-row${isMe ? ' is-self' : ''}${canSwap ? ' is-swap-ready' : ''}${isSelected ? ' is-swap-selected' : ''}" data-swap-uid="${canSwap ? esc(uid) : ''}" role="${canSwap ? 'button' : 'listitem'}" tabindex="${canSwap ? '0' : '-1'}">
          <span class="seat-idx">0${i + 1}</span>
          <span class="p-avatar" aria-hidden="true">${esc((m.display_name || 'P').charAt(0).toUpperCase())}</span>
          <div class="p-main">
            <div class="p-name-line">
              <span class="p-name">${esc(m.display_name)}</span>
              ${isMe ? '<span class="mini-tag mini-tag-me">我</span>' : ''}
            </div>
            ${rankHtml(m.rank)}
          </div>
          <span class="p-state ${isLocked ? (confirmed ? 'ok' : 'wait') : (m.is_ready ? 'ok' : 'wait')}">
            ${isLocked ? (confirmed ? '✓ 已确认' : '待确认') : (isSelected ? '点另一人互换' : (m.is_ready ? '✓ 就绪' : '未准备'))}
          </span>
        </div>
      `);
    }
    const dist = teamKey === 'A' ? draft.metrics?.distA : draft.metrics?.distB;
    const sum = teamKey === 'A' ? draft.metrics?.sumA : draft.metrics?.sumB;
    const avg = teamKey === 'A' ? draft.metrics?.avgA : draft.metrics?.avgB;
    return `
      <article class="team-col${teamKey === 'B' ? ' team-b' : ''}">
        <div class="team-col-head">
          <h2>TEAM ${teamKey} <small style="font-size:13px;color:var(--text-muted);">${list.length} / 5</small></h2>
          <span class="team-side-tag">${sideText(teamKey)}</span>
        </div>
        <div class="team-dist">
          ${dist ? `段位分布：${esc(dist)} · 总分 ${sum ?? '-'}（均分 ${avg ?? '-'}）` : '等待计算段位分布'}
        </div>
        <div>${rows.join('')}</div>
      </article>
    `;
  }

  const colA = renderTeamCol('A', teamA);
  const colB = renderTeamCol('B', teamB);

  // 约束配置面板（仅房主在预览态可见）
  const constraints = cfg.constraints || { together: [], apart: [] };
  const nameOf = (uid) => byId.get(String(uid))?.display_name || uid;
  const constraintsHtml = (host && !isLocked)
    ? `<details class="disclosure-box"${(constraints.together?.length || constraints.apart?.length || state.splitError?.reason === 'unsatisfiable_constraints') ? ' open' : ''}>
        <summary>同队 / 分开约束（已设 ${(constraints.together?.length || 0) + (constraints.apart?.length || 0)} 条 · 绝不私自解除）</summary>
        <div class="disclosure-inner">
          <div class="toolbar-group">
            <select id="conP1" class="tac-select" style="padding:7px 10px;">
              ${members.map(m => `<option value="${esc(m.user_id)}">${esc(m.display_name)}</option>`).join('')}
            </select>
            <select id="conType" class="tac-select" style="padding:7px 10px;">
              <option value="together">必须同队</option>
              <option value="apart">必须分开</option>
            </select>
            <select id="conP2" class="tac-select" style="padding:7px 10px;">
              ${members.map((m, idx) => `<option value="${esc(m.user_id)}"${idx === 1 ? ' selected' : ''}>${esc(m.display_name)}</option>`).join('')}
            </select>
            <button type="button" class="btn-outline btn-sm" id="btnAddConstraint">添加约束</button>
          </div>
          <div class="constraint-chips">
            ${(constraints.together || []).map(([a, b], i) => `
              <span class="constraint-chip is-together">同队：${esc(nameOf(a))} + ${esc(nameOf(b))} <button type="button" data-del-con="together:${i}" aria-label="删除约束">&times;</button></span>
            `).join('')}
            ${(constraints.apart || []).map(([a, b], i) => `
              <span class="constraint-chip is-apart">分开：${esc(nameOf(a))} ≠ ${esc(nameOf(b))} <button type="button" data-del-con="apart:${i}" aria-label="删除约束">&times;</button></span>
            `).join('')}
          </div>
        </div>
      </details>`
    : '';

  // 房主操作工具栏
  const hostToolsHtml = (host && !isLocked)
    ? `<div class="panel-card" style="padding:16px 18px;">
        <div class="toolbar-row" style="margin-bottom:0;">
          <div class="toolbar-group">
            <button type="button" class="btn-outline btn-sm" id="btnSplitBalanced">段位平衡</button>
            <button type="button" class="btn-outline btn-sm" id="btnSplitRandom">完全随机</button>
            ${state.splitSolutions.length > 1 ? `<button type="button" class="btn-outline btn-sm" id="btnNextSolution">换方案 (${state.splitSolutionIdx + 1}/${state.splitSolutions.length})</button>` : ''}
            ${state.undoStack.length > 0 ? `<button type="button" class="btn-outline btn-sm" id="btnUndoSwap">撤销手调 (${state.undoStack.length})</button>` : ''}
            <button type="button" class="btn-outline btn-sm" id="btnSwapSides">交换攻防边</button>
            <button type="button" class="btn-outline btn-sm" id="btnCopyRoster">复制名单</button>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn-outline btn-sm" id="btnBackWaiting">回等人页</button>
            <button type="button" class="btn-hot" id="btnLockRoster">锁定阵容 →</button>
          </div>
        </div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:8px;">提示：直接点击下方任意两名玩家即可手动互换位置；队伍 A/B 标识与攻防独立，换边不换阵营身份。</div>
        ${constraintsHtml}
      </div>`
    : '';

  // 锁定态确认与发牌区
  let lockBarHtml = '';
  if (isLocked) {
    const canDeal = host && allConfirmed && (!isSpy || state.backendStatus.ready || backend.kind === 'sandbox');
    lockBarHtml = `
      <div class="panel-card" style="border-color:var(--accent);">
        <div class="toolbar-row" style="margin-bottom:0;">
          <div>
            <div class="eyebrow" translate="no">ROSTER LOCKED // VERSION #${room.state_version}</div>
            <h3 style="margin:4px 0;">最终阵容已锁定（已确认 ${confirmedCount} / ${members.length}）</h3>
            <p style="font-size:13px;color:var(--text-sub);">任何阵容、模式或规则调整都会令旧确认失效；发牌后禁止换人、重抽或改规则。</p>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn-outline btn-sm" id="btnCopyRoster">复制名单</button>
            ${!meConfirmed ? '<button type="button" class="btn-ok" id="btnConfirmRoster">确认最终阵容</button>' : '<span class="badge badge-ok">✓ 你已确认最终阵容</span>'}
            ${host ? '<button type="button" class="btn-outline btn-sm" id="btnUnlockRoster">解锁调整</button>' : ''}
            ${host ? `<button type="button" class="btn-hot" id="btnStartMatch"${canDeal ? '' : ' disabled'}>${isSpy ? '正式加密发牌 →' : '开始标准对局 →'}</button>` : ''}
          </div>
        </div>
      </div>
    `;
  } else if (!host) {
    lockBarHtml = `
      <div class="panel-card" style="padding:14px 18px;">
        <div class="toolbar-row" style="margin-bottom:0;">
          <span style="font-size:13px;color:var(--text-sub);">房主正在调整分队方案，锁定后请核对并确认最终阵容。</span>
          <button type="button" class="btn-outline btn-sm" id="btnCopyRoster">复制名单</button>
        </div>
      </div>
    `;
  }

  body.innerHTML = `
    <div class="banner-vs">
      <div class="banner-meta">房间 ${esc(room.code)}　/　${members.length} 人　/　${isSpy ? '内鬼内战' : '标准 5v5'}${enumBadge ? '　·　' + esc(enumBadge) : ''}</div>
      <h1>TEAM A（${sideText('A')}）　VS　TEAM B（${sideText('B')}）</h1>
      <div class="banner-summary">${esc(summaryLine)}</div>
    </div>
    ${splitErrHtml}
    ${isLocked ? lockBarHtml : hostToolsHtml}
    <div class="two-col">${swapDisplay ? colB + colA : colA + colB}</div>
    ${!isLocked && !host ? lockBarHtml : ''}
  `;

  // 绑定事件
  const fbRand = body.querySelector('#btnFallbackRandom');
  if (fbRand) fbRand.onclick = () => runAutoSplit('random');

  const btnBal = body.querySelector('#btnSplitBalanced');
  if (btnBal) btnBal.onclick = () => runAutoSplit('balanced');
  const btnRnd = body.querySelector('#btnSplitRandom');
  if (btnRnd) btnRnd.onclick = () => runAutoSplit('random');

  const btnNext = body.querySelector('#btnNextSolution');
  if (btnNext) {
    btnNext.onclick = () => runBusy(async () => {
      state.splitSolutionIdx = (state.splitSolutionIdx + 1) % state.splitSolutions.length;
      const chosen = state.splitSolutions[state.splitSolutionIdx];
      state.undoStack = [];
      const snap = await backend.proposeSplit(room.code, {
        teamA: chosen.teamA,
        teamB: chosen.teamB,
        mode: chosen.mode,
        metrics: chosen.metrics,
        summary: chosen.summary,
        totalEnumerated: draft.totalEnumerated,
        feasibleCount: state.splitSolutions.length,
        solutionIndex: state.splitSolutionIdx
      }, room.state_version);
      await applySnapshot(snap);
    });
  }

  const btnUndo = body.querySelector('#btnUndoSwap');
  if (btnUndo) {
    btnUndo.onclick = () => runBusy(async () => {
      const prev = state.undoStack.pop();
      if (!prev) return;
      const snap = await backend.proposeSplit(room.code, prev, room.state_version);
      await applySnapshot(snap);
      showToast('已撤销上一步手动调整');
    });
  }

  const btnSides = body.querySelector('#btnSwapSides');
  if (btnSides) {
    btnSides.onclick = () => runBusy(async () => {
      const nextSides = { A: sideMap.A === 'attack' ? 'defense' : 'attack', B: sideMap.B === 'attack' ? 'defense' : 'attack' };
      const snap = await backend.hostManage(room.code, 'set_config', { side_map: nextSides });
      await applySnapshot(snap);
      showToast('已交换攻防边（A/B 阵营身份保持不变）');
    });
  }

  const btnCopy = body.querySelector('#btnCopyRoster');
  if (btnCopy) {
    btnCopy.onclick = () => {
      const text = formatRosterForCopy({
        roomCode: room.code,
        mode: room.mode,
        teamA,
        teamB,
        sideMap,
        summary: summaryLine
      });
      copyText(text, '双队名单已复制，可直接发群里核对进自定义房');
    };
  }

  const btnBackWait = body.querySelector('#btnBackWaiting');
  if (btnBackWait) {
    btnBackWait.onclick = () => runBusy(async () => {
      const snap = await backend.rematch(room.code, 'rebalance');
      await applySnapshot(snap);
    });
  }

  // 手动点击两人互换
  if (host && !isLocked) {
    body.querySelectorAll('[data-swap-uid]').forEach(row => {
      const uid = row.dataset.swapUid;
      if (!uid) return;
      const handleClick = async () => {
        if (!state.swapSelectedUid) {
          state.swapSelectedUid = uid;
          renderRoom();
          return;
        }
        if (state.swapSelectedUid === uid) {
          state.swapSelectedUid = null;
          renderRoom();
          return;
        }
        const firstUid = state.swapSelectedUid;
        state.swapSelectedUid = null;
        let recent = [];
        try { recent = await backend.recentMatches(room.code); } catch (e) {}
        const nextDraft = swapPlayersInSplit(draft, firstUid, uid, members, constraints, recent);
        if (!nextDraft) return;
        state.undoStack.push(JSON.parse(JSON.stringify(draft)));
        await runBusy(async () => {
          const snap = await backend.proposeSplit(room.code, nextDraft, room.state_version);
          await applySnapshot(snap);
          showToast('已互换两名玩家位置');
        });
      };
      row.onclick = handleClick;
      row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick(); } };
    });
  }

  // 约束增删
  const btnAddCon = body.querySelector('#btnAddConstraint');
  if (btnAddCon) {
    btnAddCon.onclick = () => runBusy(async () => {
      const p1 = body.querySelector('#conP1').value;
      const p2 = body.querySelector('#conP2').value;
      const type = body.querySelector('#conType').value;
      if (!p1 || !p2 || p1 === p2) { showToast('请选择两位不同的玩家'); return; }
      const nextCon = {
        together: (constraints.together || []).slice(),
        apart: (constraints.apart || []).slice()
      };
      nextCon[type].push([p1, p2]);
      const snap = await backend.hostManage(room.code, 'set_config', { constraints: nextCon });
      await applySnapshot(snap);
      await runAutoSplit(draft.mode === 'random' ? 'random' : 'balanced');
    });
  }
  body.querySelectorAll('[data-del-con]').forEach(btn => {
    btn.onclick = () => runBusy(async () => {
      const [type, idxStr] = btn.dataset.delCon.split(':');
      const idx = parseInt(idxStr, 10);
      const nextCon = {
        together: (constraints.together || []).slice(),
        apart: (constraints.apart || []).slice()
      };
      nextCon[type].splice(idx, 1);
      state.splitError = null;
      const snap = await backend.hostManage(room.code, 'set_config', { constraints: nextCon });
      await applySnapshot(snap);
    });
  });

  // 锁定 / 解锁 / 确认 / 发牌
  const btnLock = body.querySelector('#btnLockRoster');
  if (btnLock) {
    btnLock.onclick = () => runBusy(async () => {
      const snap = await backend.lockRoster(room.code, true, room.state_version);
      await applySnapshot(snap);
      showToast('阵容已锁定，请等待全员确认最终阵容');
    });
  }
  const btnUnlock = body.querySelector('#btnUnlockRoster');
  if (btnUnlock) {
    btnUnlock.onclick = () => runBusy(async () => {
      const snap = await backend.lockRoster(room.code, false, room.state_version);
      await applySnapshot(snap);
      showToast('已解锁阵容，旧确认已自动清空');
    });
  }
  const btnConfirm = body.querySelector('#btnConfirmRoster');
  if (btnConfirm) {
    btnConfirm.onclick = () => runBusy(async () => {
      const snap = await backend.confirmRoster(room.code, room.state_version);
      await applySnapshot(snap);
      showToast('已确认最终阵容');
    });
  }
  const btnStart = body.querySelector('#btnStartMatch');
  if (btnStart) {
    btnStart.onclick = () => runBusy(async () => {
      btnStart.disabled = true;
      const snap = await backend.startMatch(room.code, room.state_version);
      await applySnapshot(snap);
      showToast(room.mode === 'spy' ? '服务端已加密发牌，请各自查看密封卡' : '标准 5v5 对局已开启');
    });
  }

  // 移动端底部唯一主操作
  if (!isLocked) {
    if (host) {
      setMobileAction({ label: '锁定阵容 →', cls: 'btn-hot', onClick: () => btnLock && btnLock.click() });
    } else {
      setMobileAction({ label: '复制名单', cls: 'btn-outline', onClick: () => btnCopy && btnCopy.click() });
    }
  } else {
    if (!meConfirmed) {
      setMobileAction({ label: '确认最终阵容', cls: 'btn-ok', onClick: () => btnConfirm && btnConfirm.click() });
    } else if (host) {
      const canDeal = allConfirmed && (!isSpy || state.backendStatus.ready || backend.kind === 'sandbox');
      setMobileAction({
        label: isSpy ? (allConfirmed ? '正式加密发牌 →' : `等待全员确认 (${confirmedCount}/${members.length})`) : '开始标准对局 →',
        cls: 'btn-hot',
        disabled: !canDeal,
        onClick: () => btnStart && btnStart.click()
      });
    } else {
      setMobileAction({ label: `已确认 · 等待发牌 (${confirmedCount}/${members.length})`, cls: 'btn-outline', disabled: true });
    }
  }
}

// ---------- 密封卡渲染片段（领卡阶段与局中复用，严禁按角色加载不同图片） ----------
function renderSecretCardInner(me) {
  const sec = state.mySecret;
  if (!sec) {
    return '<div class="alert-box is-warn">正在安全获取你的密封身份卡…</div>';
  }
  const isSpy = sec.role === 'spy';
  const task = sec.task;
  // 两者使用完全相同的 SVG 图标资源路径，禁止按角色区分资源请求
  const iconHtml = '<img src="assets/inhouse/mask.svg" alt="" width="18" height="18">';

  return `
    <button type="button" class="sealed-card-trigger" id="sealedCardTrigger"${state.cardOpen ? ' hidden' : ''} aria-label="按住查看我的密封身份卡">
      <img src="assets/inhouse/sealed.webp" alt="密封身份卡背">
      <span class="sealed-card-overlay">
        <img src="assets/inhouse/eye.svg" alt="" width="16" height="16">
        <span>按住查看 · 松开即遮</span>
      </span>
    </button>

    <div class="secret-open-panel${isSpy ? '' : ' is-investigator'}" id="secretOpenPanel"${state.cardOpen ? '' : ' hidden'}>
      <div class="secret-role-head">
        <span class="secret-role-badge">${iconHtml}<span>${isSpy ? '潜伏内鬼' : '调查员'} · TEAM ${esc(sec.team)}</span></span>
        <span class="secret-timer-pill" id="secretTimerPill">松开即遮住</span>
      </div>
      ${isSpy && task
        ? `
          <div class="secret-task-title">${esc(task.title)}</div>
          <div class="secret-task-desc">${esc(task.objective)}</div>
          <div class="secret-task-evidence"><strong>赛后需说明的完成证据：</strong>${esc(task.evidence)}</div>
          <div class="secret-rules-note">建议在前 6 个常规回合尝试，终场截止；仅限己方队伍频道、购买或回合间隙。接敌、报点、下拆永远优先，绝不送分！</div>
        `
        : `
          <div class="secret-task-title">${esc(INVESTIGATOR_CARD.roleTitle)}</div>
          <div class="secret-task-desc">${esc(sec.investigator_prompt || INVESTIGATOR_CARD.objective)}</div>
          <div class="secret-task-evidence"><strong>行动提示：</strong>${esc(INVESTIGATOR_CARD.tips)}</div>
          <div class="secret-rules-note">每个人都认真打枪与下拆，赛后全队匿名投票找出潜伏者。</div>
        `}
      <button type="button" class="btn-outline btn-sm" id="btnHideSecretNow">立即收起卡面</button>
    </div>

    <div class="card-action-row">
      <button type="button" class="btn-outline btn-sm" id="btnTimedReveal">键盘 / 限时查看（8 秒）</button>
    </div>
  `;
}

function bindSecretCardEvents(root) {
  const trigger = root.querySelector('#sealedCardTrigger');
  if (trigger) {
    trigger.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      openSecretCard('hold');
    });
    const release = () => { if (state.cardMode === 'hold') hideSecretCard(); };
    trigger.addEventListener('pointerup', release);
    trigger.addEventListener('pointercancel', release);
    trigger.addEventListener('pointerleave', release);
    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openSecretCard('timed');
      }
    });
  }
  const timedBtn = root.querySelector('#btnTimedReveal');
  if (timedBtn) {
    timedBtn.onclick = () => {
      if (state.cardOpen) hideSecretCard();
      else openSecretCard('timed');
    };
  }
  const hideBtn = root.querySelector('#btnHideSecretNow');
  if (hideBtn) hideBtn.onclick = () => hideSecretCard();
}

// ---------- 阶段 4：dealing（全员领卡确认 — 仅内鬼局） ----------
function renderDealingStage(body, room, members, match, me, host) {
  const confirmed = members.filter(m => m.card_confirmed_match_id === match?.id).length;
  const meDone = !!(me && match && me.card_confirmed_match_id === match.id);

  body.innerHTML = `
    <div class="sealed-stage">
      <div class="eyebrow">TEAM ${esc(me?.team || '-')}　/　${esc(me?.display_name || meName())}</div>
      <h2>请先确认没有在共享屏幕</h2>
      <p class="sub-tip">按住密封卡查看你的身份，或用下方限时按钮查看（切后台、失焦、松手均会立刻盖住）。</p>
      ${renderSecretCardInner(me)}
      <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border);">
        <button type="button" class="${meDone ? 'btn-ok' : 'btn-hot btn-lg'}" id="btnConfirmCard"${meDone ? ' disabled' : ''}>
          ${meDone ? '✓ 已确认领卡，等待其他玩家…' : '我已记住身份并遮住卡面（确认领卡）'}
        </button>
      </div>
    </div>

    <div class="panel-card">
      <div class="toolbar-row" style="margin-bottom:0;">
        <div>
          <strong>公共领卡进度：${confirmed} / ${members.length} 人已确认</strong>
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">全员确认领卡后自动进入对局阶段；公共区域绝不显示任何人的身份。</div>
        </div>
        ${host ? '<button type="button" class="btn-danger btn-xs" id="btnVoidDealing">作废本场</button>' : ''}
      </div>
    </div>
  `;

  bindSecretCardEvents(body);

  const confirmBtn = body.querySelector('#btnConfirmCard');
  if (confirmBtn && !meDone) {
    confirmBtn.onclick = () => runBusy(async () => {
      hideSecretCard(true);
      const snap = await backend.confirmCard(room.code, match.id);
      await applySnapshot(snap);
      showToast('已确认领卡');
    });
  }
  const voidBtn = body.querySelector('#btnVoidDealing');
  if (voidBtn) voidBtn.onclick = () => openVoidMatchModal(room, match, false);

  setMobileAction({
    label: meDone ? `已领卡 · 等待全员 (${confirmed}/${members.length})` : '确认已领卡并遮住',
    cls: meDone ? 'btn-outline' : 'btn-hot',
    disabled: meDone,
    onClick: () => confirmBtn && confirmBtn.click()
  });
}

// ---------- 阶段 5：playing（对局中） ----------
function renderPlayingStage(body, room, members, match, me, host) {
  const isSpy = match?.mode === 'spy';
  const sideMap = match?.side_map || room.config?.side_map || { A: 'attack', B: 'defense' };
  const teamA = match?.roster?.teamA || [];
  const teamB = match?.roster?.teamB || [];
  const pubRule = match?.public_rule;
  const pubActive = !isSpy && pubRule && pubRule.enabled && !pubRule.cleared && pubRule.source;
  const pubObj = pubActive ? getPublicRuleBySource(pubRule.source) : null;

  const sideText = (k) => sideMap[k] === 'defense' ? '防守方' : '进攻方';

  body.innerHTML = `
    <div class="banner-vs">
      <div class="banner-meta">MATCH #${match?.match_no || 1}　/　${isSpy ? '内鬼内战进行中' : '标准 5v5 对局进行中'}</div>
      <h1>对局进行中</h1>
      <div class="banner-summary">请大家自行进入游戏自定义房间开打；无需每回合切回网页，终场后再回来录入比分。</div>
    </div>

    ${pubActive && pubObj ? `
      <div class="alert-box is-warn" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div>
          <strong>单回合公开规则（第 ${pubRule.round_no || 4} 回合 · 全员已同意）：</strong>
          【${esc(pubObj.title)}】${esc(pubObj.rule)}
          <div style="font-size:12px;margin-top:4px;">紧急沟通与下拆永远优先，条件不满足整轮跳过。</div>
        </div>
        ${host ? '<button type="button" class="btn-outline btn-xs" id="btnClearPubRule">该回合已结束 · 清除规则</button>' : ''}
      </div>
    ` : ''}

    ${isSpy ? `
      <details class="disclosure-box" style="margin-bottom:16px;">
        <summary>局中忘词？展开查看我的密封身份卡（默认盖住，按住查看）</summary>
        <div class="disclosure-inner" style="text-align:center;">
          ${renderSecretCardInner(me)}
        </div>
      </details>
    ` : ''}

    <div class="two-col">
      <article class="team-col">
        <div class="team-col-head"><h2>TEAM A</h2><span class="team-side-tag">${sideText('A')}</span></div>
        ${teamA.map((p, i) => `
          <div class="player-row">
            <span class="seat-idx">0${i + 1}</span>
            <span class="p-avatar">${esc((p.display_name || 'P').charAt(0).toUpperCase())}</span>
            <div class="p-main"><span class="p-name">${esc(p.display_name)}</span></div>
            ${rankHtml(p.rank)}
          </div>
        `).join('')}
      </article>
      <article class="team-col team-b">
        <div class="team-col-head"><h2>TEAM B</h2><span class="team-side-tag">${sideText('B')}</span></div>
        ${teamB.map((p, i) => `
          <div class="player-row">
            <span class="seat-idx">0${i + 1}</span>
            <span class="p-avatar">${esc((p.display_name || 'P').charAt(0).toUpperCase())}</span>
            <div class="p-main"><span class="p-name">${esc(p.display_name)}</span></div>
            ${rankHtml(p.rank)}
          </div>
        `).join('')}
      </article>
    </div>

    <div class="panel-card">
      <div class="toolbar-row" style="margin-bottom:0;">
        <div class="toolbar-group">
          <button type="button" class="btn-outline btn-sm" id="btnCopyPlayingRoster">复制名单</button>
          ${host ? '<button type="button" class="btn-danger btn-sm" id="btnVoidPlaying">作废本场</button>' : ''}
        </div>
        ${host
          ? '<button type="button" class="btn-hot" id="btnOpenScoring">对局结束 · 录入比分 →</button>'
          : '<span style="font-size:13px;color:var(--text-sub);">对局结束后由房主录入比分，对队代表确认。</span>'}
      </div>
    </div>
  `;

  if (isSpy) bindSecretCardEvents(body);

  const clearBtn = body.querySelector('#btnClearPubRule');
  if (clearBtn) {
    clearBtn.onclick = () => runBusy(async () => {
      const snap = await backend.hostManage(room.code, 'clear_public_rule', {});
      await applySnapshot(snap);
      showToast('已清除本回合公开规则');
    });
  }
  const copyBtn = body.querySelector('#btnCopyPlayingRoster');
  if (copyBtn) {
    copyBtn.onclick = () => copyText(formatRosterForCopy({
      roomCode: room.code, mode: match.mode, teamA, teamB, sideMap, summary: match.roster?.summary
    }), '名单已复制');
  }
  const voidBtn = body.querySelector('#btnVoidPlaying');
  if (voidBtn) voidBtn.onclick = () => openVoidMatchModal(room, match, false);
  const scoreBtn = body.querySelector('#btnOpenScoring');
  if (scoreBtn) {
    scoreBtn.onclick = () => runBusy(async () => {
      const snap = await backend.scoreAction(room.code, match.id, 'open_scoring');
      await applySnapshot(snap);
    });
  }

  if (host) {
    setMobileAction({ label: '对局结束 · 录入比分 →', cls: 'btn-hot', onClick: () => scoreBtn && scoreBtn.click() });
  } else {
    setMobileAction({ label: '复制本场名单', cls: 'btn-outline', onClick: () => copyBtn && copyBtn.click() });
  }
}

function openVoidMatchModal(room, match, allowKeepScore) {
  openModal({
    title: '二次确认：作废本场',
    bodyHtml: `
      <p style="margin-bottom:10px;">作废后本场将标记为<strong>无效不计分</strong>，房间内全部成员保持不动，可立即回到分队预览重新开始。</p>
      <div class="field-group">
        <label class="field-label" for="voidReasonInput">作废原因（可选）</label>
        <input id="voidReasonInput" class="tac-input" type="text" placeholder="例如：有人掉线重开 / 换地图重开" maxlength="60">
      </div>
    `,
    buttons: [
      { label: '取消', cls: 'btn-outline btn-sm' },
      ...(allowKeepScore && match?.score_status === 'confirmed' ? [{
        label: '仅作废推理（保留比分）',
        cls: 'btn-outline btn-sm',
        onClick: async () => {
          const reason = document.getElementById('voidReasonInput')?.value || '人员掉线，作废推理保留比分';
          await runBusy(async () => {
            const snap = await backend.voidMatch(room.code, match.id, reason, true);
            await applySnapshot(snap);
            showToast('已保留比分并跳过推理进入复盘');
          });
        }
      }] : []),
      {
        label: '确认作废整场',
        cls: 'btn-danger btn-sm',
        onClick: async () => {
          const reason = document.getElementById('voidReasonInput')?.value || '房主作废本场';
          await runBusy(async () => {
            const snap = await backend.voidMatch(room.code, match.id, reason, false);
            await applySnapshot(snap);
            showToast('本场已作废，房间成员已保留');
          });
        }
      }
    ]
  });
}

// ---------- 阶段 6：scoring（房主录入比分，对队代表确认 / 争议更正 / 双方跳过） ----------
function renderScoringStage(body, room, members, match, me, host) {
  const hostMember = members.find(m => String(m.user_id) === String(room.host_user_id));
  const isOpponent = !!(me && hostMember && me.team && me.team !== hostMember.team);
  const skipTeams = match?.score_skip_teams || [];
  const myTeamSkipped = !!(me && skipTeams.includes(me.team));
  const status = match?.score_status || 'pending';

  body.innerHTML = `
    <div class="panel-card" style="max-width:680px;margin:0 auto;">
      <div class="eyebrow">SCORE CONFIRMATION</div>
      <h2 style="margin:6px 0 4px;">录入与确认对局比分</h2>
      <p style="font-size:13px;color:var(--text-sub);">由房主录入比分，对队任意代表确认后生效；若有争议可退回更正，或双方各一名代表确认跳过比分。</p>

      ${status === 'disputed' ? '<div class="alert-box is-warn" style="margin-top:12px;">对队代表提出了比分争议，请房主核对后重新录入提交。</div>' : ''}

      <div class="score-inputs">
        <div class="score-team-box">
          <span class="badge badge-standard">TEAM A</span>
          <input type="number" id="inputScoreA" class="score-num-input" min="0" max="50" value="${match?.score_a ?? 13}" ${host ? '' : 'disabled'}>
        </div>
        <span class="score-colon">∶</span>
        <div class="score-team-box">
          <span class="badge badge-spy">TEAM B</span>
          <input type="number" id="inputScoreB" class="score-num-input" min="0" max="50" value="${match?.score_b ?? 10}" ${host ? '' : 'disabled'}>
        </div>
      </div>

      <div style="text-align:center;margin-bottom:16px;font-size:13px;color:var(--text-sub);">
        ${status === 'proposed'
          ? `房主已提交比分 <strong>${match.score_a} ∶ ${match.score_b}</strong>，等待 TEAM ${hostMember?.team === 'A' ? 'B' : 'A'} 任意代表确认…`
          : '等待房主提交最终比分'}
      </div>

      <div class="card-action-row">
        ${host ? `<button type="button" class="btn-hot" id="btnProposeScore">${status === 'proposed' ? '更正并重新提交比分' : '提交比分给对队确认'}</button>` : ''}
        ${isOpponent && status === 'proposed' ? '<button type="button" class="btn-ok" id="btnConfirmScore">✓ 代表本队确认比分</button>' : ''}
        ${isOpponent && status === 'proposed' ? '<button type="button" class="btn-danger btn-sm" id="btnDisputeScore">比分有误 · 提出争议</button>' : ''}
        <button type="button" class="btn-outline btn-sm" id="btnSkipScore"${myTeamSkipped ? ' disabled' : ''}>
          ${myTeamSkipped ? `本队已同意跳过（${skipTeams.length}/2）` : `跳过比分（需双方确认 · ${skipTeams.length}/2）`}
        </button>
      </div>
    </div>
  `;

  const proposeBtn = body.querySelector('#btnProposeScore');
  if (proposeBtn) {
    proposeBtn.onclick = () => runBusy(async () => {
      const sa = parseInt(body.querySelector('#inputScoreA').value, 10);
      const sb = parseInt(body.querySelector('#inputScoreB').value, 10);
      const snap = await backend.scoreAction(room.code, match.id, 'propose', sa, sb);
      await applySnapshot(snap);
      showToast('已提交比分，请对队代表点击确认');
    });
  }
  const confirmBtn = body.querySelector('#btnConfirmScore');
  if (confirmBtn) {
    confirmBtn.onclick = () => runBusy(async () => {
      const snap = await backend.scoreAction(room.code, match.id, 'confirm');
      await applySnapshot(snap);
      showToast('比分已确认！');
    });
  }
  const disputeBtn = body.querySelector('#btnDisputeScore');
  if (disputeBtn) {
    disputeBtn.onclick = () => runBusy(async () => {
      const snap = await backend.scoreAction(room.code, match.id, 'dispute');
      await applySnapshot(snap);
      showToast('已退回房主核对更正比分');
    });
  }
  const skipBtn = body.querySelector('#btnSkipScore');
  if (skipBtn) {
    skipBtn.onclick = () => runBusy(async () => {
      const snap = await backend.scoreAction(room.code, match.id, 'skip');
      await applySnapshot(snap);
      showToast('已提交本队跳过比分确认');
    });
  }

  if (isOpponent && status === 'proposed') {
    setMobileAction({ label: '确认对局比分 ✓', cls: 'btn-ok', onClick: () => confirmBtn && confirmBtn.click() });
  } else if (host) {
    setMobileAction({ label: '提交比分给对队确认', cls: 'btn-hot', onClick: () => proposeBtn && proposeBtn.click() });
  } else {
    setMobileAction({ label: '等待比分确认', cls: 'btn-outline', disabled: true });
  }
}

// ---------- 阶段 7：submitting（内鬼赛后私密记录 — 全员统一外观防窥） ----------
function renderSubmittingStage(body, room, members, match, me, host) {
  const sec = state.mySecret;
  const isSpy = !!(sec && sec.role === 'spy');
  const sub = state.mySubmission;
  const submittedCnt = members.filter(m => m.submitted_match_id === match?.id).length;

  // 外观结构高度一致（同为两项单选 + 一个文本框 + 同一提交按钮），旁观者无法通过屏幕判断角色
  const opt1Label = isSpy ? '我已完成本场秘密任务（需填写下方证据）' : '我有记住可疑细节（可选写下观察）';
  const opt2Label = isSpy ? '本场任务未完成（自认未完成将直接判未完成）' : '本场暂无特别观察（直接进入投票）';
  const placeholder = isSpy && sec.task
    ? `请填写任务证据（${sec.task.evidence}），锁票揭晓前严格保密…`
    : '可选：记录你本场注意到的反常小事，锁票前严格保密…';
  const curVal = sub ? sub.claim_status : (isSpy ? 'completed' : 'note');

  body.innerHTML = `
    <div class="panel-card" style="max-width:680px;margin:0 auto;">
      <div class="eyebrow">PRIVATE POST-MATCH LOG // 锁票前严格保密</div>
      <h2 style="margin:6px 0 4px;">赛后私密记录（${submittedCnt} / ${members.length} 已提交）</h2>
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:14px;">
        全员在投票前各自私下提交一次记录；未提交完成声明者默认按未完成处理。提交内容在全员锁票前绝不公开。
      </p>

      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px;">
        <label class="check-line" style="padding:10px 12px;border:1px solid var(--border-card);background:var(--bg-elev);">
          <input type="radio" name="postClaim" value="${isSpy ? 'completed' : 'note'}"${curVal !== 'failed' ? ' checked' : ''}>
          <span>${esc(opt1Label)}</span>
        </label>
        <label class="check-line" style="padding:10px 12px;border:1px solid var(--border-card);background:var(--bg-elev);">
          <input type="radio" name="postClaim" value="${isSpy ? 'failed' : 'note_empty'}"${curVal === 'failed' ? ' checked' : ''}>
          <span>${esc(opt2Label)}</span>
        </label>
      </div>

      <div class="field-group" style="margin-bottom:14px;">
        <label class="field-label" for="postLogContent">私密说明 / 证据记录</label>
        <textarea id="postLogContent" class="tac-textarea" maxlength="500" placeholder="${esc(placeholder)}">${esc(sub?.content || '')}</textarea>
      </div>

      <div class="toolbar-row" style="margin-bottom:0;">
        <button type="button" class="btn-hot" id="btnSubmitPostgame">${sub ? '更新我的私密记录' : '提交私密记录'}</button>
        ${host ? `
          <div class="toolbar-group">
            <button type="button" class="btn-outline btn-sm" id="btnForceStartVote">结束提交 · 开启 60 秒匿名投票 →</button>
            <button type="button" class="btn-danger btn-xs" id="btnVoidKeepScore">作废推理保留比分</button>
          </div>
        ` : '<span style="font-size:12px;color:var(--text-muted);">全员提交后自动开启 60 秒队内匿名投票。</span>'}
      </div>
    </div>
  `;

  const subBtn = body.querySelector('#btnSubmitPostgame');
  subBtn.onclick = () => runBusy(async () => {
    const picked = body.querySelector('input[name="postClaim"]:checked')?.value || 'note';
    const content = body.querySelector('#postLogContent').value.trim();
    const claim = isSpy ? (picked === 'completed' ? 'completed' : 'failed') : 'note';
    if (isSpy && claim === 'completed' && !content) {
      showToast('声明完成任务时，请简短写下任务证据以便队友赛后审核');
      return;
    }
    const snap = await backend.submitPostgame(room.code, match.id, claim, content);
    await applySnapshot(snap);
    showToast('私密记录已安全提交');
  });

  const startVoteBtn = body.querySelector('#btnForceStartVote');
  if (startVoteBtn) {
    startVoteBtn.onclick = () => runBusy(async () => {
      const snap = await backend.startVoting(room.code, match.id);
      await applySnapshot(snap);
      showToast('已开启 60 秒队内匿名投票');
    });
  }
  const voidBtn = body.querySelector('#btnVoidKeepScore');
  if (voidBtn) voidBtn.onclick = () => openVoidMatchModal(room, match, true);

  setMobileAction({
    label: sub ? '更新私密记录' : '提交私密记录',
    cls: 'btn-hot',
    onClick: () => subBtn.click()
  });
}

// ---------- 阶段 8：voting（60s） & runoff（30s 平票加投） ----------
function renderVotingStage(body, room, members, match, me, host) {
  const isRunoff = room.phase === 'runoff';
  const roundNo = match?.voting_round || 1;
  const roundKey = `${match.id}:${roundNo}`;
  const myTeam = me?.team;
  const runoffCands = isRunoff ? ((match.runoff_candidates && match.runoff_candidates[myTeam]) || []) : null;
  const myTeamNeedsVote = !isRunoff || (runoffCands && runoffCands.length > 0);
  const myVote = state.myVote;
  const locked = !!(myVote && myVote.locked);

  const selectedTarget = state.draftVoteTarget !== undefined
    ? state.draftVoteTarget
    : (myVote ? myVote.target_user_id : undefined);

  const teamMembers = members.filter(m => m.team === myTeam);
  const needMembers = isRunoff
    ? members.filter(m => ((match.runoff_candidates && match.runoff_candidates[m.team]) || []).length > 0)
    : members;
  const lockedCnt = needMembers.filter(m => m.voted_round_key === roundKey).length;

  let candidatesHtml = '';
  if (!myTeamNeedsVote) {
    candidatesHtml = `
      <div class="alert-box is-ok">
        <strong>TEAM ${esc(myTeam)} 已完成计票！</strong> 正在等待另一队完成 30 秒平票加投，请稍候…
      </div>
    `;
  } else {
    const cards = [];
    for (const tm of teamMembers) {
      const uid = String(tm.user_id);
      const isSelf = uid === meUid();
      const allowedInRunoff = !isRunoff || runoffCands.includes(uid);
      const disabled = locked || isSelf || !allowedInRunoff;
      const isSel = selectedTarget === uid;
      let subText = getRankLabel(tm.rank);
      if (isSelf) subText = '禁投自己';
      else if (isRunoff && !allowedInRunoff) subText = '非本轮平票候选';
      else if (isRunoff) subText = '平票候选 · 可投票';

      cards.push(`
        <button type="button" class="vote-card${isSel ? ' is-selected' : ''}" data-vote-target="${esc(uid)}"${disabled ? ' disabled' : ''}>
          <span class="vote-card-name">${esc(tm.display_name)}</span>
          <span class="vote-card-sub">${esc(subText)}</span>
        </button>
      `);
    }
    // 弃权卡
    cards.push(`
      <button type="button" class="vote-card${selectedTarget === null ? ' is-selected' : ''}" data-vote-target="__abstain__"${locked ? ' disabled' : ''}>
        <span class="vote-card-name">弃权</span>
        <span class="vote-card-sub">不计入有效人名票</span>
      </button>
    `);
    candidatesHtml = `<div class="vote-grid">${cards.join('')}</div>`;
  }

  body.innerHTML = `
    <div class="countdown-banner">
      <div>
        <div class="eyebrow">${isRunoff ? 'RUNOFF VOTE // 30S 平票加投' : 'ANONYMOUS VOTE // 60S 队内匿名投票'}</div>
        <h2 style="margin:4px 0 2px;">${isRunoff ? '仅对最高同票候选加投一次（再平视作逃脱）' : '找出你队伍里的潜伏内鬼'}</h2>
        <div style="font-size:13px;color:var(--text-sub);">
          隐藏即时票型 · 每队至少 3 张有效人名票才判定推理 · 截止前未锁可改 · 已锁票 ${lockedCnt} / ${needMembers.length}
        </div>
      </div>
      <div class="countdown-clock" id="phaseCountdownClock">--s</div>
    </div>

    <div class="panel-card">
      ${candidatesHtml}
      ${myTeamNeedsVote ? `
        <div class="toolbar-row" style="margin-bottom:0;margin-top:12px;">
          <div class="toolbar-group">
            ${!locked ? '<button type="button" class="btn-outline btn-sm" id="btnSaveVoteDraft">暂存选择（截止前可改）</button>' : ''}
            <button type="button" class="${locked ? 'btn-ok' : 'btn-hot'}" id="btnLockVote"${locked ? ' disabled' : ''}>
              ${locked ? '✓ 已锁票 · 等待本轮结算' : '确认锁票（锁票后不可改）'}
            </button>
          </div>
          ${host ? '<button type="button" class="btn-danger btn-xs" id="btnVoidDuringVote">掉线作废推理（保留比分）</button>' : ''}
        </div>
      ` : ''}
    </div>
  `;

  body.querySelectorAll('[data-vote-target]').forEach(card => {
    card.onclick = () => {
      if (locked) return;
      const val = card.dataset.voteTarget;
      state.draftVoteTarget = val === '__abstain__' ? null : val;
      renderRoom();
    };
  });

  const submitVote = (doLock) => runBusy(async () => {
    const target = selectedTarget === undefined ? null : selectedTarget;
    if (selectedTarget === undefined && !doLock) {
      showToast('请先选择一位队友或选择弃权');
      return;
    }
    const snap = await backend.castVote(room.code, match.id, target, doLock);
    state.draftVoteTarget = undefined;
    await applySnapshot(snap);
    showToast(doLock ? '已确认锁票！' : '已暂存你的投票，截止前可随时修改');
  });

  const draftBtn = body.querySelector('#btnSaveVoteDraft');
  if (draftBtn) draftBtn.onclick = () => submitVote(false);
  const lockBtn = body.querySelector('#btnLockVote');
  if (lockBtn && !locked) lockBtn.onclick = () => submitVote(true);
  const voidBtn = body.querySelector('#btnVoidDuringVote');
  if (voidBtn) voidBtn.onclick = () => openVoidMatchModal(room, match, true);

  if (myTeamNeedsVote && !locked) {
    setMobileAction({ label: '确认锁票', cls: 'btn-hot', onClick: () => lockBtn && lockBtn.click() });
  } else {
    setMobileAction({ label: `已锁票 (${lockedCnt}/${needMembers.length}) · 等待结算`, cls: 'btn-outline', disabled: true });
  }
}

// ---------- 阶段 9：revealing（严格分步：两队最终票数 → 真实身份 → 任务证据与 30s 审核） ----------
function renderRevealingStage(body, room, members, match, me, host) {
  const stage = match?.reveal_stage || 'votes'; // 'votes' | 'identities' | 'tasks_review'
  const summary = match?.public_summary || {};
  const byId = new Map(members.map(m => [String(m.user_id), m]));
  const nameOf = (uid) => byId.get(String(uid))?.display_name || '玩家';
  const sec = state.mySecret;
  const myRev = state.myReview;

  function renderTeamRevealCard(tk) {
    const tObj = summary[tk];
    if (!tObj) return '';
    const vote = tObj.vote || { tally: [], valid_votes: 0, abstain_votes: 0, outcome: 'insufficient_votes' };
    const tallyRows = (vote.tally || []).map(item => {
      const pct = Math.min(100, Math.round((item.votes / 5) * 100));
      return `
        <div class="tally-row">
          <div class="tally-meta"><strong>${esc(nameOf(item.user_id))}</strong><span>${item.votes} 票</span></div>
          <div class="tally-track"><div class="tally-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join('') || '<p style="font-size:13px;color:var(--text-muted);">本队无有效人名票（全部弃权或超时）</p>';

    const voteBadgeText = vote.outcome === 'insufficient_votes'
      ? `有效票仅 ${vote.valid_votes} 票（不足 3 票 · 推理无结果）`
      : `有效票 ${vote.valid_votes} 票 · 弃权 ${vote.abstain_votes} 票`;

    let identityBlock = '';
    if (stage === 'identities' || stage === 'tasks_review') {
      const caughtText = vote.outcome === 'caught'
        ? '已被调查员抓获'
        : (vote.outcome === 'insufficient_votes' ? '有效票不足 3 票' : '成功逃脱投票');
      identityBlock = `
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
          <div class="eyebrow" style="font-size:11px;">真实内鬼身份</div>
          <h3 style="font-size:22px;margin:4px 0;">${esc(nameOf(tObj.spy_user_id))} <span class="badge ${vote.outcome === 'caught' ? 'badge-ok' : 'badge-spy'}">${caughtText}</span></h3>
        </div>
      `;
    }

    let taskReviewBlock = '';
    if (stage === 'tasks_review') {
      const rev = tObj.review || { approve: 0, reject: 0, unsure: 0, status: 'pending' };
      const selfDone = tObj.self_claim === 'completed';
      const canReviewHere = !!(sec && sec.role === 'investigator' && sec.team === tk && selfDone);
      const revText = !selfDone
        ? '内鬼自认未完成 → 直接判未完成'
        : `认可 ${rev.approve} · 不认可 ${rev.reject} · 不确定 ${rev.unsure}（3人认可=完成 / 3人否定=未完成 / 其余待定）`;

      taskReviewBlock = `
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">
          <div class="eyebrow" style="font-size:11px;">秘密任务与完成证据</div>
          <div style="font-weight:800;font-size:16px;margin-top:4px;">${esc(tObj.task?.title || '-')}</div>
          <div style="font-size:13px;color:var(--text-sub);margin-top:2px;">${esc(tObj.task?.objective || '')}</div>
          <div class="evidence-quote">
            ${selfDone ? (tObj.evidence ? `“${esc(tObj.evidence)}”` : '（内鬼声明完成但未填写文字细节）') : '（内鬼自认任务未完成或未提交声明）'}
          </div>
          <div style="font-size:12px;color:var(--text-sub);">${esc(revText)}</div>
          ${canReviewHere ? `
            <div class="review-btn-row">
              <button type="button" class="btn-ok btn-sm${myRev?.verdict === 'approve' ? ' is-selected' : ''}" data-review="approve">认可完成</button>
              <button type="button" class="btn-danger btn-sm${myRev?.verdict === 'reject' ? ' is-selected' : ''}" data-review="reject">不认可</button>
              <button type="button" class="btn-outline btn-sm${myRev?.verdict === 'unsure' ? ' is-selected' : ''}" data-review="unsure">不确定</button>
            </div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:6px;">仅按任务条件与证据判断，严禁以枪法和输赢判断！</div>
          ` : ''}
        </div>
      `;
    }

    return `
      <article class="team-col${tk === 'B' ? ' team-b' : ''}">
        <div class="team-col-head">
          <h2>TEAM ${tk}</h2>
          <span class="team-side-tag">${esc(voteBadgeText)}</span>
        </div>
        <div class="tally-list">${tallyRows}</div>
        <div style="font-size:11px;color:var(--text-muted);">※ 仅展示汇总票数，永不公开个人投票对象。</div>
        ${identityBlock}
        ${taskReviewBlock}
      </article>
    `;
  }

  let nextBtnHtml = '';
  if (host) {
    if (stage === 'votes') {
      nextBtnHtml = '<button type="button" class="btn-hot" id="btnRevealNext" data-next="identities">第二步：揭晓真实身份 →</button>';
    } else if (stage === 'identities') {
      nextBtnHtml = '<button type="button" class="btn-hot" id="btnRevealNext" data-next="tasks_review">第三步：公开任务并开启 30s 证据审核 →</button>';
    } else {
      nextBtnHtml = '<button type="button" class="btn-hot" id="btnFinalizeNow">结束审核 · 生成最终结算 →</button>';
    }
  }

  body.innerHTML = `
    <div class="banner-spy">
      <div class="eyebrow">DECLASSIFIED // 顺序揭晓：票数 → 身份 → 任务审核</div>
      <h1>${match.score_status === 'confirmed' ? `TEAM A ${match.score_a} ∶ ${match.score_b} TEAM B` : '内鬼身份揭晓'}</h1>
      <p>当前步骤：${stage === 'votes' ? '1 / 3 两队最终票数汇总' : (stage === 'identities' ? '2 / 3 真实身份揭晓' : '3 / 3 任务证据与 4 名调查员 30 秒独立审核')}</p>
    </div>

    ${stage === 'tasks_review' ? `
      <div class="countdown-banner">
        <div>
          <strong>调查员任务证据审核中（30 秒）</strong>
          <div style="font-size:12px;color:var(--text-sub);">每队 4 名调查员独立表决；3 人认可算完成，3 人否定算未完成，其余待定。</div>
        </div>
        <div class="countdown-clock" id="phaseCountdownClock">--s</div>
      </div>
    ` : ''}

    <div class="two-col">
      ${renderTeamRevealCard('A')}
      ${renderTeamRevealCard('B')}
    </div>

    <div class="panel-card">
      <div class="toolbar-row" style="margin-bottom:0;">
        <span style="font-size:13px;color:var(--text-sub);">比赛胜负与隐藏身份推理独立结算，绝不因输赢改判任务。</span>
        ${nextBtnHtml}
      </div>
    </div>
  `;

  const nextBtn = body.querySelector('#btnRevealNext');
  if (nextBtn) {
    nextBtn.onclick = () => runBusy(async () => {
      const snap = await backend.advanceRevealStage(room.code, match.id, nextBtn.dataset.next);
      await applySnapshot(snap);
    });
  }
  const finBtn = body.querySelector('#btnFinalizeNow');
  if (finBtn) {
    finBtn.onclick = () => runBusy(async () => {
      const snap = await backend.finalizeMatch(room.code, match.id, true);
      await applySnapshot(snap);
    });
  }
  body.querySelectorAll('[data-review]').forEach(btn => {
    btn.onclick = () => runBusy(async () => {
      const snap = await backend.reviewEvidence(room.code, match.id, btn.dataset.review);
      await applySnapshot(snap);
      showToast('已提交你的证据审核意见');
    });
  });

  if (nextBtn) {
    setMobileAction({ label: nextBtn.textContent, cls: 'btn-hot', onClick: () => nextBtn.click() });
  } else if (finBtn) {
    setMobileAction({ label: '生成最终结算 →', cls: 'btn-hot', onClick: () => finBtn.click() });
  } else {
    setMobileAction({ label: '等待完成证据审核', cls: 'btn-outline', disabled: true });
  }
}

// ---------- 阶段 10：summary（复盘与原房再来） ----------
function renderSummaryStage(body, room, members, match, me, host) {
  const isSpy = match?.mode === 'spy';
  const summary = match?.public_summary || null;
  const byId = new Map(members.map(m => [String(m.user_id), m]));
  const nameOf = (uid) => byId.get(String(uid))?.display_name
    || (match?.roster?.teamA || []).concat(match?.roster?.teamB || []).find(p => String(p.user_id) === String(uid))?.display_name
    || '玩家';

  const headline = buildCombinedHeadline(match?.score_a, match?.score_b, match?.score_status, summary);
  const resultLabel = (r) => ({
    spy_win: '潜伏成功（内鬼胜）',
    investigators_win: '调查员获胜（抓获内鬼）',
    task_failed_draw: '任务失败 · 双方无胜',
    no_contest: '不计推理胜负'
  }[r] || '已结算');

  let cardsHtml = '';
  if (isSpy && summary && !summary.reasoning_voided) {
    cardsHtml = `<div class="two-col">
      ${['A', 'B'].map(tk => {
        const s = summary[tk];
        if (!s) return '';
        const v = s.vote || {};
        const rev = s.review || {};
        const topSummary = (v.tally || []).map(x => `${nameOf(x.user_id)} ${x.votes} 票`).join('，') || '无有效人名票';
        return `
          <article class="team-col${tk === 'B' ? ' team-b' : ''}">
            <div class="eyebrow" style="font-size:12px;">TEAM ${tk}　/　${esc(resultLabel(s.final_result))}</div>
            <h2 style="margin:6px 0 8px;">${esc(nameOf(s.spy_user_id))} · ${esc(s.task?.title || '-')}</h2>
            <p style="font-size:14px;color:var(--text-sub);margin-bottom:6px;">票数汇总：${esc(topSummary)}（有效票 ${v.valid_votes ?? 0}）</p>
            <p style="font-size:13px;color:var(--text-sub);margin-bottom:8px;">
              任务审核：${s.self_claim !== 'completed' ? '自认未完成' : `认可 ${rev.approve || 0} / 不认可 ${rev.reject || 0} / 不确定 ${rev.unsure || 0}`}
            </p>
            ${s.evidence ? `<div class="evidence-quote">“${esc(s.evidence)}”</div>` : ''}
          </article>
        `;
      }).join('')}
    </div>`;
  } else if (summary && summary.reasoning_voided) {
    cardsHtml = `<div class="alert-box is-warn">${esc(summary.void_reason || '本场推理已作废，仅保留对局比分。')}</div>`;
  } else {
    // 标准局结算双队名单
    cardsHtml = `
      <div class="two-col">
        ${['A', 'B'].map(tk => {
          const list = tk === 'A' ? (match?.roster?.teamA || []) : (match?.roster?.teamB || []);
          return `
            <article class="team-col${tk === 'B' ? ' team-b' : ''}">
              <div class="team-col-head"><h2>TEAM ${tk}</h2><span class="team-side-tag">${list.length} 人</span></div>
              ${list.map((p, i) => `
                <div class="player-row">
                  <span class="seat-idx">0${i + 1}</span>
                  <span class="p-avatar">${esc((p.display_name || 'P').charAt(0).toUpperCase())}</span>
                  <div class="p-main"><span class="p-name">${esc(p.display_name)}</span></div>
                  ${rankHtml(p.rank)}
                </div>
              `).join('')}
            </article>
          `;
        }).join('')}
      </div>
    `;
  }

  body.innerHTML = `
    <div class="${isSpy ? 'banner-spy' : 'banner-vs'}">
      <div class="eyebrow">FINAL SUMMARY // MATCH #${match?.match_no || 1}</div>
      <h1>${match?.score_status === 'confirmed' ? `TEAM A　${match.score_a} ∶ ${match.score_b}　TEAM B` : '本场内战已结算'}</h1>
      <p style="${isSpy ? 'margin:8px 0 0;' : 'margin:6px auto 0;'}">${esc(headline)}</p>
    </div>

    ${cardsHtml}

    <div class="panel-card">
      <div class="toolbar-row" style="margin-bottom:0;">
        <div>
          <strong>原班人马再来一局</strong>
          <div style="font-size:12px;color:var(--text-muted);">保留房间全部成员，新开局将生成全新场次编号，绝不串局。</div>
        </div>
        ${host ? `
          <div class="toolbar-group">
            <button type="button" class="btn-hot" id="btnRematchSame">原队再来 →</button>
            <button type="button" class="btn-outline btn-sm" id="btnRematchSwap">换边再来</button>
            <button type="button" class="btn-outline btn-sm" id="btnRematchRebalance">重新平衡</button>
          </div>
        ` : '<span style="font-size:13px;color:var(--text-sub);">等待房主开启下一局…</span>'}
      </div>
    </div>
  `;

  const doRematch = (action, tip) => runBusy(async () => {
    const snap = await backend.rematch(room.code, action);
    state.splitSolutions = [];
    state.undoStack = [];
    await applySnapshot(snap);
    showToast(tip);
  });

  const btnSame = body.querySelector('#btnRematchSame');
  const btnSwap = body.querySelector('#btnRematchSwap');
  const btnRebal = body.querySelector('#btnRematchRebalance');
  if (btnSame) btnSame.onclick = () => doRematch('same_teams', '已保留原阵容进入下一局确认');
  if (btnSwap) btnSwap.onclick = () => doRematch('swap_sides', '已交换攻防边（队伍身份不变）');
  if (btnRebal) btnRebal.onclick = () => doRematch('rebalance', '已回到等人大厅，可重新平衡分队');

  if (host) {
    setMobileAction({ label: '原队再来 →', cls: 'btn-hot', onClick: () => btnSame && btnSame.click() });
  } else {
    setMobileAction({ label: '查看最近战绩', cls: 'btn-outline', onClick: () => switchView('history') });
  }
}

// ---------- 旧版 V4.7.0 进行中对局兼容视图 ----------
function renderLegacyRoomView(container) {
  const r = state.legacyRoom;
  const st = r.spy_state || {};
  const players = st.players || [];
  const isLegacyHost = String(r.host_user_id) === meUid();
  container.innerHTML = `
    <div class="panel-card" style="border-color:var(--warn);">
      <div class="eyebrow">LEGACY ROOM COMPATIBILITY // V4.7.0</div>
      <h2 style="margin:6px 0;">旧版进行中房间：${esc(r.code)}</h2>
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:14px;">
        检测到这是系统升级前仍在进行的旧局（状态：${esc(st.phase || r.status)}）。本旧局将按原规则完成收尾，不会强行覆盖或清空数据；结束后请回大厅创建新版统一房间。
      </p>
      <div class="seat-grid">
        ${players.map((p, i) => `
          <div class="player-row">
            <span class="seat-idx">0${i + 1}</span>
            <span class="p-avatar">${esc((p.name || 'P').charAt(0))}</span>
            <div class="p-main"><span class="p-name">${esc(p.name)}</span></div>
            <span class="badge">${p.team ? 'TEAM ' + esc(p.team) : '未分队'}</span>
          </div>
        `).join('') || '<p style="color:var(--text-muted);">该旧局暂无成员列表。</p>'}
      </div>
      <div class="toolbar-row" style="margin-top:16px;margin-bottom:0;">
        ${isLegacyHost && st.phase !== 'revealed' ? '<button type="button" class="btn-hot btn-sm" id="btnFinishLegacy">按原规则揭晓并结束本旧局</button>' : '<span class="badge badge-ok">本旧局已可退出</span>'}
        <button type="button" class="btn-outline btn-sm" id="btnExitLegacy">返回大厅开启新版内战房</button>
      </div>
    </div>
  `;
  const fin = container.querySelector('#btnFinishLegacy');
  if (fin) {
    fin.onclick = () => runBusy(async () => {
      state.legacyRoom = await backend.finishLegacyRoom(r.code);
      renderRoom();
      showToast('旧版对局已按原规则揭晓结束');
    });
  }
  container.querySelector('#btnExitLegacy').onclick = () => {
    state.legacyRoom = null;
    updateNavRoomPill();
    switchView('lobby');
  };
  setMobileAction({ label: '返回新版大厅', cls: 'btn-outline', onClick: () => { state.legacyRoom = null; switchView('lobby'); } });
}

// ---------- 实时倒计时与到期自动推进 ----------
function updateLiveCountdowns() {
  if (!state.snapshot) return;
  const { room, match } = state.snapshot;
  const isPaused = !!(room.pause_state && room.pause_state.paused);

  // 房主离线 90 秒自动接管倒计时
  if (room.host_disconnected_at) {
    const elapsed = Math.floor((Date.now() - new Date(room.host_disconnected_at).getTime()) / 1000);
    const remain = Math.max(0, 90 - elapsed);
    const el = document.getElementById('hostFailoverClock');
    if (el) el.textContent = String(remain);
    if (remain === 0) {
      const guard = `failover:${room.code}:${room.state_version}`;
      if (state.advancingGuard !== guard) {
        state.advancingGuard = guard;
        backend.hostManage(room.code, 'claim_host_if_timeout', {}).then(s => applySnapshot(s)).catch(() => {});
      }
    }
  }

  // 投票 / 平票加投 / 30s 证据审核倒计时
  const clockEl = document.getElementById('phaseCountdownClock');
  if (!clockEl || !match || !match.phase_deadline) return;

  if (isPaused) {
    const remSec = Math.ceil((room.pause_state.remaining_ms || 0) / 1000);
    clockEl.textContent = `已暂停 (${remSec}s)`;
    return;
  }

  const remMs = new Date(match.phase_deadline).getTime() - Date.now();
  const remSec = Math.max(0, Math.ceil(remMs / 1000));
  clockEl.textContent = `${remSec}s`;

  if (remSec === 0) {
    const guard = `deadline:${room.code}:${match.id}:${room.phase}:${match.voting_round}:${match.reveal_stage}`;
    if (state.advancingGuard !== guard) {
      state.advancingGuard = guard;
      if (room.phase === 'voting' || room.phase === 'runoff') {
        backend.advanceVote(room.code, match.id).then(s => applySnapshot(s)).catch(() => {});
      } else if (room.phase === 'revealing' && match.reveal_stage === 'tasks_review') {
        backend.finalizeMatch(room.code, match.id, true).then(s => applySnapshot(s)).catch(() => {});
      }
    }
  }
}

// ---------- 最近战绩视图（仅展示已确认本房/个人战绩，绝不做全服排名） ----------
async function loadAndRenderHistory() {
  const box = document.getElementById('historyContainer');
  if (!box) return;
  if (!meUid()) {
    box.innerHTML = `<div class="panel-card" style="text-align:center;padding:34px 18px;"><p style="color:var(--text-sub);margin-bottom:14px;">登录后可查看你参与或当前房间的最近已确认战绩。</p><button type="button" class="btn-hot btn-sm" onclick="openAuthModal('signin')">立即登录</button></div>`;
    return;
  }
  box.innerHTML = '<div class="panel-card" style="color:var(--text-sub);">正在加载最近战绩…</div>';
  try {
    const list = await backend.recentMatches(state.roomCode || null);
    state.recentMatches = list || [];
    if (!state.recentMatches.length) {
      box.innerHTML = '<div class="panel-card" style="text-align:center;padding:34px 18px;color:var(--text-sub);">暂无已确认的战绩记录。完成一局内战后将自动保存在这里。</div>';
      return;
    }
    box.innerHTML = state.recentMatches.map(mt => {
      const isSpy = mt.mode === 'spy';
      const headline = buildCombinedHeadline(mt.score_a, mt.score_b, mt.score_status, mt.public_summary);
      const tA = (mt.roster?.teamA || []).map(p => `${p.display_name}(${getRankLabel(p.rank)})`).join('、');
      const tB = (mt.roster?.teamB || []).map(p => `${p.display_name}(${getRankLabel(p.rank)})`).join('、');
      return `
        <article class="history-card${isSpy ? ' is-spy' : ''}">
          <div class="history-card-top">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="badge ${isSpy ? 'badge-spy' : 'badge-standard'}">${isSpy ? '内鬼内战' : '标准 5v5'}</span>
              <span class="badge">房间 ${esc(mt.room_code)} · #${mt.match_no}</span>
            </div>
            <span style="font-size:12px;color:var(--text-muted);">${esc(formatTime(mt.ended_at || mt.created_at))}</span>
          </div>
          <div class="history-headline">${esc(headline)}</div>
          <div class="history-teams">
            <div><strong style="color:var(--team-a);">TEAM A：</strong>${esc(tA || '-')}</div>
            <div><strong style="color:var(--team-b);">TEAM B：</strong>${esc(tB || '-')}</div>
          </div>
        </article>
      `;
    }).join('');
  } catch (e) {
    box.innerHTML = `<div class="panel-card" style="color:var(--accent-hi);">加载失败：${esc(e.message || '未知错误')}</div>`;
  }
}

// ---------- 本地隔离测试沙盒调试条（仅 localhost + ?test=1 显示，生产完全不存在） ----------
function initSandboxDock() {
  if (!isSandboxEnabled()) return;
  const dock = document.getElementById('sandboxDock');
  if (!dock) return;
  dock.hidden = false;

  const setSandboxUser = (idx) => {
    state.sandboxUserIdx = idx;
    const u = SANDBOX_TEST_USERS[idx] || SANDBOX_TEST_USERS[0];
    if (typeof window.__setSandboxTestUser === 'function') window.__setSandboxTestUser(u);
    clearPrivateMatchCache();
    if (state.roomCode) refreshRoomSnapshot();
    else {
      backend.findMyActiveRoom().then(r => {
        state.activeRoomSummary = r;
        updateNavRoomPill();
        renderLobby();
      }).catch(() => {});
    }
  };

  dock.innerHTML = `
    <div class="sandbox-dock-head">
      <span>隔离测试沙盒</span>
      <div style="display:flex;gap:6px;">
        <button type="button" class="btn-outline btn-xs" id="sbToggleFold">收起</button>
        <button type="button" class="btn-outline btn-xs" id="sbResetAll">清空</button>
      </div>
    </div>
    <div class="sandbox-dock-body">
      <div class="sandbox-dock-row">
        <label for="sbUserSelect">测试视角：</label>
        <select id="sbUserSelect" class="tac-select">
          ${SANDBOX_TEST_USERS.map((u, i) => `<option value="${i}">${esc(u.display_name)} (${esc(getRankLabel(u.rank))})</option>`).join('')}
        </select>
      </div>
      <div class="sandbox-dock-row">
        <button type="button" class="btn-outline btn-xs" id="sbFill10">补满 10 人</button>
        <button type="button" class="btn-outline btn-xs" id="sbAllConfirm">全员确认阵/卡</button>
        <button type="button" class="btn-outline btn-xs" id="sbExpire">倒计时到期</button>
        <button type="button" class="btn-outline btn-xs" id="sbLegacy">测旧局 LEG470</button>
      </div>
    </div>
  `;

  const foldBtn = dock.querySelector('#sbToggleFold');
  const setFold = (collapsed) => {
    dock.classList.toggle('is-collapsed', collapsed);
    foldBtn.textContent = collapsed ? '展开沙盒' : '收起';
  };
  foldBtn.onclick = () => setFold(!dock.classList.contains('is-collapsed'));
  if (window.innerWidth <= 720) setFold(true);

  dock.querySelector('#sbUserSelect').onchange = (e) => setSandboxUser(parseInt(e.target.value, 10) || 0);
  dock.querySelector('#sbResetAll').onclick = () => {
    backend.server.resetAll();
    state.roomCode = null;
    state.snapshot = null;
    state.activeRoomSummary = null;
    clearPrivateMatchCache();
    updateNavRoomPill();
    switchView('lobby', { fromPopstate: true });
    showToast('已重置隔离测试沙盒');
  };
  dock.querySelector('#sbFill10').onclick = () => {
    if (!state.roomCode) { showToast('请先创建一个房间'); return; }
    try {
      const snap = backend.server._testFillPlayers(state.roomCode, meUid(), 10);
      applySnapshot(snap);
      showToast('已用 10 个隔离测试账号补满并就绪');
    } catch (e) { showToast(e.message); }
  };
  dock.querySelector('#sbAllConfirm').onclick = () => {
    if (!state.roomCode || !state.snapshot) return;
    if (state.snapshot.room.phase === 'locked') {
      backend.server._testAllConfirmRoster(state.roomCode);
      refreshRoomSnapshot();
      showToast('已令全员确认最终阵容');
    } else if (state.snapshot.room.phase === 'dealing') {
      backend.server._testAllConfirmCards(state.roomCode);
      refreshRoomSnapshot();
      showToast('已令全员确认领卡并进入对局');
    } else {
      showToast('仅在锁定确认或领卡阶段生效');
    }
  };
  dock.querySelector('#sbExpire').onclick = () => {
    if (!state.roomCode) return;
    backend.server._testExpireDeadline(state.roomCode);
    updateLiveCountdowns();
    showToast('已推进当前倒计时至到期');
  };
  dock.querySelector('#sbLegacy').onclick = () => handleJoinRoomByCode('LEG470');

  setSandboxUser(0);
}

// ---------- 全局事件与启动流程 ----------
async function bootstrap() {
  // 1. 主题初始化
  const savedTheme = lsGet('ui-theme');
  setTheme(savedTheme ? savedTheme === 'dark' : true);
  document.getElementById('themeToggle').onclick = () => {
    const nextDark = !document.documentElement.classList.contains('theme-dark');
    setTheme(nextDark);
    lsSet('ui-theme', nextDark ? 'dark' : 'light');
  };

  // 2. 切后台 / 窗口失焦 / Esc 立即遮住密封卡
  window.addEventListener('blur', () => hideSecretCard());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hideSecretCard();
      if (state.roomCode && meUid()) backend.heartbeat(state.roomCode, false).catch(() => {});
    } else if (state.roomCode && meUid()) {
      backend.heartbeat(state.roomCode, true).then(s => applySnapshot(s, true)).catch(() => {});
    }
  });
  window.addEventListener('beforeunload', () => {
    if (state.roomCode && meUid()) {
      try { backend.heartbeat(state.roomCode, false); } catch (e) {}
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideSecretCard();
      closeModal();
      const ao = document.getElementById('authOverlay');
      if (ao && ao.style.display !== 'none') ao.style.display = 'none';
      const ro = document.getElementById('rankEditOverlay');
      if (ro && ro.style.display !== 'none') ro.style.display = 'none';
    }
  });

  // 3. 浏览器后退保护：绝不因为按返回键误退房或重新发牌
  window.addEventListener('popstate', () => {
    if (state.view === 'room' && state.roomCode) {
      try {
        history.pushState({ inhouseView: 'room', roomCode: state.roomCode }, '', location.href);
      } catch (e) {}
      openModal({
        title: '离开房间界面？',
        bodyHtml: `<p>你仍在房间 <strong>${esc(state.roomCode)}</strong> 中。返回大厅<strong>不会退房</strong>，也不会影响对局和发牌状态。</p>`,
        buttons: [
          { label: '留在房间', cls: 'btn-hot btn-sm' },
          { label: '先回大厅', cls: 'btn-outline btn-sm', onClick: () => switchView('lobby', { fromPopstate: true }) }
        ]
      });
    }
  });

  // 4. 导航与大厅控件绑定
  document.getElementById('btnBrandHome').onclick = () => switchView('lobby');
  document.querySelectorAll('.nav-tab').forEach(tab => {
    tab.onclick = () => switchView(tab.dataset.view);
  });
  document.getElementById('appModalClose').onclick = closeModal;
  document.getElementById('appModalOverlay').onclick = (e) => {
    if (e.target === e.currentTarget) closeModal();
  };

  document.getElementById('btnLobbyCreate').onclick = () => handleCreateRoom();
  document.getElementById('btnQuickCreateStandard').onclick = () => handleCreateRoom('standard');
  document.getElementById('btnQuickCreateSpy').onclick = () => handleCreateRoom('spy');
  document.getElementById('btnOpenSpyExamples').onclick = openSpyExamplesModal;
  document.getElementById('btnRefreshHistory').onclick = () => loadAndRenderHistory();

  const joinInput = document.getElementById('lobbyJoinInput');
  joinInput.addEventListener('paste', (e) => {
    setTimeout(() => {
      const code = extractRoomCode(joinInput.value);
      if (code) joinInput.value = code;
    }, 0);
  });
  joinInput.addEventListener('input', () => {
    if (!joinInput.value.includes('http') && !joinInput.value.includes('?')) {
      joinInput.value = joinInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    }
  });
  joinInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleJoinRoomByCode(joinInput.value);
  });
  document.getElementById('btnLobbyJoin').onclick = () => handleJoinRoomByCode(joinInput.value);

  // 5. 断网状态条
  const updateNet = () => {
    const el = document.getElementById('netStatus');
    if (!el) return;
    if (navigator.onLine) {
      el.classList.remove('visible');
    } else {
      el.textContent = '网络连接已断开，恢复后将自动重连房间';
      el.classList.add('visible');
    }
  };
  window.addEventListener('online', () => { updateNet(); if (state.roomCode) refreshRoomSnapshot(); });
  window.addEventListener('offline', updateNet);
  updateNet();

  // 6. 解析旧链接与邀请链接
  const route = parseIncomingRoute(location.search, location.hash);
  state.presetMode = route.presetMode || 'standard';
  if (route.notice) showNotice(route.notice, false, 'route');
  if (route.action === 'redirect_lobby') {
    try {
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete('module');
      cleanUrl.searchParams.delete('tab');
      cleanUrl.hash = '';
      history.replaceState({}, '', cleanUrl.toString());
    } catch (e) {}
  }
  if (route.roomCode) state.pendingInviteCode = route.roomCode;

  // 7. 监听登录态变化：登录后自动回到原邀请房或恢复活跃房间
  window.addEventListener('inhouse:auth-changed', async (ev) => {
    const user = ev.detail && ev.detail.user;
    if (!user) return;
    if (state.pendingActionAfterAuth) {
      const fn = state.pendingActionAfterAuth;
      state.pendingActionAfterAuth = null;
      await fn();
      return;
    }
    if (state.pendingInviteCode) {
      const code = state.pendingInviteCode;
      state.pendingInviteCode = null;
      await handleJoinRoomByCode(code);
      return;
    }
    if (!state.roomCode) {
      try {
        const active = await backend.findMyActiveRoom();
        state.activeRoomSummary = active;
        updateNavRoomPill();
        if (state.view === 'lobby') renderLobby();
      } catch (e) {}
    }
  });

  // 8. 启动鉴权与后端就绪探针
  state.backendStatus = await backend.checkReady();
  if (!state.backendStatus.ready && backend.kind === 'supabase') {
    showNotice(state.backendStatus.reason, true, 'backend');
  }

  if (isSandboxEnabled()) {
    initSandboxDock();
  } else if (typeof window.initAuth === 'function') {
    try { await window.initAuth(); } catch (e) {}
  }

  // 9. 处理邀请链接或历史视图初始落地
  if (route.action === 'open_history') {
    switchView('history');
  } else if (state.pendingInviteCode && meUid()) {
    const code = state.pendingInviteCode;
    state.pendingInviteCode = null;
    await handleJoinRoomByCode(code);
  } else if (state.pendingInviteCode && !meUid()) {
    showNotice(`收到房间 ${state.pendingInviteCode} 的邀请，登录后将自动回到该房间。`, false);
    if (typeof window.openAuthModal === 'function') window.openAuthModal('signin');
    switchView('lobby');
  } else {
    if (meUid()) {
      try {
        state.activeRoomSummary = await backend.findMyActiveRoom();
        updateNavRoomPill();
      } catch (e) {}
    }
    renderLobby();
  }
}

bootstrap();

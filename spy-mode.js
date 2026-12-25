// ========== 内鬼模式模块 (V3 精简版) ==========
async function getSupabase() { return await window._getSupabase(); }

// ========== 我的内鬼身份（服务端下发）==========
// 内鬼身份已从 rooms.spy_state 移入服务端独立表 spy_identities（见 migrate-spy-secrets.sql）。
// 客户端不再持有"谁是不是内鬼"，只由服务端告诉我"我是不是内鬼 + 我的任务"。
// 结构：{ phase, is_spy, team, task, players }
let myIdentity = null;

// ========== 工具函数 ==========
// 转义 & " ' < > —— 同时覆盖 HTML 文本节点与双引号/单引号属性两种上下文。
// 历史缺陷：原实现走 div.textContent → innerHTML 往返，浏览器只转义 & < >，
// 不转义引号。昵称含 " 时可闭合 data-name="..." 属性并注入 on* 事件处理器
// （存储型 XSS，可窃取 Supabase token 冒充房主）。
function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// 安全读取内鬼任务（兼容历史房间任务索引，避免任务池数量变更后下标越界）
function getSpyTask(idx) {
  var list = window.spyTasks || [];
  if (idx == null || !list.length) return null;
  var n = Number(idx);
  if (!Number.isFinite(n) || n < 0) return null;
  var safeIdx = Math.floor(n) % list.length;
  var item = list[safeIdx];
  if (!item) return null;
  var num = item.id != null ? item.id : (safeIdx + 1);
  return {
    id: num,
    numStr: String(num).padStart(2, '0'),
    title: '任务 #' + String(num).padStart(2, '0'),
    scope: item.scope || '',
    desc: item.desc || ''
  };
}

function getSpyRuleNote() {
  return window.spyTaskRuleNote || '上下半场均从第 3 回合开始计算（第 1、2 回合不计入）';
}

function formatSpyTaskFull(task) {
  if (!task) return '-';
  return '#' + task.numStr + ' ' + task.desc;
}

function renderRankIcon(rk) {
  var r = parseInt(rk, 10) || 0;
  if (r < 1 || r > 9) return '';
  var label = window.getRankName ? window.getRankName(r) : ('R' + r);
  var src = window.getRankIcon ? window.getRankIcon(r) : ('assets/ranks/' + r + '.webp');
  return '<img class="spy-rank-icon" src="' + esc(src) + '" alt="' + esc(label) + '" title="' + esc(label) + '" loading="lazy" decoding="async">';
}

// ========== Teamsplit 桥接 ==========
let spyRoomCode = null, spyUserId = null, spyPlayerId = null, spyHostUserId = null;
let spyTeamA = [], spyTeamB = [], spyState = null, spyChannel = null;
let lastBridgePhase = null;
let spyTacticsBusy = false;

function setupSpyContext(ctx) {
  spyRoomCode = ctx.roomCode;
  spyUserId = ctx.userId;
  spyPlayerId = ctx.playerId;
  spyHostUserId = ctx.hostUserId;
  spyTeamA = ctx.teamA || [];
  spyTeamB = ctx.teamB || [];
  if (ctx.tactics && (!spyState || !spyState.tactics)) {
    spyState = Object.assign({}, spyState || {}, { tactics: ctx.tactics });
  }
}

function isSpyHost() {
  return !!spyUserId && spyUserId === spyHostUserId;
}

function showSpyView(view) {
  ['spyInit','spyAssigning','spyPlaying','spyRevealed'].forEach(function(v) {
    var el = document.getElementById(v);
    if (el) el.style.display = 'none';
  });
  var target = document.getElementById(view);
  if (target) target.style.display = '';
}

async function loadSpyState() {
  if (!spyRoomCode) return;
  try {
    var result = await (await getSupabase()).from('rooms').select('spy_state').eq('code', spyRoomCode).single();
    spyState = (result.data && result.data.spy_state) || null;
    renderCurrentPhase();
  } catch (e) {
    spyState = null; renderSpyInit();
  }
}

async function subscribeSpyState() {
  if (spyChannel) spyChannel.unsubscribe();
  var sb = await getSupabase();
  spyChannel = sb.channel('spy_' + spyRoomCode)
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'rooms', filter: 'code=eq.' + spyRoomCode },
      function(payload) {
        if (payload.new && payload.new.spy_state) {
          var prevPhase = spyState && spyState.phase;
          spyState = payload.new.spy_state;
          renderCurrentPhase();
          // 仅在阶段变化或尚未拿到 playing 身份时拉取服务端身份，避免抽特工/抽图时高频打 RPC
          if (spyState.phase !== prevPhase || (spyState.phase === 'playing' && !myIdentity)) {
            refreshBridgeIdentity();
          }
        }
      })
    .subscribe();
}

// 桥接路径（内战分队 → 内鬼模式）的身份查询。
// 与 lobby 路径分开，避免污染 lobbyRoomCode / lobbyChannel 等 lobby 专属状态。
async function refreshBridgeIdentity() {
  if (!spyRoomCode) return;
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_get_my_spy', { p_code: spyRoomCode });
    if (res.error) {
      // RPC 不存在（SQL 迁移脚本尚未执行）时静默降级，兼容过渡期
      console.warn('[spy] lobby_get_my_spy 不可用（需先执行 migrate-spy-secrets.sql）：', res.error && res.error.message);
      return;
    }
    if (res.data) { myIdentity = res.data; renderCurrentPhase(); }
  } catch (e) {
    console.warn('[spy] 桥接身份查询异常：', e);
  }
}

function renderBridgeTactics() {
  var box = document.getElementById('spyBridgeTacticsBox');
  var RT = window.RoomTactics;
  if (!box || !RT || !spyRoomCode) {
    if (box) box.innerHTML = '';
    return;
  }
  var tactics = (spyState && spyState.tactics) || {};
  var agentsMap = tactics.agents || {};
  var myUid = String(spyUserId || '');
  var myTeamKey = spyTeamA.some(function(p) { return String(p.user_id) === myUid; })
    ? 'A'
    : (spyTeamB.some(function(p) { return String(p.user_id) === myUid; }) ? 'B' : '');
  var myAgent = myUid ? agentsMap[myUid] : null;
  var mapHtml = RT.renderMapBanner({
    tactics: tactics,
    isHost: isSpyHost(),
    scope: 'spy_bridge',
    compact: true,
    handlers: {
      draw: 'bridgeDrawMap',
      toggleBanDrawer: 'bridgeToggleBanDrawer',
      toggleBanMap: 'bridgeToggleBanMap',
      resetBan: 'bridgeResetBanMaps',
      clearMap: 'bridgeClearMap'
    }
  });
  var myAgentBar = myUid
    ? '<div class="rt-my-agent-strip">' +
        '<div class="rt-my-agent-left">' +
          '<span class="rt-my-agent-label">我的本局特工</span>' +
          RT.renderAgentBadge(myAgent) +
        '</div>' +
        RT.renderPlayerPicker({
          scope: 'spy_bridge',
          userId: myUid,
          teamKey: myTeamKey,
          agentEntry: myAgent,
          isSelf: true,
          onPoolChange: 'bridgeSetPlayerPool',
          onRoll: 'bridgeRollPlayerAgent'
        }) +
      '</div>'
    : '';
  box.innerHTML = mapHtml + myAgentBar;

  // 同步刷新桥接待命页的队伍成员特工徽章
  var listA = document.getElementById('spyTeamAList');
  var listB = document.getElementById('spyTeamBList');
  function renderBridgeMember(p) {
    var r = p.rank || 0;
    var tag = renderRankIcon(r);
    var ag = p.user_id ? agentsMap[String(p.user_id)] : null;
    var agPill = ag ? '<span class="rt-mini-agent" style="--agent-rc:' + esc(ag.rc || '#ff4655') + ';"><img src="' + esc(RT.getAgentThumbUrl(ag)) + '" alt=""><span>' + esc(ag.cn) + '</span></span>' : '';
    var botBadge = RT.isBotPlayer(p) ? '<span class="rt-bot-badge" translate="no">BOT</span>' : '';
    return '<div class="spy-team-member" data-pid="' + esc(p.id) + '" data-voice-uid="' + esc(String(p.user_id || '')) + '">' +
      '<span class="spy-member-left">' + esc(p.name) + botBadge + tag + '<span class="js-vc-card-badge-slot"></span></span>' +
      agPill +
    '</div>';
  }
  if (listA) listA.innerHTML = spyTeamA.map(renderBridgeMember).join('');
  if (listB) listB.innerHTML = spyTeamB.map(renderBridgeMember).join('');
}

async function applyBridgeTactics(action, payload, okMsg) {
  var RT = window.RoomTactics;
  if (!RT || !spyRoomCode || spyTacticsBusy) return;
  spyTacticsBusy = true;
  try {
    var updated = await RT.updateTactics(spyRoomCode, action, payload);
    if (updated) spyState = updated;
    renderBridgeTactics();
    if (okMsg && window.showToast) window.showToast(okMsg, 2000);
  } catch (e) {
    window.showToast && window.showToast('操作失败: ' + (e.message || '未知错误'), 2800);
  } finally {
    spyTacticsBusy = false;
  }
}

async function bridgeDrawMap() {
  var RT = window.RoomTactics;
  if (!RT || !isSpyHost()) return;
  var tactics = (spyState && spyState.tactics) || {};
  var picked = RT.pickRandomMap(tactics.banned || [], tactics.map ? tactics.map.en : null);
  if (picked.error) { window.showToast && window.showToast(picked.error, 2600); return; }
  await applyBridgeTactics('set_map', { map: picked.map }, '本局地图已锁定：' + picked.map.cn);
}
function bridgeToggleBanDrawer() {
  if (!window.RoomTactics || !isSpyHost()) return;
  window.RoomTactics.toggleBanDrawer('spy_bridge');
  renderBridgeTactics();
}
async function bridgeToggleBanMap(mapEn) {
  if (!isSpyHost()) return;
  var tactics = (spyState && spyState.tactics) || {};
  var banned = Array.isArray(tactics.banned) ? tactics.banned.slice() : [];
  var idx = banned.indexOf(mapEn);
  if (idx >= 0) banned.splice(idx, 1); else banned.push(mapEn);
  await applyBridgeTactics('set_map', { banned: banned });
}
async function bridgeResetBanMaps() {
  if (!isSpyHost()) return;
  await applyBridgeTactics('set_map', { banned: [] }, '已重置地图禁用');
}
async function bridgeClearMap() {
  if (!isSpyHost()) return;
  await applyBridgeTactics('set_map', { map: null }, '已清除本局地图');
}
function bridgeSetPlayerPool(userId, pool) {
  if (window.RoomTactics) window.RoomTactics.setPlayerPool('spy_bridge', userId, pool);
}
async function bridgeRollPlayerAgent(userId, teamKey) {
  var RT = window.RoomTactics;
  if (!RT || !spyRoomCode) return;
  var tactics = (spyState && spyState.tactics) || {};
  var agentsMap = tactics.agents || {};
  var curAgent = agentsMap[String(userId)] || null;
  var pool = RT.getPlayerPool('spy_bridge', userId, curAgent);
  var teamArr = teamKey === 'A' ? spyTeamA : (teamKey === 'B' ? spyTeamB : spyTeamA.concat(spyTeamB));
  var used = new Set();
  teamArr.forEach(function(p) {
    var uid = String(p.user_id || '');
    if (uid && uid !== String(userId) && agentsMap[uid] && agentsMap[uid].id) used.add(agentsMap[uid].id);
  });
  var picked = RT.pickSingleAgent(pool, used, curAgent ? curAgent.id : null);
  if (picked.error) { window.showToast && window.showToast(picked.error, 2600); return; }
  await applyBridgeTactics(
    'set_player_agent',
    { user_id: String(userId), agent: picked.agent, team_key: teamKey || null },
    '已抽中特工：' + picked.agent.cn + '（' + picked.agent.slot + '）'
  );
}

function renderCurrentPhase() {
  renderBridgeTactics();
  if (!spyState || !spyState.phase) { renderSpyInit(); syncBridgeVoiceContext('spy_init'); return; }
  lastBridgePhase = spyState.phase;
  switch (spyState.phase) {
    case 'assigning': renderSpyAssigning(); syncBridgeVoiceContext('spy_playing'); break;
    case 'playing': renderSpyPlaying(); syncBridgeVoiceContext('spy_playing'); break;
    case 'revealed': renderSpyRevealed(); syncBridgeVoiceContext('spy_revealed'); break;
    default:
      // 历史缺陷：非预期 phase 静默回未开始页、无任何日志，线上排查困难
      // （V4.6.1 修的桥接 is_spy 静默死亡同属这一类，诊断成本极高）。
      console.warn('[spy] 未知 phase，回退到初始页：', spyState.phase);
      renderSpyInit();
      syncBridgeVoiceContext('spy_init');
  }
}

function renderSpyInit() {
  showSpyView('spyInit');
  var host = isSpyHost();
  var btn = document.getElementById('btnStartSpy');
  if (btn) { btn.disabled = !host; btn.textContent = host ? '加密分配内鬼身份' : '等待房主开启内鬼模式...'; }
  var hint = document.getElementById('spyInitHint');
  if (hint) hint.textContent = host ? '系统将随机从每队中各选一人作为"内鬼"。' : '房主即将开启内鬼模式，等待分配身份...';
}

async function assignSpies() {
  if (!isSpyHost() || !spyRoomCode) return;
  var all = spyTeamA.concat(spyTeamB);
  if (all.length < 4) { window.showToast && window.showToast('至少需要4人（每队≥2）', 3000); return; }
  // 使用 crypto.getRandomValues() 保证不可预测性
  var randA = new Uint32Array(1);
  crypto.getRandomValues(randA);
  var spyA = spyTeamA[randA[0] % spyTeamA.length];
  var randB = new Uint32Array(1);
  crypto.getRandomValues(randB);
  var spyB = spyTeamB[randB[0] % spyTeamB.length];
  var randTaskA = new Uint32Array(1);
  crypto.getRandomValues(randTaskA);
  var taskA = randTaskA[0] % window.spyTasks.length;
  var randTaskB = new Uint32Array(1);
  crypto.getRandomValues(randTaskB);
  var taskB = randTaskB[0] % window.spyTasks.length;
  if (taskB === taskA && window.spyTasks.length > 1) taskB = (taskA + 1) % window.spyTasks.length;
  // 身份写入服务端独立表 spy_identities，spy_state 里不再存任何内鬼标识。
  // ⚠️ spy_id 必须用 user_id（auth.uid() 空间）：lobby_get_my_spy 按 auth.uid()
  // 比对判断"我是不是内鬼"。历史缺陷：这里传的是 players 行 ID，与服务端
  // 比对的 ID 空间永远对不上 → is_spy 恒为 false → 内鬼面板谁也不显示，
  // 且没有任何报错（静默死亡，2026-10-14 静态核对定位）。
  // tasks 键同步改用 user_id；服务端 lobby_get_my_spy 按 name 查任务会落空，
  // 由 renderSpyPlaying 的 fallback（spyState.tasks[spyUserId]）兜底。
  var newState = { phase: 'playing', tasks: {}, revealed: false };
  newState.tasks[String(spyA.user_id)] = taskA;
  newState.tasks[String(spyB.user_id)] = taskB;
  try {
    var sb = await getSupabase();
    // 1) 先写独立表（仅房主可写，有 RLS 保护）
    var setRes = await sb.rpc('lobby_set_spy_identity', {
      p_code: spyRoomCode,
      p_spy_a_id: String(spyA.user_id), p_spy_b_id: String(spyB.user_id),
      p_spy_a_name: spyA.name, p_spy_b_name: spyB.name
    });
    if (setRes.error) {
      // RPC 不存在（SQL 迁移脚本尚未执行）时降级：不阻断旧流程
      console.warn('[spy] lobby_set_spy_identity 不可用（需先执行 migrate-spy-secrets.sql）：', setRes.error.message);
    }
    // 2) 再合并更新 spy_state（不含内鬼标识）。
    // 历史缺陷：原为整体覆盖，把 teamsplit 写入的 split 数据当场抹掉（P1-h 实证路径），
    // 先读当前值做字段级合并；根治仍靠服务端 RPC 单事务合并（待办）。
    var curRes = await sb.from('rooms').select('spy_state').eq('code', spyRoomCode).single();
    if (curRes.error) throw curRes.error;
    var merged = Object.assign({}, (curRes.data && curRes.data.spy_state) || {}, newState);
    var result = await sb.from('rooms').update({ spy_state: merged }).eq('code', spyRoomCode);
    if (result.error) throw result.error;
    spyState = merged; renderSpyPlaying();
    // 3) 立即向服务端确认自己身份（房主可能正是内鬼，需立刻看到自己的任务）
    refreshBridgeIdentity();
  } catch (e) { window.showToast && window.showToast('分配失败: ' + e.message, 3000); }
}

function renderSpyAssigning() { showSpyView('spyAssigning'); }

function renderSpyPlaying() {
  showSpyView('spyPlaying');
  if (!spyState) return;
  // 内鬼身份由服务端判定（myIdentity.is_spy），本地不再持有 team_*_spy
  var isSpy = !!(myIdentity && myIdentity.is_spy === true);
  var spyPanel = document.getElementById('spyIdentityPanel');
  var normalPanel = document.getElementById('spyNormalPanel');
  if (spyPanel) spyPanel.style.display = isSpy ? '' : 'none';
  if (normalPanel) normalPanel.style.display = isSpy ? 'none' : '';
  if (isSpy) {
    var teamLabel = (myIdentity && myIdentity.team === 'A') ? 'TEAM A · 红方' : 'TEAM B · 蓝方';
    var who = document.getElementById('spyTeamLabel'); if (who) who.textContent = teamLabel;
    // 服务端按 name 查任务在桥接路径会落空（桥接 tasks 以 user_id 为键），
    // 用本地 user_id 再查一次兜底；spyUserId 与 auth.uid() 同空间。
    var taskIdx = (myIdentity && myIdentity.task != null) ? myIdentity.task
                : spyState.tasks[String(spyUserId)];
    var task = getSpyTask(taskIdx);
    if (task) {
      var ti = document.getElementById('spyTaskIcon'), tt = document.getElementById('spyTaskTitle'), td = document.getElementById('spyTaskDesc');
      if (ti) ti.textContent = ''; if (tt) tt.textContent = task.title; if (td) td.textContent = task.desc;
    }
    document.querySelectorAll('#spyTeamAList .spy-team-member, #spyTeamBList .spy-team-member').forEach(function(el) {
      el.classList.toggle('spy-self', el.dataset.pid === String(spyPlayerId));
    });
  }
  var hostBtn = document.getElementById('btnRevealSpies');
  if (hostBtn) hostBtn.style.display = isSpyHost() ? '' : 'none';
}

async function revealSpies() {
  if (!isSpyHost() || !spyState || !spyRoomCode) return;
  // 仪式感延迟：先揭晓中...
  renderSpyAssigning();
  await new Promise(r => setTimeout(r, 1200));
  try {
    var sb = await getSupabase();
    // 由服务端把身份从独立表写回 spy_state 并置 revealed（客户端不持有身份）
    var res = await sb.rpc('spy_reveal_bridge', { p_code: spyRoomCode });
    if (res.error) {
      window.showToast && window.showToast('揭晓失败: ' + (res.error.message || '未知错误'), 3000);
      return;
    }
    if (res.data) spyState = res.data;
    renderSpyRevealed();
    myIdentity = null; // 揭晓后身份已公开，无需再查
  } catch (e) { window.showToast && window.showToast('揭晓失败: ' + e.message, 3000); }
}

function renderSpyRevealed() {
  showSpyView('spyRevealed');
  if (!spyState) return;
  // 揭晓后服务端已把 team_*_spy_id 写回 spy_state（此刻公开是设计意图）。
  // 该 ID 是 user_id（auth.uid() 空间），必须按 user_id 查找——
  // 历史缺陷：原按 players 行 ID（p.id）查找，永远匹配不上，揭晓页显示「未知」。
  var spyA = findPlayerByUserId(spyState.team_a_spy_id), spyB = findPlayerByUserId(spyState.team_b_spy_id);
  var aName = document.getElementById('revealSpyA'), bName = document.getElementById('revealSpyB');
  if (aName) aName.textContent = spyA ? spyA.name : '未知';
  if (bName) bName.textContent = spyB ? spyB.name : '未知';
  var taskA = getSpyTask(spyState.tasks && spyState.tasks[String(spyState.team_a_spy_id)]);
  var taskB = getSpyTask(spyState.tasks && spyState.tasks[String(spyState.team_b_spy_id)]);
  var at = document.getElementById('revealTaskA'), bt = document.getElementById('revealTaskB');
  if (at && taskA) at.textContent = formatSpyTaskFull(taskA);
  if (bt && taskB) bt.textContent = formatSpyTaskFull(taskB);
  // 触发动画
  var cols = document.querySelectorAll('.spy-reveal-col');
  cols.forEach(function(col) { col.classList.remove('reveal-animate'); void col.offsetWidth; col.classList.add('reveal-animate'); });
  var names = document.querySelectorAll('.spy-reveal-name');
  names.forEach(function(n) { n.classList.remove('spy-name-flash'); void n.offsetWidth; n.classList.add('spy-name-flash'); });
}

// 按 user_id 查找玩家（供揭晓视图按 team_*_spy_id 定位内鬼）。
// 注意：DOM  self 高亮用的 data-pid 仍是 players 行 ID 空间（teamsplit 预览渲染），
// 两套 ID 各有用途，不要混用。
function findPlayerByUserId(uid) {
  return spyTeamA.concat(spyTeamB).find(function(p) { return String(p.user_id) === String(uid); });
}

function leaveSpyMode() {
  if (spyChannel) { spyChannel.unsubscribe(); spyChannel = null; }
  spyState = null; spyRoomCode = null;
}

async function initSpyMode(ctx) {
  setupSpyContext(ctx);
  await loadSpyState();
  subscribeSpyState();
  // 桥接路径同样走服务端身份判定（内鬼身份已移入服务端独立表）
  refreshBridgeIdentity();
}

// ========== 在线 Lobby 房间 ==========
let lobbyChannel = null, lobbyRoomCode = null, lobbyState = null;
let lobbyBotBusy = false, lobbyTacticsBusy = false;
// 直播防窥默认始终开启：裁判进入/重连/开启新一局第一时间彻底遮蔽全部机密，绝不在直播画面闪现明文
let refereeActionBusy = false, refereeStreamShield = true, refereeTempPeek = false;

function resetRefereeShieldOnEnter() {
  refereeStreamShield = true;
  refereeTempPeek = false;
  if (typeof window !== 'undefined') window._buildRefSecretStageHtml = null;
}

function isRefereeContentShielded() {
  return refereeStreamShield && !refereeTempPeek;
}

function isReferee() {
  if (myIdentity && myIdentity.is_referee === true) return true;
  var myUid = (window._currentUser && window._currentUser.id) ? String(window._currentUser.id) : '';
  if (!myUid || !lobbyState) return false;
  if (lobbyState.referee && String(lobbyState.referee.user_id || '') === myUid) return true;
  return (lobbyState.players || []).some(function(p) {
    return String(p.user_id || '') === myUid && p.team === 'REF';
  });
}

function pickRandomPenalty(excludeText) {
  var pool = Array.isArray(window.spyPenalties) && window.spyPenalties.length
    ? window.spyPenalties
    : (Array.isArray(window.challengeRules) ? window.challengeRules : []);
  if (!pool.length) return '全队枪械只能使用手枪';
  var candidates = excludeText && pool.length > 1
    ? pool.filter(function(item) { return item !== excludeText; })
    : pool;
  var arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return candidates[arr[0] % candidates.length];
}

function buildBroadcastText(teamKey, penalty) {
  var teamName = teamKey === 'A' ? 'A队（红方）' : 'B队（蓝方）';
  return '【裁判播报】' + teamName + '内鬼已完成秘密任务！处罚生效：' + teamName + '全员下一回合必须执行「' + penalty + '」！';
}

function copyTextSafe(text, okMsg) {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      window.showToast && window.showToast(okMsg || '已复制到剪贴板', 2400);
    }).catch(function() {
      fallbackCopyText(text, okMsg);
    });
  } else {
    fallbackCopyText(text, okMsg);
  }
}

function fallbackCopyText(text, okMsg) {
  try {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    window.showToast && window.showToast(okMsg || '已复制到剪贴板', 2400);
  } catch (e) {
    window.showToast && window.showToast('自动复制失败，请手动复制播报内容', 2600);
  }
}

// 我的内鬼身份，由 RPC lobby_get_my_spy 按调用者下发。
// 为什么不能客户端自己算：修复前内鬼姓名明文存在 rooms.spy_state 里，
// 任何登录用户（甚至 anon）都能直接读走，内鬼模式的核心玩法形同虚设。
// 现在服务端只告诉我"我是不是内鬼 + 我的任务"，别人是不是内鬼我不该知道。
// （myIdentity 声明在文件顶部，供桥接与lobby 两条路径共用）

async function refreshMyIdentity() {
  if (!lobbyRoomCode) return;
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_get_my_spy', { p_code: lobbyRoomCode });
    if (res.error) {
      // RPC 不存在（SQL 迁移脚本尚未执行）时静默降级，兼容过渡期
      console.warn('[spy] lobby_get_my_spy 调用失败：', res.error && res.error.message);
      return;
    }
    if (res.data) { myIdentity = res.data; renderSpyLobby(); }
  } catch (e) {
    console.warn('[spy] 拉取身份异常：', e);
  }
}

async function cleanupSpyLobbyRooms() {
  try {
    var sb = await getSupabase();
    var twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    var oldLobby = await sb.from('rooms').select('code').eq('status', 'lobby').lt('created_at', twoHoursAgo);
    if (oldLobby.data && oldLobby.data.length > 0) {
      var lobbyCodes = oldLobby.data.map(function(r) { return r.code; });
      await sb.from('rooms').delete().in('code', lobbyCodes);
    }
  } catch (e) { /* 忽略清理错误 */ }
}

async function createSpyLobby() {
  await cleanupSpyLobbyRooms();
  var sb = await getSupabase();
  var code = Array.from(crypto.getRandomValues(new Uint32Array(6)), x => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join('').toUpperCase();
  var hostName = window._currentUserDisplayName || '房主';
  var hostId = (window._currentUser && window._currentUser.id) || null;
  var initState = {
    phase: 'lobby', host_name: hostName, host_user_id: hostId,
    players: [{ name: hostName, user_id: hostId, team: null, rank: window._currentUserRank || 0 }],
    team_a: [], team_b: [],
    // 注意：不再初始化 team_a_spy_name / team_b_spy_name。
    // 内鬼身份在开始时由服务端写入独立表 spy_identities，客户端一律拿不到。
    tasks: {}
  };
  try {
    await sb.from('rooms').insert({ code: code, status: 'lobby', host_user_id: hostId, spy_state: initState });
    lobbyRoomCode = code; lobbyState = initState; myIdentity = null;
    resetRefereeShieldOnEnter();
    subscribeSpyLobby(code); showSpyLobbyView();
    window.showToast && window.showToast('房间创建成功！', 2000);
  } catch (e) { window.showToast && window.showToast('创建失败: ' + e.message, 3000); }
}

async function joinSpyLobby(inputCode) {
  var name = window._currentUserDisplayName;
  if (!name || name === '玩家') { window.showToast && window.showToast('请先登录', 3000); return; }
  var code = (inputCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (!code) { window.showToast && window.showToast('房间码无效', 3000); return; }
  var sb = await getSupabase();
  var uid = (window._currentUser && window._currentUser.id) || null;
  try {
    var newState = await sb.rpc('lobby_add_player', {
      p_code: code, p_name: name, p_user_id: uid, p_rank: window._currentUserRank || 0
    });
    if (newState.error) {
      var msg = newState.error.message || '加入失败';
      if (msg.includes('房间已满')) { window.showToast && window.showToast('房间已满（最多 10 名选手 + 1 名裁判）', 2400); }
      else if (msg.includes('不存在')) { window.showToast && window.showToast('房间不存在或已关闭', 3000); }
      else { window.showToast && window.showToast('加入失败: ' + msg, 3000); }
      return;
    }
    lobbyState = newState.data;
    // phase 门禁：只拒绝「已关闭」与「进行中的新玩家」，回归老玩家（含 A/B 队与裁判席 REF）放行。
    var myRow = (lobbyState.players || []).find(function(p) { return p.user_id === uid; });
    var isReturning = !!(myRow && (myRow.team === 'A' || myRow.team === 'B' || myRow.team === 'REF'));
    var phaseOk = lobbyState.phase === 'lobby'
      || (isReturning && (lobbyState.phase === 'playing' || lobbyState.phase === 'revealed'));
    if (lobbyState.phase && !phaseOk) {
      window.showToast && window.showToast(
        (lobbyState.phase === 'closed' || lobbyState.phase === 'done') ? '房间已关闭' : '游戏已开始', 3000);
      return;
    }
    lobbyRoomCode = code;
    resetRefereeShieldOnEnter();
    subscribeSpyLobby(code); showSpyLobbyView();
    // 可能是中途加入：向服务端确认自己当前身份
    refreshMyIdentity();
  } catch (e) {
    window.showToast && window.showToast('加入失败: ' + (e.message || '未知错误'), 3000);
  }
}

function subscribeSpyLobby(code) {
  if (lobbyChannel) lobbyChannel.unsubscribe();
  getSupabase().then(function(sb) {
    lobbyChannel = sb.channel('lobby_' + code)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: 'code=eq.' + code },
        function(payload) {
          if (payload.new && payload.new.spy_state) {
            var prevPhase = lobbyState && lobbyState.phase;
            lobbyState = payload.new.spy_state;
            // 同步 rooms 表的 host_user_id 到 lobbyState，确保房主转移对所有客户端生效
            if (payload.new.host_user_id) {
              lobbyState.host_user_id = payload.new.host_user_id;
            }
            // 进入对局阶段的第一时间强制拉起裁判直播防窥遮罩，防止房主点发牌瞬间在裁判直播画面剧透
            if (prevPhase !== 'playing' && lobbyState.phase === 'playing') {
              resetRefereeShieldOnEnter();
            }
            renderSpyLobby();
            // 仅在阶段变更或 playing 尚未拉取身份时再查，避免抽英雄/Ban图时高频打身份 RPC
            if (lobbyState.phase !== prevPhase || (lobbyState.phase === 'playing' && !myIdentity)) {
              refreshMyIdentity();
            }
          }
        })
      .subscribe();
  });
}

function isHost() {
  if (!lobbyState || !window._currentUser) return false;
  return lobbyState.host_user_id === window._currentUser.id;
}

function showSpyLobbyView() {
  ['spyStandaloneEntry','spyStandaloneSetup','spyStandaloneGame','spyQuickRoomSetup','spyQuickRoomResult','spyJoinRoomPanel'].forEach(function(id) {
    var el = document.getElementById(id); if (el) el.style.display = 'none';
  });
  var lv = document.getElementById('spyLobbyView'); if (lv) lv.style.display = '';
  renderSpyLobby();
}

// ===== 拖拽分队 =====
function allowDrop(e) { 
  e.preventDefault(); 
  var col = e.target && e.target.closest ? e.target.closest('.spy-drag-col') : null;
  if (col) col.classList.add('drag-over');
}
function handleDragLeave(e) {
  var col = e.target && e.target.closest ? e.target.closest('.spy-drag-col') : null;
  if (col) col.classList.remove('drag-over');
}

function dragStart(e) {
  var card = (e.target && e.target.closest) ? e.target.closest('.spy-drag-card') : null;
  var name = card ? card.getAttribute('data-name') : (e.target && e.target.dataset ? e.target.dataset.name : '');
  e.dataTransfer.setData('text/plain', name || '');
  e.dataTransfer.effectAllowed = 'move';
}

async function handleDropTeam(e, team) {
  e.preventDefault();
  var name = e.dataTransfer.getData('text/plain');
  if (!name || !isHost()) return;
  await updatePlayerTeam(name, team);
}

// 触屏/鼠标/键盘通用的「点击分配」入口：从卡片 data-name 取玩家名（避免把名字拼进 JS 字符串）
function assignTeamFromCard(btn, team) {
  var card = btn.closest('.spy-drag-card');
  if (!card) return;
  var name = card.getAttribute('data-name');
  if (!name || !isHost()) return;
  updatePlayerTeam(name, team === 'null' ? null : team);
}

function renderSpyLobby() {
  if (!lobbyState) return;
  var el = document.getElementById('spyLobbyView'); if (!el) return;
  var RT = window.RoomTactics;
  var phase = lobbyState.phase, host = isHost();
  var myUid = (window._currentUser && window._currentUser.id) ? String(window._currentUser.id) : '';
  var tactics = lobbyState.tactics || {};
  var agentsMap = tactics.agents || {};
  var teamModes = tactics.team_modes || {};

  var codeHtml = '<div class="spy-code-banner">' +
    '<span class="spy-code-k">ROOM CODE / 房间码</span>' +
    '<span class="spy-code-v">' + esc(lobbyRoomCode) + '</span>' +
    '<button type="button" class="btn-tac-sm" aria-label="复制房间码" onclick="navigator.clipboard.writeText(\'' + esc(lobbyRoomCode) + '\');window.showToast(\'房间码已复制\',2000)">复制房间码</button>' +
    '</div>';

  if (phase === 'lobby') {
    var players = lobbyState.players || [];
    var refereeList = players.filter(function(p) { return p.team === 'REF'; });
    var referee = refereeList.length ? refereeList[0] : null;
    var contestants = players.filter(function(p) { return p.team !== 'REF'; });
    var unassigned = players.filter(function(p) { return !p.team || (p.team !== 'A' && p.team !== 'B' && p.team !== 'REF'); });
    var teamA = players.filter(function(p) { return p.team === 'A'; });
    var teamB = players.filter(function(p) { return p.team === 'B'; });
    var canStart = teamA.length >= 1 && teamB.length >= 1;
    var botCount = players.filter(function(p) { return RT && RT.isBotPlayer(p); }).length;
    var remainContestantSlots = Math.min(10 - contestants.length, 11 - players.length);
    var isContestantFull = remainContestantSlots <= 0;
    var hasAnyAgent = Object.keys(agentsMap).length > 0;
    var hasTeamAAgent = teamA.some(function(p) { return p.user_id && agentsMap[String(p.user_id)]; });
    var hasTeamBAgent = teamB.some(function(p) { return p.user_id && agentsMap[String(p.user_id)]; });
    var hostUid = String(lobbyState.host_user_id || '');
    var hostPlayer = players.find(function(p) { return String(p.user_id || '') === hostUid; });
    var hostDisplayName = (hostPlayer && hostPlayer.name) || lobbyState.host_name || '-';
    var canQuickTransferToRef = host && referee && String(referee.user_id || '') !== hostUid;

    var hostManageBar = host
      ? '<div class="rt-bot-bar spy-manage-bar">' +
          '<div class="rt-bot-actions">' +
            '<span class="rt-bot-tag" translate="no">TEST BOTS</span>' +
            '<button type="button" class="rt-btn-ghost" onclick="addLobbyBots()"' + (isContestantFull || lobbyBotBusy ? ' disabled' : '') + '>' +
              (isContestantFull ? '选手已满 10 人' : ('一键补满 10 选手 (+' + remainContestantSlots + ')')) +
            '</button>' +
            '<button type="button" class="rt-btn-ghost" onclick="addLobbyBots(1)"' + (isContestantFull || lobbyBotBusy ? ' disabled' : '') + '>+1 模拟假人</button>' +
            (botCount > 0
              ? '<button type="button" class="rt-btn-ghost rt-btn-danger" onclick="clearLobbyBots()"' + (lobbyBotBusy ? ' disabled' : '') + '>清除假人 (' + botCount + ')</button>'
              : '') +
          '</div>' +
          '<div class="rt-bot-actions">' +
            (canQuickTransferToRef
              ? '<button type="button" class="rt-btn-ghost spy-btn-transfer-ref" onclick="transferLobbyHost(\'' + esc(String(referee.user_id)) + '\',\'' + esc(referee.name) + '\')">房主转给裁判 (' + esc(referee.name) + ')</button>'
              : '') +
            '<button type="button" class="rt-btn-ghost" onclick="autoAssignLobbyTeams(\'rank\')"' + (contestants.length < 2 ? ' disabled' : '') + '>段位平衡分队</button>' +
            '<button type="button" class="rt-btn-ghost" onclick="autoAssignLobbyTeams(\'random\')"' + (contestants.length < 2 ? ' disabled' : '') + '>随机分 A/B 队</button>' +
          '</div>' +
        '</div>'
      : '';

    var mapBannerHtml = RT
      ? '<div class="rt-section-gap">' +
          RT.renderMapBanner({
            tactics: tactics,
            isHost: host,
            scope: 'spy_lobby',
            compact: false,
            handlers: {
              draw: 'spyDrawMap',
              toggleBanDrawer: 'spyToggleLobbyBanDrawer',
              toggleBanMap: 'spyToggleBanMap',
              resetBan: 'spyResetBanMaps',
              clearMap: 'spyClearMap'
            }
          }) +
        '</div>'
      : '';

    var globalAgentsBar = RT
      ? '<div class="rt-global-bar spy-global-bar">' +
          '<div class="rt-global-left">' +
            '<span class="rt-global-kicker" translate="no">AGENT RANDOMIZER</span>' +
            '<span class="rt-global-tip">' +
              (host
                ? '可为单队/双队抽取「标准5人位置组合（一突+二突+先锋+控场者+哨卫）」，也支持单人按类别随机（裁判不选特工）'
                : '在你的卡片下方选择位置类别即可单独随机特工，结果全员实时同步') +
            '</span>' +
          '</div>' +
          (host
            ? '<div class="rt-global-actions">' +
                '<button type="button" class="rt-btn-primary" onclick="spyDrawTeamAgents(\'BOTH\',\'standard5\')"' + ((teamA.length + teamB.length) === 0 ? ' disabled' : '') + '>' + RT.CROWN_SVG + '<span>双队标准5人阵</span></button>' +
                '<button type="button" class="rt-btn-ghost" onclick="spyDrawTeamAgents(\'BOTH\',\'free\')"' + ((teamA.length + teamB.length) === 0 ? ' disabled' : '') + '>' + RT.DICE_SVG + '<span>双队全随机</span></button>' +
                (hasAnyAgent ? '<button type="button" class="rt-btn-ghost rt-btn-danger" onclick="spyClearTeamAgents(\'BOTH\')">清空特工</button>' : '') +
              '</div>'
            : '') +
        '</div>'
      : '';

    var barA = RT ? RT.renderTeamAgentToolbar({
      teamKey: 'A', isHost: host, teamSize: teamA.length,
      teamMode: teamModes.A || '', hasAgents: hasTeamAAgent,
      onStd5: 'spyDrawTeamAgentsStd5', onFree: 'spyDrawTeamAgentsFree', onClear: 'spyClearTeamAgents'
    }) : '';
    var barB = RT ? RT.renderTeamAgentToolbar({
      teamKey: 'B', isHost: host, teamSize: teamB.length,
      teamMode: teamModes.B || '', hasAgents: hasTeamBAgent,
      onStd5: 'spyDrawTeamAgentsStd5', onFree: 'spyDrawTeamAgentsFree', onClear: 'spyClearTeamAgents'
    }) : '';

    function playerCard(p) {
      var isA = p.team === 'A', isB = p.team === 'B', isRef = p.team === 'REF';
      var uid = String(p.user_id || '');
      var isSelf = !!myUid && uid === myUid;
      var isPlayerHost = !!uid && uid === hostUid;
      var isBot = RT ? RT.isBotPlayer(p) : false;
      var canPick = !isRef && !!uid && (host || isSelf);
      var agentEntry = !isRef && uid ? agentsMap[uid] : null;
      var rk = p.rank || 0;
      var rankTag = renderRankIcon(rk);
      var hostTag = isPlayerHost ? '<span class="spy-host-badge">房主</span>' : '';
      var refTag = isRef ? '<span class="spy-ref-badge">裁判/OB</span>' : '';
      var selfTag = isSelf ? '<span class="rt-self-badge">我</span>' : '';
      var botTag = isBot ? '<span class="rt-bot-badge" translate="no">BOT</span>' : '';
      var isMobile = window.matchMedia('(max-width: 640px)').matches;

      var actions = '';
      if (host) {
        var btnA = '<button type="button" class="spy-team-btn spy-team-btn-a' + (isA ? ' active' : '') + '" aria-label="' + (isA ? '取消分配到A队' : '分配到A队') + '" onclick="assignTeamFromCard(this,\'' + (isA ? 'null' : 'A') + '\')">' + (isA ? '✓A' : 'A') + '</button>';
        var btnB = '<button type="button" class="spy-team-btn spy-team-btn-b' + (isB ? ' active' : '') + '" aria-label="' + (isB ? '取消分配到B队' : '分配到B队') + '" onclick="assignTeamFromCard(this,\'' + (isB ? 'null' : 'B') + '\')">' + (isB ? '✓B' : 'B') + '</button>';
        var btnRef = !isBot
          ? '<button type="button" class="spy-team-btn spy-team-btn-ref' + (isRef ? ' active' : '') + '" title="' + (isRef ? '移出裁判席' : '设为裁判/OB（上帝视角）') + '" aria-label="' + (isRef ? '移出裁判席' : '设为裁判') + '" onclick="assignTeamFromCard(this,\'' + (isRef ? 'null' : 'REF') + '\')">' + (isRef ? '✓裁' : '裁') + '</button>'
          : '';
        var btnEditBot = (isBot && uid)
          ? '<button type="button" class="spy-team-btn spy-team-btn-edit" title="修改模拟玩家名字和段位" aria-label="修改模拟玩家" onclick="editLobbyBot(\'' + esc(uid) + '\')">' + ((RT && RT.EDIT_SVG) ? RT.EDIT_SVG : '改') + '</button>'
          : '';
        var btnHost = (!isSelf && !isBot && uid)
          ? '<button type="button" class="spy-team-btn spy-team-btn-host" title="将房主权限转让给该成员" aria-label="转让房主" onclick="transferLobbyHost(\'' + esc(uid) + '\',\'' + esc(p.name) + '\')">转房主</button>'
          : '';
        var btnRm = (!isSelf && uid)
          ? '<button type="button" class="spy-team-btn spy-team-btn-rm" title="移出房间" aria-label="移出房间" onclick="removeLobbyMember(\'' + esc(uid) + '\',\'' + esc(p.name) + '\')">&times;</button>'
          : '';
        actions = '<span class="spy-team-btn-row" onmousedown="event.stopPropagation()">' + btnA + btnB + btnRef + btnEditBot + btnHost + btnRm + '</span>';
      }

      var nameExtra = (host && isBot && uid)
        ? ' is-bot-editable" role="button" tabindex="0" title="点击修改模拟玩家名字和段位" onmousedown="event.stopPropagation()" onclick="editLobbyBot(\'' + esc(uid) + '\')"'
        : '"';

      var tacticsRow = '';
      if (RT && !isRef && (agentEntry || canPick)) {
        tacticsRow =
          '<div class="spy-card-tactics" draggable="false" onmousedown="event.stopPropagation()">' +
            RT.renderAgentBadge(agentEntry) +
            (canPick
              ? RT.renderPlayerPicker({
                  scope: 'spy_lobby',
                  userId: uid,
                  teamKey: isA ? 'A' : (isB ? 'B' : ''),
                  agentEntry: agentEntry,
                  isSelf: isSelf,
                  onPoolChange: 'spySetPlayerPool',
                  onRoll: 'spyRollPlayerAgent'
                })
              : '') +
          '</div>';
      }

      return '<div class="spy-drag-card spy-drag-card-assign' + (isSelf ? ' is-self' : '') + (isRef ? ' is-referee' : '') + (isMobile ? ' spy-drag-card-mobile' : '') + '" draggable="' + (host && !isMobile ? 'true' : 'false') + '" data-name="' + esc(p.name) + '" data-voice-uid="' + esc(uid) + '" ondragstart="dragStart(event)">' +
        '<div class="spy-card-top-row">' +
          '<span class="spy-drag-name' + nameExtra + '>' + esc(p.name) + hostTag + refTag + selfTag + botTag + rankTag + '<span class="js-vc-card-badge-slot"></span></span>' +
          actions +
        '</div>' +
        tacticsRow +
      '</div>';
    }

    var refereeZoneHtml =
      '<div class="spy-drag-col spy-referee-zone"' + (host ? ' ondragover="allowDrop(event)" ondragleave="handleDragLeave(event)" ondrop="handleDropTeam(event,\'REF\')"' : '') + '>' +
        '<div class="spy-referee-zone-head">' +
          '<div class="spy-drag-label spy-drag-label-ref"><span class="team-dot dot-ref"></span>裁判席 · OB 上帝视角 (' + (referee ? '1' : '0') + ' / 1)</div>' +
          '<span class="spy-referee-zone-tip">负责开播观战、核验任务并延迟 1 回合播报局内惩罚；不参与抽内鬼，开局锁定</span>' +
        '</div>' +
        '<div class="spy-drag-list">' +
          (referee
            ? playerCard(referee)
            : '<div class="spy-referee-empty">' + (host ? '暂未指定裁判（可选）· 点击任意真人卡片「裁」按钮或拖拽至此设为裁判' : '暂未指定裁判（等待房主指派）') + '</div>') +
        '</div>' +
      '</div>';

    el.innerHTML = codeHtml +
      '<div class="spy-setup-card spy-dossier-shell">' +
      '<div class="spy-setup-head">' +
        '<span>行动大厅 · 已加入 ' + players.length + ' / 11（选手 ' + contestants.length + '/10 · 裁判 ' + (referee ? 1 : 0) + '/1）</span>' +
        '<span class="spy-host-indicator">当前房主：<strong>' + esc(hostDisplayName) + '</strong></span>' +
      '</div>' +
      '<div class="spy-sub-tip">群友登录后在「内鬼模式 → 输入房间码加入」接入房间；所有内鬼任务均在' + esc(getSpyRuleNote()) + '</div>' +
      hostManageBar +
      mapBannerHtml +
      globalAgentsBar +
      refereeZoneHtml +
      '<div class="spy-drag-area">' +
        '<div class="spy-drag-col spy-drag-unassigned"' + (host ? ' ondragover="allowDrop(event)" ondragleave="handleDragLeave(event)" ondrop="handleDropTeam(event,null)"' : '') + '>' +
          '<div class="spy-drag-label">待分配 (' + unassigned.length + ')</div>' +
          '<div class="spy-drag-list">' + unassigned.map(playerCard).join('') + '</div>' +
        '</div>' +
        '<div class="spy-drag-col team-a"' + (host ? ' ondragover="allowDrop(event)" ondragleave="handleDragLeave(event)" ondrop="handleDropTeam(event,\'A\')"' : '') + '>' +
          '<div class="spy-drag-label"><span class="team-dot dot-a"></span>TEAM A · 红方 (' + teamA.length + ' / 5)</div>' +
          barA +
          '<div class="spy-drag-list">' + teamA.map(playerCard).join('') + '</div>' +
        '</div>' +
        '<div class="spy-drag-col team-b"' + (host ? ' ondragover="allowDrop(event)" ondragleave="handleDragLeave(event)" ondrop="handleDropTeam(event,\'B\')"' : '') + '>' +
          '<div class="spy-drag-label"><span class="team-dot dot-b"></span>TEAM B · 蓝方 (' + teamB.length + ' / 5)</div>' +
          barB +
          '<div class="spy-drag-list">' + teamB.map(playerCard).join('') + '</div>' +
        '</div>' +
      '</div>' +
      (host
        ? '<div class="spy-start-wrap"><button type="button" class="btn-spy-mode btn-tac" onclick="startLobbySpy()"' + (canStart ? '' : ' disabled') + '>加密分发内鬼身份</button><div class="spy-sub-tip">需双方阵营各至少 1 名选手；开局后裁判自动进入上帝视角控制台（默认开启直播防窥遮罩，避免开播瞬间剧透）</div></div>'
        : '<div class="spy-sub-tip" style="margin-top:16px;">等待房主分配双方阵营并开始...</div>') +
      '<div style="text-align:center;margin-top:14px;"><button type="button" class="spy-setup-back" onclick="leaveLobbyRoom()">离开房间</button></div>' +
      '</div>';
    syncLobbyVoiceContext();
  } else {
    renderLobbyGameView();
    syncLobbyVoiceContext();
  }
}

function renderHostTransferInline() {
  if (!isHost() || !lobbyState) return '';
  var RT = window.RoomTactics;
  var myUid = (window._currentUser && window._currentUser.id) ? String(window._currentUser.id) : '';
  var humans = (lobbyState.players || []).filter(function(p) {
    var uid = String(p.user_id || '');
    var isBot = RT ? RT.isBotPlayer(p) : (!!p.is_bot || uid.indexOf('00000000-0000-4b07-8000-') === 0);
    return uid && uid !== myUid && !isBot;
  });
  if (!humans.length) return '';
  var opts = humans.map(function(p) {
    var tag = p.team === 'REF' ? '（裁判）' : (p.team ? '（' + p.team + '队）' : '');
    return '<option value="' + esc(String(p.user_id)) + '">' + esc(p.name) + tag + '</option>';
  }).join('');
  return '<div class="spy-transfer-inline">' +
    '<span class="spy-transfer-label">转让房主：</span>' +
    '<select class="rt-pool-select spy-transfer-select" id="spyTransferSelect" aria-label="选择要转让房主的成员">' + opts + '</select>' +
    '<button type="button" class="rt-btn-ghost" onclick="transferHostFromSelect()">确认转让</button>' +
  '</div>';
}

function renderLobbyGameView() {
  var RT = window.RoomTactics;
  var host = isHost();
  var refereeMe = isReferee();
  var myUid = (window._currentUser && window._currentUser.id) ? String(window._currentUser.id) : '';
  var tactics = (lobbyState && lobbyState.tactics) || {};
  var agentsMap = tactics.agents || {};
  var teamModes = tactics.team_modes || {};
  var refInfo = lobbyState.referee || (lobbyState.players || []).find(function(p) { return p.team === 'REF'; }) || null;
  var hostUid = String(lobbyState.host_user_id || '');
  var hostPlayer = (lobbyState.players || []).find(function(p) { return String(p.user_id || '') === hostUid; });
  var hostDisplayName = (hostPlayer && hostPlayer.name) || lobbyState.host_name || '-';

  if (lobbyState.phase === 'closed' || lobbyState.phase === 'done') {
    var el = document.getElementById('spyLobbyView');
    if (el) el.innerHTML = '<div class="spy-setup-card spy-dossier-shell spy-reveal-card"><div class="spy-kicker">OPERATION CLOSED</div><div class="spy-reveal-title">行动房间已关闭</div><div class="spy-sub-tip" style="margin-bottom:16px;">房主已结束并关闭本次内鬼行动。</div><button type="button" class="spy-setup-back" onclick="leaveLobbyRoom()">返回入口</button></div>';
    return;
  }
  var isSpy = !!(myIdentity && myIdentity.is_spy === true);
  var myTaskIdx = (myIdentity && myIdentity.task != null) ? myIdentity.task : null;
  var myTeam = (myIdentity && myIdentity.team) ? myIdentity.team : null;
  var teamLabel = myTeam === 'A' ? 'TEAM A · 红方' : (myTeam === 'B' ? 'TEAM B · 蓝方' : '');
  var teamClass = myTeam === 'A' ? 'team-a' : (myTeam === 'B' ? 'team-b' : '');
  function rankTagOf(name) {
    var rk = 0; var ps = lobbyState.players || [];
    for (var i = 0; i < ps.length; i++) { if (ps[i].name === name) { rk = ps[i].rank || 0; break; } }
    return renderRankIcon(rk);
  }
  function agentPillByUid(uid) {
    if (!RT || !uid) return '';
    var ag = agentsMap[String(uid)];
    if (!ag) return '';
    return '<span class="rt-mini-agent" style="--agent-rc:' + esc(ag.rc || '#ff4655') + ';"><img src="' + esc(RT.getAgentThumbUrl(ag)) + '" alt=""><span>' + esc(ag.cn) + '</span></span>';
  }
  function findUidByName(name) {
    var ps = lobbyState.players || [];
    for (var i = 0; i < ps.length; i++) { if (ps[i].name === name) return String(ps[i].user_id || ''); }
    return '';
  }

  var el = document.getElementById('spyLobbyView');
  if (!el) return;
  var codeHtml = '<div class="spy-code-banner">' +
    '<span class="spy-code-k">ROOM CODE</span>' +
    '<span class="spy-code-v">' + esc(lobbyRoomCode) + '</span>' +
    '<span class="spy-banner-meta">房主：<strong>' + esc(hostDisplayName) + '</strong>' + (refInfo && refInfo.name ? ' &nbsp;|&nbsp; 裁判：<strong>' + esc(refInfo.name) + '</strong>' : '') + '</span>' +
  '</div>';

  if (lobbyState.phase === 'revealed') {
    var taskA = lobbyState.tasks && lobbyState.tasks[lobbyState.team_a_spy_name];
    var taskAObj = getSpyTask(taskA);
    var taskAD = taskAObj ? esc(formatSpyTaskFull(taskAObj)) : '-';
    var taskB = lobbyState.tasks && lobbyState.tasks[lobbyState.team_b_spy_name];
    var taskBObj = getSpyTask(taskB);
    var taskBD = taskBObj ? esc(formatSpyTaskFull(taskBObj)) : '-';
    var spyAUid = findUidByName(lobbyState.team_a_spy_name);
    var spyBUid = findUidByName(lobbyState.team_b_spy_name);
    var refSum = lobbyState.referee_summary || null;
    var mapBannerRevealed = (RT && tactics.map)
      ? '<div class="rt-section-gap">' + RT.renderMapBanner({ tactics: tactics, isHost: false, scope: 'spy_revealed', compact: true, handlers: {} }) + '</div>'
      : '';

    function renderRevealRefMeta(teamKey) {
      if (!refSum || !refSum.referee_name) return '';
      var done = teamKey === 'A' ? !!refSum.spy_a_done : !!refSum.spy_b_done;
      var pen = teamKey === 'A' ? refSum.spy_a_penalty : refSum.spy_b_penalty;
      var statusCls = done ? 'is-done' : 'is-undone';
      var statusTxt = done ? '裁判确认：已完成秘密任务' : '裁判记录：未完成秘密任务';
      var penHtml = done && pen
        ? '<div class="spy-reveal-penalty">触发局内惩罚：' + esc(pen) + '</div>'
        : '';
      return '<div class="spy-reveal-ref-status ' + statusCls + '">' + statusTxt + '</div>' + penHtml;
    }

    var contestantsRevealed = (lobbyState.players || []).filter(function(p) { return p.team === 'A' || p.team === 'B'; });
    var allTaskRows = contestantsRevealed.map(function(p, idx) {
      var isSpyP = (p.name === lobbyState.team_a_spy_name || p.name === lobbyState.team_b_spy_name);
      var tIdx = lobbyState.tasks && lobbyState.tasks[p.name];
      var tObj = getSpyTask(tIdx);
      var tInfo = tObj ? esc(formatSpyTaskFull(tObj)) : '-';
      var dotCls = p.team === 'A' ? 'dot-a' : 'dot-b';
      var botTag = (RT && RT.isBotPlayer(p)) ? ' <span class="rt-bot-badge" translate="no">BOT</span>' : '';
      return '<div class="spy-reveal-row' + (isSpyP ? ' spy-revealed-spy spy-row-reveal' : ' spy-row-reveal') + '" style="animation-delay:' + (idx * 0.08 + 0.25) + 's;">' +
        '<span class="team-dot ' + dotCls + '"></span>' +
        '<span class="spy-reveal-row-name">' + esc(p.name) + botTag + rankTagOf(p.name) + (isSpyP ? ' <span class="spy-role-pill">内鬼</span>' : '') + '</span>' +
        agentPillByUid(p.user_id) +
        '<span class="spy-reveal-row-task">' + tInfo + '</span>' +
      '</div>';
    }).join('');

    el.innerHTML = codeHtml +
      '<div class="spy-setup-card spy-dossier-shell spy-reveal-card">' +
      mapBannerRevealed +
      '<div class="js-vc-spy-stage-mount"></div>' +
      '<div class="spy-kicker">DECLASSIFIED // RESULT</div><div class="spy-reveal-title">全员身份已解密</div>' +
      (refSum && refSum.referee_name ? '<div class="spy-reveal-ref-banner">本局裁判 / OB：<strong>' + esc(refSum.referee_name) + '</strong>（仅局内即时惩罚，赛后仅揭晓身份）</div>' : '') +
      '<div class="spy-reveal-teams">' +
      '<div class="spy-reveal-col reveal-animate"><div class="spy-reveal-team team-a">TEAM A 内鬼</div><div class="spy-reveal-name">' + esc(lobbyState.team_a_spy_name || '-') + rankTagOf(lobbyState.team_a_spy_name) + '</div><div class="spy-reveal-agent">' + agentPillByUid(spyAUid) + '</div><div class="spy-reveal-task">任务：' + taskAD + '</div>' + renderRevealRefMeta('A') + '</div>' +
      '<div class="spy-reveal-col reveal-animate"><div class="spy-reveal-team team-b">TEAM B 内鬼</div><div class="spy-reveal-name">' + esc(lobbyState.team_b_spy_name || '-') + rankTagOf(lobbyState.team_b_spy_name) + '</div><div class="spy-reveal-agent">' + agentPillByUid(spyBUid) + '</div><div class="spy-reveal-task">任务：' + taskBD + '</div>' + renderRevealRefMeta('B') + '</div>' +
      '</div>' +
      '<div class="spy-all-tasks-wrap"><div class="spy-all-tasks-head">参赛全员行动任务与特工记录</div>' +
      '<div class="spy-reveal-all-tasks">' + allTaskRows + '</div></div>' +
      (host ? '<button type="button" class="btn-spin btn-tac btn-tac-primary" onclick="resetLobbySpy()" style="margin-top:20px;">开启下一局（保留裁判席）</button>' : '') +
      renderHostTransferInline() +
      '<div style="text-align:center;margin-top:14px;"><button type="button" class="spy-setup-back" onclick="leaveLobbyRoom()">离开房间</button></div>' +
      '</div>';
  } else {
    var mapBannerPlaying = RT
      ? '<div class="rt-section-gap">' +
          RT.renderMapBanner({
            tactics: tactics,
            isHost: host,
            scope: 'spy_playing',
            compact: true,
            handlers: {
              draw: 'spyDrawMap',
              toggleBanDrawer: 'spyTogglePlayingBanDrawer',
              toggleBanMap: 'spyToggleBanMap',
              resetBan: 'spyResetBanMaps',
              clearMap: 'spyClearMap'
            }
          }) +
        '</div>'
      : '';

    var announcements = Array.isArray(lobbyState.announcements) ? lobbyState.announcements : [];
    var announcementsHtml = announcements.length
      ? '<div class="spy-announcements-wrap">' +
          announcements.map(function(ann) {
            var tk = ann.team === 'A' ? 'A' : 'B';
            var tName = tk === 'A' ? 'TEAM A · 红方' : 'TEAM B · 蓝方';
            return '<div class="spy-announcement-bar team-' + tk.toLowerCase() + '">' +
              '<span class="spy-ann-tag">裁判局内播报</span>' +
              '<span class="spy-ann-text"><strong>' + tName + '</strong> 内鬼已完成秘密任务！<strong>' + tName + '全员下一回合连坐处罚：</strong>' + esc(ann.penalty || '') + '</span>' +
            '</div>';
          }).join('') +
        '</div>'
      : '';

    var teamAPlaying = (lobbyState.players || []).filter(function(p) { return p.team === 'A'; });
    var teamBPlaying = (lobbyState.players || []).filter(function(p) { return p.team === 'B'; });
    var hasAAg = teamAPlaying.some(function(p) { return p.user_id && agentsMap[String(p.user_id)]; });
    var hasBAg = teamBPlaying.some(function(p) { return p.user_id && agentsMap[String(p.user_id)]; });

    function playingRosterRow(p, tk) {
      var uid = String(p.user_id || '');
      var isSelf = !!myUid && uid === myUid;
      var ag = uid ? agentsMap[uid] : null;
      var canPick = !!uid && (host || isSelf);
      var botTag = (RT && RT.isBotPlayer(p)) ? '<span class="rt-bot-badge" translate="no">BOT</span>' : '';
      return '<div class="spy-roster-row' + (isSelf ? ' is-self' : '') + '" data-voice-uid="' + esc(uid) + '">' +
        '<div class="spy-roster-who">' +
          '<span class="spy-roster-name">' + esc(p.name) + (isSelf ? '<span class="rt-self-badge">我</span>' : '') + botTag + '<span class="js-vc-card-badge-slot"></span></span>' +
          rankTagOf(p.name) +
        '</div>' +
        '<div class="spy-roster-right">' +
          (RT ? RT.renderAgentBadge(ag) : '') +
          (RT && canPick ? RT.renderPlayerPicker({
            scope: 'spy_playing',
            userId: uid,
            teamKey: tk,
            agentEntry: ag,
            isSelf: isSelf,
            onPoolChange: 'spySetPlayerPool',
            onRoll: 'spyRollPlayerAgent'
          }) : '') +
        '</div>' +
      '</div>';
    }

    var rosterPanelHtml = RT
      ? '<div class="spy-setup-card spy-dossier-shell spy-playing-roster">' +
          '<div class="spy-roster-head">' +
            '<div><div class="spy-kicker">SQUAD LOADOUT</div><div class="spy-roster-title">本局双队特工总览</div></div>' +
            (host
              ? '<div class="rt-global-actions">' +
                  '<button type="button" class="rt-btn-primary" onclick="spyDrawTeamAgents(\'BOTH\',\'standard5\')">' + RT.CROWN_SVG + '<span>双队标准5人阵</span></button>' +
                  '<button type="button" class="rt-btn-ghost" onclick="spyDrawTeamAgents(\'BOTH\',\'free\')">' + RT.DICE_SVG + '<span>双队全随机</span></button>' +
                '</div>'
              : '') +
          '</div>' +
          '<div class="spy-roster-teams">' +
            '<div class="spy-roster-col col-a">' +
              '<div class="spy-team-label team-a">TEAM A · 红方 (' + teamAPlaying.length + ')</div>' +
              RT.renderTeamAgentToolbar({
                teamKey: 'A', isHost: host, teamSize: teamAPlaying.length,
                teamMode: teamModes.A || '', hasAgents: hasAAg,
                onStd5: 'spyDrawTeamAgentsStd5', onFree: 'spyDrawTeamAgentsFree', onClear: 'spyClearTeamAgents'
              }) +
              '<div class="spy-roster-list">' + teamAPlaying.map(function(p) { return playingRosterRow(p, 'A'); }).join('') + '</div>' +
            '</div>' +
            '<div class="spy-roster-col col-b">' +
              '<div class="spy-team-label team-b">TEAM B · 蓝方 (' + teamBPlaying.length + ')</div>' +
              RT.renderTeamAgentToolbar({
                teamKey: 'B', isHost: host, teamSize: teamBPlaying.length,
                teamMode: teamModes.B || '', hasAgents: hasBAg,
                onStd5: 'spyDrawTeamAgentsStd5', onFree: 'spyDrawTeamAgentsFree', onClear: 'spyClearTeamAgents'
              }) +
              '<div class="spy-roster-list">' + teamBPlaying.map(function(p) { return playingRosterRow(p, 'B'); }).join('') + '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      : '';

    if (refereeMe) {
      var rv = (myIdentity && myIdentity.referee_view) || null;
      var shielded = isRefereeContentShielded();

      function buildRefereeSecretStageHtml(isShieldedNow) {
        if (!rv) {
          return isShieldedNow
            ? '<div class="ref-shield-stage-lock">' +
                '<div class="ref-shield-lock-badge">LIVE STREAM SHIELD // 直播防窥已自动上锁</div>' +
                '<div class="ref-shield-lock-title">裁判机密档案已彻底隐藏</div>' +
                '<div class="ref-shield-lock-desc">系统正在后台加密同步红蓝内鬼与任务；开启防窥期间，页面不会渲染任何内鬼名字、红框标记或未播报惩罚，避免直播间剧透。</div>' +
              '</div>'
            : '<div class="spy-sub-tip" style="padding:24px 0;text-align:center;">正在从服务端鉴权拉取裁判上帝视角机密档案...</div>';
        }

        function renderRefereeSpyCard(tk) {
          var spyName = tk === 'A' ? rv.team_a_spy_name : rv.team_b_spy_name;
          var spyUid = tk === 'A' ? rv.team_a_spy_id : rv.team_b_spy_id;
          var isDone = !!(tk === 'A' ? rv.spy_a_done : rv.spy_b_done);
          var penalty = tk === 'A' ? rv.spy_a_penalty : rv.spy_b_penalty;
          var isAnnounced = !!(tk === 'A' ? rv.spy_a_announced : rv.spy_b_announced);
          var tIdx = spyName && lobbyState.tasks ? lobbyState.tasks[spyName] : null;
          var tObj = getSpyTask(tIdx);
          var teamTitle = tk === 'A' ? 'TEAM A · 红方内鬼' : 'TEAM B · 蓝方内鬼';
          var teamCls = tk === 'A' ? 'team-a' : 'team-b';

          // 防窥状态下仅展示已正式公开的播报状态，不暴露“已完成待延迟播报”，杜绝观众/窥屏提前获知进度
          var statusBadge = isAnnounced
            ? '<span class="ref-state-badge is-announced">已播报生效</span>'
            : (isShieldedNow
              ? '<span class="ref-state-badge is-shielded-badge">直播防窥隐藏中</span>'
              : (isDone
                ? '<span class="ref-state-badge is-pending-delay">已完成 · 待延迟 1 回合播报</span>'
                : '<span class="ref-state-badge is-watching">观战核验中</span>'));

          var secretBodyHtml = isShieldedNow
            ? '<div class="ref-shield-placeholder">' +
                '<div class="ref-shield-placeholder-k" translate="no">CLASSIFIED // SHIELDED</div>' +
                '<div class="ref-shield-placeholder-t">内鬼身份与秘密任务已物理隐藏</div>' +
                '<div class="ref-shield-placeholder-sub">长按上方「按住临时查看」或确认避开直播画面后解锁</div>' +
              '</div>'
            : '<div class="ref-secret-block">' +
                '<div class="ref-spy-who">' +
                  '<strong class="ref-spy-name">' + esc(spyName || '加载中...') + '</strong>' +
                  rankTagOf(spyName) +
                  agentPillByUid(spyUid) +
                '</div>' +
                '<div class="ref-spy-task">' +
                  '<span class="ref-spy-task-tag">' + (tObj ? esc(tObj.title) : '任务') + '</span>' +
                  '<span class="ref-spy-task-desc">' + (tObj ? esc(tObj.desc) : '正在同步秘密任务...') + '</span>' +
                '</div>' +
              '</div>';

          var controlsHtml = '';
          if (isShieldedNow) {
            controlsHtml = isAnnounced
              ? '<div class="ref-card-actions">' +
                  '<button type="button" class="btn-tac btn-tac-secondary ref-btn-main" onclick="refereeCopyBroadcast(\'' + tk + '\')">再次复制游戏内播报话术</button>' +
                '</div>'
              : '<div class="ref-card-actions">' +
                  '<button type="button" class="btn-tac btn-tac-secondary ref-btn-main" disabled>已开启防窥保护 · 解锁后可核验与播报</button>' +
                '</div>';
          } else if (!isDone) {
            controlsHtml =
              '<div class="ref-card-actions">' +
                '<button type="button" class="btn-tac btn-tac-primary ref-btn-main" onclick="refereeMarkDone(\'' + tk + '\')"' + (refereeActionBusy ? ' disabled' : '') + '>确认已完成 &amp; 抽取下回合惩罚</button>' +
              '</div>';
          } else {
            controlsHtml =
              '<div class="ref-penalty-box">' +
                '<div class="ref-penalty-head">' +
                  '<span class="ref-penalty-k">' + (tk === 'A' ? 'A 队' : 'B 队') + '全员下回合连坐惩罚</span>' +
                  '<div class="ref-penalty-mini-ops">' +
                    '<button type="button" class="rt-btn-ghost" onclick="refereeRerollPenalty(\'' + tk + '\')"' + (refereeActionBusy ? ' disabled' : '') + '>换一条惩罚</button>' +
                    '<button type="button" class="rt-btn-ghost rt-btn-danger" onclick="refereeUnmarkDone(\'' + tk + '\')"' + (refereeActionBusy ? ' disabled' : '') + '>撤回完成</button>' +
                  '</div>' +
                '</div>' +
                '<div class="ref-penalty-text">' + esc(penalty || '-') + '</div>' +
                '<div class="ref-broadcast-preview">' + esc(buildBroadcastText(tk, penalty || '')) + '</div>' +
              '</div>' +
              '<div class="ref-card-actions">' +
                (isAnnounced
                  ? '<button type="button" class="btn-tac btn-tac-secondary ref-btn-main" onclick="refereeCopyBroadcast(\'' + tk + '\')">再次复制游戏内播报话术</button>'
                  : '<button type="button" class="btn-tac btn-tac-primary ref-btn-main" onclick="refereeAnnounce(\'' + tk + '\')"' + (refereeActionBusy ? ' disabled' : '') + '>延迟 1 回合后：发布播报并复制话术</button>') +
              '</div>';
          }

          return '<div class="ref-spy-card ' + teamCls + (isShieldedNow ? ' is-shielded-card' : '') + '">' +
            '<div class="ref-spy-card-head">' +
              '<span class="spy-team-label ' + teamCls + '">' + teamTitle + '</span>' +
              statusBadge +
            '</div>' +
            secretBodyHtml +
            controlsHtml +
          '</div>';
        }

        var allPlayersMonitorHtml = isShieldedNow
          ? '<div class="ref-shield-archive-lock">' +
              '<span class="ref-shield-archive-k">全员监控档案已隐藏</span>' +
              '<span class="ref-shield-archive-sub">为防止直播间通过红框位置或任务文案推理真内鬼，防窥开启时不渲染全员监控列表。</span>' +
            '</div>'
          : '<div class="spy-reveal-all-tasks">' +
              (lobbyState.players || []).filter(function(p) { return p.team === 'A' || p.team === 'B'; }).map(function(p) {
                var isSpyPlayer = (p.name === rv.team_a_spy_name || p.name === rv.team_b_spy_name);
                var tIdx = lobbyState.tasks && lobbyState.tasks[p.name];
                var tObj = getSpyTask(tIdx);
                var dotCls = p.team === 'A' ? 'dot-a' : 'dot-b';
                var botTag = (RT && RT.isBotPlayer(p)) ? ' <span class="rt-bot-badge" translate="no">BOT</span>' : '';
                return '<div class="spy-reveal-row' + (isSpyPlayer ? ' spy-revealed-spy' : '') + '">' +
                  '<span class="team-dot ' + dotCls + '"></span>' +
                  '<span class="spy-reveal-row-name">' + esc(p.name) + botTag + rankTagOf(p.name) + (isSpyPlayer ? ' <span class="spy-role-pill">真内鬼</span>' : '') + '</span>' +
                  agentPillByUid(p.user_id) +
                  '<span class="spy-reveal-row-task">' + (tObj ? esc(formatSpyTaskFull(tObj)) : '-') + '</span>' +
                '</div>';
              }).join('') +
            '</div>';

        return '<div class="ref-spy-grid">' + renderRefereeSpyCard('A') + renderRefereeSpyCard('B') + '</div>' +
          '<div class="spy-all-tasks-wrap">' +
            '<div class="spy-all-tasks-head">全员监控档案（含全部选手特工与任务，红框为真内鬼）</div>' +
            allPlayersMonitorHtml +
          '</div>';
      }

      // 将构建器挂载到内部引用，供“按住临时查看”原地替换 #refSecretStage（不销毁按住的按钮 DOM）
      window._buildRefSecretStageHtml = buildRefereeSecretStageHtml;

      var shieldStatusStrip = shielded
        ? '<div class="ref-shield-banner is-protected" id="refShieldBanner">' +
            '<strong>直播防窥保护已自动开启：</strong>内鬼身份、红框标记与未播报进度均已彻底隐藏。可长按上方「按住临时查看」（松手即遮），或确认已避开直播画面后点击「解锁常显」。切走标签页时将自动重新上锁。' +
          '</div>'
        : '<div class="ref-shield-banner is-exposed" id="refShieldBanner">' +
            '<strong>⚠️ 直播防窥当前已关闭（机密可见）：</strong>请确认本窗口未处于直播/共享屏幕画面中！完成查看或操作后请及时点击「立即重新遮盖」。' +
          '</div>';

      el.innerHTML = codeHtml +
        mapBannerPlaying +
        '<div class="js-vc-spy-stage-mount"></div>' +
        announcementsHtml +
        '<div class="spy-setup-card spy-dossier-shell spy-referee-console">' +
          '<div class="ref-console-head">' +
            '<div>' +
              '<div class="spy-kicker">LIVE OB // REFEREE GOD-VIEW CONSOLE</div>' +
              '<div class="ref-console-title">裁判上帝视角控制台</div>' +
            '</div>' +
            '<div class="ref-console-head-ops">' +
              (refereeStreamShield
                ? '<button type="button" class="btn-tac-sm ref-peek-btn" id="btnRefTempPeek" ' +
                    'onpointerdown="startRefereePeek(event)" ontouchstart="startRefereePeek(event)" ' +
                    'onpointerleave="endRefereePeek()" oncontextmenu="return false">' +
                    '按住临时查看' +
                  '</button>'
                : '') +
              '<button type="button" class="btn-tac-sm' + (refereeStreamShield ? ' ref-shield-active' : ' ref-shield-exposed') + '" onclick="toggleRefereeShield()">' +
                (refereeStreamShield ? '防窥已开启 · 解锁常显' : '机密可见 · 立即重新遮盖') +
              '</button>' +
              '<button type="button" class="btn-tac-sm" onclick="openRuleLibraryModal(\'penalty\')">查看局内处罚池</button>' +
            '</div>' +
          '</div>' +
          shieldStatusStrip +
          '<div class="ref-workflow-banner">' +
            '<strong>裁判播报流程：</strong>① ' + esc(getSpyRuleNote()) + ' → ② 观战确认内鬼完成任务后点击「确认完成 &amp; 抽惩罚」（此时不向选手剧透）→ ③ <strong>延迟 1 回合</strong>后点击「发布播报并复制话术」粘贴至游戏公屏，该队全员下回合连坐执行。' +
          '</div>' +
          '<div id="refSecretStage">' + buildRefereeSecretStageHtml(shielded) + '</div>' +
          '<div class="ref-console-footer">' +
            '<button type="button" class="btn-spy-mode btn-tac" onclick="lobbyRevealSpies()">赛后解密并揭晓内鬼</button>' +
            renderHostTransferInline() +
            '<button type="button" class="spy-setup-back" onclick="leaveLobbyRoom()">离开房间</button>' +
          '</div>' +
        '</div>' +
        rosterPanelHtml;
      return;
    }

    var myAgent = myUid ? agentsMap[myUid] : null;
    var myAgentStrip = (RT && myUid)
      ? '<div class="rt-my-agent-strip spy-playing-my-agent">' +
          '<div class="rt-my-agent-left">' +
            '<span class="rt-my-agent-label">我的本局特工</span>' +
            RT.renderAgentBadge(myAgent) +
          '</div>' +
          RT.renderPlayerPicker({
            scope: 'spy_playing',
            userId: myUid,
            teamKey: myTeam || '',
            agentEntry: myAgent,
            isSelf: true,
            onPoolChange: 'spySetPlayerPool',
            onRoll: 'spyRollPlayerAgent'
          }) +
        '</div>'
      : '';

    el.innerHTML = codeHtml +
      mapBannerPlaying +
      '<div class="js-vc-spy-stage-mount"></div>' +
      announcementsHtml +
      '<div class="spy-card-main">' +
      '<div class="spy-setup-card spy-dossier-shell spy-identity-dossier' + (isSpy ? ' is-impostor' : ' is-agent') + '">' +
      (isSpy
        ? '<div class="spy-card-body">' +
          '<div class="spy-card-stamp spy-stamp-danger">TOP SECRET // IMPOSTOR</div>' +
          '<div class="spy-dossier-role-title is-danger">你是本队隐藏内鬼</div>' +
          '<div class="spy-team-label ' + teamClass + '" style="display:inline-block;padding:4px 14px;font-size:13px;margin-bottom:14px;">' + teamLabel + '</div>' +
          (function() {
            var t = getSpyTask(myTaskIdx);
            return t ? '<div class="spy-task-card"><div class="spy-task-label">SECRET DIRECTIVE // 秘密任务</div><div class="spy-task-title">' + esc(t.title) + '</div><div class="spy-task-desc">' + esc(t.desc) + '</div><div class="spy-task-timing">生效时机：' + esc(getSpyRuleNote()) + '</div></div>' : '';
          })() +
          '<p class="spy-warning">注意隐蔽：完成任务后裁判将延迟 1 回合播报并触发全队下回合连坐惩罚；赛后仅揭晓身份。</p>' +
          '</div>'
        : '<div class="spy-card-body">' +
          '<div class="spy-card-stamp">AGENT CLEARANCE</div>' +
          '<div class="spy-dossier-role-title">你是普通阵营队员</div>' +
          '<div class="spy-team-label ' + teamClass + '" style="display:inline-block;padding:4px 14px;font-size:13px;margin-bottom:14px;">' + teamLabel + '</div>' +
          (function() {
            var t = getSpyTask(myTaskIdx);
            return t ? '<div class="spy-task-card"><div class="spy-task-label">FIELD CHALLENGE // 行动任务</div><div class="spy-task-title">' + esc(t.title) + '</div><div class="spy-task-desc">' + esc(t.desc) + '</div><div class="spy-task-timing">生效时机：' + esc(getSpyRuleNote()) + '</div></div>' : '';
          })() +
          '<p class="spy-hint">若裁判播报己方内鬼完成任务，全队需在下回合共同执行局内惩罚；留意异常表现，赛后统一揭晓。</p></div>') +
      myAgentStrip +
      (host ? '<div style="margin-top:20px;"><button type="button" class="btn-spy-mode btn-tac" onclick="lobbyRevealSpies()">解密并揭晓内鬼</button></div>' : '<p class="spy-sub-tip" style="margin-top:14px;">等待房主或裁判赛后统一揭晓结果...</p>') +
      renderHostTransferInline() +
      '<div style="margin-top:16px;"><button type="button" class="spy-setup-back" onclick="leaveLobbyRoom()">离开房间</button></div>' +
      '</div></div>' +
      rosterPanelHtml;
  }
}

// ========== 内鬼模式 Lobby：模拟假人 + 自动分队 + 成员移除 ==========
async function addLobbyBots(count) {
  if (!lobbyState || !isHost() || !lobbyRoomCode || lobbyBotBusy) return;
  lobbyBotBusy = true;
  renderSpyLobby();
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_add_bots', {
      p_code: lobbyRoomCode,
      p_count: count ? parseInt(count, 10) : null
    });
    if (res.error) throw res.error;
    if (res.data) lobbyState = res.data;
    window.showToast && window.showToast(count ? ('已添加 ' + count + ' 名模拟假人') : '已一键补满模拟假人至 10 人', 2000);
  } catch (e) {
    window.showToast && window.showToast('添加模拟假人失败: ' + (e.message || '未知错误'), 3000);
  } finally {
    lobbyBotBusy = false;
    renderSpyLobby();
  }
}

async function clearLobbyBots() {
  if (!lobbyState || !isHost() || !lobbyRoomCode || lobbyBotBusy) return;
  lobbyBotBusy = true;
  renderSpyLobby();
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_clear_bots', { p_code: lobbyRoomCode });
    if (res.error) throw res.error;
    if (res.data) lobbyState = res.data;
    window.showToast && window.showToast('已清除全部模拟假人', 2000);
  } catch (e) {
    window.showToast && window.showToast('清除假人失败: ' + (e.message || '未知错误'), 3000);
  } finally {
    lobbyBotBusy = false;
    renderSpyLobby();
  }
}

function editLobbyBot(userId) {
  if (!lobbyState || !isHost() || !lobbyRoomCode || !userId) return;
  var RT = window.RoomTactics;
  var target = (lobbyState.players || []).find(function(p) { return String(p.user_id || '') === String(userId); });
  if (!target || !RT || !RT.isBotPlayer(target) || typeof RT.openBotEditModal !== 'function') return;

  RT.openBotEditModal({
    moduleLabel: '内鬼模式',
    name: target.name,
    rank: target.rank || 5,
    onSave: async function(newName, newRank) {
      var sb = await getSupabase();
      var res = await sb.rpc('lobby_update_bot', {
        p_code: lobbyRoomCode,
        p_user_id: String(userId),
        p_name: newName,
        p_rank: parseInt(newRank, 10)
      });
      if (res.error) throw res.error;
      if (res.data) lobbyState = res.data;
      renderSpyLobby();
      var rkLabel = window.getRankName ? window.getRankName(newRank) : '';
      window.showToast && window.showToast('已更新模拟玩家「' + newName + '」' + (rkLabel ? '（' + rkLabel + '）' : ''), 2000);
    }
  });
}

async function autoAssignLobbyTeams(mode) {
  if (!lobbyState || !isHost() || !lobbyRoomCode) return;
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_auto_assign_teams', {
      p_code: lobbyRoomCode,
      p_mode: mode === 'rank' ? 'rank' : 'random'
    });
    if (res.error) throw res.error;
    if (res.data) lobbyState = res.data;
    renderSpyLobby();
    window.showToast && window.showToast(mode === 'rank' ? '已按段位平衡分配 A/B 队' : '已随机分配 A/B 队', 2000);
  } catch (e) {
    window.showToast && window.showToast('自动分队失败: ' + (e.message || '未知错误'), 3000);
  }
}

async function removeLobbyMember(userId, name) {
  if (!lobbyState || !isHost() || !lobbyRoomCode || !userId) return;
  var RT = window.RoomTactics;
  var isBot = RT && RT.isBotUserId(userId);
  if (!isBot && !confirm('确定要将「' + name + '」移出房间吗？')) return;
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_remove_player', { p_code: lobbyRoomCode, p_user_id: String(userId) });
    if (res.error) throw res.error;
    if (res.data) lobbyState = res.data.spy_state || res.data;
    renderSpyLobby();
    window.showToast && window.showToast('已移出「' + name + '」', 1800);
  } catch (e) {
    window.showToast && window.showToast('移出失败: ' + (e.message || '未知错误'), 2800);
  }
}

// ========== 内鬼模式 Lobby：随机地图 & 随机特工（全员同步）==========
async function applyLobbyTactics(action, payload, okMsg) {
  var RT = window.RoomTactics;
  if (!RT || !lobbyRoomCode || lobbyTacticsBusy) return;
  lobbyTacticsBusy = true;
  try {
    var updated = await RT.updateTactics(lobbyRoomCode, action, payload);
    if (updated) lobbyState = updated;
    renderSpyLobby();
    if (okMsg && window.showToast) window.showToast(okMsg, 2000);
  } catch (e) {
    window.showToast && window.showToast('操作失败: ' + (e.message || '未知错误'), 2800);
  } finally {
    lobbyTacticsBusy = false;
  }
}

async function spyDrawMap() {
  var RT = window.RoomTactics;
  if (!RT || !isHost()) { window.showToast && window.showToast('仅房主可随机选图', 2000); return; }
  var tactics = (lobbyState && lobbyState.tactics) || {};
  var picked = RT.pickRandomMap(tactics.banned || [], tactics.map ? tactics.map.en : null);
  if (picked.error) { window.showToast && window.showToast(picked.error, 2600); return; }
  await applyLobbyTactics('set_map', { map: picked.map }, '本局地图已锁定：' + picked.map.cn);
}

function spyToggleLobbyBanDrawer() {
  if (!window.RoomTactics || !isHost()) return;
  window.RoomTactics.toggleBanDrawer('spy_lobby');
  renderSpyLobby();
}

function spyTogglePlayingBanDrawer() {
  if (!window.RoomTactics || !isHost()) return;
  window.RoomTactics.toggleBanDrawer('spy_playing');
  renderSpyLobby();
}

async function spyToggleBanMap(mapEn) {
  if (!isHost()) return;
  var tactics = (lobbyState && lobbyState.tactics) || {};
  var banned = Array.isArray(tactics.banned) ? tactics.banned.slice() : [];
  var idx = banned.indexOf(mapEn);
  if (idx >= 0) banned.splice(idx, 1); else banned.push(mapEn);
  await applyLobbyTactics('set_map', { banned: banned });
}

async function spyResetBanMaps() {
  if (!isHost()) return;
  await applyLobbyTactics('set_map', { banned: [] }, '已重置地图禁用');
}

async function spyClearMap() {
  if (!isHost()) return;
  await applyLobbyTactics('set_map', { map: null }, '已清除本局地图');
}

function spySetPlayerPool(userId, pool) {
  if (!window.RoomTactics) return;
  var scope = (lobbyState && lobbyState.phase === 'playing') ? 'spy_playing' : 'spy_lobby';
  window.RoomTactics.setPlayerPool('spy_lobby', userId, pool);
  window.RoomTactics.setPlayerPool('spy_playing', userId, pool);
  window.RoomTactics.setPlayerPool(scope, userId, pool);
}

async function spyRollPlayerAgent(userId, teamKey) {
  var RT = window.RoomTactics;
  if (!RT || !lobbyState || !lobbyRoomCode) return;
  var myUid = (window._currentUser && window._currentUser.id) ? String(window._currentUser.id) : '';
  if (!isHost() && String(userId) !== myUid) {
    window.showToast && window.showToast('只能为自己随机特工', 2000);
    return;
  }
  var tactics = lobbyState.tactics || {};
  var agentsMap = tactics.agents || {};
  var curAgent = agentsMap[String(userId)] || null;
  var scope = lobbyState.phase === 'playing' ? 'spy_playing' : 'spy_lobby';
  var pool = RT.getPlayerPool(scope, userId, curAgent);

  var players = lobbyState.players || [];
  var targetPlayer = players.find(function(p) { return String(p.user_id) === String(userId); });
  var effTeam = teamKey || (targetPlayer && targetPlayer.team) || '';
  var teammateUsed = new Set();
  if (effTeam === 'A' || effTeam === 'B') {
    players.forEach(function(p) {
      var uid = String(p.user_id || '');
      if (p.team === effTeam && uid && uid !== String(userId) && agentsMap[uid] && agentsMap[uid].id) {
        teammateUsed.add(agentsMap[uid].id);
      }
    });
  }

  var picked = RT.pickSingleAgent(pool, teammateUsed, curAgent ? curAgent.id : null);
  if (picked.error) { window.showToast && window.showToast(picked.error, 2600); return; }
  var who = targetPlayer ? targetPlayer.name : '你';
  await applyLobbyTactics(
    'set_player_agent',
    { user_id: String(userId), agent: picked.agent, team_key: effTeam || null },
    who + ' 已抽中：' + picked.agent.cn + '（' + picked.agent.slot + '）'
  );
}

async function spyDrawTeamAgents(teamKey, mode) {
  var RT = window.RoomTactics;
  if (!RT || !lobbyState || !isHost()) { window.showToast && window.showToast('仅房主可一键为整队抽特工', 2000); return; }
  var players = lobbyState.players || [];
  var teamA = players.filter(function(p) { return p.team === 'A'; });
  var teamB = players.filter(function(p) { return p.team === 'B'; });
  var targets = teamKey === 'BOTH' ? ['A', 'B'] : [teamKey];
  var agentsPatch = {};
  var removeUids = [];
  var teamModesPatch = {};

  for (var i = 0; i < targets.length; i++) {
    var tk = targets[i];
    var arr = tk === 'A' ? teamA : teamB;
    if (!arr.length) continue;
    arr.forEach(function(p) { if (p.user_id) removeUids.push(String(p.user_id)); });
    var res = mode === 'standard5' ? RT.buildStandardFiveAgents(arr) : RT.buildFreeRandomAgents(arr);
    if (res.error) { window.showToast && window.showToast(res.error, 2400); return; }
    Object.assign(agentsPatch, res.agentsPatch);
    teamModesPatch[tk] = mode;
  }

  if (!Object.keys(agentsPatch).length) {
    window.showToast && window.showToast('请先将玩家分配至 A/B 队后再整队抽特工', 2400);
    return;
  }
  var labelTeam = teamKey === 'BOTH' ? '双队' : (teamKey + '队');
  var labelMode = mode === 'standard5' ? '标准 5 人位置组合' : '全池随机特工';
  await applyLobbyTactics(
    'set_team_agents',
    { agents_patch: agentsPatch, remove_uids: removeUids, team_modes_patch: teamModesPatch },
    labelTeam + '已锁定' + labelMode
  );
}

function spyDrawTeamAgentsStd5(teamKey) { spyDrawTeamAgents(teamKey, 'standard5'); }
function spyDrawTeamAgentsFree(teamKey) { spyDrawTeamAgents(teamKey, 'free'); }

async function spyClearTeamAgents(teamKey) {
  if (!lobbyState || !isHost()) return;
  if (teamKey === 'BOTH') {
    await applyLobbyTactics('clear_agents', {}, '已清空全部特工分配');
    return;
  }
  var arr = (lobbyState.players || []).filter(function(p) { return p.team === teamKey; });
  var removeUids = arr.map(function(p) { return String(p.user_id || ''); }).filter(Boolean);
  var teamModesPatch = {};
  teamModesPatch[teamKey] = '';
  await applyLobbyTactics(
    'set_team_agents',
    { agents_patch: {}, remove_uids: removeUids, team_modes_patch: teamModesPatch },
    '已清空 ' + teamKey + ' 队特工'
  );
}

async function updatePlayerTeam(name, team) {
  if (!lobbyState || !isHost() || !lobbyRoomCode) return;
  var target = (lobbyState.players || []).find(function(x) { return x.name === name; });
  if (!target || !target.user_id) return;
  try {
    var sb = await getSupabase();
    var result = await sb.rpc('lobby_set_player_team', {
      p_code: lobbyRoomCode, p_user_id: target.user_id, p_team: team
    });
    if (result.error) {
      window.showToast && window.showToast('分配失败: ' + (result.error.message || '未知错误'), 3000);
      return;
    }
    lobbyState = result.data;
    renderSpyLobby();
  } catch (e) { window.showToast && window.showToast('分配失败: ' + e.message, 3000); }
}

async function startLobbySpy() {
  if (!lobbyState || !isHost() || !lobbyRoomCode) return;
  var teamA = lobbyState.players.filter(function(p) { return p.team === 'A'; });
  var teamB = lobbyState.players.filter(function(p) { return p.team === 'B'; });
  if (!teamA.length || !teamB.length) { window.showToast && window.showToast('两队都需要有人', 2000); return; }
  try {
    var sb = await getSupabase();
    var result = await sb.rpc('lobby_start_spy', { p_code: lobbyRoomCode });
    if (result.error) {
      window.showToast && window.showToast('开始失败: ' + (result.error.message || '未知错误'), 3000);
      return;
    }
    // 分发成功后第一时间确保裁判台处于直播防窥遮罩状态，绝不在点击后瞬间明文露底
    resetRefereeShieldOnEnter();
    lobbyState = result.data;
    renderSpyLobby();
    // 内鬼身份已由服务端写入独立表，此刻立即确认自己是否内鬼
    refreshMyIdentity();
  } catch (e) { window.showToast && window.showToast('开始失败: ' + e.message, 3000); }
}

async function lobbyRevealSpies() {
  if (!lobbyState || (!isHost() && !isReferee()) || !lobbyRoomCode) return;
  if (!confirm('确定现在解密并揭晓全员内鬼身份吗？揭晓后所有选手都将立即看到真内鬼与任务！')) return;
  try {
    var sb = await getSupabase();
    var result = await sb.rpc('lobby_reveal_spy', { p_code: lobbyRoomCode });
    if (result.error) {
      window.showToast && window.showToast('揭晓失败: ' + (result.error.message || '未知错误'), 3000);
      return;
    }
    lobbyState = result.data;
    renderSpyLobby();
    // 揭晓后服务端已把内鬼姓名写回 spy_state，无需再查身份
    myIdentity = null;
  } catch (e) { window.showToast && window.showToast('揭晓失败: ' + e.message, 3000); }
}

// ========== 房主转让 & 裁判控场操作 ==========
async function transferLobbyHost(targetUid, targetName) {
  if (!lobbyState || !isHost() || !lobbyRoomCode || !targetUid) return;
  var label = targetName || '该成员';
  if (!confirm('确定将房主权限转让给「' + label + '」吗？转让后对方将接管房间发牌与控制权。')) return;
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_transfer_host', {
      p_code: lobbyRoomCode,
      p_target_user_id: String(targetUid)
    });
    if (res.error) throw res.error;
    if (res.data && res.data.spy_state) {
      lobbyState = res.data.spy_state;
      if (res.data.host_user_id) lobbyState.host_user_id = res.data.host_user_id;
    }
    renderSpyLobby();
    window.showToast && window.showToast('已将房主权限转让给「' + label + '」', 2400);
  } catch (e) {
    window.showToast && window.showToast('转让房主失败: ' + (e.message || '未知错误'), 3000);
  }
}

function transferHostFromSelect() {
  var sel = document.getElementById('spyTransferSelect');
  if (!sel || !sel.value) return;
  var opt = sel.options[sel.selectedIndex];
  var rawName = opt ? opt.textContent.replace(/（[^）]*）$/, '') : '';
  transferLobbyHost(sel.value, rawName);
}

async function execRefereeAction(teamKey, action, penalty, okMsg) {
  if (!lobbyRoomCode || !isReferee() || refereeActionBusy) return null;
  refereeActionBusy = true;
  renderSpyLobby();
  try {
    var sb = await getSupabase();
    var res = await sb.rpc('lobby_referee_action', {
      p_code: lobbyRoomCode,
      p_team: teamKey,
      p_action: action,
      p_penalty: penalty || null
    });
    if (res.error) throw res.error;
    if (res.data) {
      if (res.data.spy_state) lobbyState = res.data.spy_state;
      if (res.data.referee_view) {
        myIdentity = Object.assign({}, myIdentity || {}, {
          is_referee: true,
          referee_view: res.data.referee_view
        });
      }
    }
    if (okMsg && window.showToast) window.showToast(okMsg, 2600);
    return res.data || null;
  } catch (e) {
    window.showToast && window.showToast('裁判操作失败: ' + (e.message || '未知错误'), 3000);
    return null;
  } finally {
    refereeActionBusy = false;
    renderSpyLobby();
  }
}

async function refereeMarkDone(teamKey) {
  var pen = pickRandomPenalty('');
  await execRefereeAction(
    teamKey,
    'mark_done',
    pen,
    '已标记 ' + teamKey + ' 队内鬼完成并预抽惩罚（未向选手剧透，请延迟 1 回合再播报）'
  );
}

async function refereeRerollPenalty(teamKey) {
  var rv = myIdentity && myIdentity.referee_view;
  var curPen = rv ? (teamKey === 'A' ? rv.spy_a_penalty : rv.spy_b_penalty) : '';
  var pen = pickRandomPenalty(curPen || '');
  await execRefereeAction(teamKey, 'set_penalty', pen, '已重新抽取局内惩罚：' + pen);
}

async function refereeUnmarkDone(teamKey) {
  await execRefereeAction(teamKey, 'unmark_done', null, '已撤回 ' + teamKey + ' 队完成标记');
}

async function refereeAnnounce(teamKey) {
  var rv = myIdentity && myIdentity.referee_view;
  var pen = rv ? (teamKey === 'A' ? rv.spy_a_penalty : rv.spy_b_penalty) : '';
  if (!pen) pen = pickRandomPenalty('');
  var data = await execRefereeAction(teamKey, 'announce', pen, null);
  if (data) {
    var msg = buildBroadcastText(teamKey, pen);
    copyTextSafe(msg, '已发布局内公告并复制公屏话术，直接粘贴到游戏聊天框即可！');
  }
}

function refereeCopyBroadcast(teamKey) {
  var rv = myIdentity && myIdentity.referee_view;
  var pen = rv ? (teamKey === 'A' ? rv.spy_a_penalty : rv.spy_b_penalty) : '';
  if (!pen) { window.showToast && window.showToast('暂无可复制的播报话术', 2000); return; }
  copyTextSafe(buildBroadcastText(teamKey, pen), '游戏内播报话术已复制！');
}

function startRefereePeek(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  if (!refereeStreamShield || refereeTempPeek) return;
  refereeTempPeek = true;
  var stage = document.getElementById('refSecretStage');
  if (stage && typeof window._buildRefSecretStageHtml === 'function') {
    stage.innerHTML = window._buildRefSecretStageHtml(false);
  }
  var btn = document.getElementById('btnRefTempPeek');
  if (btn) btn.classList.add('is-peeking');
}

function endRefereePeek() {
  if (!refereeTempPeek) return;
  refereeTempPeek = false;
  var stage = document.getElementById('refSecretStage');
  if (stage && typeof window._buildRefSecretStageHtml === 'function') {
    stage.innerHTML = window._buildRefSecretStageHtml(isRefereeContentShielded());
  }
  var btn = document.getElementById('btnRefTempPeek');
  if (btn) btn.classList.remove('is-peeking');
}

function toggleRefereeShield() {
  if (refereeStreamShield) {
    if (!confirm('当前处于直播防窥保护中。\n确认已避开直播 / 共享屏幕画面并常显内鬼机密吗？（若只需扫一眼，可点「取消」后长按左侧「按住临时查看」）')) {
      return;
    }
    refereeStreamShield = false;
    refereeTempPeek = false;
  } else {
    refereeStreamShield = true;
    refereeTempPeek = false;
  }
  renderSpyLobby();
}

// 绑定全局安全回收：松手立即结束临时偷看；切到后台标签页时自动重新上锁防忘关
if (typeof window !== 'undefined' && !window.__spyRefShieldListenersBound) {
  window.__spyRefShieldListenersBound = true;
  ['pointerup', 'pointercancel', 'mouseup', 'touchend', 'touchcancel', 'blur'].forEach(function(evt) {
    window.addEventListener(evt, function() { endRefereePeek(); }, true);
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', function() {
      if (document.hidden && (!refereeStreamShield || refereeTempPeek)) {
        resetRefereeShieldOnEnter();
        if (lobbyState && lobbyState.phase === 'playing' && isReferee()) {
          renderSpyLobby();
        }
      }
    });
  }
}

async function resetLobbySpy() {
  if (!isHost() || !lobbyRoomCode) return;
  try {
    var sb = await getSupabase();
    var result = await sb.rpc('lobby_reset_spy', { p_code: lobbyRoomCode });
    if (result.error) {
      window.showToast && window.showToast('重置失败: ' + (result.error.message || '未知错误'), 3000);
      return;
    }
    resetRefereeShieldOnEnter();
    lobbyState = result.data;
    renderSpyLobby();
    // 重置后服务端已清空身份记录，本地也必须清，否则会残留上一局的内鬼身份
    myIdentity = null;
  } catch (e) { window.showToast && window.showToast('重置失败: ' + e.message, 3000); }
}

async function leaveLobbyRoom() {
  var code = lobbyRoomCode, uid = (window._currentUser && window._currentUser.id) || null;
  var wasHost = isHost();
  if (code && uid) {
    try {
      var sb = await getSupabase();
      var result = await sb.rpc('lobby_remove_player', { p_code: code, p_user_id: uid });
      if (!result.error && result.data) {
        // data = { spy_state, host_user_id, transferred }
        lobbyState = result.data.spy_state || result.data;
      }
    } catch (e) { /* 忽略 */ }
  }
  if (lobbyChannel) { lobbyChannel.unsubscribe(); lobbyChannel = null; }
  lobbyRoomCode = null; lobbyState = null; myIdentity = null;
  resetRefereeShieldOnEnter();
  if (window.voiceManager && typeof window.voiceManager.unbindRoomContext === 'function') {
    window.voiceManager.unbindRoomContext();
  }
  backToSpyEntry();
}

// ========== 入口工具 ==========
function backToSpyEntry() {
  ['spyStandaloneSetup','spyStandaloneGame','spyQuickRoomSetup','spyQuickRoomResult','spyJoinRoomPanel','spyLobbyView','spyJoinRoomView'].forEach(function(id) {
    var el = document.getElementById(id); if (el) el.style.display = 'none';
  });
  var entry = document.getElementById('spyStandaloneEntry'); if (entry) entry.style.display = '';
}

function showRoomCodeInput() {
  ['spyLobbyView','spyStandaloneGame','spyQuickRoomResult','spyQuickRoomSetup','spyStandaloneSetup'].forEach(function(id) {
    var el = document.getElementById(id); if (el) el.style.display = 'none';
  });
  var panel = document.getElementById('spyJoinRoomPanel'); if (panel) panel.style.display = '';
}

function showJoinRoomView() {
  ['spyStandaloneEntry','spyLobbyView','spyStandaloneGame','spyQuickRoomResult','spyQuickRoomSetup','spyStandaloneSetup'].forEach(function(id) {
    var el = document.getElementById(id); if (el) el.style.display = 'none';
  });
  var view = document.getElementById('spyJoinRoomView'); if (view) view.style.display = '';
  // 自动聚焦输入框
  setTimeout(function() { var i = document.getElementById('joinRoomCodeInput'); if (i) i.focus(); }, 100);
}

function hideRoomCodeInput() {
  var panel = document.getElementById('spyJoinRoomPanel'); if (panel) panel.style.display = 'none';
}

// ========== 暴露到 window ==========
window.initSpyMode = initSpyMode;
window.leaveSpyMode = leaveSpyMode;
window.assignSpies = assignSpies;
window.revealSpies = revealSpies;
window.backToSpyEntry = backToSpyEntry;
window.showRoomCodeInput = showRoomCodeInput;
window.hideRoomCodeInput = hideRoomCodeInput;
window.showJoinRoomView = showJoinRoomView;
window.createSpyLobby = createSpyLobby;
window.joinSpyLobby = joinSpyLobby;
window.updatePlayerTeam = updatePlayerTeam;
window.allowDrop = allowDrop;
window.handleDragLeave = handleDragLeave;
window.dragStart = dragStart;
window.handleDropTeam = handleDropTeam;
window.startLobbySpy = startLobbySpy;
window.lobbyRevealSpies = lobbyRevealSpies;
window.resetLobbySpy = resetLobbySpy;
window.leaveLobbyRoom = leaveLobbyRoom;
window.assignTeamFromCard = assignTeamFromCard;
window.addLobbyBots = addLobbyBots;
window.clearLobbyBots = clearLobbyBots;
window.editLobbyBot = editLobbyBot;
window.autoAssignLobbyTeams = autoAssignLobbyTeams;
window.removeLobbyMember = removeLobbyMember;
window.transferLobbyHost = transferLobbyHost;
window.transferHostFromSelect = transferHostFromSelect;
window.refereeMarkDone = refereeMarkDone;
window.refereeRerollPenalty = refereeRerollPenalty;
window.refereeUnmarkDone = refereeUnmarkDone;
window.refereeAnnounce = refereeAnnounce;
window.refereeCopyBroadcast = refereeCopyBroadcast;
window.toggleRefereeShield = toggleRefereeShield;
window.startRefereePeek = startRefereePeek;
window.endRefereePeek = endRefereePeek;
window.spyDrawMap = spyDrawMap;
window.spyToggleLobbyBanDrawer = spyToggleLobbyBanDrawer;
window.spyTogglePlayingBanDrawer = spyTogglePlayingBanDrawer;
window.spyToggleBanMap = spyToggleBanMap;
window.spyResetBanMaps = spyResetBanMaps;
window.spyClearMap = spyClearMap;
window.spySetPlayerPool = spySetPlayerPool;
window.spyRollPlayerAgent = spyRollPlayerAgent;
window.spyDrawTeamAgents = spyDrawTeamAgents;
window.spyDrawTeamAgentsStd5 = spyDrawTeamAgentsStd5;
window.spyDrawTeamAgentsFree = spyDrawTeamAgentsFree;
window.spyClearTeamAgents = spyClearTeamAgents;
window.bridgeDrawMap = bridgeDrawMap;
window.bridgeToggleBanDrawer = bridgeToggleBanDrawer;
window.bridgeToggleBanMap = bridgeToggleBanMap;
window.bridgeResetBanMaps = bridgeResetBanMaps;
window.bridgeClearMap = bridgeClearMap;
window.bridgeSetPlayerPool = bridgeSetPlayerPool;
window.bridgeRollPlayerAgent = bridgeRollPlayerAgent;

// 供 app.js 的 switchModule 在切走时退订内鬼 Lobby/桥接 Realtime 频道（遗留 #7）
window.cleanupSpyChannel = function() {
  if (lobbyChannel) { lobbyChannel.unsubscribe(); lobbyChannel = null; }
  if (spyChannel) { spyChannel.unsubscribe(); spyChannel = null; }
};

// 登出 / 换号时由 auth.js:handleSessionLost 统一调用。
// 退订两条路径的频道 + 清空全部身份缓存。cleanupSpyChannel 只退订不清状态，
// 若不额外清理，上一位用户的 lobbyState 会残留，导致下一位登录者进入同房间码时
// 渲染出上一位的内鬼面板（"你是内鬼！"闪现）。
window.resetSpyIdentity = function() {
  if (lobbyChannel) { lobbyChannel.unsubscribe(); lobbyChannel = null; }
  if (spyChannel) { spyChannel.unsubscribe(); spyChannel = null; }
  spyUserId = null; spyPlayerId = null; spyHostUserId = null; spyRoomCode = null;
  spyTeamA = []; spyTeamB = []; spyState = null;
  lobbyRoomCode = null; lobbyState = null;
  myIdentity = null;
  resetRefereeShieldOnEnter();
  if (window.voiceManager && typeof window.voiceManager.unbindRoomContext === 'function') {
    window.voiceManager.unbindRoomContext();
  }
};

// ========== V5.0 语音联动：桥接内鬼与独立内鬼房间同步 ==========
function syncBridgeVoiceContext(sitePhase) {
  if (!window.voiceManager || typeof window.voiceManager.bindRoomContext !== 'function') return;
  if (!spyRoomCode) return;
  window.voiceManager.bindRoomContext({
    source: 'teamsplit_spy',
    roomCode: spyRoomCode,
    hostUserId: spyHostUserId,
    userId: spyUserId || (window._currentUser && window._currentUser.id) || null,
    userName: window._currentUserDisplayName || '玩家',
    players: [],
    teamA: spyTeamA,
    teamB: spyTeamB,
    sitePhase: sitePhase || 'spy_init'
  });
  if (window.voiceUI && typeof window.voiceUI.syncExternalPlayerCards === 'function') {
    window.voiceUI.syncExternalPlayerCards(window.voiceManager.getStateSnapshot());
  }
}

function syncLobbyVoiceContext() {
  if (!window.voiceManager || typeof window.voiceManager.bindRoomContext !== 'function') return;
  if (!lobbyRoomCode || !lobbyState) {
    window.voiceManager.unbindRoomContext();
    return;
  }
  var phase = lobbyState.phase || 'lobby';
  var mappedSitePhase = 'waiting';
  if (phase === 'playing') mappedSitePhase = 'spy_playing';
  else if (phase === 'revealed') mappedSitePhase = 'spy_revealed';
  else if (phase === 'closed' || phase === 'done') mappedSitePhase = 'closed';

  window.voiceManager.bindRoomContext({
    source: 'spy_lobby',
    roomCode: lobbyRoomCode,
    hostUserId: lobbyState.host_user_id || null,
    userId: (window._currentUser && window._currentUser.id) || null,
    userName: window._currentUserDisplayName || '玩家',
    players: lobbyState.players || [],
    teamA: [],
    teamB: [],
    sitePhase: mappedSitePhase
  });
  if (window.voiceUI && typeof window.voiceUI.renderAll === 'function') {
    window.voiceUI.renderAll(window.voiceManager.getStateSnapshot());
  }
}

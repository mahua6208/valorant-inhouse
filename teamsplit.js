// ========== 内战分队模块 ==========
// 复用全局 Supabase 实例（与 auth.js / spy-mode.js 统一），
// 避免双实例导致的 session / 房主身份判定不一致
const supabase = await window._getSupabase();

let currentRoomCode = null;
let currentPlayerId = null;
let currentPlayerName = '';
let currentUserId = null;
let currentHostUserId = null;
let roomSubscription = null;
let isLeaving = false;
let currentPlayers = [];
let currentView = 'create';
let currentTeamA = [];
let currentTeamB = [];
let currentTactics = {};
let botOpPending = false;
let tacticsOpPending = false;

// ========== 身份获取 ==========
// localStorage 安全封装：Safari 无痕 / 禁用 Cookie 时会抛 SecurityError，
// 未兜底会让加入流程在写 localStorage 处直接失败
function lsSet(key, val) {
  try { localStorage.setItem(key, val); } catch (e) {}
}
function lsGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch (e) {}
}

// 权威源为 supabase session。历史问题：本模块曾缓存 currentUserId 且永不清空，
// 登出换号后会带着上一位用户的 id 去建房/加入（被 RLS 拒绝），并认领他人玩家行。
// 现每次从 session 读取，并在身份变化时清空全部派生状态。
async function getUserId() {
  let uid = null;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    uid = session?.user?.id || null;
  } catch (e) {}
  if (uid !== currentUserId) {
    // 身份变了（登录 / 换号 / 登出）：丢弃所有派生状态，避免跨账号残留
    currentUserId = uid;
    currentHostUserId = null;
    currentPlayerId = null;
    currentPlayerName = '';
    currentPlayers = [];
    currentRoomCode = null;
    currentTeamA = [];
    currentTeamB = [];
    currentTactics = {};
    currentView = 'create';
  }
  return currentUserId;
}

// ========== 工具函数 ==========
function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const array = new Uint32Array(6);
  crypto.getRandomValues(array);
  return Array.from(array, x => chars[x % chars.length]).join('');
}

function showTeamsplitView(view, skipAnim) {
  currentView = view;
  const createEl = document.getElementById('teamsplitCreate');
  const lobbyEl = document.getElementById('teamsplitLobby');
  const resultEl = document.getElementById('teamsplitResult');
  const spyEl = document.getElementById('teamsplitSpy');
  if (createEl) createEl.style.display = 'none';
  if (lobbyEl) lobbyEl.style.display = 'none';
  if (resultEl) { resultEl.style.display = 'none'; resultEl.classList.remove('slide-left','slide-right'); }
  if (spyEl) spyEl.style.display = 'none';
  if (view === 'create' && createEl) createEl.style.display = '';
  else if (view === 'lobby' && lobbyEl) {
    lobbyEl.style.display = '';
    renderLobbyTacticsMap();
  }
  else if (view === 'result' && resultEl) {
    resultEl.style.display = '';
    if (!skipAnim) {
      // 触发对决入场动画
      const teamA = resultEl.querySelector('.teamsplit-team:first-child');
      const teamB = resultEl.querySelector('.teamsplit-team:last-child');
      const vs = resultEl.querySelector('.teamsplit-vs');
      if (teamA) { teamA.classList.remove('slide-left'); void teamA.offsetWidth; teamA.classList.add('slide-left'); }
      if (teamB) { teamB.classList.remove('slide-right'); void teamB.offsetWidth; teamB.classList.add('slide-right'); }
      if (vs) { vs.classList.remove('animate-vs'); void vs.offsetWidth; vs.classList.add('animate-vs'); }
    }
  }
  else if (view === 'spy' && spyEl) {
    spyEl.style.display = '';
  }
}

// 转义 & " ' < > —— 覆盖文本节点与引号属性两种上下文。
// 原实现走 textContent → innerHTML 只转义 & < >；当前昵称仅出现在文本上下文故恰好安全，
// 但作为模块级通用工具，下一个使用者拼进 title="..." 就会立刻成为真漏洞。
// 同时修掉 null/undefined 被转成字符串 "null" 的问题。
function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function getRankName(rank) {
  const names = ['', '黑铁', '青铜', '白银', '黄金', '铂金', '钻石', '超凡', '神话', '赋能'];
  return names[rank] || '';
}

function getRankIcon(rank) {
  if (rank >= 1 && rank <= 9) return 'assets/ranks/' + rank + '.webp';
  const seasonUuid = window.VALORANT_SEASON_UUID || '03621f52-342b-cf4e-4f86-9350a49c6d04';
  const t = rank * 3;
  return VALORANT_API + '/competitivetiers/' + seasonUuid + '/' + t + '/smallicon.png';
}
window.getRankName = getRankName;
window.getRankIcon = getRankIcon;

function teamRow(p, idx, teamKey, animate) {
  const RT = window.RoomTactics;
  const pr = p.rank || 0;
  const rankIcon = pr ? '<img class="teamsplit-rank-icon" src="' + getRankIcon(pr) + '" alt="' + getRankName(pr) + '" title="' + getRankName(pr) + '" loading="lazy">' : '';
  const initial = escapeHtml((p.name || 'P').charAt(0).toUpperCase());
  const uid = String(p.user_id || '');
  const isSelf = !!currentUserId && uid === String(currentUserId);
  const isHost = isCurrentUserHost();
  const isBot = RT ? RT.isBotPlayer(p) : false;
  const agentsMap = (currentTactics && currentTactics.agents) || {};
  const agentEntry = uid ? agentsMap[uid] : null;
  const canPick = !!uid && (isHost || isSelf);

  const badgeHtml = RT ? RT.renderAgentBadge(agentEntry) : '';
  const pickerHtml = (RT && canPick)
    ? RT.renderPlayerPicker({
        scope: 'teamsplit',
        userId: uid,
        teamKey: teamKey || '',
        agentEntry: agentEntry,
        isSelf: isSelf,
        onPoolChange: 'tsSetPlayerPool',
        onRoll: 'tsRollPlayerAgent'
      })
    : '';

  const animStyle = animate ? ' style="animation-delay:' + (0.14 + (idx || 0) * 0.06) + 's;"' : '';
  const rowCls = 'teamsplit-player-row ts-tactics-row' + (isSelf ? ' is-self' : '') + (animate ? '' : ' no-anim');
  const selSwap = (window.voiceUI && typeof window.voiceUI.getSelectedSwapUid === 'function') ? window.voiceUI.getSelectedSwapUid() : null;
  const swapBtnHtml = (isHost && uid)
    ? '<button type="button" class="vc-swap-btn' + (selSwap === uid ? ' is-selected' : '') + '" title="点击选择两名队员手动互换阵营" onclick="window.voiceUI && window.voiceUI.handleSwapClick(\'' + escapeHtml(uid) + '\')">' +
        '<span>' + (selSwap === uid ? '待换' : '换队') + '</span>' +
      '</button>'
    : '';

  return (
    '<div class="' + rowCls + '" data-voice-uid="' + escapeHtml(uid) + '"' + animStyle + '>' +
      '<div class="ts-row-player">' +
        '<span class="ts-row-avatar">' + initial + '</span>' +
        rankIcon +
        '<div class="ts-row-identity">' +
          '<div class="ts-row-name-line">' +
            '<span class="ts-row-name">' + escapeHtml(p.name) + '</span>' +
            (isSelf ? '<span class="rt-self-badge">我</span>' : '') +
            (isBot ? '<span class="rt-bot-badge" translate="no">BOT</span>' : '') +
            '<span class="js-vc-card-badge-slot"></span>' +
          '</div>' +
          (pr ? '<span class="ts-row-rank-sub">' + getRankName(pr) + '</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="ts-row-tactics">' +
        badgeHtml +
        pickerHtml +
        swapBtnHtml +
      '</div>' +
    '</div>'
  );
}

function renderTeamSlots(teamArr, teamKey, animate) {
  const rows = [];
  const total = Math.max(5, teamArr.length);
  for (let i = 0; i < total; i++) {
    if (teamArr[i]) {
      rows.push(teamRow(teamArr[i], i, teamKey, animate));
    } else {
      rows.push(
        '<div class="teamsplit-player-row ts-row-empty">' +
          '<span class="ts-empty-idx">0' + (i + 1) + '</span>' +
          '<span class="ts-empty-label">空缺席位</span>' +
        '</div>'
      );
    }
  }
  return rows.join('');
}

function renderLobbyTacticsMap() {
  const box = document.getElementById('teamsplitLobbyMap');
  const RT = window.RoomTactics;
  if (!box || !RT) return;
  if (!currentRoomCode) { box.innerHTML = ''; return; }
  box.innerHTML = RT.renderMapBanner({
    tactics: currentTactics,
    isHost: isCurrentUserHost(),
    scope: 'teamsplit_lobby',
    compact: true,
    handlers: {
      draw: 'tsDrawMap',
      toggleBanDrawer: 'tsToggleLobbyBanDrawer',
      toggleBanMap: 'tsToggleBanMap',
      resetBan: 'tsResetBanMaps',
      clearMap: 'tsClearMap'
    }
  });
}

function renderTeamSplitResultView(animate) {
  const RT = window.RoomTactics;
  const isHost = isCurrentUserHost();
  const mapBox = document.getElementById('tsResultMapBox');
  if (mapBox && RT) {
    mapBox.innerHTML = RT.renderMapBanner({
      tactics: currentTactics,
      isHost: isHost,
      scope: 'teamsplit_result',
      compact: false,
      handlers: {
        draw: 'tsDrawMap',
        toggleBanDrawer: 'tsToggleResultBanDrawer',
        toggleBanMap: 'tsToggleBanMap',
        resetBan: 'tsResetBanMaps',
        clearMap: 'tsClearMap'
      }
    });
  }

  const agentsMap = (currentTactics && currentTactics.agents) || {};
  const teamModes = (currentTactics && currentTactics.team_modes) || {};
  const hasAnyAgent = Object.keys(agentsMap).length > 0;
  const hasTeamAAgent = currentTeamA.some(function(p) { return p.user_id && agentsMap[String(p.user_id)]; });
  const hasTeamBAgent = currentTeamB.some(function(p) { return p.user_id && agentsMap[String(p.user_id)]; });

  const globalBar = document.getElementById('tsGlobalTacticsBar');
  if (globalBar && RT) {
    globalBar.style.display = '';
    if (isHost) {
      globalBar.innerHTML =
        '<div class="rt-global-left">' +
          '<span class="rt-global-kicker" translate="no">AGENT RANDOMIZER</span>' +
          '<span class="rt-global-tip">每队支持「标准5人位置组合（一突+二突+先锋+控场者+哨卫）」或每位成员按类别单抽</span>' +
        '</div>' +
        '<div class="rt-global-actions">' +
          '<button type="button" class="rt-btn-primary" onclick="tsDrawTeamAgents(\'BOTH\',\'standard5\')">' + RT.CROWN_SVG + '<span>双队标准5人阵</span></button>' +
          '<button type="button" class="rt-btn-ghost" onclick="tsDrawTeamAgents(\'BOTH\',\'free\')">' + RT.DICE_SVG + '<span>双队全随机</span></button>' +
          (hasAnyAgent ? '<button type="button" class="rt-btn-ghost rt-btn-danger" onclick="tsClearTeamAgents(\'BOTH\')">清空特工</button>' : '') +
        '</div>';
    } else {
      globalBar.innerHTML =
        '<div class="rt-global-left">' +
          '<span class="rt-global-kicker" translate="no">AGENT RANDOMIZER</span>' +
          '<span class="rt-global-tip">在你的名字右侧选择位置类别即可单独随机特工，结果会实时同步给全房成员</span>' +
        '</div>';
    }
  }

  const barA = document.getElementById('teamAAgentBar');
  const barB = document.getElementById('teamBAgentBar');
  if (barA && RT) {
    barA.innerHTML = RT.renderTeamAgentToolbar({
      teamKey: 'A',
      isHost: isHost,
      teamSize: currentTeamA.length,
      teamMode: teamModes.A || '',
      hasAgents: hasTeamAAgent,
      onStd5: 'tsDrawTeamAgentsStd5',
      onFree: 'tsDrawTeamAgentsFree',
      onClear: 'tsClearTeamAgents'
    });
  }
  if (barB && RT) {
    barB.innerHTML = RT.renderTeamAgentToolbar({
      teamKey: 'B',
      isHost: isHost,
      teamSize: currentTeamB.length,
      teamMode: teamModes.B || '',
      hasAgents: hasTeamBAgent,
      onStd5: 'tsDrawTeamAgentsStd5',
      onFree: 'tsDrawTeamAgentsFree',
      onClear: 'tsClearTeamAgents'
    });
  }

  const ta = document.getElementById('teamAPlayers');
  const tb = document.getElementById('teamBPlayers');
  if (ta) ta.innerHTML = renderTeamSlots(currentTeamA, 'A', animate);
  if (tb) tb.innerHTML = renderTeamSlots(currentTeamB, 'B', animate);
  updateHostControls(isHost, currentPlayers.length || (currentTeamA.length + currentTeamB.length));
  syncTeamSplitVoiceContext();
}

// ========== UI 更新 ==========
function updatePlayerList(players) {
  const list = document.getElementById('playerList');
  const count = document.getElementById('playerCount');
  if (!list || !count) return;
  currentPlayers = players || [];
  const isHost = isCurrentUserHost();
  count.textContent = players.length;

  const slots = [];
  const totalSlots = Math.max(10, players.length);
  for (let i = 0; i < totalSlots; i++) {
    const p = players[i];
    if (p) {
      const RT = window.RoomTactics;
      const isBot = !!(RT && RT.isBotPlayer(p));
      const canEditBot = isHost && isBot;
      const cls = p.id === currentPlayerId ? ' self' : '';
      const hostBadge = p.user_id === currentHostUserId ? '<span class="teamsplit-host-badge">房主</span>' : '';
      const botBadge = isBot ? '<span class="rt-bot-badge" translate="no">BOT</span>' : '';
      const pRank = p.rank || 0;
      const rankIcon = pRank ? '<img class="teamsplit-rank-icon" src="' + getRankIcon(pRank) + '" alt="' + getRankName(pRank) + '" title="' + getRankName(pRank) + '" loading="lazy">' : '';
      const rankText = pRank ? '<span class="ts-slot-rank">' + getRankName(pRank) + '</span>' : '<span class="ts-slot-rank">未设段位</span>';
      const editBtn = canEditBot
        ? '<button type="button" class="teamsplit-edit-btn" data-pid="' + p.id + '" title="修改模拟玩家名字和段位" aria-label="修改模拟玩家">' + (RT.EDIT_SVG || '改') + '</button>'
        : '';
      const kickBtn = (isHost && p.id !== currentPlayerId)
        ? '<button type="button" class="teamsplit-kick-btn" data-pid="' + p.id + '" title="移出房间" aria-label="移出房间">&times;</button>'
        : '';
      const actionsHtml = (editBtn || kickBtn)
        ? '<div class="teamsplit-chip-actions">' + editBtn + kickBtn + '</div>'
        : '';
      const mainExtra = canEditBot
        ? ' is-bot-editable" data-edit-pid="' + p.id + '" role="button" tabindex="0" title="点击修改模拟玩家名字和段位"'
        : '"';
      slots.push(
        '<div class="teamsplit-player-chip' + cls + '" data-voice-uid="' + escapeHtml(String(p.user_id || '')) + '">' +
          '<span class="ts-slot-num">' + String(i + 1).padStart(2, '0') + '</span>' +
          rankIcon +
          '<div class="ts-slot-main' + mainExtra + '><div class="ts-slot-name">' + escapeHtml(p.name) + hostBadge + botBadge + '<span class="js-vc-card-badge-slot"></span></div>' + rankText + '</div>' +
          actionsHtml +
        '</div>'
      );
    } else {
      slots.push(
        '<div class="teamsplit-player-chip ts-slot-empty">' +
          '<span class="ts-slot-num">' + String(i + 1).padStart(2, '0') + '</span>' +
          '<span class="ts-empty-label">等待玩家加入...</span>' +
        '</div>'
      );
    }
  }
  list.innerHTML = slots.join('');
  list.style.display = '';
  list.style.alignItems = '';
  list.style.justifyContent = '';
  list.querySelectorAll('.teamsplit-edit-btn').forEach(function(btn) {
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      editTeamSplitBot(parseInt(this.dataset.pid, 10));
    });
  });
  list.querySelectorAll('.ts-slot-main.is-bot-editable').forEach(function(el) {
    el.addEventListener('click', function(e) {
      e.stopPropagation();
      editTeamSplitBot(parseInt(this.dataset.editPid, 10));
    });
  });
  list.querySelectorAll('.teamsplit-kick-btn').forEach(function(btn) {
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      const pid = parseInt(this.dataset.pid);
      const target = currentPlayers.find(function(p) { return p.id === pid; });
      if (target && confirm('确定要踢出「' + target.name + '」吗？')) {
        kickPlayer(pid);
      }
    });
  });
  updateHostControls(isHost, currentPlayers.length);
  updateBotBar(isHost);
  renderLobbyTacticsMap();
  syncTeamSplitVoiceContext();
}

function updateBotBar(isHost) {
  const bar = document.getElementById('teamsplitBotBar');
  if (!bar) return;
  if (!isHost || !currentRoomCode) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = '';
  const RT = window.RoomTactics;
  const botCount = currentPlayers.filter(function(p) { return RT && RT.isBotPlayer(p); }).length;
  const full = currentPlayers.length >= 10;
  const btnFull = document.getElementById('btnAddBotsFull');
  const btnOne = document.getElementById('btnAddOneBot');
  const btnClear = document.getElementById('btnClearBots');
  const hint = document.getElementById('teamsplitBotHint');
  if (btnFull) {
    btnFull.disabled = full || botOpPending;
    btnFull.textContent = full ? '大厅已满 10 人' : ('一键补满 10 人 (+' + (10 - currentPlayers.length) + ')');
  }
  if (btnOne) btnOne.disabled = full || botOpPending;
  if (btnClear) {
    btnClear.style.display = botCount > 0 ? '' : 'none';
    btnClear.disabled = botOpPending;
    btnClear.textContent = '清除假人 (' + botCount + ')';
  }
  if (hint) {
    hint.textContent = botCount > 0
      ? ('当前含 ' + botCount + ' 名模拟假人（点击假人名字或铅笔图标可改名/改段位），支持平衡分队与全流程')
      : '一键填充模拟假人用于测试分队与选人（支持自定义假人名字与段位）';
  }
}

function editTeamSplitBot(playerId) {
  if (!currentRoomCode || !isCurrentUserHost()) return;
  const target = currentPlayers.find(function(p) { return String(p.id) === String(playerId); });
  const RT = window.RoomTactics;
  if (!target || !RT || !RT.isBotPlayer(target) || typeof RT.openBotEditModal !== 'function') return;

  RT.openBotEditModal({
    moduleLabel: '内战分队',
    name: target.name,
    rank: target.rank || 5,
    onSave: async function(newName, newRank) {
      const res = await supabase.rpc('teamsplit_update_bot', {
        p_room_code: currentRoomCode,
        p_player_id: parseInt(target.id, 10),
        p_name: newName,
        p_rank: parseInt(newRank, 10)
      });
      if (res.error) throw res.error;
      if (Array.isArray(res.data)) updatePlayerList(res.data);
      else await refreshPlayers();
      showToast('已更新模拟玩家「' + newName + '」（' + getRankName(newRank) + '）', 2000);
    }
  });
}

async function addTeamSplitBots(count) {
  if (!currentRoomCode || !isCurrentUserHost() || botOpPending) return;
  botOpPending = true;
  updateBotBar(true);
  try {
    const res = await supabase.rpc('teamsplit_add_bots', {
      p_room_code: currentRoomCode,
      p_count: count ? parseInt(count, 10) : null
    });
    if (res.error) throw res.error;
    if (Array.isArray(res.data)) updatePlayerList(res.data);
    else await refreshPlayers();
    showToast(count ? ('已添加 ' + count + ' 名模拟假人') : '已一键补满模拟假人至 10 人', 2000);
  } catch (e) {
    showToast('添加模拟假人失败: ' + (e.message || '未知错误'), 3000);
  } finally {
    botOpPending = false;
    updateBotBar(isCurrentUserHost());
  }
}

async function clearTeamSplitBots() {
  if (!currentRoomCode || !isCurrentUserHost() || botOpPending) return;
  botOpPending = true;
  updateBotBar(true);
  try {
    const res = await supabase.rpc('teamsplit_clear_bots', { p_room_code: currentRoomCode });
    if (res.error) throw res.error;
    if (Array.isArray(res.data)) updatePlayerList(res.data);
    else await refreshPlayers();
    showToast('已清除全部模拟假人', 2000);
  } catch (e) {
    showToast('清除假人失败: ' + (e.message || '未知错误'), 3000);
  } finally {
    botOpPending = false;
    updateBotBar(isCurrentUserHost());
  }
}

function isCurrentUserHost() {
  return !!currentUserId && currentUserId === currentHostUserId;
}

function updateHostControls(isHost, playerCount) {
  const rankBtn = document.getElementById('btnDoSplitRank');
  const randomBtn = document.getElementById('btnDoSplitRandom');
  if (rankBtn) {
    rankBtn.disabled = playerCount < 2 || !isHost;
    rankBtn.textContent = isHost ? '段位平衡分队' : '仅房主可分队';
  }
  if (randomBtn) {
    randomBtn.disabled = playerCount < 2 || !isHost;
    randomBtn.textContent = isHost ? '完全随机分队' : '仅房主可分队';
  }
  const resetBtn = document.getElementById('btnResetSplit');
  if (resetBtn) resetBtn.disabled = !isHost;
  const dissolveBtn = document.getElementById('btnDissolveRoom');
  if (dissolveBtn) dissolveBtn.style.display = isHost ? '' : 'none';
  const dissolveLobbyBtn = document.getElementById('btnDissolveLobbyRoom');
  if (dissolveLobbyBtn) dissolveLobbyBtn.style.display = isHost ? '' : 'none';
  const hostHint = document.getElementById('teamsplitHostHint');
  if (hostHint) {
    if (!currentPlayerId) hostHint.textContent = '加入后可查看房主权限';
    else hostHint.textContent = isHost ? '你是房主，可以开始或重新分队' : '仅房主可以开始或重新分队';
  }
}

async function cleanupOldRooms() {
  try {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const oldDone = await supabase.from('rooms').select('code').eq('status', 'done').lt('created_at', oneDayAgo);
    if (oldDone.data && oldDone.data.length > 0) {
      const doneCodes = oldDone.data.map(function(r) { return r.code; });
      await supabase.from('players').delete().in('room_code', doneCodes);
      await supabase.from('rooms').delete().in('code', doneCodes);
    }
    const oldWaiting = await supabase.from('rooms').select('code').eq('status', 'waiting').lt('created_at', twoHoursAgo);
    if (oldWaiting.data && oldWaiting.data.length > 0) {
      const waitingCodes = oldWaiting.data.map(function(r) { return r.code; });
      await supabase.from('players').delete().in('room_code', waitingCodes);
      await supabase.from('rooms').delete().in('code', waitingCodes);
    }
    // 清理过期 Lobby 房间（>2h）
    const oldLobby = await supabase.from('rooms').select('code').eq('status', 'lobby').lt('created_at', twoHoursAgo);
    if (oldLobby.data && oldLobby.data.length > 0) {
      const lobbyCodes = oldLobby.data.map(function(r) { return r.code; });
      await supabase.from('rooms').delete().in('code', lobbyCodes);
    }
  } catch (e) {}
}

async function createRoom() {
  const code = generateRoomCode();
  try {
    const userId = await getUserId();
    if (!userId) throw new Error('身份初始化失败，请刷新重试');
    const insertData = { code: code, status: 'waiting', host_user_id: userId };
    const result = await supabase.from('rooms').insert(insertData).select().single();
    if (result.error) throw result.error;
    currentRoomCode = code;
    currentPlayers = [];
    currentTeamA = [];
    currentTeamB = [];
    currentTactics = {};
    currentHostUserId = userId;
    const codeDisplay = document.getElementById('roomCodeDisplay');
    codeDisplay.textContent = code;
    codeDisplay.style.cursor = 'pointer';
    codeDisplay.title = '点击复制房间码';
    showTeamsplitView('lobby');
    updatePlayerList([]);
    subscribeToRoom(code);
    // 房主自动加入，并主动拉取最新列表
    // （避免房主自己的 INSERT 实时事件与订阅建立竞态，导致房主不在列表中、无法分队）
    await autoJoinLobby();
    await refreshPlayers();
  } catch (e) {
    showToast('创建房间失败: ' + e.message, 3000);
  }
}

async function joinRoom() {
  const raw = document.getElementById('roomCodeInput').value.trim().toUpperCase();
  const code = raw.replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (!code) { showToast('请输入有效的房间码', 2000); return; }
  try {
    await getUserId();
    const result = await supabase.from('rooms').select('*').eq('code', code).eq('status', 'waiting').single();
    if (result.error || !result.data) throw new Error('房间不存在或已开始');
    currentRoomCode = code;
    currentHostUserId = result.data.host_user_id || null;
    currentTactics = (result.data.spy_state && result.data.spy_state.tactics) || {};
    currentTeamA = [];
    currentTeamB = [];
    const codeDisplay = document.getElementById('roomCodeDisplay');
    codeDisplay.textContent = code;
    codeDisplay.style.cursor = 'pointer';
    codeDisplay.title = '点击复制房间码';
    showTeamsplitView('lobby');
    subscribeToRoom(code);
    await refreshPlayers();
    // 尝试恢复之前的身份
    var autoJoined = await tryAutoJoin(code);
    if (!autoJoined) autoJoinLobby();
  } catch (e) {
    showToast('加入房间失败: ' + e.message, 3000);
  }
}

async function autoJoinLobby() {
  var name = window._currentUserDisplayName;
  if (!name || name === '玩家') { showToast('请先登录', 2000); return; }
  if (!currentRoomCode || currentPlayerId) return;
  if (currentPlayers && currentPlayers.length >= 10) { showToast('房间已满（最多10人）', 2000); return; }
  var rank = window._currentUserRank || 0;
  var rankSel = document.getElementById('playerRankSelect');
  if (!rank && rankSel && rankSel.value) {
    rank = parseInt(rankSel.value, 10);
    // 必须检查 error：updateUser 不抛异常，此前 catch 是死代码，
    // 失败时仍写 window._currentUserRank，把失败伪装成成功。
    // 且需经 setCurrentUserRank 回写 auth.js 的 currentUser，
    // 否则下一次 syncCurrentUser() 会用旧 user_metadata 把段位回滚为 0。
    const { error: rankErr } = await supabase.auth.updateUser({ data: { rank: rank } });
    if (rankErr) {
      console.warn('[teamsplit] 段位保存失败', rankErr);
      showToast('段位保存失败，仅本次生效', 2500);
    } else if (window.setCurrentUserRank) {
      window.setCurrentUserRank(rank);
    } else {
      window._currentUserRank = rank;
    }
  }
  if (!rank) { if (rankSel) rankSel.style.display = ''; showToast('请选择你的段位', 2000); return; }
  if (rank < 1 || rank > 9) { showToast('段位无效', 2000); return; }
  try {
    var userId = await getUserId();
    if (!userId) { showToast('请先登录', 2000); return; }
    // 恢复身份：只能认领「user_id 等于自己」的行。
    // 历史缺陷：此前只按昵称查重并直接认领第一条命中，未比对 user_id，
    // 任何用他人昵称加入的用户都会抢走对方的玩家行（冒名顶替）。
    var mine = await supabase.from('players').select('id,name')
      .eq('room_code', currentRoomCode).eq('user_id', userId).limit(1);
    if (mine.data && mine.data.length > 0) {
      currentPlayerId = mine.data[0].id;
      lsSet('ts_player_' + currentRoomCode, currentPlayerId);
      lsSet('ts_player_name', name);
      lsSet('ts_player_rank', String(rank));
      currentPlayerName = name;
      if (rankSel) { rankSel.value = ''; rankSel.style.display = 'none'; }
      showToast('已恢复身份', 2000);
      return;
    }
    // 同名但不是自己：明确拒绝，不认领他人行
    var sameName = await supabase.from('players').select('id')
      .eq('room_code', currentRoomCode).ilike('name', name).limit(1);
    if (sameName.data && sameName.data.length > 0) {
      showToast('昵称「' + name + '」已被占用，请先修改昵称', 3000);
      return;
    }
    var insertData = { room_code: currentRoomCode, name: name, rank: rank, user_id: userId };
    var insertResult = await supabase.from('players').insert(insertData).select().single();
    if (insertResult.error) throw insertResult.error;
    currentPlayerId = insertResult.data.id;
    lsSet('ts_player_' + currentRoomCode, currentPlayerId);
    lsSet('ts_player_name', name);
    lsSet('ts_player_rank', String(rank));
    currentPlayerName = name;
    if (rankSel) { rankSel.value = ''; rankSel.style.display = 'none'; }
    showToast('已加入分队', 2000);
  } catch (e) { showToast('加入失败: ' + e.message, 3000); }
}

async function joinLobby() {
  var name = document.getElementById('playerNameInput').value.trim();
  if (!name) name = window._currentUserDisplayName || '';
  if (!name || name === '玩家') { showToast('请输入你的名字', 2000); return; }
  if (!currentRoomCode) return;
  if (currentPlayerId) { showToast('你已经在房间中了', 2000); return; }
  if (currentPlayers && currentPlayers.length >= 10) { showToast('房间已满（最多10人）', 2000); return; }
  try {
    const roomCheck = await supabase.from('rooms').select('status').eq('code', currentRoomCode).single();
    if (roomCheck.data && roomCheck.data.status === 'done') {
      showToast('该房间已分队完毕，请创建或加入其他房间', 3000);
      return;
    }
  } catch (e) {}
  const rankSel = document.getElementById('playerRankSelect');
  let rank = window._currentUserRank || 0;
  if (!rank && rankSel && rankSel.value) {
    rank = parseInt(rankSel.value, 10);
    // 必须检查 error：updateUser 不抛异常，此前 catch 是死代码，
    // 失败时仍写 window._currentUserRank，把失败伪装成成功。
    // 且需经 setCurrentUserRank 回写 auth.js 的 currentUser，
    // 否则下一次 syncCurrentUser() 会用旧 user_metadata 把段位回滚为 0。
    const { error: rankErr } = await supabase.auth.updateUser({ data: { rank: rank } });
    if (rankErr) {
      console.warn('[teamsplit] 段位保存失败', rankErr);
      showToast('段位保存失败，仅本次生效', 2500);
    } else if (window.setCurrentUserRank) {
      window.setCurrentUserRank(rank);
    } else {
      window._currentUserRank = rank;
    }
  }
  if (!rank) { if (rankSel) rankSel.style.display = ''; showToast('请选择你的段位', 2000); return; }
  if (rank < 1 || rank > 9) { showToast('段位无效', 2000); return; }
  try {
    const userId = await getUserId();
    const savedId = lsGet('ts_player_' + currentRoomCode);
    let dupQuery = supabase.from('players').select('id,name').eq('room_code', currentRoomCode).ilike('name', name);
    if (savedId) dupQuery = dupQuery.neq('id', savedId);
    const dupResult = await dupQuery;
    if (dupResult.data && dupResult.data.length > 0) {
      showToast('名字「' + dupResult.data[0].name + '」已被使用，换一个吧', 3000);
      return;
    }
    const insertData = { room_code: currentRoomCode, name: name, rank: rank };
    if (userId) insertData.user_id = userId;
    var insertResult = await supabase.from('players').insert(insertData).select().single();
    if (insertResult.error) throw insertResult.error;
    currentPlayerId = insertResult.data.id;
    lsSet('ts_player_' + currentRoomCode, currentPlayerId);
    lsSet('ts_player_name', name);
    lsSet('ts_player_rank', rank);
    currentPlayerName = name;
    document.getElementById('playerNameInput').value = '';
    if (rankSel) { rankSel.value = ''; rankSel.style.display = 'none'; }
    showToast('已加入分队', 2000);
  } catch (e) {
    showToast('加入失败: ' + e.message, 3000);
  }
}

async function tryAutoJoin(code) {
  const userId = await getUserId();
  if (!userId) return false;
  try {
    const result = await supabase.from('players').select('*').eq('user_id', userId).eq('room_code', code).single();
    if (result.error || !result.data) {
      return false;
    }
    currentPlayerId = result.data.id;
    currentPlayerName = result.data.name;
    return true;
  } catch (e) {
    return false;
  }
}

function subscribeToRoom(code, onReady) {
  if (roomSubscription) roomSubscription.unsubscribe();
  roomSubscription = supabase.channel('room_' + code)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'players', filter: 'room_code=eq.' + code }, function(payload) {
      handlePlayersChanged(payload);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms', filter: 'code=eq.' + code }, function(payload) {
      handleRoomChanged(payload);
    })
    // 广播：被房主踢出（房主踢人时主动发送，文案明确区分"被踢"与"自己离开"）
    .on('broadcast', { event: 'player_kicked' }, function(payload) {
      const name = (payload && payload.payload && payload.payload.name) || (payload && payload.name) || '';
      if (name && name !== currentPlayerName) {
        showToast('「' + name + '」已被房主踢出房间', 2500);
      }
    })
    // 广播：主动离开房间
    .on('broadcast', { event: 'player_left' }, function(payload) {
      const name = (payload && payload.payload && payload.payload.name) || (payload && payload.name) || '';
      if (name && name !== currentPlayerName) {
        showToast('「' + name + '」已离开房间', 2000);
      }
    })
    // 广播：房主解散房间（全员关闭语音并回到创建页）
    .on('broadcast', { event: 'room_dissolved' }, function() {
      if (window.voiceManager && typeof window.voiceManager.unbindRoomContext === 'function') {
        window.voiceManager.unbindRoomContext();
      }
      if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
      if (currentRoomCode) lsRemove('ts_player_' + currentRoomCode);
      lsRemove('ts_current_room');
      lsRemove('ts_spy_teams');
      lsRemove('ts_last_result');
      currentRoomCode = null;
      currentPlayerId = null;
      currentPlayers = [];
      currentTeamA = [];
      currentTeamB = [];
      currentTactics = {};
      showTeamsplitView('create');
      showToast('房主已解散该房间，语音连接已全部释放', 3000);
    })
    .subscribe(function(status) {
      if (status === 'SUBSCRIBED' && onReady) onReady();
    });
}

async function refreshPlayers() {
  if (!currentRoomCode) return;
  try {
    const result = await supabase.from('players').select('*').eq('room_code', currentRoomCode).order('created_at');
    if (result.data) updatePlayerList(result.data);
  } catch (e) {}
}

function handlePlayersChanged(payload) {
  if (!currentRoomCode) return;
  if (!payload || !payload.eventType) { refreshPlayers(); return; }
  try {
    const event = payload.eventType;
    const newRow = payload.new;
    const oldRow = payload.old || {};

    if (event === 'INSERT') {
      if (!currentPlayers.some(function(p) { return p.id === newRow.id; })) {
        currentPlayers.push(newRow);
        currentPlayers.sort(function(a, b) { return new Date(a.created_at) - new Date(b.created_at); });
        updatePlayerList(currentPlayers);
      }
    } else if (event === 'UPDATE') {
      const idx = currentPlayers.findIndex(function(p) { return p.id === newRow.id; });
      if (idx >= 0) {
        currentPlayers[idx] = newRow;
        updatePlayerList(currentPlayers);
      } else {
        refreshPlayers();
      }
    } else if (event === 'DELETE') {
      currentPlayers = currentPlayers.filter(function(p) { return p.id !== oldRow.id; });
      updatePlayerList(currentPlayers);
      // 踢出/离开的文字提示统一由 player_kicked / player_left 广播处理；
      // 此处仅处理"被踢者本人"的专属提示（广播不会回显给发起方，被踢者靠这里兜底）
      if (currentPlayerId && oldRow.id === currentPlayerId) {
        showToast('\u4f60\u5df2\u88ab\u623f\u4e3b\u79fb\u51fa\u623f\u95f4', 3000);
        if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
        if (currentRoomCode) lsRemove('ts_player_' + currentRoomCode);
        currentRoomCode = null;
        currentPlayerId = null;
        // 注意：此处不清 currentPlayerName。被踢者已退订频道，不会再收到任何广播；
        // 保留它可让 player_kicked 广播守卫稳定跳过被踢者本人，避免事件乱序时重复弹窗。
        showTeamsplitView('create');
      }
    }
  } catch (e) {
    refreshPlayers();
  }
}

function handleRoomChanged(payload) {
  if (!currentRoomCode) return;
  const newRow = (payload && payload.new) ? payload.new : {};
  const state = newRow.spy_state || {};
  if (state.tactics) {
    currentTactics = state.tactics;
  }
  if (newRow.status === 'done') {
    const split = state.split;
    if (split && split.teamA && split.teamB) {
      currentTeamA = split.teamA;
      currentTeamB = split.teamB;
      lsSet('ts_spy_teams', JSON.stringify({ roomCode: currentRoomCode, teamA: split.teamA, teamB: split.teamB }));
      if (currentView === 'result') {
        // 已在结果页：静默局部刷新地图/特工，不重播入场动画
        renderTeamSplitResultView(false);
      } else if (currentView === 'spy') {
        // 已在桥接内鬼页：由 spy-mode 负责渲染桥接视图
      } else if (!isCurrentUserHost()) {
        renderTeamSplitResultView(true);
        showTeamsplitView('result');
      }
    }
  } else if (newRow.status === 'waiting') {
    if (currentView === 'lobby') {
      renderLobbyTacticsMap();
    } else if (!isCurrentUserHost()) {
      showTeamsplitView('lobby');
      refreshPlayers();
    }
  }
}

async function doSplit(mode) {
  if (!currentRoomCode) return;
  try {
    if (!currentPlayers || currentPlayers.length < 2) { showToast('至少需要2人', 2000); return; }
    if (!isCurrentUserHost()) { showToast('只有房主可以开始分队', 2000); return; }
    const rankBtn = document.getElementById('btnDoSplitRank');
    const randomBtn = document.getElementById('btnDoSplitRandom');
    if (rankBtn) rankBtn.disabled = true;
    if (randomBtn) randomBtn.disabled = true;
    if (!mode) mode = 'rank';
    const players = currentPlayers.slice();
    if (mode === 'random') {
      for (let i = players.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = players[i]; players[i] = players[j]; players[j] = tmp;
      }
    } else {
      players.sort(function(a, b) { return (b.rank || 0) - (a.rank || 0); });
    }
    const teamA = [], teamB = [];
    let sumA = 0, sumB = 0;
    if (mode === 'random') {
      for (let i = 0; i < players.length; i++) {
        if (teamA.length <= teamB.length) teamA.push(players[i]);
        else teamB.push(players[i]);
      }
    } else {
      // 段位分队：人数优先、段位次之。
      // 历史缺陷：原实现只比较段位和（sumA <= sumB），完全没有人数约束，
      // 实测「1 名赋能 + 5 名黑铁」会分出 1 vs 5；且 rank=0（新用户默认无段位）
      // 因 sumB += 0 永不增长，导致所有未设段位者被塞进同一队。
      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        const r = p.rank || 0;
        const diff = teamA.length - teamB.length;
        // 人数差 > 1：强制补人少的一边；人数相等：比段位和；人数差 == 1：比段位和
        if (diff > 0) { teamB.push(p); sumB += r; }
        else if (diff < 0) { teamA.push(p); sumA += r; }
        else if (sumA <= sumB) { teamA.push(p); sumA += r; }
        else { teamB.push(p); sumB += r; }
      }
    }
    // 顺序：先落库成功，再切视图 / 写 localStorage。
    // 历史缺陷：先渲染后落库且不检查 update 返回值（supabase-js 不抛异常，
    // 失败只填 error），失败时房主本地已进结果页并禁用按钮，服务端仍是 waiting
    // → 其他玩家永远看不到结果，房间继续接人，而房主按钮已禁用无法重试。
    // 合并式写入：先取当前 spy_state，仅用 split 字段覆盖，保住开内鬼后写入的
    // phase/teams/tasks，避免「分队→开内鬼→重新分队」把内鬼状态整体抹掉（P1-h）。
    const { data: curState, error: selErr } = await supabase.from('rooms')
      .select('spy_state').eq('code', currentRoomCode).single();
    if (selErr) throw selErr;
    const baseState = (curState && curState.spy_state) || {};
    // 保留大厅中已经抽好的地图与 Ban 图，但重新分队后重置特工分配避免跨队撞英雄
    const prevTactics = baseState.tactics || currentTactics || {};
    const nextTactics = Object.assign({}, prevTactics, { agents: {}, team_modes: {} });
    const merged = Object.assign({}, baseState, {
      split: { teamA: teamA, teamB: teamB },
      tactics: nextTactics
    });
    const { error: splitErr } = await supabase.from('rooms')
      .update({ status: 'done', spy_state: merged })
      .eq('code', currentRoomCode);
    if (splitErr) throw splitErr;

    currentTeamA = teamA;
    currentTeamB = teamB;
    currentTactics = nextTactics;
    const ta = document.getElementById('teamAPlayers');
    const tb = document.getElementById('teamBPlayers');
    if (!ta || !tb) throw new Error('页面未就绪，请刷新重试');
    renderTeamSplitResultView(true);
    showTeamsplitView('result');
    lsSet('ts_last_result', JSON.stringify({ roomCode: currentRoomCode, teamA: teamA, teamB: teamB }));
    lsSet('ts_spy_teams', JSON.stringify({ roomCode: currentRoomCode, teamA: teamA, teamB: teamB }));
  } catch (e) {
    // 失败必须恢复按钮，否则房主被永久禁用
    updateHostControls(isCurrentUserHost(), currentPlayers.length);
    showToast('分队失败: ' + (e.message || '未知错误'), 3000);
  }
}

async function resetSplit() {
  if (!currentRoomCode) return;
  try {
    const players = currentPlayers;
    if (!isCurrentUserHost()) { showToast('只有房主可以重新分队', 2000); return; }
    const { error: resetErr } = await supabase.from('rooms').update({ status: 'waiting' }).eq('code', currentRoomCode);
    if (resetErr) throw resetErr;
    showTeamsplitView('lobby');
    updatePlayerList(players);
  } catch (e) {
    showToast('重新分队失败: ' + (e.message || '未知错误'), 3000);
  }
}

async function kickPlayer(playerId) {
  if (!currentRoomCode) return;
  try {
    const target = currentPlayers.find(function(p) { return String(p.id) === String(playerId); });
    const targetName = target ? target.name : '';
    // 先广播「被房主踢出」，再删除行；其余客户端据此显示明确的踢人提示
    if (roomSubscription && targetName) {
      try {
        await roomSubscription.send({
          type: 'broadcast',
          event: 'player_kicked',
          payload: { name: targetName }
        });
      } catch (e) {}
    }
    // 使用 security definer RPC 踢人（严格校验房主身份）
    const { error } = await supabase.rpc('kick_player', { p_room_code: currentRoomCode, p_player_id: parseInt(playerId) });
    if (error) throw error;
    showToast('已将该玩家移出房间', 2000);
    refreshPlayers();
  } catch (e) {
    showToast('踢人失败: ' + e.message, 3000);
  }
}

async function leaveRoom() {
  isLeaving = true;
  // 房主判定必须与 isCurrentUserHost() 同源（读 currentUserId）。
  // 历史缺陷：此处读 window._currentUser，而 UI 显示与此处读的是两个不同副本，
  // 登出/ 换号时二者不一致，房主会被误当普通成员而删掉自己的 players 行。
  const isHost = isCurrentUserHost();
  // 普通成员离开：先广播「X 已离开」（必须在退订前发送，否则其余客户端收不到），再退订并删除自己行
  if (currentRoomCode && !isHost && currentPlayerId && roomSubscription && currentPlayerName) {
    try {
      await roomSubscription.send({
        type: 'broadcast',
        event: 'player_left',
        payload: { name: currentPlayerName }
      });
    } catch (e) {}
  }
  if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
  if (currentRoomCode && !isHost && currentPlayerId) {
    // 普通成员离开：从服务器移除自己（释放名额）
    try { await supabase.from('players').delete().eq('id', currentPlayerId); } catch (e) {}
    lsRemove('ts_player_' + currentRoomCode);
  } else if (currentRoomCode && isHost) {
    // 房主离开：保留服务器房间与自身的占位，仅本地退出，可重新进入恢复房主身份（方案 Y）
    lsSet('ts_current_room', currentRoomCode);
  }
  currentRoomCode = null;
  currentPlayerId = null;
  currentPlayerName = '';
  currentPlayers = [];
  currentTeamA = [];
  currentTeamB = [];
  currentTactics = {};
  lsRemove('ts_spy_teams');
  lsRemove('ts_last_result');
  const ri = document.getElementById('roomCodeInput');
  if (ri) ri.value = '';
  const pi = document.getElementById('playerNameInput');
  if (pi) pi.value = '';
  if (window.voiceManager && typeof window.voiceManager.unbindRoomContext === 'function') {
    window.voiceManager.unbindRoomContext();
  }
  showTeamsplitView('create');
  showToast(isHost ? '已离开房间（房间已保留，可重新进入）' : '已离开房间', 2000);
}

async function initTeamSplitView() {
  if (isLeaving) {
    isLeaving = false;
    return;
  }
  await getUserId();
  await cleanupOldRooms();
  const ri = document.getElementById('roomCodeInput');
  if (ri) ri.value = '';
  const pi = document.getElementById('playerNameInput');
  if (pi) {
    const savedName = lsGet('ts_player_name') || '';
    pi.value = savedName;
  }
  const rs = document.getElementById('playerRankSelect');
  if (rs && !rs.value) {
    const savedRank = lsGet('ts_player_rank') || '';
    rs.value = savedRank;
  }
  if (!currentRoomCode) {
    const savedRoom = lsGet('ts_current_room');
    if (savedRoom) currentRoomCode = savedRoom;
  }
  if (currentRoomCode) {
    showTeamsplitView('lobby');
    const autoJoined = await tryAutoJoin(currentRoomCode);
    if (autoJoined) {
      try {
        const roomRow = await supabase.from('rooms').select('status,host_user_id,spy_state').eq('code', currentRoomCode).single();
        if (roomRow.data) {
          currentHostUserId = roomRow.data.host_user_id || currentHostUserId;
          const st = roomRow.data.spy_state || {};
          currentTactics = st.tactics || {};
          if (roomRow.data.status === 'done' && st.split && st.split.teamA && st.split.teamB) {
            currentTeamA = st.split.teamA;
            currentTeamB = st.split.teamB;
            await refreshPlayers();
            subscribeToRoom(currentRoomCode);
            renderTeamSplitResultView(false);
            showTeamsplitView('result', true);
            lsRemove('ts_current_room');
            return;
          }
        }
      } catch (e) {}
      await refreshPlayers();
      subscribeToRoom(currentRoomCode);
      lsRemove('ts_current_room');
      return;
    }
    currentRoomCode = null;
    lsRemove('ts_current_room');
  }
  const lastResult = lsGet('ts_last_result');
  if (lastResult) {
    try {
      const parsed = JSON.parse(lastResult);
      if (parsed.roomCode && parsed.teamA && parsed.teamB) {
        currentRoomCode = parsed.roomCode;
        currentTeamA = parsed.teamA;
        currentTeamB = parsed.teamB;
        // 恢复房主身份、最新战术数据并重新订阅 Realtime
        try {
          const rr = await supabase.from('rooms').select('host_user_id,spy_state').eq('code', currentRoomCode).single();
          if (rr.data) {
            currentHostUserId = rr.data.host_user_id || null;
            currentTactics = (rr.data.spy_state && rr.data.spy_state.tactics) || {};
          }
        } catch (e) {}
        subscribeToRoom(currentRoomCode);
        renderTeamSplitResultView(false);
        showTeamsplitView('result', true);
        lsRemove('ts_last_result');
        return;
      }
    } catch (e) {}
    lsRemove('ts_last_result');
  }
  if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
  currentRoomCode = null;
  currentPlayerId = null;
  currentPlayers = [];
  showTeamsplitView('create');
}

function copyRoomCode() {
  if (!currentRoomCode) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(currentRoomCode).then(function() {
      showToast('房间码已复制: ' + currentRoomCode, 2000);
    }).catch(function() {
      fallbackCopy(currentRoomCode);
    });
  } else {
    fallbackCopy(currentRoomCode);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast('房间码已复制: ' + text, 2000);
  } catch (e) {
    showToast('复制失败，请手动复制', 2000);
  }
  document.body.removeChild(ta);
}

// ========== 房间随机地图 & 随机特工（全员同步）==========
async function applyTeamSplitTactics(action, payload, okMsg) {
  const RT = window.RoomTactics;
  if (!RT || !currentRoomCode || tacticsOpPending) return;
  tacticsOpPending = true;
  try {
    const newState = await RT.updateTactics(currentRoomCode, action, payload);
    if (newState && newState.tactics) {
      currentTactics = newState.tactics;
    }
    if (currentView === 'result') renderTeamSplitResultView(false);
    else if (currentView === 'lobby') renderLobbyTacticsMap();
    if (okMsg) showToast(okMsg, 2000);
  } catch (e) {
    showToast('操作失败: ' + (e.message || '未知错误'), 2800);
  } finally {
    tacticsOpPending = false;
  }
}

async function tsDrawMap() {
  const RT = window.RoomTactics;
  if (!RT || !isCurrentUserHost()) { showToast('仅房主可随机选图', 2000); return; }
  const banned = Array.isArray(currentTactics.banned) ? currentTactics.banned : [];
  const curEn = currentTactics.map ? currentTactics.map.en : null;
  const picked = RT.pickRandomMap(banned, curEn);
  if (picked.error) { showToast(picked.error, 2600); return; }
  await applyTeamSplitTactics('set_map', { map: picked.map }, '本局地图已锁定：' + picked.map.cn);
}

function tsToggleLobbyBanDrawer() {
  const RT = window.RoomTactics;
  if (!RT || !isCurrentUserHost()) return;
  RT.toggleBanDrawer('teamsplit_lobby');
  renderLobbyTacticsMap();
}

function tsToggleResultBanDrawer() {
  const RT = window.RoomTactics;
  if (!RT || !isCurrentUserHost()) return;
  RT.toggleBanDrawer('teamsplit_result');
  renderTeamSplitResultView(false);
}

async function tsToggleBanMap(mapEn) {
  if (!isCurrentUserHost()) return;
  const banned = Array.isArray(currentTactics.banned) ? currentTactics.banned.slice() : [];
  const idx = banned.indexOf(mapEn);
  if (idx >= 0) banned.splice(idx, 1);
  else banned.push(mapEn);
  await applyTeamSplitTactics('set_map', { banned: banned });
}

async function tsResetBanMaps() {
  if (!isCurrentUserHost()) return;
  await applyTeamSplitTactics('set_map', { banned: [] }, '已重置地图禁用');
}

async function tsClearMap() {
  if (!isCurrentUserHost()) return;
  await applyTeamSplitTactics('set_map', { map: null }, '已清除本局地图');
}

function tsSetPlayerPool(userId, pool) {
  if (window.RoomTactics) {
    window.RoomTactics.setPlayerPool('teamsplit', userId, pool);
  }
}

async function tsRollPlayerAgent(userId, teamKey) {
  const RT = window.RoomTactics;
  if (!RT || !currentRoomCode) return;
  const isHost = isCurrentUserHost();
  if (!isHost && String(userId) !== String(currentUserId)) {
    showToast('只能为自己随机特工', 2000);
    return;
  }
  const agentsMap = (currentTactics && currentTactics.agents) || {};
  const currentAgent = agentsMap[String(userId)] || null;
  const pool = RT.getPlayerPool('teamsplit', userId, currentAgent);
  const teamArr = teamKey === 'A' ? currentTeamA : (teamKey === 'B' ? currentTeamB : currentTeamA.concat(currentTeamB));
  const teammateUsed = new Set();
  teamArr.forEach(function(p) {
    const uid = String(p.user_id || '');
    if (uid && uid !== String(userId) && agentsMap[uid] && agentsMap[uid].id) {
      teammateUsed.add(agentsMap[uid].id);
    }
  });
  const picked = RT.pickSingleAgent(pool, teammateUsed, currentAgent ? currentAgent.id : null);
  if (picked.error) { showToast(picked.error, 2600); return; }
  const targetPlayer = teamArr.find(function(p) { return String(p.user_id) === String(userId); });
  const who = targetPlayer ? targetPlayer.name : '你';
  await applyTeamSplitTactics(
    'set_player_agent',
    { user_id: String(userId), agent: picked.agent, team_key: teamKey || null },
    who + ' 已抽中：' + picked.agent.cn + '（' + picked.agent.slot + '）'
  );
}

async function tsDrawTeamAgents(teamKey, mode) {
  const RT = window.RoomTactics;
  if (!RT || !isCurrentUserHost()) { showToast('仅房主可一键为整队抽特工', 2000); return; }
  const targets = teamKey === 'BOTH' ? ['A', 'B'] : [teamKey];
  const agentsPatch = {};
  const removeUids = [];
  const teamModesPatch = {};

  for (let i = 0; i < targets.length; i++) {
    const tk = targets[i];
    const teamArr = tk === 'A' ? currentTeamA : currentTeamB;
    if (!teamArr.length) continue;
    teamArr.forEach(function(p) { if (p.user_id) removeUids.push(String(p.user_id)); });
    const res = mode === 'standard5' ? RT.buildStandardFiveAgents(teamArr) : RT.buildFreeRandomAgents(teamArr);
    if (res.error) { showToast(res.error, 2400); return; }
    Object.assign(agentsPatch, res.agentsPatch);
    teamModesPatch[tk] = mode;
  }

  if (!Object.keys(agentsPatch).length) { showToast('暂无可抽取特工的队员', 2000); return; }
  const labelTeam = teamKey === 'BOTH' ? '双队' : (teamKey + '队');
  const labelMode = mode === 'standard5' ? '标准 5 人位置组合' : '全池随机特工';
  await applyTeamSplitTactics(
    'set_team_agents',
    { agents_patch: agentsPatch, remove_uids: removeUids, team_modes_patch: teamModesPatch },
    labelTeam + '已锁定' + labelMode
  );
}

function tsDrawTeamAgentsStd5(teamKey) { tsDrawTeamAgents(teamKey, 'standard5'); }
function tsDrawTeamAgentsFree(teamKey) { tsDrawTeamAgents(teamKey, 'free'); }

async function tsClearTeamAgents(teamKey) {
  if (!isCurrentUserHost()) return;
  if (teamKey === 'BOTH') {
    await applyTeamSplitTactics('clear_agents', {}, '已清空全部特工分配');
    return;
  }
  const teamArr = teamKey === 'A' ? currentTeamA : currentTeamB;
  const removeUids = teamArr.map(function(p) { return String(p.user_id || ''); }).filter(Boolean);
  const teamModesPatch = {};
  teamModesPatch[teamKey] = '';
  await applyTeamSplitTactics(
    'set_team_agents',
    { agents_patch: {}, remove_uids: removeUids, team_modes_patch: teamModesPatch },
    '已清空 ' + teamKey + ' 队特工'
  );
}

window.copyRoomCode = copyRoomCode;
window.initTeamSplitView = initTeamSplitView;
window.createRoom = createRoom;
window.joinRoom = joinRoom;
window.autoJoinLobby = autoJoinLobby;
window.joinLobby = joinLobby;
window.doSplit = doSplit;
window.resetSplit = resetSplit;
window.leaveRoom = leaveRoom;
window.addTeamSplitBots = addTeamSplitBots;
window.clearTeamSplitBots = clearTeamSplitBots;
window.editTeamSplitBot = editTeamSplitBot;
window.tsDrawMap = tsDrawMap;
window.tsToggleLobbyBanDrawer = tsToggleLobbyBanDrawer;
window.tsToggleResultBanDrawer = tsToggleResultBanDrawer;
window.tsToggleBanMap = tsToggleBanMap;
window.tsResetBanMaps = tsResetBanMaps;
window.tsClearMap = tsClearMap;
window.tsSetPlayerPool = tsSetPlayerPool;
window.tsRollPlayerAgent = tsRollPlayerAgent;
window.tsDrawTeamAgents = tsDrawTeamAgents;
window.tsDrawTeamAgentsStd5 = tsDrawTeamAgentsStd5;
window.tsDrawTeamAgentsFree = tsDrawTeamAgentsFree;
window.tsClearTeamAgents = tsClearTeamAgents;

// ========== 内鬼模式桥接 ==========
let spyTeamA = [], spyTeamB = [];

function openSpyMode() {
  const spyData = lsGet('ts_spy_teams');
  if (!spyData) { showToast('请先完成分队', 2000); return; }
  try {
    const parsed = JSON.parse(spyData);
    spyTeamA = parsed.teamA || [];
    spyTeamB = parsed.teamB || [];
  } catch (e) { showToast('分队数据异常', 2000); return; }
  if (spyTeamA.length < 2 || spyTeamB.length < 2) {
    showToast('每队至少需要2人才能开启内鬼模式', 3000); return;
  }
  // 渲染队伍预览
  const listA = document.getElementById('spyTeamAList');
  const listB = document.getElementById('spyTeamBList');
  if (listA) listA.innerHTML = spyTeamA.map(function(p) {
    var r = p.rank || 0;
    var tag = r ? '<img class="spy-rank-icon" src="' + getRankIcon(r) + '" alt="' + getRankName(r) + '" title="' + getRankName(r) + '" loading="lazy">' : '';
    return '<div class="spy-team-member" data-pid="' + p.id + '"><span class="spy-member-left">' + escapeHtml(p.name) + tag + '</span></div>';
  }).join('');
  if (listB) listB.innerHTML = spyTeamB.map(function(p) {
    var r = p.rank || 0;
    var tag = r ? '<img class="spy-rank-icon" src="' + getRankIcon(r) + '" alt="' + getRankName(r) + '" title="' + getRankName(r) + '" loading="lazy">' : '';
    return '<div class="spy-team-member" data-pid="' + p.id + '"><span class="spy-member-left">' + escapeHtml(p.name) + tag + '</span></div>';
  }).join('');

  // 显示内鬼面板
  currentView = 'spy';
  document.getElementById('teamsplitResult').style.display = 'none';
  document.getElementById('teamsplitSpy').style.display = '';
  // 初始化内鬼模式逻辑(需等待 DOM 渲染)
  setTimeout(function() {
    if (window.initSpyMode) {
      window.initSpyMode({
        roomCode: currentRoomCode,
        userId: currentUserId,
        playerId: currentPlayerId,
        hostUserId: currentHostUserId,
        teamA: spyTeamA,
        teamB: spyTeamB,
        tactics: currentTactics
      });
    }
  }, 50);
}

async function closeSpyMode() {
  if (window.leaveSpyMode) window.leaveSpyMode();
  currentView = 'result';
  document.getElementById('teamsplitSpy').style.display = 'none';
  document.getElementById('teamsplitResult').style.display = '';
  // 返回时同步最新战术状态（可能在桥接内鬼面板里抽了地图/特工）
  if (currentRoomCode) {
    try {
      const rr = await supabase.from('rooms').select('spy_state').eq('code', currentRoomCode).single();
      if (rr.data && rr.data.spy_state && rr.data.spy_state.tactics) {
        currentTactics = rr.data.spy_state.tactics;
      }
    } catch (e) {}
  }
  renderTeamSplitResultView(false);
}

window.openSpyMode = openSpyMode;
window.closeSpyMode = closeSpyMode;

// ========== V5.0 语音联动：同步房间阵容与阵营 + 房主手动换队 + 房主解散房间 ==========
function syncTeamSplitVoiceContext() {
  if (!window.voiceManager || typeof window.voiceManager.bindRoomContext !== 'function') return;
  if (!currentRoomCode || currentView === 'create') {
    window.voiceManager.unbindRoomContext();
    return;
  }
  if (currentView === 'spy') {
    // 桥接内鬼视图下交由 spy-mode.js 维护子阶段，不覆盖
    return;
  }
  const sitePhase = currentView === 'result' ? 'split_ready' : 'waiting';
  window.voiceManager.bindRoomContext({
    source: 'teamsplit',
    roomCode: currentRoomCode,
    hostUserId: currentHostUserId,
    userId: currentUserId || (window._currentUser && window._currentUser.id) || null,
    userName: currentPlayerName || window._currentUserDisplayName || '玩家',
    players: currentPlayers,
    teamA: currentView === 'result' ? currentTeamA : [],
    teamB: currentView === 'result' ? currentTeamB : [],
    sitePhase: sitePhase
  });
  if (window.voiceUI && typeof window.voiceUI.syncExternalPlayerCards === 'function') {
    window.voiceUI.syncExternalPlayerCards(window.voiceManager.getStateSnapshot());
  }
}

window.refreshTeamSplitSwapButtons = function() {
  if (currentView === 'result') {
    renderTeamSplitResultView(false);
  }
};

async function tsSwapTeamPlayers(uid1, uid2) {
  if (!currentRoomCode || !isCurrentUserHost()) {
    showToast('仅房主可手动调整队伍', 2000);
    return;
  }
  const nextA = currentTeamA.slice();
  const nextB = currentTeamB.slice();
  const idxA1 = nextA.findIndex(function(p) { return String(p.user_id) === String(uid1); });
  const idxB1 = nextB.findIndex(function(p) { return String(p.user_id) === String(uid1); });
  const idxA2 = nextA.findIndex(function(p) { return String(p.user_id) === String(uid2); });
  const idxB2 = nextB.findIndex(function(p) { return String(p.user_id) === String(uid2); });

  if (idxA1 >= 0 && idxB2 >= 0) {
    const tmp = nextA[idxA1];
    nextA[idxA1] = nextB[idxB2];
    nextB[idxB2] = tmp;
  } else if (idxB1 >= 0 && idxA2 >= 0) {
    const tmp = nextB[idxB1];
    nextB[idxB1] = nextA[idxA2];
    nextA[idxA2] = tmp;
  } else if (idxA1 >= 0 && idxA2 >= 0) {
    const tmp = nextA[idxA1];
    nextA[idxA1] = nextA[idxA2];
    nextA[idxA2] = tmp;
  } else if (idxB1 >= 0 && idxB2 >= 0) {
    const tmp = nextB[idxB1];
    nextB[idxB1] = nextB[idxB2];
    nextB[idxB2] = tmp;
  } else {
    return;
  }

  try {
    const { data: curState, error: selErr } = await supabase.from('rooms')
      .select('spy_state').eq('code', currentRoomCode).single();
    if (selErr) throw selErr;
    const baseState = (curState && curState.spy_state) || {};
    const merged = Object.assign({}, baseState, {
      split: { teamA: nextA, teamB: nextB }
    });
    const { error: upErr } = await supabase.from('rooms')
      .update({ spy_state: merged })
      .eq('code', currentRoomCode);
    if (upErr) throw upErr;

    currentTeamA = nextA;
    currentTeamB = nextB;
    lsSet('ts_spy_teams', JSON.stringify({ roomCode: currentRoomCode, teamA: nextA, teamB: nextB }));
    renderTeamSplitResultView(false);
    showToast('已手动交换队员阵营（语音目标频道已同步）', 2200);
  } catch (e) {
    showToast('交换队员失败: ' + (e.message || '未知错误'), 2800);
  }
}

async function dissolveTeamSplitRoom() {
  if (!currentRoomCode || !isCurrentUserHost()) {
    showToast('仅房主可解散房间', 2000);
    return;
  }
  if (!confirm('确定要解散当前房间吗？\n解散后将关闭全房所有玩家的语音连接并清理本房间。')) return;
  const code = currentRoomCode;
  try {
    if (roomSubscription) {
      try {
        await roomSubscription.send({ type: 'broadcast', event: 'room_dissolved', payload: { code: code } });
      } catch (e) {}
    }
    if (window.voiceManager && typeof window.voiceManager.hostNotifyRoomDissolved === 'function') {
      await window.voiceManager.hostNotifyRoomDissolved();
    }
    // 标记 done 并尝试清理玩家行
    await supabase.from('players').delete().eq('room_code', code);
    await supabase.from('rooms').update({ status: 'done' }).eq('code', code);
  } catch (e) {}
  if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
  lsRemove('ts_player_' + code);
  lsRemove('ts_current_room');
  lsRemove('ts_spy_teams');
  lsRemove('ts_last_result');
  currentRoomCode = null;
  currentPlayerId = null;
  currentPlayerName = '';
  currentPlayers = [];
  currentTeamA = [];
  currentTeamB = [];
  currentTactics = {};
  showTeamsplitView('create');
  showToast('房间已解散，全部语音连接已关闭', 2400);
}

window.tsSwapTeamPlayers = tsSwapTeamPlayers;
window.dissolveTeamSplitRoom = dissolveTeamSplitRoom;

// 供 app.js 的 switchModule 在切换模块时退订 Realtime 频道，避免连接泄漏（遗留 #7）
window.cleanupTeamSplitChannel = function() {
  if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
};

// 登出 / 换号时由 auth.js:handleSessionLost 统一调用。
// 退订 Realtime + 清空全部模块级身份缓存，避免下一位登录者继承上一位的房间身份。
window.resetTeamSplitIdentity = function() {
  if (roomSubscription) { roomSubscription.unsubscribe(); roomSubscription = null; }
  currentUserId = null;
  currentHostUserId = null;
  currentRoomCode = null;
  currentPlayerId = null;
  currentPlayerName = '';
  currentPlayers = [];
  currentTeamA = [];
  currentTeamB = [];
  currentTactics = {};
  currentView = 'create';
  isLeaving = false;
};

// ==========================================================================
// 无畏契约内战房 V5.0 · 核心语音管理器 (VoiceManager)
// 职责：
// 1. 统一协调内战分队 (teamsplit)、桥接内鬼 (teamsplit_spy) 与独立内鬼房间 (spy_lobby)；
// 2. 自动选择真实火山引擎 RTC 适配器 (VolcengineVoiceProvider) 或模拟适配器 (MockVoiceProvider)；
// 3. 实现 ALL / TEAM_A / TEAM_B / SPECTATOR 四频道隔离、六步防串音切换、房主管控与内鬼 6 阶段联动；
// 4. 实现自由麦 / 语音激活(VAD) / 按键说话(PTT)、多标签页防回声互斥、短期 Token 自动续期与费用硬停保护。
// ==========================================================================

import {
  MIC_MODES,
  PLAYER_VOICE_STATES,
  VOICE_CHANNELS,
  VOICE_CHANNEL_LABELS,
  VOICE_CONN_STATES,
  voiceBus
} from './voice-events.js';
import { voiceSettings } from './voice-settings.js';
import { TAB_INSTANCE_ID, multiTabGuard, voicePermissions } from './voice-permissions.js';
import { voiceUsage } from './voice-usage.js';
import { MockVoiceProvider } from './voice-provider.js';
import { VolcengineVoiceProvider } from './volcengine-provider.js';

const SPEAK_LINEAR_THRESHOLD = 26; // 火山引擎官方文档：[0,25] 近似无声，>=26 为有效发声
const VAD_HOLD_MS = 450;           // 语音激活尾音保持 450ms，避免句间断字

export class VoiceManager {
  constructor() {
    this._supabase = null;
    this._provider = null;          // BaseVoiceProvider 实例
    this._preferMockMode = false;   // 用户/管理员在本地或无密钥时开启的模拟模式标志
    this._forceMockReason = '';

    // 房间业务上下文（100% 复用 teamsplit / spy-mode 的现有玩家阵容，绝不建第二套阵容）
    this._roomCtx = {
      active: false,
      source: null,       // 'teamsplit' | 'teamsplit_spy' | 'spy_lobby'
      roomCode: null,
      roomId: null,
      hostUserId: null,
      userId: null,
      userName: '',
      players: [],        // [{ user_id, name, rank, team: 'A'|'B'|'REF'|null, is_bot }]
      sitePhase: 'waiting' // 'waiting' | 'split_ready' | 'in_match' | 'post_match' | 'spy_init' | 'spy_playing' | 'spy_revealed' | 'closed'
    };

    // 房间级服务端同步设置（对应 voice_room_settings 表 / Realtime 同步）
    this._roomVoice = this._defaultRoomVoiceState();

    // 内鬼讨论与匿名投票轻量协同状态（绝不含任何未揭晓的内鬼身份机密）
    this._spyStage = {
      subPhase: 'assign',       // 'assign'(阶段2身份发放) | 'match'(阶段3正式比赛) | 'discuss'(阶段4队内讨论) | 'vote'(阶段5匿名投票) | 'revealed'(阶段6揭晓)
      discussDurationSec: 60,
      discussEndsAtMs: null,
      voteSilentMode: false,
      myVoteTargetUid: null,
      votedUserIds: [],         // 已投票玩家 user_id 列表（不暴露投了谁）
      revealedVoteTally: null   // 票数锁定揭晓后才公开的得票统计 { [targetUid]: count }
    };

    // 本地语音连接状态
    this._connState = VOICE_CONN_STATES.DISCONNECTED;
    this._actualChannel = null;
    this._targetChannel = VOICE_CHANNELS.ALL;
    this._currentRtcRoomId = null;
    this._currentSessionId = null;
    this._currentSessionVersion = 1;
    this._lastSwitchError = '';

    this._selfMicMuted = true;
    this._deafened = false;
    this._micErrorInfo = null;
    this._autoplayBlocked = false;
    this._quotaHardStopped = false;

    // 语音激活 VAD / 按键说话 PTT 运行时状态
    this._pttPressed = false;
    this._vadOpen = false;
    this._vadHoldTimer = null;

    // 实时音量与成员在线状态（高频音量仅存内存，绝不写数据库！）
    this._speakingMap = new Map();     // userId -> { speaking: boolean, level: 0~100, updatedAt }
    this._presencePeers = new Map();   // userId -> { userId, name, connected, channel, selfMuted, deafened, hasMicError, isMock }
    this._voiceRealtimeChannel = null;
    this._subscribedRoomCode = null;
    this._discussTickTimer = null;
    this._tokenRenewBusy = false;
    this._switchLock = Promise.resolve();

    this._initLifecycleHooks();
  }

  _defaultRoomVoiceState() {
    return {
      voice_enabled: true,
      voice_paused: false,
      voice_mode: VOICE_CHANNELS.ALL, // 'ALL' | 'TEAM_SPLIT'
      match_phase: 'waiting',
      auto_split: true,
      auto_merge: true,
      auto_reconnect_channel: true,
      auto_sync_on_swap: true,
      show_voice_status: true,
      vote_silent_mode: false,
      discuss_ends_at: null,
      discuss_duration_sec: 60,
      muted_user_ids: [],
      kicked_voice_users: {},
      session_version: 1,
      sync_seq: 0
    };
  }

  _initLifecycleHooks() {
    // 1. 多标签页防回声让位回调
    multiTabGuard.onYieldRequired(async () => {
      if (this.isConnectedOrConnecting()) {
        await this.leaveVoice({ silentToast: true, reason: 'multi_tab_yield' });
        this._toast('已在浏览器的另一标签页开启语音，本标签页自动断开以防止回声与重复计费', 3600);
      }
    });

    // 2. 用量防浪费与 95% 硬停自动断连回调
    voiceUsage.configureCallbacks({
      getPeerCount: () => this.getOnlineVoiceCountInRoom(),
      isInActiveMatch: () => this._isMatchInProgress(),
      onAutoDisconnect: async (reasonCode, msg) => {
        if (reasonCode === 'quota_hard_stop') {
          this._quotaHardStopped = true;
        }
        await this.leaveVoice({ silentToast: true, reason: reasonCode });
        if (msg) this._toast(msg, 4500);
        this._emitState();
      },
      onHeartbeatInvoke: async (activeSession) => {
        return await this._sendSessionHeartbeat(activeSession);
      }
    });

    // 3. 个人设置变更实时同步至底层 Provider
    voiceBus.on('settings:changed', (snap) => {
      if (this._provider) {
        this._provider.setInputVolume(snap.inputVolume);
        if (typeof this._provider.setMasterOutputVolume === 'function') {
          this._provider.setMasterOutputVolume(snap.masterOutputVolume);
        }
        this._provider.updateAudioProcessing({
          echoCancellation: snap.echoCancellation,
          noiseSuppression: snap.noiseSuppression,
          autoGainControl: snap.autoGainControl
        });
      }
      this._refreshMicGateByMode();
      this._emitState();
    });

    voiceBus.on('settings:user-volume', ({ targetUserId, effectiveVolume }) => {
      if (this._provider) {
        this._provider.setUserVolume(targetUserId, effectiveVolume);
      }
      this._emitState();
    });

    voiceBus.on('settings:user-mute', ({ targetUserId, muted, effectiveVolume }) => {
      if (this._provider) {
        this._provider.muteUserLocally(targetUserId, muted);
        this._provider.setUserVolume(targetUserId, effectiveVolume);
      }
      this._emitState();
    });

    // 4. 网页焦点内按键说话 PTT 监听 & 页面卸载释放资源
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => this._handlePttKeyDown(e));
      window.addEventListener('keyup', (e) => this._handlePttKeyUp(e));
      window.addEventListener('blur', () => this._releasePttOnBlur());

      // 页面意外关闭/刷新时尽最大努力通知后端结算会话并释放本地音轨（不单纯依赖此事件，后端另有 90s 心跳超时封顶兜底）
      const onPageUnload = () => {
        if (this._currentSessionId) {
          this._notifyServerLeaveKeepalive(this._currentSessionId);
        }
        if (this._provider) {
          try { this._provider.destroy(); } catch (e) {}
        }
        multiTabGuard.releaseActiveSession();
      };
      window.addEventListener('pagehide', onPageUnload);
      window.addEventListener('beforeunload', onPageUnload);

      // 网络恢复自动重连（第十七节 #6）
      window.addEventListener('online', () => {
        const prefs = voiceSettings.getSnapshot();
        if (this._roomCtx.active && prefs.autoReconnect && this._connState === VOICE_CONN_STATES.ERROR && !this._quotaHardStopped) {
          this.reconnectVoice();
        }
      });
    }
  }

  async _getSupabase() {
    if (this._supabase) return this._supabase;
    if (typeof window !== 'undefined' && typeof window._getSupabase === 'function') {
      this._supabase = await window._getSupabase();
    }
    return this._supabase;
  }

  _toast(msg, duration = 2600) {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(msg, duration);
    }
  }

  // ========== 供 teamsplit.js 与 spy-mode.js 调用的房间上下文同步入口 ==========
  async bindRoomContext(ctx) {
    voiceSettings.syncWithAuth();
    const sb = await this._getSupabase();

    if (!ctx || !ctx.roomCode) {
      await this.unbindRoomContext();
      return;
    }

    const prevRoomCode = this._roomCtx.roomCode;
    const prevSitePhase = this._roomCtx.sitePhase;
    const prevHostId = this._roomCtx.hostUserId;
    const myUid = String(ctx.userId || (window._currentUser && window._currentUser.id) || '');
    const prevMyTeam = this._getMyTeamInList(this._roomCtx.players, myUid);

    this._roomCtx = {
      active: true,
      source: ctx.source || 'teamsplit',
      roomCode: String(ctx.roomCode).toUpperCase(),
      roomId: ctx.roomId || this._roomCtx.roomId || null,
      hostUserId: ctx.hostUserId ? String(ctx.hostUserId) : null,
      userId: myUid,
      userName: ctx.userName || window._currentUserDisplayName || '玩家',
      players: this._normalizePlayers(ctx.players, ctx.teamA, ctx.teamB),
      sitePhase: ctx.sitePhase || 'waiting'
    };

    if (ctx.spyStagePatch && typeof ctx.spyStagePatch === 'object') {
      this._applySpyStageFromRoom(ctx.spyStagePatch);
    }

    // 首次进入新房间：切换 Realtime 语音信令订阅并拉取房间语音设置与白名单
    if (this._roomCtx.roomCode !== prevRoomCode) {
      if (this.isConnectedOrConnecting()) {
        await this.leaveVoice({ silentToast: true, reason: 'switch_room' });
      }
      this._roomVoice = this._defaultRoomVoiceState();
      this._spyStage = {
        subPhase: 'assign',
        discussDurationSec: 60,
        discussEndsAtMs: null,
        voteSilentMode: false,
        myVoteTargetUid: null,
        votedUserIds: [],
        revealedVoteTally: null
      };
      if (ctx.spyStagePatch) this._applySpyStageFromRoom(ctx.spyStagePatch);

      await Promise.all([
        voicePermissions.refreshFromSupabase(sb),
        this._loadRoomVoiceSettingsFromDb(this._roomCtx.roomCode),
        this._refreshUsageOverviewSilent()
      ]);
      await this._subscribeRoomVoiceChannel(this._roomCtx.roomCode);

      // 检查是否需要自动重连上次因刷新中断的会话（若玩家开启了“重连自动回到所属频道”且上次本房间处于已入语音态）
      this._checkRefreshAutoRestore(this._roomCtx.roomCode);
    } else {
      // 同一房间内的状态演化：房主转让提示、阶段自动隔离/合并、手动换队自动同步
      if (prevHostId && this._roomCtx.hostUserId && prevHostId !== this._roomCtx.hostUserId) {
        if (this.isHost()) {
          this._toast('你已接管房间房主与语音管理权限', 2400);
        }
      }

      // 阶段联动（第八节 & 第九节）
      if (prevSitePhase !== this._roomCtx.sitePhase) {
        await this._handleSitePhaseTransition(prevSitePhase, this._roomCtx.sitePhase);
      }

      // 手动换队自动同步（第八节：☑ 手动换队后自动同步）
      const nextMyTeam = this._getMyTeamInList(this._roomCtx.players, myUid);
      if (prevMyTeam !== nextMyTeam && this.isConnected() && this._roomVoice.auto_sync_on_swap) {
        await this._reconcileMyChannel('team_swapped');
      }
    }

    this._targetChannel = this.computeTargetChannel(myUid);
    this._emitState();
  }

  async unbindRoomContext() {
    const hadRoom = this._roomCtx.active;
    if (this.isConnectedOrConnecting()) {
      await this.leaveVoice({ silentToast: true, reason: 'leave_site_room' });
    }
    this._unsubscribeRoomVoiceChannel();
    this._clearDiscussTimer();
    if (this._roomCtx.roomCode) {
      this._setAutoRestoreFlag(this._roomCtx.roomCode, false);
    }
    this._roomCtx = {
      active: false,
      source: null,
      roomCode: null,
      roomId: null,
      hostUserId: null,
      userId: null,
      userName: '',
      players: [],
      sitePhase: 'waiting'
    };
    this._presencePeers.clear();
    this._speakingMap.clear();
    if (hadRoom) this._emitState();
  }

  _normalizePlayers(players, teamA, teamB) {
    const RT = (typeof window !== 'undefined' && window.RoomTactics) ? window.RoomTactics : null;
    const map = new Map();

    const addOne = (p, explicitTeam) => {
      if (!p) return;
      const uid = String(p.user_id || p.id || '');
      if (!uid) return;
      const isBot = RT ? RT.isBotPlayer(p) : (!!p.is_bot || uid.startsWith('00000000-0000-4b07-8000-'));
      const prev = map.get(uid);
      map.set(uid, {
        user_id: uid,
        player_row_id: p.id ?? (prev && prev.player_row_id) ?? null,
        name: p.name || (prev && prev.name) || '玩家',
        rank: Number(p.rank ?? (prev && prev.rank) ?? 0) || 0,
        team: explicitTeam !== undefined ? explicitTeam : (p.team || (prev && prev.team) || null),
        is_bot: isBot
      });
    };

    (players || []).forEach((p) => addOne(p, p.team || null));
    (teamA || []).forEach((p) => addOne(p, 'A'));
    (teamB || []).forEach((p) => addOne(p, 'B'));

    return Array.from(map.values());
  }

  _getMyTeamInList(list, uid) {
    if (!uid || !Array.isArray(list)) return null;
    const found = list.find((p) => String(p.user_id) === String(uid));
    return found ? (found.team || null) : null;
  }

  isHost() {
    return !!(this._roomCtx.active && this._roomCtx.userId && this._roomCtx.userId === this._roomCtx.hostUserId);
  }

  isReferee() {
    const myTeam = this._getMyTeamInList(this._roomCtx.players, this._roomCtx.userId);
    return myTeam === 'REF';
  }

  canManageVoiceStage() {
    return this.isHost() || this.isReferee();
  }

  isConnected() {
    return this._connState === VOICE_CONN_STATES.CONNECTED;
  }

  isConnectedOrConnecting() {
    return [
      VOICE_CONN_STATES.CONNECTING,
      VOICE_CONN_STATES.CONNECTED,
      VOICE_CONN_STATES.SWITCHING,
      VOICE_CONN_STATES.RECONNECTING
    ].includes(this._connState);
  }

  _isMatchInProgress() {
    const p = this._roomVoice.match_phase;
    return ['in_match', 'spy_match', 'spy_discuss', 'spy_vote'].includes(p) || this._roomCtx.sitePhase === 'in_match';
  }

  // 权威计算任意玩家当前应当归属的逻辑频道（ALL / TEAM_A / TEAM_B / SPECTATOR）
  computeTargetChannel(userId = this._roomCtx.userId) {
    if (!this._roomCtx.active) return VOICE_CHANNELS.ALL;
    if (this._roomVoice.voice_mode !== 'TEAM_SPLIT') {
      return VOICE_CHANNELS.ALL;
    }
    const team = this._getMyTeamInList(this._roomCtx.players, userId);
    if (team === 'A') return VOICE_CHANNELS.TEAM_A;
    if (team === 'B') return VOICE_CHANNELS.TEAM_B;
    if (team === 'REF') return VOICE_CHANNELS.SPECTATOR;
    return VOICE_CHANNELS.ALL;
  }

  isMeHostMuted() {
    const uid = String(this._roomCtx.userId || '');
    if (!uid) return false;
    if (this._roomVoice.voice_paused) return true;
    if (this._roomVoice.match_phase === 'spy_vote' && this._roomVoice.vote_silent_mode) return true;
    return Array.isArray(this._roomVoice.muted_user_ids) && this._roomVoice.muted_user_ids.includes(uid);
  }

  isUserHostMuted(userId) {
    const uid = String(userId || '');
    if (!uid) return false;
    if (this._roomVoice.voice_paused) return true;
    if (this._roomVoice.match_phase === 'spy_vote' && this._roomVoice.vote_silent_mode) return true;
    return Array.isArray(this._roomVoice.muted_user_ids) && this._roomVoice.muted_user_ids.includes(uid);
  }

  getOnlineVoiceCountInRoom() {
    let count = 0;
    const seen = new Set();
    if (this.isConnected() && this._roomCtx.userId) {
      seen.add(this._roomCtx.userId);
      count += 1;
    }
    this._presencePeers.forEach((peer, uid) => {
      if (peer && peer.connected && !seen.has(uid)) {
        seen.add(uid);
        count += 1;
      }
    });
    return count;
  }

  // 计算单个玩家的 6 态语音视觉状态（严格对应第十一节）
  getPlayerVoiceVisualState(userId) {
    const uid = String(userId || '');
    const player = this._roomCtx.players.find((p) => String(p.user_id) === uid);
    if (player && player.is_bot) {
      return {
        state: PLAYER_VOICE_STATES.OFFLINE,
        label: '模拟假人（不连接RTC）',
        channel: this.computeTargetChannel(uid),
        level: 0,
        isBot: true
      };
    }

    const isSelf = uid === String(this._roomCtx.userId);
    const peer = isSelf
      ? {
          connected: this.isConnected(),
          channel: this._actualChannel,
          selfMuted: this._selfMicMuted,
          deafened: this._deafened,
          hasMicError: !!this._micErrorInfo,
          isMock: !!(this._provider && this._provider.isMock)
        }
      : this._presencePeers.get(uid);

    if (!peer || !peer.connected) {
      if (isSelf && this._connState === VOICE_CONN_STATES.ERROR) {
        return { state: PLAYER_VOICE_STATES.WARNING, label: '语音连接异常', channel: null, level: 0 };
      }
      return { state: PLAYER_VOICE_STATES.OFFLINE, label: '未加入语音', channel: null, level: 0 };
    }

    if (this.isUserHostMuted(uid)) {
      return {
        state: PLAYER_VOICE_STATES.HOST_MUTED,
        label: this._roomVoice.vote_silent_mode && this._roomVoice.match_phase === 'spy_vote' ? '投票静默中' : '已被房主禁言',
        channel: peer.channel,
        level: 0,
        deafened: !!peer.deafened
      };
    }

    if (peer.hasMicError) {
      return {
        state: PLAYER_VOICE_STATES.WARNING,
        label: '未授权或无麦克风（只听模式）',
        channel: peer.channel,
        level: 0,
        deafened: !!peer.deafened
      };
    }

    if (peer.selfMuted) {
      return {
        state: PLAYER_VOICE_STATES.SELF_MUTED,
        label: peer.deafened ? '已闭麦 · 耳机静音' : '已主动闭麦',
        channel: peer.channel,
        level: 0,
        deafened: !!peer.deafened
      };
    }

    const spk = this._speakingMap.get(uid);
    const showSpk = this._roomVoice.show_voice_status && voiceSettings.getSnapshot().showSpeakingState;
    const isSpeaking = showSpk && spk && spk.speaking && (Date.now() - spk.updatedAt < 800);

    if (isSpeaking) {
      return {
        state: PLAYER_VOICE_STATES.SPEAKING,
        label: '正在讲话',
        channel: peer.channel,
        level: spk.level || 45,
        deafened: !!peer.deafened
      };
    }

    return {
      state: PLAYER_VOICE_STATES.IDLE,
      label: peer.deafened ? '已连接 · 耳机静音' : '已连接 · 待命',
      channel: peer.channel,
      level: 0,
      deafened: !!peer.deafened
    };
  }

  // ========== 加入、退出、切换频道与重连核心流程 ==========
  setPreferMockMode(enable) {
    this._preferMockMode = !!enable;
    this._emitState();
  }

  async joinVoice(options = {}) {
    if (!this._roomCtx.active || !this._roomCtx.roomCode) {
      this._toast('请先创建或加入一个内战房间后再开启语音', 2400);
      return false;
    }
    if (!this._roomCtx.userId) {
      this._toast('请先登录账号后再加入语音', 2400);
      return false;
    }
    if (this.isConnectedOrConnecting()) return true;

    // 1. 检查全房开关与免费额度 95% 硬停锁
    if (!this._roomVoice.voice_enabled) {
      this._toast('房主已关闭本房间的语音功能', 2600);
      return false;
    }
    const usageSnap = voiceUsage.getSummary();
    if (this._quotaHardStopped || usageSnap.alertLevel === 'hard_stop') {
      this._quotaHardStopped = true;
      this._toast('本月免费语音额度已达到 95% 安全保护上限，已暂停新增连接，实际费用以服务商账单为准', 4000);
      this._emitState();
      return false;
    }

    // 2. 检查被房主移出语音冷却期
    const kickedUntil = this._roomVoice.kicked_voice_users && this._roomVoice.kicked_voice_users[this._roomCtx.userId];
    if (kickedUntil && Number(kickedUntil) > Date.now()) {
      const remainSec = Math.ceil((Number(kickedUntil) - Date.now()) / 1000);
      this._toast(`你已被房主暂时移出语音频道（剩余 ${remainSec} 秒）`, 3000);
      return false;
    }

    if (!this._preferMockMode && voicePermissions.getState().unmigratedFallback) {
      this._toast('语音后台尚未就绪，暂时无法加入真实语音', 3000);
      return false;
    }
    // 3. 检查白名单权限
    const permCheck = voicePermissions.canUseVoice();
    if (!permCheck.ok) {
      this._toast(permCheck.reason, 3600);
      return false;
    }

    // 4. 宣告当前浏览器标签页独占语音，通知其他同账号标签页优雅断开防啸叫与双倍计费
    multiTabGuard.claimActiveSession(this._roomCtx.userId, this._roomCtx.roomCode);

    this._connState = VOICE_CONN_STATES.CONNECTING;
    this._lastSwitchError = '';
    this._micErrorInfo = null;
    this._targetChannel = this.computeTargetChannel(this._roomCtx.userId);
    this._emitState();

    try {
      // 5. 向服务端 Edge Function (voice-token) 申请经过 12 项权限与额度校验的短期 Token
      const authGrant = await this._requestChannelCredential(this._targetChannel, 'join');

      const useMock = this._preferMockMode || authGrant.mode === 'mock';
      this._forceMockReason = authGrant.mockReason || '';
      await this._ensureProviderInstance(useMock);

      const prefs = voiceSettings.getSnapshot();
      const hostMuted = this.isMeHostMuted() || authGrant.canPublish === false;
      const initialUserMute = options.preserveMuteState
        ? this._selfMicMuted
        : voiceSettings.getInitialMicMutedOnJoin();

      this._selfMicMuted = initialUserMute;
      this._deafened = options.preserveMuteState ? this._deafened : !!prefs.lastDeafened;

      const joinRes = await this._provider.joinChannel({
        appId: authGrant.appId,
        token: authGrant.token,
        rtcRoomId: authGrant.rtcRoomId,
        userId: this._roomCtx.userId,
        canPublish: !hostMuted,
        initialMicMuted: this._selfMicMuted || hostMuted,
        deafened: this._deafened,
        audioProfile: prefs.audioProfile,
        audioProcessing: {
          echoCancellation: prefs.echoCancellation,
          noiseSuppression: prefs.noiseSuppression,
          autoGainControl: prefs.autoGainControl
        },
        userVolumes: prefs.userVolumes,
        locallyMutedUsers: prefs.locallyMutedUsers,
        masterOutputVolume: prefs.masterOutputVolume,
        inputVolume: prefs.inputVolume,
        microphoneId: prefs.microphoneId,
        speakerId: prefs.speakerId
      });

      this._actualChannel = authGrant.logicalChannel;
      this._currentRtcRoomId = authGrant.rtcRoomId;
      this._currentSessionId = authGrant.sessionId;
      this._currentSessionVersion = authGrant.sessionVersion || this._roomVoice.session_version || 1;
      this._connState = VOICE_CONN_STATES.CONNECTED;

      if (!prefs.hasJoinedOnce) {
        voiceSettings.update({ hasJoinedOnce: true, lastMicMuted: this._selfMicMuted });
      }
      this._setAutoRestoreFlag(this._roomCtx.roomCode, true);

      // 应用当前麦克风模式（自由麦 / VAD / PTT）门控
      await this._refreshMicGateByMode();

      // 开启会话计时、防浪费巡检与 Presence 在线状态广播
      voiceUsage.startSessionTracking({
        sessionId: this._currentSessionId,
        roomCode: this._roomCtx.roomCode,
        rtcRoomId: this._currentRtcRoomId,
        provider: useMock ? 'mock' : 'volcengine'
      });
      if (authGrant.usage) {
        voiceUsage.applyServerUsageSnapshot(authGrant.usage);
      }

      await this._trackMyPresence();
      this._emitState();

      // During device permission prompts the host can already have changed teams.
      if (!this._roomVoice.voice_enabled || this._actualChannel !== this.computeTargetChannel()) {
        await this._reconcileMyChannel('join_complete');
        return this.isConnected();
      }
      const modeTag = useMock ? '【模拟模式】' : '';
      const chLabel = VOICE_CHANNEL_LABELS[this._actualChannel] || this._actualChannel;
      if (joinRes && joinRes.micError) {
        this._toast(`${modeTag}已进入${chLabel}（只听模式：${joinRes.micError.userMessage}）`, 4200);
      } else {
        this._toast(`${modeTag}已连接 ${this._roomCtx.roomCode}-${this._shortChannel(this._actualChannel)} ${chLabel}`, 2200);
      }
      return true;
    } catch (err) {
      this._connState = VOICE_CONN_STATES.ERROR;
      this._actualChannel = null;
      this._currentRtcRoomId = null;
      this._lastSwitchError = (err && err.message) || '加入语音失败';
      multiTabGuard.releaseActiveSession();
      this._emitState();
      this._toast('加入语音失败：' + this._lastSwitchError, 3600);
      return false;
    }
  }

  async leaveVoice(options = {}) {
    const prevSessionId = this._currentSessionId;
    const roomCode = this._roomCtx.roomCode;

    voiceUsage.stopSessionTracking();
    multiTabGuard.releaseActiveSession();
    this._speakingMap.delete(String(this._roomCtx.userId || ''));
    this._autoplayBlocked = false;

    if (this._provider) {
      try {
        await this._provider.leaveChannel();
      } catch (e) {}
    }

    this._connState = VOICE_CONN_STATES.DISCONNECTED;
    this._actualChannel = null;
    this._currentRtcRoomId = null;
    this._currentSessionId = null;

    if (roomCode && options.reason !== 'page_refresh') {
      this._setAutoRestoreFlag(roomCode, false);
    }

    await this._trackMyPresence();
    if (prevSessionId) {
      this._notifyServerLeaveAsync(prevSessionId, options.reason || 'user_leave');
    }

    this._emitState();
    if (!options.silentToast) {
      this._toast('已断开语音连接', 1800);
    }
  }

  // 串行化安全切换频道（避免房主连续快速点击导致并发进退房竞态）
  async _reconcileMyChannel(triggerReason = 'auto') {
    this._switchLock = this._switchLock.then(() => this._doReconcileMyChannel(triggerReason)).catch(() => {});
    return this._switchLock;
  }

  async _doReconcileMyChannel(triggerReason) {
    if (!this._roomCtx.active) return;

    // 全房语音已被房主关闭
    if (!this._roomVoice.voice_enabled) {
      if (this.isConnectedOrConnecting()) {
        await this.leaveVoice({ silentToast: true, reason: 'room_voice_disabled' });
        this._toast('房主已关闭本房间语音，已断开语音连接（阵容与房间保留）', 3200);
      }
      return;
    }

    if (!this.isConnected()) return;

    const desiredChannel = this.computeTargetChannel(this._roomCtx.userId);
    this._targetChannel = desiredChannel;
    const desiredVersion = this._roomVoice.session_version || 1;

    // 若目标频道与实际频道完全一致，且会话版本未过期，仅同步禁言状态，绝不无故断线重连！
    if (this._actualChannel === desiredChannel && this._currentSessionVersion === desiredVersion) {
      await this._syncHostMuteToProvider();
      return;
    }

    const savedSelfMute = this._selfMicMuted;
    const savedDeafened = this._deafened;

    this._connState = VOICE_CONN_STATES.SWITCHING;
    this._lastSwitchError = '';
    this._emitState();

    try {
      const authGrant = await this._requestChannelCredential(desiredChannel, 'switch');
      if (authGrant.logicalChannel !== desiredChannel) throw new Error('阵营正在更新，请重新同步');
      const hostMuted = this.isMeHostMuted() || authGrant.canPublish === false;

      await this._provider.switchChannel({
        appId: authGrant.appId,
        token: authGrant.token,
        rtcRoomId: authGrant.rtcRoomId,
        userId: this._roomCtx.userId,
        canPublish: !hostMuted,
        initialMicMuted: savedSelfMute || hostMuted,
        deafened: savedDeafened
      });

      this._actualChannel = authGrant.logicalChannel;
      this._currentRtcRoomId = authGrant.rtcRoomId;
      this._currentSessionId = authGrant.sessionId;
      this._currentSessionVersion = authGrant.sessionVersion || desiredVersion;
      this._selfMicMuted = savedSelfMute; // 严格保留玩家原有个人静音状态，绝不强制开麦！
      this._deafened = savedDeafened;
      this._connState = VOICE_CONN_STATES.CONNECTED;

      await this._refreshMicGateByMode();
      voiceUsage.startSessionTracking({
        sessionId: this._currentSessionId,
        roomCode: this._roomCtx.roomCode,
        rtcRoomId: this._currentRtcRoomId,
        provider: this._provider.isMock ? 'mock' : 'volcengine'
      });
      await this._trackMyPresence();
      this._emitState();

      const chName = VOICE_CHANNEL_LABELS[this._actualChannel] || this._actualChannel;
      if (triggerReason !== 'silent') {
        this._toast(`已自动切换至 ${this._roomCtx.roomCode}-${this._shortChannel(this._actualChannel)}（${chName}）`, 2200);
      }
    } catch (err) {
      // 第四节铁律：切换失败时必须处于安全断开态并展示重试入口，绝对禁止继续留在旧错误频道串音！
      if (this._provider) {
        try { await this._provider.leaveChannel(); } catch (e) {}
      }
      voiceUsage.stopSessionTracking();
      this._connState = VOICE_CONN_STATES.ERROR;
      this._actualChannel = null;
      this._currentRtcRoomId = null;
      this._lastSwitchError = '频道切换失败：' + ((err && err.message) || '网络异常');
      await this._trackMyPresence();
      this._emitState();
      this._toast(this._lastSwitchError + '（已安全断开防串音，请点击重试）', 4000);
    }
  }

  async reconnectVoice() {
    if (this._quotaHardStopped) {
      this._toast('免费语音额度已达 95% 安全保护上限，禁止重新连接', 3200);
      return false;
    }
    if (this.isConnectedOrConnecting()) {
      await this.leaveVoice({ silentToast: true, reason: 'manual_reconnect' });
    }
    return await this.joinVoice({ preserveMuteState: true });
  }

  // ========== 普通玩家个人语音操作（第六节）==========
  async toggleSelfMic() {
    return await this.setSelfMicMuted(!this._selfMicMuted);
  }

  async setSelfMicMuted(muted) {
    const targetMute = !!muted;
    if (!targetMute && this.isMeHostMuted()) {
      this._toast(
        this._roomVoice.vote_silent_mode && this._roomVoice.match_phase === 'spy_vote'
          ? '当前处于匿名投票全员静默阶段，暂时无法开麦'
          : '你已被房主禁言，解除禁言前无法开启麦克风',
        2600
      );
      return false;
    }

    this._selfMicMuted = targetMute;
    voiceSettings.update({ lastMicMuted: targetMute });

    if (this._provider && this.isConnected()) {
      try {
        await this._provider.muteMicrophone(targetMute);
        if (!targetMute) {
          await this._refreshMicGateByMode();
        }
      } catch (err) {
        this._selfMicMuted = true;
        voiceSettings.update({ lastMicMuted: true });
        this._toast((err && err.message) || '无法开启麦克风', 3000);
      }
    }

    if (this._selfMicMuted && this._roomCtx.userId) {
      this._speakingMap.set(this._roomCtx.userId, { speaking: false, level: 0, updatedAt: Date.now() });
    }
    await this._trackMyPresence();
    this._emitState();
    return !this._selfMicMuted;
  }

  async toggleDeafen() {
    return await this.setDeafened(!this._deafened);
  }

  async setDeafened(deafened) {
    this._deafened = !!deafened;
    voiceSettings.update({ lastDeafened: this._deafened });
    if (this._provider && this.isConnected()) {
      try {
        await this._provider.mutePlayback(this._deafened);
      } catch (e) {}
    }
    await this._trackMyPresence();
    this._emitState();
    return this._deafened;
  }

  setPlayerLocalVolume(targetUserId, volume) {
    if (Number(volume) > 0 && voiceSettings.isUserLocallyMuted(targetUserId)) {
      voiceSettings.setUserLocallyMuted(targetUserId, false);
    }
    voiceSettings.setUserVolume(targetUserId, volume);
  }

  togglePlayerLocalMute(targetUserId) {
    const cur = voiceSettings.isUserLocallyMuted(targetUserId);
    voiceSettings.setUserLocallyMuted(targetUserId, !cur);
    return !cur;
  }

  async unlockAutoplayAudio() {
    if (this._provider) {
      await this._provider.resumeAutoplay();
    }
    this._autoplayBlocked = false;
    this._emitState();
  }

  // ========== 自由麦 / 语音激活 VAD / 按键说话 PTT 控制（第七节）==========
  async _refreshMicGateByMode() {
    if (!this._provider || !this.isConnected()) return;
    if (this._selfMicMuted || this.isMeHostMuted()) {
      await this._provider.muteMicrophone(true);
      return;
    }
    const mode = voiceSettings.getSnapshot().micMode;
    if (mode === MIC_MODES.FREE) {
      await this._provider.muteMicrophone(false, { gateOnly: true });
    } else if (mode === MIC_MODES.PTT) {
      await this._provider.muteMicrophone(!this._pttPressed, { gateOnly: true });
    } else if (mode === MIC_MODES.VAD) {
      await this._provider.muteMicrophone(!this._vadOpen, { gateOnly: true });
    }
  }

  _handleLocalVolumeForVadAndUi(payload) {
    const uid = String(this._roomCtx.userId || '');
    if (!uid) return;
    const snap = voiceSettings.getSnapshot();
    const rawLinear = payload.rawLinearVolume !== undefined ? payload.rawLinearVolume : (payload.linearVolume || 0);
    const rawNormalized = Math.min(100, Math.round((rawLinear / 255) * 100));

    // VAD 语音激活门控逻辑
    if (this.isConnected() && !this._selfMicMuted && !this.isMeHostMuted() && snap.micMode === MIC_MODES.VAD) {
      if (rawNormalized >= snap.vadThreshold) {
        if (!this._vadOpen) {
          this._vadOpen = true;
          if (this._provider) this._provider.muteMicrophone(false, { gateOnly: true });
        }
        if (this._vadHoldTimer) clearTimeout(this._vadHoldTimer);
        this._vadHoldTimer = setTimeout(() => {
          this._vadOpen = false;
          if (this._provider && voiceSettings.getSnapshot().micMode === MIC_MODES.VAD) {
            this._provider.muteMicrophone(true, { gateOnly: true });
          }
          this._speakingMap.set(uid, { speaking: false, level: 0, updatedAt: Date.now() });
          voiceBus.emit('speaking:changed', { userId: uid, speaking: false, level: 0 });
        }, VAD_HOLD_MS);
      }
    }

    const blockedByMode =
      this._selfMicMuted ||
      this.isMeHostMuted() ||
      (snap.micMode === MIC_MODES.PTT && !this._pttPressed) ||
      (snap.micMode === MIC_MODES.VAD && !this._vadOpen);

    const effLinear = blockedByMode ? 0 : (payload.linearVolume || rawLinear);
    const isSpeaking = effLinear >= SPEAK_LINEAR_THRESHOLD;
    const level = isSpeaking ? Math.min(100, Math.max(12, Math.round((effLinear / 255) * 100))) : 0;

    const prev = this._speakingMap.get(uid);
    this._speakingMap.set(uid, { speaking: isSpeaking, level, updatedAt: Date.now() });
    voiceBus.emit('mic:input-level', { rawNormalized, effectiveLevel: level, isSpeaking });

    if (!prev || prev.speaking !== isSpeaking || (isSpeaking && Math.abs((prev.level || 0) - level) >= 8)) {
      voiceBus.emit('speaking:changed', { userId: uid, speaking: isSpeaking, level });
    }
  }

  _handleRemoteVolumeForUi(reports) {
    if (!Array.isArray(reports)) return;
    const now = Date.now();
    const touched = new Set();

    reports.forEach((r) => {
      if (!r || !r.userId) return;
      const uid = String(r.userId);
      touched.add(uid);
      const isSpeaking = (r.linearVolume || 0) >= SPEAK_LINEAR_THRESHOLD && !this.isUserHostMuted(uid);
      const level = isSpeaking ? Math.min(100, Math.max(12, r.normalized || 25)) : 0;
      const prev = this._speakingMap.get(uid);
      this._speakingMap.set(uid, { speaking: isSpeaking, level, updatedAt: now });
      if (!prev || prev.speaking !== isSpeaking || (isSpeaking && Math.abs((prev.level || 0) - level) >= 8)) {
        voiceBus.emit('speaking:changed', { userId: uid, speaking: isSpeaking, level });
      }
    });

    // 平滑恢复停止讲话的远端玩家卡片
    this._speakingMap.forEach((val, uid) => {
      if (uid === String(this._roomCtx.userId)) return;
      if (!touched.has(uid) && val.speaking && now - val.updatedAt > 450) {
        this._speakingMap.set(uid, { speaking: false, level: 0, updatedAt: now });
        voiceBus.emit('speaking:changed', { userId: uid, speaking: false, level: 0 });
      }
    });
  }

  _handlePttKeyDown(e) {
    if (!this.isConnected() || this._selfMicMuted || this.isMeHostMuted()) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) {
      return;
    }
    const snap = voiceSettings.getSnapshot();
    if (snap.micMode !== MIC_MODES.PTT) return;
    if (e.code === snap.pttKey) {
      if (!this._pttPressed) {
        this._pttPressed = true;
        if (this._provider) this._provider.muteMicrophone(false, { gateOnly: true });
        voiceBus.emit('ptt:state', { pressed: true });
      }
    }
  }

  _handlePttKeyUp(e) {
    const snap = voiceSettings.getSnapshot();
    if (snap.micMode !== MIC_MODES.PTT) return;
    if (e.code === snap.pttKey && this._pttPressed) {
      this._pttPressed = false;
      if (this._provider) this._provider.muteMicrophone(true, { gateOnly: true });
      if (this._roomCtx.userId) {
        this._speakingMap.set(this._roomCtx.userId, { speaking: false, level: 0, updatedAt: Date.now() });
        voiceBus.emit('speaking:changed', { userId: this._roomCtx.userId, speaking: false, level: 0 });
      }
      voiceBus.emit('ptt:state', { pressed: false });
    }
  }

  _releasePttOnBlur() {
    if (this._pttPressed) {
      this._pttPressed = false;
      if (this._provider) this._provider.muteMicrophone(true, { gateOnly: true });
      voiceBus.emit('ptt:state', { pressed: false });
    }
  }

  // ========== 房主语音控制功能（第五节 1~6 + 第八节 + 第九节）==========

  // 1 & 2. 一键屏蔽敌方语音 ↔ 一键恢复全员语音
  async hostToggleTeamIsolation() {
    if (!this.isHost()) {
      this._toast('仅房主可执行语音分组控制', 2200);
      return;
    }
    const hasTeams = this._roomCtx.players.some((p) => p.team === 'A') && this._roomCtx.players.some((p) => p.team === 'B');
    const nextMode = this._roomVoice.voice_mode === 'TEAM_SPLIT' ? VOICE_CHANNELS.ALL : 'TEAM_SPLIT';

    if (nextMode === 'TEAM_SPLIT' && !hasTeams) {
      this._toast('请先完成红蓝分队后再开启屏蔽敌方语音', 2600);
      return;
    }

    await this._updateRoomVoiceSettings(
      { voice_mode: nextMode },
      nextMode === 'TEAM_SPLIT' ? '已开启【屏蔽敌方语音】：A/B 双方自动进入独立战术频道' : '已【恢复全员语音】：所有在线成员返回公共语音频道'
    );
  }

  // 3. 重新同步语音（仅纠偏处于错误频道或异常的成员，绝不打断正常玩家！）
  async hostResyncVoice() {
    if (!this.isHost()) {
      this._toast('仅房主可执行重新同步语音', 2200);
      return;
    }
    const nextSeq = (this._roomVoice.sync_seq || 0) + 1;
    await this._updateRoomVoiceSettings({ sync_seq: nextSeq }, null);
    this._broadcastVoiceSignal('RESYNC_CHECK', { syncSeq: nextSeq, voiceMode: this._roomVoice.voice_mode });
    await this._checkAndRepairAbnormalState();
    this._toast('已向全房下发语音纠偏检查（仅自动修复频道异常或掉线玩家，正常玩家不断线）', 2800);
  }

  // 4. 全员集合（比赛进行中强制二次确认，防误触泄露双方战术！）
  async hostGatherAllToLobby() {
    if (!this.isHost()) {
      this._toast('仅房主可执行全员集合', 2200);
      return;
    }
    if (this._isMatchInProgress() || this._roomVoice.voice_mode === 'TEAM_SPLIT') {
      const ok = window.confirm('【战术安全确认】当前正处于分队隔离或比赛阶段，执行“全员集合”将把红蓝双方全部召回公共语音频道（双方将能互相听见）。确定立即全员集合吗？');
      if (!ok) return;
    }
    await this._updateRoomVoiceSettings(
      { voice_mode: VOICE_CHANNELS.ALL },
      '已执行【全员集合】：全部语音成员正在返回公共大厅频道'
    );
  }

  // 5a. 房主禁言 / 解除房主禁言（解除后绝对不强制打开玩家自己的麦克风！）
  async hostToggleMuteUser(targetUserId, targetName = '该玩家') {
    if (!this.isHost()) {
      this._toast('仅房主可操作玩家禁言', 2200);
      return;
    }
    const uid = String(targetUserId || '');
    if (!uid) return;
    const curList = Array.isArray(this._roomVoice.muted_user_ids) ? [...this._roomVoice.muted_user_ids] : [];
    const idx = curList.indexOf(uid);
    const willMute = idx < 0;
    if (willMute) curList.push(uid);
    else curList.splice(idx, 1);

    await this._updateRoomVoiceSettings(
      { muted_user_ids: curList },
      willMute ? `已禁止「${targetName}」发布语音` : `已解除「${targetName}」的房主禁言（保留其个人闭麦状态）`
    );

    // 同步调用后端服务端流封禁/解禁接口（若已部署火山 OpenAPI 自动联动 BanUserStream / UnbanUserStream）
    this._invokeBackendControlSilent(willMute ? 'host_ban_audio' : 'host_unban_audio', { targetUserId: uid });
  }

  // 5b. 房主将某个玩家移出语音（保留其网站房间座位）
  async hostKickUserFromVoice(targetUserId, targetName = '该玩家') {
    if (!this.isHost()) {
      this._toast('仅房主可将成员移出语音', 2200);
      return;
    }
    const uid = String(targetUserId || '');
    if (!uid || uid === String(this._roomCtx.userId)) return;

    const kickedMap = { ...(this._roomVoice.kicked_voice_users || {}) };
    kickedMap[uid] = Date.now() + 30 * 1000; // 30秒防秒重连冷却

    await this._updateRoomVoiceSettings({ kicked_voice_users: kickedMap }, `已将「${targetName}」移出语音频道`);
    this._broadcastVoiceSignal('FORCE_LEAVE_USER', { targetUserId: uid, reason: '你已被房主移出当前语音频道' });
    this._invokeBackendControlSilent('host_kick_user', { targetUserId: uid });
  }

  // 5c. 房主暂停 / 恢复全房发言
  async hostTogglePauseRoomVoice() {
    if (!this.isHost()) return;
    const nextPaused = !this._roomVoice.voice_paused;
    await this._updateRoomVoiceSettings(
      { voice_paused: nextPaused },
      nextPaused ? '已暂停全房语音发言（所有人静音收听）' : '已恢复全房自由发言权限'
    );
  }

  // 6. 关闭全房语音 / 重新启用全房语音
  async hostToggleRoomVoiceEnabled() {
    if (!this.isHost()) {
      this._toast('仅房主可开关全房语音服务', 2200);
      return;
    }
    if (this._roomVoice.voice_enabled) {
      const ok = window.confirm('确定关闭本房间全部语音连接吗？\n关闭后所有成员将立即退出语音频道并停止消耗语音分钟数，当前房间阵容、特工与内鬼数据将完整保留。');
      if (!ok) return;
      const nextVer = (this._roomVoice.session_version || 1) + 1;
      await this._updateRoomVoiceSettings(
        {
          voice_enabled: false,
          voice_mode: VOICE_CHANNELS.ALL,
          session_version: nextVer
        },
        '已关闭全房语音并停止时长消耗（网站房间与阵容数据已保留）'
      );
      this._broadcastVoiceSignal('ROOM_VOICE_SHUTDOWN', { sessionVersion: nextVer });
      this._invokeBackendControlSilent('host_shutdown_room', { sessionVersion: nextVer });
      if (this.isConnectedOrConnecting()) {
        await this.leaveVoice({ silentToast: true, reason: 'host_shutdown_room' });
      }
    } else {
      await this._updateRoomVoiceSettings(
        { voice_enabled: true, voice_paused: false },
        '已重新开启本房间语音功能，成员可点击“加入语音”接入'
      );
    }
  }

  // 房主更新 5 项自动化联动勾选配置（第八节）
  async hostUpdateAutoOption(key, enabled) {
    if (!this.isHost()) return;
    const allowedKeys = ['auto_split', 'auto_merge', 'auto_reconnect_channel', 'auto_sync_on_swap', 'show_voice_status', 'vote_silent_mode'];
    if (!allowedKeys.includes(key)) return;
    await this._updateRoomVoiceSettings({ [key]: !!enabled }, null);
  }

  // ========== 比赛生命周期与内鬼 6 阶段联动（第三、八、九节）==========

  // 房主点击“开始比赛”（内战分队结果页）
  async hostStartMatch() {
    if (!this.isHost()) {
      this._toast('仅房主可开始比赛', 2200);
      return;
    }
    const patch = {
      match_phase: 'in_match',
      voice_mode: this._roomVoice.auto_split ? 'TEAM_SPLIT' : this._roomVoice.voice_mode
    };
    await this._updateRoomVoiceSettings(
      patch,
      this._roomVoice.auto_split
        ? '比赛开始！已根据锁定阵容自动隔离红蓝双方语音'
        : '比赛开始！（当前保持现有语音频道设置）'
    );
  }

  // 房主点击“结束比赛”（返回公共频道复盘、保留各自闭麦状态）
  async hostEndMatch() {
    if (!this.isHost()) {
      this._toast('仅房主可结束比赛', 2200);
      return;
    }
    const patch = {
      match_phase: 'post_match',
      voice_mode: this._roomVoice.auto_merge ? VOICE_CHANNELS.ALL : this._roomVoice.voice_mode
    };
    await this._updateRoomVoiceSettings(
      patch,
      this._roomVoice.auto_merge
        ? '比赛结束！所有语音成员已返回公共频道进行赛后复盘'
        : '比赛已标记结束'
    );
  }

  // 房主解散房间（关闭全部语音连接）
  async hostNotifyRoomDissolved() {
    if (!this._roomCtx.active) return;
    const nextVer = (this._roomVoice.session_version || 1) + 1;
    this._broadcastVoiceSignal('ROOM_DISSOLVED', { sessionVersion: nextVer });
    this._invokeBackendControlSilent('host_shutdown_room', { sessionVersion: nextVer, dissolved: true });
    await this.unbindRoomContext();
  }

  // 内鬼模式阶段控制（第九节 阶段2~阶段6）
  async spySetVoiceStage(stage, extra = {}) {
    if (!this.canManageVoiceStage()) {
      this._toast('仅房主或本局裁判可推进内鬼语音阶段', 2400);
      return;
    }
    if (stage === 'assign') {
      // 阶段2：身份发放 —— 默认公共语音，绝不按身份分配不同频道
      this._clearDiscussTimer();
      await this._updateRoomVoiceSettings(
        { match_phase: 'spy_assign', voice_mode: VOICE_CHANNELS.ALL, discuss_ends_at: null },
        '阶段切换：身份发放阶段（全员公共语音，严格保护身份机密）'
      );
    } else if (stage === 'match') {
      // 阶段3：正式比赛 —— 红蓝双方独立语音，内鬼与所在队伍正常交流，绝不建双内鬼秘密频道
      this._clearDiscussTimer();
      await this._updateRoomVoiceSettings(
        {
          match_phase: 'spy_match',
          voice_mode: this._roomVoice.auto_split ? 'TEAM_SPLIT' : this._roomVoice.voice_mode,
          discuss_ends_at: null
        },
        '阶段切换：内鬼正式对局（红蓝双方已进入各自队内独立语音）'
      );
    } else if (stage === 'discuss') {
      // 阶段4：内鬼讨论 —— 开启队内讨论统一倒计时（30/60/90/120/自定义，默认 60 秒）
      const sec = Math.max(10, Math.min(600, Number(extra.durationSec) || 60));
      const endsIso = new Date(Date.now() + sec * 1000).toISOString();
      await this._updateRoomVoiceSettings(
        {
          match_phase: 'spy_discuss',
          voice_mode: 'TEAM_SPLIT',
          discuss_duration_sec: sec,
          discuss_ends_at: endsIso
        },
        `已开启队内【内鬼讨论】倒计时（${sec} 秒），红蓝双方各自队内隔离讨论`
      );
    } else if (stage === 'vote') {
      // 阶段5：匿名投票 —— 支持允许继续交流（默认）或开启投票静默模式
      this._clearDiscussTimer();
      const silent = extra.silentMode !== undefined ? !!extra.silentMode : !!this._roomVoice.vote_silent_mode;
      await this._updateRoomVoiceSettings(
        {
          match_phase: 'spy_vote',
          voice_mode: 'TEAM_SPLIT',
          vote_silent_mode: silent,
          discuss_ends_at: null
        },
        silent
          ? '已进入【匿名投票】阶段（投票静默模式：暂停全员发言）'
          : '已进入【匿名投票】阶段（允许双方继续在队内交流）'
      );
    } else if (stage === 'revealed') {
      // 阶段6：票数锁定与身份揭晓 —— 自动恢复公共语音
      this._clearDiscussTimer();
      await this._updateRoomVoiceSettings(
        {
          match_phase: 'post_match',
          voice_mode: this._roomVoice.auto_merge ? VOICE_CHANNELS.ALL : this._roomVoice.voice_mode,
          vote_silent_mode: false,
          discuss_ends_at: null
        },
        '身份已揭晓！全员自动恢复至公共语音频道共同复盘'
      );
    }
  }

  // 提交内鬼匿名指认选票（选票存入后端保密表，揭晓前语音系统与任何客户端均不可读取他人投票内容！）
  async submitAnonymousSpyVote(suspectUserId) {
    if (!this._roomCtx.active || !this._roomCtx.roomCode || !suspectUserId) return false;
    const sb = await this._getSupabase();
    const targetUid = String(suspectUserId);
    try {
      if (sb) {
        const { error } = await sb.rpc('voice_submit_spy_vote', {
          p_room_code: this._roomCtx.roomCode,
          p_suspect_user_id: targetUid
        });
        if (error && !/function .* does not exist/i.test(error.message || '')) {
          throw error;
        }
      }
      this._spyStage.myVoteTargetUid = targetUid;
      if (!this._spyStage.votedUserIds.includes(this._roomCtx.userId)) {
        this._spyStage.votedUserIds = [...this._spyStage.votedUserIds, this._roomCtx.userId];
      }
      this._broadcastVoiceSignal('SPY_VOTE_CAST', { voterUserId: this._roomCtx.userId }); // 仅广播“某人已投”，绝不广播投给谁！
      this._emitState();
      this._toast('匿名投票已加密提交（锁定揭晓前对所有人保密）', 2400);
      return true;
    } catch (err) {
      this._toast('投票提交失败：' + ((err && err.message) || '未知错误'), 2800);
      return false;
    }
  }

  async fetchRevealedSpyVotes() {
    if (!this._roomCtx.active || !this._roomCtx.roomCode) return null;
    const sb = await this._getSupabase();
    if (!sb) return null;
    try {
      const { data, error } = await sb.rpc('voice_get_revealed_spy_votes', {
        p_room_code: this._roomCtx.roomCode
      });
      if (!error && data) {
        this._spyStage.revealedVoteTally = data;
        this._emitState();
        return data;
      }
    } catch (e) {}
    return null;
  }

  async _handleSitePhaseTransition(prevPhase, nextPhase) {
    if (nextPhase === 'waiting' || nextPhase === 'spy_init') {
      this._spyStage.revealedVoteTally = null;
      this._spyStage.myVoteTargetUid = null;
      this._spyStage.votedUserIds = [];
      if (this.isHost() && this._roomVoice.voice_mode !== VOICE_CHANNELS.ALL) {
        await this._updateRoomVoiceSettings({ match_phase: 'waiting', voice_mode: VOICE_CHANNELS.ALL }, null);
      }
    } else if (nextPhase === 'spy_playing' && prevPhase !== 'spy_playing') {
      // 刚分发内鬼身份（阶段2）：严格保持公共语音，绝不因身份不同产生任何差异化切换动作！
      this._spyStage.subPhase = 'assign';
      if (this.isHost()) {
        await this._updateRoomVoiceSettings({ match_phase: 'spy_assign', voice_mode: VOICE_CHANNELS.ALL }, null);
      }
    } else if (nextPhase === 'spy_revealed' && prevPhase !== 'spy_revealed') {
      this._spyStage.subPhase = 'revealed';
      if (this.canManageVoiceStage() && this._roomVoice.auto_merge) {
        await this.spySetVoiceStage('revealed');
      }
      await this.fetchRevealedSpyVotes();
    } else if (nextPhase === 'closed') {
      if (this.isConnectedOrConnecting()) {
        await this.leaveVoice({ silentToast: true, reason: 'room_closed' });
      }
    }
  }

  _applySpyStageFromRoom(patch) {
    if (!patch) return;
    if (patch.subPhase) this._spyStage.subPhase = patch.subPhase;
  }

  // ========== Provider 初始化与底层事件绑定 ==========
  async _ensureProviderInstance(useMock) {
    const needType = useMock ? 'mock' : 'volcengine';
    if (this._provider && this._provider.providerName === needType) {
      return this._provider;
    }
    if (this._provider) {
      try { await this._provider.destroy(); } catch (e) {}
      this._provider = null;
    }

    this._provider = useMock ? new MockVoiceProvider() : new VolcengineVoiceProvider();
    this._provider.setCallbacks({
      onConnectionStateChanged: (ev) => {
        if (!ev) return;
        if (ev.state === 'reconnecting') {
          this._connState = VOICE_CONN_STATES.RECONNECTING;
          this._emitState();
        } else if (ev.state === 'connected') {
          this._connState = VOICE_CONN_STATES.CONNECTED;
          if (ev.reconnected) {
            this._toast('语音网络已恢复并重新连接', 2000);
            if (this._roomVoice.auto_reconnect_channel) {
              this._reconcileMyChannel('silent');
            }
          }
          this._emitState();
        }
      },
      onLocalVolume: (payload) => this._handleLocalVolumeForVadAndUi(payload),
      onRemoteVolume: (reports) => this._handleRemoteVolumeForUi(reports),
      onMicError: (info) => {
        this._micErrorInfo = info;
        this._trackMyPresence();
        this._emitState();
      },
      onAutoplayFailed: () => {
        this._autoplayBlocked = true;
        this._emitState();
      },
      onDeviceRecovered: (ev) => {
        if (ev && ev.label) {
          this._toast(`外设变更：已自动切换至可用设备「${ev.label}」`, 2600);
        }
        voiceBus.emit('devices:changed', ev);
      },
      onDeviceChanged: (ev) => {
        voiceBus.emit('devices:changed', ev);
      },
      onNetworkQuality: (q) => {
        voiceBus.emit('network:quality', q);
      },
      onTokenWillExpire: () => {
        this._renewCurrentToken();
      },
      onAudioStreamBanned: ({ userId, banned }) => {
        if (String(userId) === String(this._roomCtx.userId)) {
          this._toast(banned ? '你已被服务端限制语音发布' : '服务端已解除你的语音发布限制（保留当前闭麦状态）', 2600);
          this._emitState();
        }
      },
      onFatalError: async ({ errorCode }) => {
        await this._handleProviderFatalError(errorCode);
      }
    });

    const prefs = voiceSettings.getSnapshot();
    await this._provider.initialize({
      microphoneId: prefs.microphoneId,
      speakerId: prefs.speakerId,
      inputVolume: prefs.inputVolume,
      masterOutputVolume: prefs.masterOutputVolume,
      audioProfile: prefs.audioProfile,
      audioProcessing: {
        echoCancellation: prefs.echoCancellation,
        noiseSuppression: prefs.noiseSuppression,
        autoGainControl: prefs.autoGainControl
      }
    });
    return this._provider;
  }

  async _syncHostMuteToProvider() {
    if (!this._provider || !this.isConnected()) return;
    const hostMuted = this.isMeHostMuted();
    if (hostMuted) {
      try { await this._provider.muteMicrophone(true); } catch (e) {}
    } else if (!this._selfMicMuted) {
      // 注意：只有当玩家本来就没有主动闭麦时，解除房主禁言才恢复发流；若玩家自己本来闭麦，绝不强制开麦！
      try {
        await this._provider.muteMicrophone(false);
        await this._refreshMicGateByMode();
      } catch (e) {}
    }
  }

  async _handleProviderFatalError(errorCode) {
    const code = String(errorCode || '');
    if (code === 'DUPLICATE_LOGIN' || code === 'RTM_DUPLICATE_LOGIN') {
      await this.leaveVoice({ silentToast: true, reason: 'duplicate_login' });
      this._toast('当前账号已在另一台设备或窗口登录语音，本机语音已自动断开避免重复计费', 4200);
    } else if (code === 'KICKED_OUT') {
      await this.leaveVoice({ silentToast: true, reason: 'kicked_by_server' });
      this._toast('你已被房主或管理员移出当前语音频道', 3600);
    } else if (code === 'ROOM_DISMISS') {
      await this.leaveVoice({ silentToast: true, reason: 'room_dismissed' });
      this._toast('当前语音频道已被关闭', 3200);
    } else if (code === 'TOKEN_EXPIRED') {
      const ok = await this._renewCurrentToken(true);
      if (!ok) {
        await this.leaveVoice({ silentToast: true, reason: 'token_expired' });
        this._connState = VOICE_CONN_STATES.ERROR;
        this._lastSwitchError = '语音授权凭证已过期且续期失败，请点击重新连接';
        this._emitState();
      }
    } else if (code === 'RECONNECT_FAILED') {
      await this.leaveVoice({ silentToast: true, reason: 'reconnect_failed' });
      this._connState = VOICE_CONN_STATES.ERROR;
      this._lastSwitchError = '网络中断时间过长，自动重连失败，请检查网络后点击重连';
      this._emitState();
    }
  }

  // ========== 后端 Edge Function (voice-token) 通信与短期凭证签发 ==========
  async _requestChannelCredential(logicalChannel, actionType = 'join') {
    if (this._preferMockMode) {
      return this._buildLocalMockGrant(logicalChannel, '已手动开启本地模拟模式');
    }

    const sb = await this._getSupabase();
    if (!sb) {
      throw new Error('语音后台尚未连接');
    }

    try {
      const invokePromise = sb.functions.invoke('voice-token', {
        body: {
          action: actionType, // 'join' | 'switch' | 'renew'
          roomCode: this._roomCtx.roomCode,
          source: this._roomCtx.source,
          requestedChannel: logicalChannel,
          tabInstanceId: TAB_INSTANCE_ID
        }
      });
      const timeoutPromise = new Promise((_, rej) => setTimeout(() => rej(new Error('语音鉴权服务响应超时')), 10000));
      const { data, error } = await Promise.race([invokePromise, timeoutPromise]);

      if (error) {
        // 若 Edge Function 尚未部署，安全回退至明确标注的“模拟模式”，绝不阻塞本地开发与 UI 体验
        const errMsg = error.message || '';
        if (/Relay Error|Failed to send a request|404|not found|FunctionsHttpError/i.test(errMsg) && (!data || !data.errorCode)) {
          throw new Error('语音服务暂不可用，请检查部署与访问权限');
        }
        throw new Error((data && data.error) || errMsg || '语音凭证申请被拒绝');
      }

      if (!data || !data.success) {
        if (data && data.errorCode === 'QUOTA_HARD_STOP') {
          this._quotaHardStopped = true;
          if (data.usage) voiceUsage.applyServerUsageSnapshot(data.usage);
        }
        throw new Error((data && data.error) || '语音授权未通过');
      }

      // 若后端检测到尚未配置 RTC_APP_ID / RTC_APP_KEY，后端会返回 mode: 'mock'
      if (data.mode === 'mock') {
        return {
          mode: 'mock',
          mockReason: data.mockReason || '后端尚未配置火山引擎 RTC_APP_ID / RTC_APP_KEY',
          appId: 'mock_app_id',
          token: 'mock_token',
          rtcRoomId: data.rtcRoomId || this._composeFallbackRtcRoomId(logicalChannel),
          logicalChannel: data.logicalChannel || logicalChannel,
          sessionId: data.sessionId || ('mock_' + Date.now()),
          sessionVersion: data.sessionVersion || this._roomVoice.session_version || 1,
          canPublish: data.canPublish !== false,
          usage: data.usage || null
        };
      }

      return {
        mode: 'volcengine',
        appId: data.appId,
        token: data.token,
        rtcRoomId: data.rtcRoomId,
        logicalChannel: data.logicalChannel || logicalChannel,
        sessionId: data.sessionId,
        sessionVersion: data.sessionVersion || 1,
        canPublish: data.canPublish !== false,
        expiresAt: data.expiresAt,
        usage: data.usage || null
      };
    } catch (err) {
      throw err;
    }
  }

  _composeFallbackRtcRoomId(logicalChannel) {
    const rid = this._roomCtx.roomId || this._roomCtx.roomCode || '0';
    const ver = this._roomVoice.session_version || 1;
    return `vih_mock_${rid}_v${ver}_${logicalChannel}`;
  }

  _buildLocalMockGrant(logicalChannel, reason) {
    return {
      mode: 'mock',
      mockReason: reason,
      appId: 'mock_local_app',
      token: 'mock_local_token',
      rtcRoomId: this._composeFallbackRtcRoomId(logicalChannel),
      logicalChannel,
      sessionId: 'local_mock_' + Date.now(),
      sessionVersion: this._roomVoice.session_version || 1,
      canPublish: !this.isMeHostMuted(),
      usage: null
    };
  }

  async _renewCurrentToken(rejoinIfExpired = false) {
    if (!this._provider || this._provider.isMock || !this._roomCtx.active || this._tokenRenewBusy) return false;
    this._tokenRenewBusy = true;
    try {
      const ch = this._actualChannel || this.computeTargetChannel();
      const grant = await this._requestChannelCredential(ch, 'renew');
      if (grant.mode === 'volcengine' && grant.token) {
        if (rejoinIfExpired) {
          await this._provider.reconnect({
            appId: grant.appId,
            token: grant.token,
            rtcRoomId: grant.rtcRoomId,
            userId: this._roomCtx.userId,
            canPublish: grant.canPublish && !this.isMeHostMuted(),
            initialMicMuted: this._selfMicMuted,
            deafened: this._deafened
          });
        } else {
          await this._provider.updateToken(grant.token);
        }
        if (grant.usage) voiceUsage.applyServerUsageSnapshot(grant.usage);
        return true;
      }
      return false;
    } catch (err) {
      this._toast('语音凭证续期失败：' + ((err && err.message) || '请检查网络或免费额度'), 3200);
      return false;
    } finally {
      this._tokenRenewBusy = false;
    }
  }

  async _sendSessionHeartbeat(activeSession) {
    if (!activeSession || !this._roomCtx.active) return null;
    if (activeSession.provider === 'mock' && String(activeSession.sessionId).startsWith('local_mock_')) {
      return null;
    }
    const sb = await this._getSupabase();
    if (!sb) return null;
    const { data, error } = await sb.functions.invoke('voice-token', {
      body: {
        action: 'heartbeat',
        sessionId: activeSession.sessionId,
        roomCode: activeSession.roomCode,
        tabInstanceId: TAB_INSTANCE_ID
      }
    });
    if (error) return null;
    return data;
  }

  async _notifyServerLeaveAsync(sessionId, reason) {
    if (!sessionId || String(sessionId).startsWith('local_mock_')) return;
    try {
      const sb = await this._getSupabase();
      if (!sb) return;
      await sb.functions.invoke('voice-token', {
        body: { action: 'leave', sessionId, reason }
      });
    } catch (e) {}
  }

  _notifyServerLeaveKeepalive(sessionId) {
    if (!sessionId || String(sessionId).startsWith('local_mock_')) return;
    try {
      // 使用 keepalive fetch 在标签页关闭瞬间可靠送达退房计费截止时间戳
      const sb = this._supabase;
      if (!sb || !sb.functionsUrl) return;
      const tokenRaw = sb.auth && sb.auth.session && sb.auth.session();
      const headers = { 'Content-Type': 'application/json' };
      if (sb.supabaseKey) headers['apikey'] = sb.supabaseKey;
      if (tokenRaw && tokenRaw.access_token) headers['Authorization'] = 'Bearer ' + tokenRaw.access_token;
      fetch(`${sb.functionsUrl}/voice-token`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'leave', sessionId, reason: 'page_unload' }),
        keepalive: true
      }).catch(() => {});
    } catch (e) {}
  }

  async _invokeBackendControlSilent(controlAction, extraBody = {}) {
    try {
      const sb = await this._getSupabase();
      if (!sb || !this._roomCtx.roomCode) return;
      await sb.functions.invoke('voice-token', {
        body: {
          action: controlAction,
          roomCode: this._roomCtx.roomCode,
          ...extraBody
        }
      });
    } catch (e) {}
  }

  async _refreshUsageOverviewSilent() {
    try {
      const sb = await this._getSupabase();
      if (!sb) return;
      const { data, error } = await sb.rpc('voice_get_usage_overview');
      if (!error && data) {
        voiceUsage.applyServerUsageSnapshot(data);
      }
    } catch (e) {}
  }

  // ========== Supabase Realtime 语音房间协同频道 (Presence + DB + Broadcast) ==========
  async _loadRoomVoiceSettingsFromDb(roomCode) {
    const sb = await this._getSupabase();
    if (!sb || !roomCode) return;
    try {
      const { data, error } = await sb.rpc('voice_ensure_room_settings', { p_room_code: roomCode });
      if (!error && data) {
        this._applyRoomVoiceRow(data, true);
      }
    } catch (e) {
      // 未执行 SQL 迁移前使用内存 + Realtime Broadcast 同步兜底
    }
  }

  async _updateRoomVoiceSettings(patch, toastMsg) {
    const prev = { ...this._roomVoice };
    this._roomVoice = { ...this._roomVoice, ...patch };
    this._syncDiscussCountdown();
    this._emitState();

    // 同时持久化至数据库 voice_room_settings（若已迁移）
    const sb = await this._getSupabase();
    if (sb && this._roomCtx.roomCode) {
      try {
        const { data, error } = await sb.rpc('voice_update_room_settings', {
          p_room_code: this._roomCtx.roomCode,
          p_patch: patch
        });
        if (error && !/function .* does not exist/i.test(error.message || '')) {
          this._roomVoice = prev;
          this._emitState();
          this._toast('语音设置同步失败：' + error.message, 3000);
          return;
        }
        if (data) {
          this._applyRoomVoiceRow(data, true);
        }
      } catch (e) {}
    }

    this._broadcastVoiceSignal('ROOM_VOICE_PATCH', { patch, full: this._roomVoice });
    if (toastMsg) this._toast(toastMsg, 2600);
    await this._reconcileMyChannel('host_patch');
  }

  _applyRoomVoiceRow(row, skipReconcile = false) {
    if (!row || typeof row !== 'object') return;
    this._roomVoice = {
      ...this._roomVoice,
      voice_enabled: row.voice_enabled !== false,
      voice_paused: !!row.voice_paused,
      voice_mode: row.voice_mode === 'TEAM_SPLIT' ? 'TEAM_SPLIT' : VOICE_CHANNELS.ALL,
      match_phase: row.match_phase || this._roomVoice.match_phase,
      auto_split: row.auto_split !== false,
      auto_merge: row.auto_merge !== false,
      auto_reconnect_channel: row.auto_reconnect_channel !== false,
      auto_sync_on_swap: row.auto_sync_on_swap !== false,
      show_voice_status: row.show_voice_status !== false,
      vote_silent_mode: !!row.vote_silent_mode,
      discuss_ends_at: row.discuss_ends_at || null,
      discuss_duration_sec: Number(row.discuss_duration_sec) || 60,
      muted_user_ids: Array.isArray(row.muted_user_ids) ? row.muted_user_ids : [],
      kicked_voice_users: (row.kicked_voice_users && typeof row.kicked_voice_users === 'object') ? row.kicked_voice_users : {},
      session_version: Number(row.session_version) || 1,
      sync_seq: Number(row.sync_seq) || 0
    };
    if (row.room_id) this._roomCtx.roomId = row.room_id;
    this._syncDiscussCountdown();
    this._targetChannel = this.computeTargetChannel(this._roomCtx.userId);
    this._emitState();
    if (!skipReconcile) {
      this._reconcileMyChannel('remote_update');
    }
  }

  async _subscribeRoomVoiceChannel(roomCode) {
    if (this._subscribedRoomCode === roomCode && this._voiceRealtimeChannel) return;
    this._unsubscribeRoomVoiceChannel();
    const sb = await this._getSupabase();
    if (!sb || !roomCode) return;

    this._subscribedRoomCode = roomCode;
    const ch = sb.channel('voice_' + roomCode, {
      config: {
        presence: { key: String(this._roomCtx.userId || TAB_INSTANCE_ID) }
      }
    });

    // 1. Presence 在线语音状态聚合
    ch.on('presence', { event: 'sync' }, () => {
      const state = ch.presenceState() || {};
      this._presencePeers.clear();
      Object.keys(state).forEach((uidKey) => {
        const arr = state[uidKey];
        if (Array.isArray(arr) && arr.length) {
          // 优先取 connected === true 的最新记录
          const activeItem = arr.find((x) => x.connected) || arr[arr.length - 1];
          if (activeItem && activeItem.userId) {
            this._presencePeers.set(String(activeItem.userId), activeItem);
          }
        }
      });
      this._emitState();
    });

    // 2. 数据库 voice_room_settings 权威变更监听
    ch.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'voice_room_settings', filter: 'room_code=eq.' + roomCode },
      (payload) => {
        if (payload && payload.new) {
          this._applyRoomVoiceRow(payload.new, false);
        }
      }
    );

    // 3. 瞬时控制信令广播
    ch.on('broadcast', { event: 'voice_ctrl' }, async (msg) => {
      const data = (msg && msg.payload) || {};
      if (data.type === 'ROOM_VOICE_PATCH' && data.full) {
        this._applyRoomVoiceRow(data.full, false);
      } else if (data.type === 'RESYNC_CHECK') {
        await this._checkAndRepairAbnormalState();
      } else if (data.type === 'FORCE_LEAVE_USER' && String(data.targetUserId) === String(this._roomCtx.userId)) {
        if (this.isConnectedOrConnecting()) {
          await this.leaveVoice({ silentToast: true, reason: 'host_kick' });
          this._toast(data.reason || '你已被房主移出语音频道', 3600);
        }
      } else if (data.type === 'ROOM_VOICE_SHUTDOWN' || data.type === 'ROOM_DISSOLVED') {
        if (this.isConnectedOrConnecting()) {
          await this.leaveVoice({ silentToast: true, reason: 'room_shutdown' });
          this._toast(data.type === 'ROOM_DISSOLVED' ? '房间已解散，语音连接已关闭' : '房主已关闭本房间语音服务', 3200);
        }
      } else if (data.type === 'QUOTA_HARD_STOP') {
        this._quotaHardStopped = true;
        if (this.isConnectedOrConnecting()) {
          await this.leaveVoice({ silentToast: true, reason: 'quota_hard_stop' });
        }
        this._toast('全站免费语音额度已触及 95% 安全硬停线，语音连接已自动终止', 4500);
        this._emitState();
      } else if (data.type === 'SPY_VOTE_CAST' && data.voterUserId) {
        const vUid = String(data.voterUserId);
        if (!this._spyStage.votedUserIds.includes(vUid)) {
          this._spyStage.votedUserIds = [...this._spyStage.votedUserIds, vUid];
          this._emitState();
        }
      }
    });

    this._voiceRealtimeChannel = ch;
    ch.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await this._trackMyPresence();
      }
    });
  }

  _unsubscribeRoomVoiceChannel() {
    if (this._voiceRealtimeChannel) {
      try { this._voiceRealtimeChannel.unsubscribe(); } catch (e) {}
      this._voiceRealtimeChannel = null;
    }
    this._subscribedRoomCode = null;
  }

  async _trackMyPresence() {
    if (!this._voiceRealtimeChannel || !this._roomCtx.userId) return;
    try {
      await this._voiceRealtimeChannel.track({
        userId: String(this._roomCtx.userId),
        name: this._roomCtx.userName,
        connected: this.isConnected(),
        channel: this._actualChannel,
        selfMuted: this._selfMicMuted,
        deafened: this._deafened,
        hasMicError: !!this._micErrorInfo,
        isMock: !!(this._provider && this._provider.isMock),
        ts: Date.now()
      });
    } catch (e) {}
  }

  _broadcastVoiceSignal(type, payload = {}) {
    if (!this._voiceRealtimeChannel) return;
    try {
      this._voiceRealtimeChannel.send({
        type: 'broadcast',
        event: 'voice_ctrl',
        payload: { type, ...payload }
      });
    } catch (e) {}
  }

  // “重新同步语音”本地自检：只有处于错误频道或异常掉线状态才修复，正常状态完全无感！
  async _checkAndRepairAbnormalState() {
    if (!this._roomCtx.active) return;
    const desired = this.computeTargetChannel(this._roomCtx.userId);
    if (this._connState === VOICE_CONN_STATES.ERROR && this._roomVoice.auto_reconnect_channel) {
      await this.reconnectVoice();
      return;
    }
    if (this.isConnected() && (this._actualChannel !== desired || this._currentSessionVersion !== this._roomVoice.session_version)) {
      await this._reconcileMyChannel('resync_repair');
    } else if (this.isConnected()) {
      await this._syncHostMuteToProvider();
    }
  }

  _syncDiscussCountdown() {
    this._clearDiscussTimer();
    const endsIso = this._roomVoice.discuss_ends_at;
    if (!endsIso || this._roomVoice.match_phase !== 'spy_discuss') {
      this._spyStage.discussEndsAtMs = null;
      return;
    }
    const endMs = new Date(endsIso).getTime();
    if (!Number.isFinite(endMs) || endMs <= Date.now()) {
      this._spyStage.discussEndsAtMs = null;
      return;
    }
    this._spyStage.discussEndsAtMs = endMs;
    this._discussTickTimer = setInterval(() => {
      const remain = Math.max(0, Math.ceil((endMs - Date.now()) / 1000));
      voiceBus.emit('spy:discuss-tick', { remainSec: remain });
      if (remain <= 0) {
        this._clearDiscussTimer();
        this._toast('队内【内鬼讨论】倒计时已结束！房主可开启匿名投票或直接进入揭晓', 3200);
        this._emitState();
      }
    }, 1000);
  }

  _clearDiscussTimer() {
    if (this._discussTickTimer) {
      clearInterval(this._discussTickTimer);
      this._discussTickTimer = null;
    }
  }

  _setAutoRestoreFlag(roomCode, active) {
    try {
      const key = 'val_v5_voice_restore_' + roomCode;
      if (active) sessionStorage.setItem(key, '1');
      else sessionStorage.removeItem(key);
    } catch (e) {}
  }

  _checkRefreshAutoRestore(roomCode) {
    try {
      const key = 'val_v5_voice_restore_' + roomCode;
      const shouldRestore = sessionStorage.getItem(key) === '1';
      if (shouldRestore && this._roomVoice.auto_reconnect_channel && voiceSettings.getSnapshot().autoReconnect) {
        // 浏览器刷新后，若麦克风权限仍处于 granted，尝试平滑重回所属频道；若被自动播放策略限制则优雅显示一键恢复条
        setTimeout(() => {
          if (this._roomCtx.active && this._roomCtx.roomCode === roomCode && !this.isConnectedOrConnecting()) {
            this.joinVoice();
          }
        }, 650);
      }
    } catch (e) {}
  }

  _shortChannel(ch) {
    if (ch === VOICE_CHANNELS.TEAM_A) return 'A';
    if (ch === VOICE_CHANNELS.TEAM_B) return 'B';
    if (ch === VOICE_CHANNELS.SPECTATOR) return 'OB';
    return 'ALL';
  }

  // ========== 对外状态快照输出（供 voice-ui.js 渲染）==========
  getStateSnapshot() {
    const prefs = voiceSettings.getSnapshot();
    const perms = voicePermissions.getState();
    const usage = voiceUsage.getSummary();
    const net = this._provider ? this._provider.getNetworkQuality() : { uplink: 0, downlink: 0, rtt: null, lossRate: null };
    const isMock = this._preferMockMode || !!(this._provider && this._provider.isMock);

    let discussRemainSec = 0;
    if (this._spyStage.discussEndsAtMs && this._roomVoice.match_phase === 'spy_discuss') {
      discussRemainSec = Math.max(0, Math.ceil((this._spyStage.discussEndsAtMs - Date.now()) / 1000));
    }

    const playersWithVoice = this._roomCtx.players.map((p) => {
      const visual = this.getPlayerVoiceVisualState(p.user_id);
      return {
        ...p,
        voice: visual,
        localVolume: voiceSettings.getUserVolume(p.user_id),
        locallyMuted: voiceSettings.isUserLocallyMuted(p.user_id),
        hostMuted: this.isUserHostMuted(p.user_id),
        targetChannel: this.computeTargetChannel(p.user_id)
      };
    });

    return {
      room: { ...this._roomCtx, players: playersWithVoice },
      roomVoice: { ...this._roomVoice },
      spyStage: { ...this._spyStage, discussRemainSec },
      connState: this._connState,
      actualChannel: this._actualChannel,
      targetChannel: this.computeTargetChannel(this._roomCtx.userId),
      rtcRoomId: this._currentRtcRoomId,
      isHost: this.isHost(),
      isReferee: this.isReferee(),
      canManageStage: this.canManageVoiceStage(),
      isMock,
      preferMockMode: this._preferMockMode,
      forceMockReason: this._forceMockReason,
      selfMicMuted: this._selfMicMuted,
      hostMutedMe: this.isMeHostMuted(),
      deafened: this._deafened,
      micErrorInfo: this._micErrorInfo,
      autoplayBlocked: this._autoplayBlocked,
      quotaHardStopped: this._quotaHardStopped,
      lastSwitchError: this._lastSwitchError,
      onlineVoiceCount: this.getOnlineVoiceCountInRoom(),
      sessionDurationSec: voiceUsage.getCurrentSessionDurationSec(),
      settings: prefs,
      permissions: perms,
      usage,
      network: net
    };
  }

  getProvider() {
    return this._provider;
  }

  triggerMockSpeakTest() {
    if (this._provider && this._provider.isMock && typeof this._provider.triggerMockSpeakPulse === 'function') {
      if (this._selfMicMuted || this.isMeHostMuted()) {
        this._toast('请先开启麦克风后再测试发言效果', 2000);
        return false;
      }
      this._provider.triggerMockSpeakPulse(2500);
      return true;
    }
    return false;
  }

  _emitState() {
    voiceBus.emit('voice:state', this.getStateSnapshot());
  }
}

export const voiceManager = new VoiceManager();
if (typeof window !== 'undefined') {
  window.voiceManager = voiceManager;
}

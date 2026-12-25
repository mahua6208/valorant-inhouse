// ==========================================================================
// 无畏契约内战房 V5.0 · 语音系统前端 UI 渲染与交互控制器 (voice/voice-ui.js)
// 特性：
// 1. 桌面端右侧 304px 可折叠语音中心 + 窄屏右侧抽屉 + 移动端底部常驻迷你控制条；
// 2. 定点 DOM 更新实现零重排、零卡顿的 #00E5B0 青绿讲话高亮与真实音量声波；
// 3. 独立五分区语音设置弹窗 + 管理员费用监控与白名单安全控制台 + 内鬼 6 阶段讨论/匿名投票条。
// ==========================================================================

import {
  MIC_MODES,
  NETWORK_QUALITY_LABELS,
  PLAYER_VOICE_STATES,
  VOICE_CHANNELS,
  VOICE_CHANNEL_LABELS,
  VOICE_CHANNEL_SHORT,
  VOICE_CONN_STATES,
  VOICE_ICONS,
  escapeVoiceHtml,
  formatPttKeyLabel,
  voiceBus
} from './voice-events.js';
import { voiceSettings } from './voice-settings.js';
import { voiceUsage, formatSecondsClock } from './voice-usage.js';
import { voiceManager } from './voice-manager.js';
import { voicePermissions } from './voice-permissions.js';

const esc = escapeVoiceHtml;
const cssEsc = (s) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
  ? CSS.escape(String(s))
  : String(s).replace(/(["\\])/g, '\\$1');

class VoiceUIController {
  constructor() {
    this._mounted = false;
    this._drawerOpen = false;
    this._settingsOpen = false;
    this._settingsTab = 'input'; // 'input' | 'output' | 'processing' | 'network' | 'privacy'
    this._recordingPttKey = false;
    this._micTesting = false;

    this._adminOpen = false;
    this._adminTab = 'quota'; // 'quota' | 'whitelist' | 'sessions' | 'sandbox'
    this._adminData = { users: [], activeSessions: [], loading: false, error: '' };

    this._cachedDevices = { microphones: [], speakers: [], speakerSwitchSupported: false };
    this._wasteAlert = null;
    this._pttPressing = false;
    this._customDiscussSec = 60;

    // 房主在分队结果页手动点选交换队员的第一个候选 userId
    this._selectedSwapUid = null;

    this._sidebarEl = null;
    this._bottomBarEl = null;
    this._backdropEl = null;
    this._settingsModalEl = null;
    this._adminModalEl = null;

    // 滑块拖动保护：按住滑块拖动期间阻止 innerHTML 重建打断拖拽，松手后立即补绘最新快照
    this._activeSliderEl = null;
    this._pendingRenderSnap = null;
    this._suppressSliderRerender = false;
  }

  init() {
    if (this._mounted || typeof document === 'undefined') return;
    this._mounted = true;

    this._setupRoomShellWrappers();
    this._createGlobalVoiceNodes();
    this._bindEvents();
    this.renderAll(voiceManager.getStateSnapshot());
  }

  // 将 #teamsplitRoom 和 #spyLobbyView 零侵入包裹进 .vc-room-shell，使桌面端自动拥有右侧 304px 语音栏
  _setupRoomShellWrappers() {
    const tsRoom = document.getElementById('teamsplitRoom');
    if (tsRoom && !tsRoom.parentElement.classList.contains('vc-room-main-col')) {
      const shell = document.createElement('div');
      shell.className = 'vc-room-shell';
      shell.id = 'vcShellTeamsplit';
      const mainCol = document.createElement('div');
      mainCol.className = 'vc-room-main-col';
      tsRoom.parentNode.insertBefore(shell, tsRoom);
      mainCol.appendChild(tsRoom);
      shell.appendChild(mainCol);
    }

    const spyLobby = document.getElementById('spyLobbyView');
    if (spyLobby && !spyLobby.parentElement.classList.contains('vc-room-main-col')) {
      const shell = document.createElement('div');
      shell.className = 'vc-room-shell';
      shell.id = 'vcShellSpy';
      const mainCol = document.createElement('div');
      mainCol.className = 'vc-room-main-col';
      spyLobby.parentNode.insertBefore(shell, spyLobby);
      mainCol.appendChild(spyLobby);
      shell.appendChild(mainCol);
    }
  }

  _createGlobalVoiceNodes() {
    // 1. 右侧语音中心（在活跃房间的 vc-room-shell 之间移动停靠，保持单一 DOM 实例）
    this._sidebarEl = document.createElement('aside');
    this._sidebarEl.className = 'vc-sidebar-mount';
    this._sidebarEl.id = 'vcSidebarMount';
    this._sidebarEl.setAttribute('aria-label', '实时语音中心');

    const tsShell = document.getElementById('vcShellTeamsplit');
    if (tsShell) tsShell.appendChild(this._sidebarEl);
    else document.body.appendChild(this._sidebarEl);

    // 2. 窄屏抽屉遮罩
    this._backdropEl = document.createElement('div');
    this._backdropEl.className = 'vc-drawer-backdrop';
    this._backdropEl.onclick = () => this.toggleMobileDrawer(false);
    document.body.appendChild(this._backdropEl);

    // 3. 移动端 / 窄屏底部常驻语音控制条
    this._bottomBarEl = document.createElement('div');
    this._bottomBarEl.className = 'vc-bottom-bar';
    this._bottomBarEl.id = 'vcBottomBar';
    document.body.appendChild(this._bottomBarEl);

    // 4. 独立语音设置弹窗
    this._settingsModalEl = document.createElement('div');
    this._settingsModalEl.className = 'vc-modal-overlay';
    this._settingsModalEl.id = 'vcSettingsModal';
    this._settingsModalEl.setAttribute('role', 'dialog');
    this._settingsModalEl.setAttribute('aria-modal', 'true');
    this._settingsModalEl.onclick = (e) => {
      if (e.target === this._settingsModalEl) this.closeSettingsModal();
    };
    document.body.appendChild(this._settingsModalEl);

    // 5. 管理员费用与白名单控制台弹窗
    this._adminModalEl = document.createElement('div');
    this._adminModalEl.className = 'vc-modal-overlay';
    this._adminModalEl.id = 'vcAdminModal';
    this._adminModalEl.setAttribute('role', 'dialog');
    this._adminModalEl.setAttribute('aria-modal', 'true');
    this._adminModalEl.onclick = (e) => {
      if (e.target === this._adminModalEl) this.closeAdminModal();
    };
    document.body.appendChild(this._adminModalEl);
  }

  _bindEvents() {
    voiceBus.on('voice:state', (snap) => {
      this.renderAll(snap);
    });

    // 高频音量事件：仅做定点 DOM class 与 CSS 变量更新，绝对不触发全量 innerHTML 重建！
    voiceBus.on('speaking:changed', ({ userId, speaking, level }) => {
      this._updateSpeakingDomInPlace(userId, speaking, level);
    });

    voiceBus.on('mic:input-level', ({ rawNormalized }) => {
      if (this._settingsOpen && this._settingsTab === 'input') {
        const fill = document.getElementById('vcMicMeterFill');
        const txt = document.getElementById('vcMicMeterText');
        if (fill) fill.style.width = `${Math.min(100, Math.max(0, rawNormalized))}%`;
        if (txt) txt.textContent = `${rawNormalized}%`;
      }
    });

    voiceBus.on('usage:clock-tick', ({ durationSec }) => {
      const clockEl = document.getElementById('vcSessionClock');
      if (clockEl) clockEl.textContent = formatSecondsClock(durationSec);
    });

    voiceBus.on('usage:waste-warning', (alertObj) => {
      this._wasteAlert = alertObj;
      this.renderAll(voiceManager.getStateSnapshot());
    });

    voiceBus.on('usage:stay-confirmed', () => {
      this._wasteAlert = null;
      this.renderAll(voiceManager.getStateSnapshot());
    });

    voiceBus.on('usage:updated', () => {
      if (this._adminOpen) this._renderAdminModal(voiceManager.getStateSnapshot());
      this._renderSidebar(voiceManager.getStateSnapshot());
    });

    voiceBus.on('network:quality', () => {
      this._updateNetworkDomInPlace(voiceManager.getStateSnapshot());
      if (this._settingsOpen && this._settingsTab === 'network') {
        this._renderSettingsModal(voiceManager.getStateSnapshot());
      }
    });

    voiceBus.on('ptt:state', ({ pressed }) => {
      this._pttPressing = !!pressed;
      const pill = document.getElementById('vcPttStatusPill');
      if (pill) pill.classList.toggle('is-pressing', this._pttPressing);
    });

    voiceBus.on('spy:discuss-tick', ({ remainSec }) => {
      document.querySelectorAll('.js-vc-discuss-countdown').forEach((el) => {
        el.textContent = formatSecondsClock(remainSec);
      });
    });

    voiceBus.on('devices:changed', async () => {
      if (this._settingsOpen) {
        await this._refreshDevicesList();
        this._renderSettingsModal(voiceManager.getStateSnapshot());
      }
    });

    // 监听按键说话自定义按键录制
    window.addEventListener('keydown', (e) => {
      if (!this._recordingPttKey) return;
      e.preventDefault();
      e.stopPropagation();
      this._recordingPttKey = false;
      if (e.code && e.code !== 'Escape') {
        voiceSettings.update({ pttKey: e.code });
      }
      this._renderSettingsModal(voiceManager.getStateSnapshot());
    }, true);

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this._settingsOpen) this.closeSettingsModal();
        if (this._adminOpen) this.closeAdminModal();
        if (this._drawerOpen) this.toggleMobileDrawer(false);
      }
    });

    const endSliderDrag = () => this.endSliderDrag();
    window.addEventListener('pointerup', endSliderDrag, true);
    window.addEventListener('pointercancel', endSliderDrag, true);
    window.addEventListener('mouseup', endSliderDrag, true);
    window.addEventListener('touchend', endSliderDrag, true);
    window.addEventListener('touchcancel', endSliderDrag, true);
  }

  beginSliderDrag(el) {
    this._activeSliderEl = el || true;
  }

  endSliderDrag() {
    if (!this._activeSliderEl) return;
    this._activeSliderEl = null;
    if (this._pendingRenderSnap) {
      const pending = this._pendingRenderSnap;
      this._pendingRenderSnap = null;
      this.renderAll(pending);
    }
  }

  onPlayerVolumeInput(uid, val, inputEl) {
    const numVal = Number(val);
    if (!Number.isFinite(numVal)) return;
    this._suppressSliderRerender = true;
    try {
      if (numVal > 0 && voiceSettings.isUserLocallyMuted(uid)) {
        voiceSettings.setUserLocallyMuted(uid, false);
      }
      voiceManager.setPlayerLocalVolume(uid, numVal);
      const selector = `.vc-vol-slider[data-vc-vol-uid="${cssEsc(uid)}"]`;
      document.querySelectorAll(selector).forEach((el) => {
        if (el !== inputEl) el.value = String(numVal);
        const pctEl = el.nextElementSibling;
        if (pctEl && pctEl.classList.contains('vc-vol-pct')) {
          pctEl.textContent = `${numVal}%`;
        }
        const muteBtn = el.previousElementSibling;
        if (numVal > 0 && muteBtn && muteBtn.classList.contains('vc-mini-op-btn')) {
          muteBtn.classList.remove('is-muted');
          muteBtn.innerHTML = VOICE_ICONS.volume;
        }
      });
    } finally {
      this._suppressSliderRerender = false;
    }
  }

  onSettingSliderInput(key, val, inputEl) {
    const numVal = Number(val);
    if (!Number.isFinite(numVal)) return;
    this._suppressSliderRerender = true;
    try {
      if (inputEl && inputEl.parentElement) {
        const valSpan = inputEl.parentElement.querySelector('.vc-field-title span:last-child');
        if (valSpan) valSpan.textContent = `${numVal}%`;
      }
      if (key === 'vadThreshold' && this._settingsModalEl) {
        const mark = this._settingsModalEl.querySelector('.vc-level-threshold-mark');
        if (mark) mark.style.left = `${numVal}%`;
      }
      voiceSettings.update({ [key]: numVal });
    } finally {
      this._suppressSliderRerender = false;
    }
  }

  // ========== 主渲染协调 ==========
  renderAll(snap) {
    if (!this._mounted || !snap) return;
    if (this._suppressSliderRerender) return;
    if (this._activeSliderEl) {
      this._pendingRenderSnap = snap;
      return;
    }
    this._dockSidebarToActiveShell(snap);
    this._renderSidebar(snap);
    this._renderBottomBar(snap);
    this.syncExternalPlayerCards(snap);
    this._renderMatchAndSpyStageBars(snap);
    if (this._settingsOpen) {
      this._renderSettingsModal(snap);
    }
  }

  _dockSidebarToActiveShell(snap) {
    const tsShell = document.getElementById('vcShellTeamsplit');
    const spyShell = document.getElementById('vcShellSpy');
    const active = snap.room && snap.room.active;
    const isSpyLobby = active && snap.room.source === 'spy_lobby';
    const collapsed = !!(snap.settings && snap.settings.panelCollapsed);

    if (tsShell) {
      const tsActive = active && !isSpyLobby;
      tsShell.classList.toggle('has-active-room', tsActive);
      tsShell.classList.toggle('is-voice-collapsed', tsActive && collapsed);
      if (tsActive && this._sidebarEl.parentElement !== tsShell) {
        tsShell.appendChild(this._sidebarEl);
      }
    }
    if (spyShell) {
      spyShell.classList.toggle('has-active-room', isSpyLobby);
      spyShell.classList.toggle('is-voice-collapsed', isSpyLobby && collapsed);
      if (isSpyLobby && this._sidebarEl.parentElement !== spyShell) {
        spyShell.appendChild(this._sidebarEl);
      }
    }
    if (!active) {
      this._drawerOpen = false;
      this._sidebarEl.classList.remove('is-drawer-open');
      this._backdropEl.classList.remove('is-open');
    }
  }

  toggleCollapse() {
    const cur = voiceSettings.getSnapshot().panelCollapsed;
    voiceSettings.update({ panelCollapsed: !cur });
  }

  toggleMobileDrawer(forceState) {
    this._drawerOpen = forceState !== undefined ? !!forceState : !this._drawerOpen;
    if (this._sidebarEl) this._sidebarEl.classList.toggle('is-drawer-open', this._drawerOpen);
    if (this._backdropEl) this._backdropEl.classList.toggle('is-open', this._drawerOpen);
  }

  // ========== 右侧语音中心主面板渲染 ==========
  _renderSidebar(snap) {
    if (!this._sidebarEl) return;
    if (this._suppressSliderRerender) return;
    if (this._activeSliderEl) {
      this._pendingRenderSnap = snap;
      return;
    }
    if (!snap.room || !snap.room.active) {
      this._sidebarEl.innerHTML = '';
      return;
    }

    // 桌面端折叠竖条态（仅宽屏有效，窄屏抽屉展开时始终展示完整面板）
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 1220;
    if (snap.settings.panelCollapsed && !isNarrow) {
      const connected = snap.connState === VOICE_CONN_STATES.CONNECTED;
      const chShort = connected ? VOICE_CHANNEL_SHORT[snap.actualChannel] || 'ALL' : 'OFF';
      this._sidebarEl.innerHTML = `
        <div class="vc-collapsed-rail${connected ? ' is-connected' : ''}" role="button" tabindex="0" title="展开实时语音中心" onclick="window.voiceUI.toggleCollapse()">
          <span class="vc-rail-icon">${VOICE_ICONS.expandLeft}</span>
          <span class="vc-rail-icon">${connected ? (snap.selfMicMuted || snap.hostMutedMe ? VOICE_ICONS.micOff : VOICE_ICONS.micOn) : VOICE_ICONS.phoneJoin}</span>
          <span class="vc-rail-count">${esc(chShort)} · ${snap.onlineVoiceCount}</span>
          <span class="vc-rail-label">语音中心</span>
        </div>
      `;
      return;
    }

    const connected = snap.connState === VOICE_CONN_STATES.CONNECTED;
    const connecting = [VOICE_CONN_STATES.CONNECTING, VOICE_CONN_STATES.SWITCHING, VOICE_CONN_STATES.RECONNECTING].includes(snap.connState);
    const activeCh = connected ? snap.actualChannel : snap.targetChannel;
    const roomCode = snap.room.roomCode || '------';
    const chCodeText = `${roomCode}-${VOICE_CHANNEL_SHORT[activeCh] || 'ALL'}`;
    const chLabelText = connected
      ? (VOICE_CHANNEL_LABELS[activeCh] || '公共语音频道')
      : `待加入 · 目标：${VOICE_CHANNEL_LABELS[snap.targetChannel] || '公共频道'}`;

    const panelTone = !connected
      ? ''
      : (activeCh === VOICE_CHANNELS.TEAM_A ? ' is-team-a' : (activeCh === VOICE_CHANNELS.TEAM_B ? ' is-team-b' : ' is-connected'));
    const chBoxTone = !connected
      ? ' ch-offline'
      : (activeCh === VOICE_CHANNELS.TEAM_A ? ' ch-team-a' : (activeCh === VOICE_CHANNELS.TEAM_B ? ' ch-team-b' : ''));

    const connLabelMap = {
      [VOICE_CONN_STATES.DISCONNECTED]: '未连接语音',
      [VOICE_CONN_STATES.CONNECTING]: '正在连接频道...',
      [VOICE_CONN_STATES.CONNECTED]: '实时语音已连接',
      [VOICE_CONN_STATES.SWITCHING]: '正在安全切换频道...',
      [VOICE_CONN_STATES.RECONNECTING]: '网络波动重连中...',
      [VOICE_CONN_STATES.ERROR]: '连接异常已安全断开'
    };

    const rttText = (connected && !snap.isMock && snap.network && snap.network.rtt !== null)
      ? `${snap.network.rtt} ms`
      : '延迟: 暂不可用';

    const showAdminBtn = snap.permissions && (snap.permissions.role === 'super_admin' || snap.permissions.role === 'admin');

    // 顶部异常/告警条收集
    const alertsHtml = this._buildAlertsHtml(snap);

    // 麦克风模式提示
    let micModeText = '自由麦模式';
    let pttExtraHtml = '';
    if (snap.settings.micMode === MIC_MODES.VAD) {
      micModeText = `语音激活（阈值 ${snap.settings.vadThreshold}%）`;
    } else if (snap.settings.micMode === MIC_MODES.PTT) {
      micModeText = '按键说话（网页焦点内）';
      pttExtraHtml = `<span class="vc-ptt-pill${this._pttPressing ? ' is-pressing' : ''}" id="vcPttStatusPill">按住 ${esc(formatPttKeyLabel(snap.settings.pttKey))}</span>`;
    } else if (connected && snap.isMock && !snap.selfMicMuted && !snap.hostMutedMe) {
      pttExtraHtml = `<button type="button" class="vc-ptt-pill" style="cursor:pointer;" onclick="window.voiceManager.triggerMockSpeakTest()" title="在模拟模式下触发 2.5 秒发言声波测试">测试声波</button>`;
    }

    // 成员列表排序：同频道在线优先 -> 其他在线 -> 未连接 -> BOT
    const sortedPlayers = [...(snap.room.players || [])].sort((a, b) => {
      if (a.is_bot !== b.is_bot) return a.is_bot ? 1 : -1;
      const aOn = a.voice.state !== PLAYER_VOICE_STATES.OFFLINE;
      const bOn = b.voice.state !== PLAYER_VOICE_STATES.OFFLINE;
      if (aOn !== bOn) return aOn ? -1 : 1;
      const aSame = a.voice.channel && a.voice.channel === snap.actualChannel;
      const bSame = b.voice.channel && b.voice.channel === snap.actualChannel;
      if (aSame !== bSame) return aSame ? -1 : 1;
      return 0;
    });

    const membersHtml = sortedPlayers.map((p) => this._renderPanelMemberCard(p, snap)).join('');

    // 房主专属管理区
    const hostZoneHtml = snap.isHost ? this._renderHostZoneHtml(snap) : '';

    this._sidebarEl.innerHTML = `
      <div class="vc-panel${panelTone}">
        <div class="vc-head">
          <div class="vc-head-left">
            <div class="vc-kicker-row">
              <span class="vc-kicker" translate="no">VOICE COMMS</span>
              <span class="vc-mode-pill ${snap.isMock ? 'is-mock' : 'is-live'}">${snap.isMock ? '模拟模式' : '火山RTC'}</span>
            </div>
            <div class="vc-title">
              <span>战术语音中心</span>
              <span style="font-size:12px;color:var(--vc-text-sub);font-weight:600;">(${snap.onlineVoiceCount}人在线)</span>
            </div>
          </div>
          <div class="vc-head-actions">
            ${showAdminBtn ? `<button type="button" class="vc-icon-btn" onclick="window.voiceUI.openAdminModal()" title="语音额度与白名单管理" aria-label="语音额度与白名单管理">${VOICE_ICONS.adminQuota}</button>` : ''}
            <button type="button" class="vc-icon-btn" onclick="window.voiceUI.openSettingsModal()" title="语音设置" aria-label="打开语音设置">${VOICE_ICONS.settings}</button>
            ${isNarrow
              ? `<button type="button" class="vc-icon-btn" onclick="window.voiceUI.toggleMobileDrawer(false)" title="收起语音抽屉" aria-label="收起语音抽屉">${VOICE_ICONS.close}</button>`
              : `<button type="button" class="vc-icon-btn" onclick="window.voiceUI.toggleCollapse()" title="折叠语音面板" aria-label="折叠语音面板">${VOICE_ICONS.collapseRight}</button>`
            }
          </div>
        </div>

        ${alertsHtml}

        <div class="vc-channel-card">
          <div class="vc-channel-top">
            <span class="vc-conn-badge state-${esc(snap.connState)}">
              <span class="vc-conn-dot"></span>
              <span>${esc(connLabelMap[snap.connState] || snap.connState)}</span>
            </span>
            <span class="vc-net-mini" id="vcNetMiniText">
              ${VOICE_ICONS.signal}
              <span>${esc(rttText)}</span>
            </span>
          </div>
          <div class="vc-channel-box${chBoxTone}">
            <div>
              <div class="vc-ch-code">${esc(chCodeText)}</div>
              <div class="vc-ch-name">${esc(chLabelText)}</div>
            </div>
            ${connected ? `<span class="vc-ch-mini-tag" id="vcSessionClock">${esc(formatSecondsClock(snap.sessionDurationSec))}</span>` : ''}
          </div>
        </div>

        <div class="vc-self-controls">
          ${connected || connecting
            ? `<button type="button" class="vc-join-btn is-leave" onclick="window.voiceManager.leaveVoice()" ${connecting ? 'disabled' : ''}>
                ${VOICE_ICONS.phoneLeave}
                <span>${connecting ? '频道连接处理中...' : '退出语音'}</span>
              </button>`
            : `<button type="button" class="vc-join-btn" onclick="window.voiceManager.joinVoice()" ${(!snap.isMock && snap.permissions?.unmigratedFallback) || !snap.roomVoice.voice_enabled || snap.quotaHardStopped ? 'disabled' : ''}>
                ${VOICE_ICONS.phoneJoin}
                <span>${!snap.roomVoice.voice_enabled ? '房主已关闭全房语音' : (snap.quotaHardStopped ? '已达到额度保护线' : '加入语音')}</span>
              </button>`
          }

          <div class="vc-media-btn-grid">
            <button type="button"
              class="vc-ctrl-btn ${snap.hostMutedMe ? 'is-muted-danger' : (snap.selfMicMuted ? 'is-muted-danger' : (connected ? 'is-active-good' : ''))}"
              onclick="window.voiceManager.toggleSelfMic()"
              ${!connected ? 'disabled' : ''}>
              ${snap.hostMutedMe ? VOICE_ICONS.micLocked : (snap.selfMicMuted ? VOICE_ICONS.micOff : VOICE_ICONS.micOn)}
              <span>${snap.hostMutedMe ? '已被禁言' : (snap.selfMicMuted ? '已闭麦' : '麦克风开')}</span>
            </button>

            <button type="button"
              class="vc-ctrl-btn ${snap.deafened ? 'is-muted-danger' : ''}"
              onclick="window.voiceManager.toggleDeafen()"
              ${!connected ? 'disabled' : ''}>
              ${snap.deafened ? VOICE_ICONS.headsetOff : VOICE_ICONS.headsetOn}
              <span>${snap.deafened ? '耳机已静音' : '耳机正常'}</span>
            </button>
          </div>

          <div class="vc-mic-mode-hint">
            <span>发言模式：${esc(micModeText)}</span>
            ${pttExtraHtml}
          </div>
        </div>

        <div class="vc-members-sec">
          <div class="vc-sec-head">
            <span>房间成员语音状态 (${sortedPlayers.length})</span>
            <span>${snap.roomVoice.voice_mode === 'TEAM_SPLIT' ? '红蓝队内隔离中' : '全员公共互通'}</span>
          </div>
          ${membersHtml || '<div class="vc-field-desc">等待成员进入房间...</div>'}
        </div>

        ${hostZoneHtml}
      </div>
    `;
  }

  _buildAlertsHtml(snap) {
    const blocks = [];
    if (!snap.isMock && snap.permissions?.unmigratedFallback) {
      blocks.push('<div class="vc-alert-strip is-info">语音后台尚未就绪，暂时无法通话。分队功能可正常使用。</div>');
    }
    if (snap.isMock) {
      blocks.push(`
        <div class="vc-alert-strip is-warn">
          <div><strong>模拟模式运行中：</strong>当前不连接外部计费服务器、不产生任何 RTC 费用${snap.forceMockReason ? `（${esc(snap.forceMockReason)}）` : ''}。</div>
        </div>
      `);
    }

    if (snap.usage && (snap.usage.alertLevel === 'hard_stop' || snap.quotaHardStopped)) {
      blocks.push(`
        <div class="vc-alert-strip is-error">
          <div><strong>免费额度保护已生效：</strong>预计用量已达 ${snap.usage.projectedPercent}%（≥${snap.usage.hardStopThreshold}% 硬停线），已停止签发凭证并断开连接，实际费用以服务商账单为准。</div>
        </div>
      `);
    } else if (snap.usage && snap.usage.alertLevel === 'critical') {
      blocks.push(`
        <div class="vc-alert-strip is-error">
          <div><strong>免费额度严重预警：</strong>已用 ${snap.usage.usedPercent}%，预计仅剩 ${snap.usage.estimatedRemainingMinutes} 分钟（10人约可用 ${esc(snap.usage.tenPlayerDurationText)}）。</div>
        </div>
      `);
    } else if (snap.usage && snap.usage.alertLevel === 'warning' && (snap.isHost || (snap.permissions && snap.permissions.role !== 'player'))) {
      blocks.push(`
        <div class="vc-alert-strip is-warn">
          <div><strong>额度提醒：</strong>本月免费语音额度剩余不足 20%（剩余约 ${snap.usage.estimatedRemainingMinutes} 分钟）。</div>
        </div>
      `);
    }

    if (snap.autoplayBlocked) {
      blocks.push(`
        <div class="vc-alert-strip is-warn">
          <div>浏览器自动播放限制已静音队友语音，请点击下方按钮恢复收听：</div>
          <div class="vc-alert-actions">
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.unlockAutoplayAudio()">立即恢复队友声音</button>
          </div>
        </div>
      `);
    }

    if (snap.connState === VOICE_CONN_STATES.ERROR || snap.lastSwitchError) {
      blocks.push(`
        <div class="vc-alert-strip is-error">
          <div>${esc(snap.lastSwitchError || '语音连接已中断，当前处于安全断开态（不会串音）')}</div>
          ${!snap.quotaHardStopped ? `<div class="vc-alert-actions"><button type="button" class="vc-host-btn" onclick="window.voiceManager.reconnectVoice()">${VOICE_ICONS.sync}<span>重试连接</span></button></div>` : ''}
        </div>
      `);
    }

    if (this._wasteAlert) {
      blocks.push(`
        <div class="vc-alert-strip is-info">
          <div>${esc(this._wasteAlert.message)}</div>
          <div class="vc-alert-actions">
            <button type="button" class="vc-host-btn" onclick="window.voiceUsageConfirmStay()">继续使用语音</button>
            <button type="button" class="vc-host-btn is-danger" onclick="window.voiceManager.leaveVoice()">立即退出省流</button>
          </div>
        </div>
      `);
    }

    return blocks.join('');
  }

  _getVoiceIconByVisualState(state) {
    switch (state) {
      case PLAYER_VOICE_STATES.SPEAKING: return VOICE_ICONS.micSpeaking;
      case PLAYER_VOICE_STATES.IDLE: return VOICE_ICONS.micOn;
      case PLAYER_VOICE_STATES.SELF_MUTED: return VOICE_ICONS.micOff;
      case PLAYER_VOICE_STATES.HOST_MUTED: return VOICE_ICONS.micLocked;
      case PLAYER_VOICE_STATES.WARNING: return VOICE_ICONS.micWarning;
      default: return VOICE_ICONS.micOffline;
    }
  }

  _renderPanelMemberCard(p, snap) {
    const uid = String(p.user_id);
    const isSelf = uid === String(snap.room.userId);
    const v = p.voice || { state: PLAYER_VOICE_STATES.OFFLINE, label: '未加入语音', level: 0 };
    const isSpeaking = v.state === PLAYER_VOICE_STATES.SPEAKING;
    const isOffline = v.state === PLAYER_VOICE_STATES.OFFLINE;
    const teamCls = p.team === 'A' ? ' team-a' : (p.team === 'B' ? ' team-b' : '');
    const initial = esc((p.name || 'P').charAt(0).toUpperCase());

    let chTag = '';
    if (p.is_bot) {
      chTag = '<span class="vc-ch-mini-tag">BOT</span>';
    } else if (v.channel) {
      const chShort = VOICE_CHANNEL_SHORT[v.channel] || 'ALL';
      const tone = v.channel === VOICE_CHANNELS.TEAM_A ? ' is-a' : (v.channel === VOICE_CHANNELS.TEAM_B ? ' is-b' : '');
      const isolatedFromMe = snap.connState === VOICE_CONN_STATES.CONNECTED && snap.actualChannel && v.channel !== snap.actualChannel;
      chTag = `<span class="vc-ch-mini-tag${tone}" title="${isolatedFromMe ? '处于隔离频道，双方互不可听' : '与你在同一语音频道'}">${esc(chShort)}${isolatedFromMe ? '·隔离' : ''}</span>`;
    }

    const maxVol = snap.settings.enableSafeBoost ? 200 : 100;
    const showVolumeRow = !isSelf && !p.is_bot;
    const showHostBtns = snap.isHost && !isSelf && !p.is_bot;

    return `
      <div class="vc-member-item${teamCls}${isSpeaking ? ' is-speaking' : ''}${isOffline ? ' is-offline' : ''}" data-vc-member-uid="${esc(uid)}">
        <div class="vc-member-top">
          <div class="vc-member-who">
            <span class="vc-avatar">${initial}</span>
            <div class="vc-member-name-wrap">
              <div class="vc-member-name-row">
                <span class="vc-member-name">${esc(p.name)}${isSelf ? ' (我)' : ''}</span>
                ${chTag}
              </div>
              <div class="vc-member-sub js-vc-sub-label">${esc(v.label)}</div>
            </div>
          </div>

          <div class="vc-state-indicator">
            <span class="vc-wave-bars${isSpeaking ? ' is-active' : ''}" style="--vc-level:${v.level || 0}"><span></span><span></span><span></span></span>
            <span class="vc-state-icon vc-state-${esc(v.state)} js-vc-state-icon" title="${esc(v.label)}">
              ${this._getVoiceIconByVisualState(v.state)}
            </span>
          </div>
        </div>

        ${showVolumeRow ? `
          <div class="vc-member-vol-row">
            <button type="button"
              class="vc-mini-op-btn${p.locallyMuted ? ' is-muted' : ''}"
              title="${p.locallyMuted ? '取消本地屏蔽（仅影响你自己）' : '单独屏蔽该玩家声音（仅影响你自己）'}"
              onclick="window.voiceManager.togglePlayerLocalMute('${esc(uid)}')">
              ${p.locallyMuted ? VOICE_ICONS.volumeMute : VOICE_ICONS.volume}
            </button>
            <input type="range" class="vc-vol-slider" data-vc-vol-uid="${esc(uid)}" min="0" max="${maxVol}" value="${p.locallyMuted ? 0 : p.localVolume}"
              aria-label="调节 ${esc(p.name)} 的音量"
              onpointerdown="window.voiceUI.beginSliderDrag(this)"
              ontouchstart="window.voiceUI.beginSliderDrag(this)"
              oninput="window.voiceUI.onPlayerVolumeInput('${esc(uid)}', Number(this.value), this)"
              onchange="window.voiceUI.onPlayerVolumeInput('${esc(uid)}', Number(this.value), this)">
            <span class="vc-vol-pct">${p.locallyMuted ? '静音' : (p.localVolume + '%')}</span>

            ${showHostBtns ? `
              <button type="button"
                class="vc-mini-op-btn${p.hostMuted ? ' is-muted' : ''}"
                title="${p.hostMuted ? '解除房主禁言（不强开其麦克风）' : '房主禁言该玩家'}"
                onclick="window.voiceManager.hostToggleMuteUser('${esc(uid)}','${esc(p.name)}')">
                ${VOICE_ICONS.micLocked}
              </button>
              <button type="button"
                class="vc-mini-op-btn"
                title="将该玩家移出语音频道"
                onclick="window.voiceManager.hostKickUserFromVoice('${esc(uid)}','${esc(p.name)}')">
                ${VOICE_ICONS.kickVoice}
              </button>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  _renderHostZoneHtml(snap) {
    const rv = snap.roomVoice;
    const isSplit = rv.voice_mode === 'TEAM_SPLIT';
    return `
      <div class="vc-host-zone">
        <div class="vc-sec-head">
          <span>房主语音管理控制台</span>
          <span>v${rv.session_version || 1}</span>
        </div>

        <div class="vc-host-grid">
          <button type="button"
            class="vc-host-btn is-primary${isSplit ? ' is-isolated' : ''}"
            onclick="window.voiceManager.hostToggleTeamIsolation()"
            ${!rv.voice_enabled ? 'disabled' : ''}>
            ${VOICE_ICONS.shieldSplit}
            <span>${isSplit ? '恢复全员语音' : '屏蔽敌方语音'}</span>
          </button>

          <button type="button" class="vc-host-btn" onclick="window.voiceManager.hostResyncVoice()" ${!rv.voice_enabled ? 'disabled' : ''} title="仅纠偏处于错误频道或异常掉线的成员">
            ${VOICE_ICONS.sync}
            <span>重新同步语音</span>
          </button>

          <button type="button" class="vc-host-btn" onclick="window.voiceManager.hostGatherAllToLobby()" ${!rv.voice_enabled ? 'disabled' : ''} title="将已加入语音的成员全部召回公共频道">
            ${VOICE_ICONS.gatherAll}
            <span>全员集合</span>
          </button>

          <button type="button" class="vc-host-btn${rv.voice_paused ? ' is-danger' : ''}" onclick="window.voiceManager.hostTogglePauseRoomVoice()" ${!rv.voice_enabled ? 'disabled' : ''}>
            ${VOICE_ICONS.micLocked}
            <span>${rv.voice_paused ? '恢复全房发言' : '全房静默禁言'}</span>
          </button>

          <button type="button" class="vc-host-btn is-danger" onclick="window.voiceManager.hostToggleRoomVoiceEnabled()">
            ${VOICE_ICONS.powerOff}
            <span>${rv.voice_enabled ? '关闭全房语音' : '开启全房语音'}</span>
          </button>
        </div>

        <div class="vc-host-checks">
          <label class="vc-check-item">
            <input type="checkbox" ${rv.auto_split ? 'checked' : ''} onchange="window.voiceManager.hostUpdateAutoOption('auto_split', this.checked)">
            <span>比赛开始自动隔离双方语音</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${rv.auto_merge ? 'checked' : ''} onchange="window.voiceManager.hostUpdateAutoOption('auto_merge', this.checked)">
            <span>比赛结束自动恢复全员语音</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${rv.auto_reconnect_channel ? 'checked' : ''} onchange="window.voiceManager.hostUpdateAutoOption('auto_reconnect_channel', this.checked)">
            <span>玩家重连自动回到所属频道</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${rv.auto_sync_on_swap ? 'checked' : ''} onchange="window.voiceManager.hostUpdateAutoOption('auto_sync_on_swap', this.checked)">
            <span>手动换队后自动同步频道</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${rv.show_voice_status ? 'checked' : ''} onchange="window.voiceManager.hostUpdateAutoOption('show_voice_status', this.checked)">
            <span>显示玩家实时发言状态</span>
          </label>
        </div>
      </div>
    `;
  }

  // ========== 移动端 / 窄屏底部常驻语音控制条（第十九节）==========
  _renderBottomBar(snap) {
    if (!this._bottomBarEl) return;
    if (!snap.room || !snap.room.active) {
      this._bottomBarEl.classList.remove('has-active-room', 'is-connected');
      this._bottomBarEl.innerHTML = '';
      return;
    }

    const connected = snap.connState === VOICE_CONN_STATES.CONNECTED;
    this._bottomBarEl.classList.add('has-active-room');
    this._bottomBarEl.classList.toggle('is-connected', connected);

    const activeCh = connected ? snap.actualChannel : snap.targetChannel;
    const chTitle = connected
      ? `${snap.room.roomCode}-${VOICE_CHANNEL_SHORT[activeCh] || 'ALL'} · ${VOICE_CHANNEL_LABELS[activeCh] || '公共频道'}`
      : `语音未连接（点此展开语音面板 · ${snap.onlineVoiceCount}人在线）`;

    const speakingNames = (snap.room.players || [])
      .filter((p) => p.voice && p.voice.state === PLAYER_VOICE_STATES.SPEAKING)
      .map((p) => p.name);
    const speakerLine = connected
      ? (speakingNames.length ? `正在讲话：${speakingNames.join('、')}` : (snap.isMock ? '模拟模式已就绪 · 点击展开控制' : '当前无人讲话 · 点击展开列表'))
      : '加入语音即可在同一网页完成分队与战术沟通';

    this._bottomBarEl.innerHTML = `
      <div class="vc-bottom-inner">
        <div class="vc-bottom-info" role="button" tabindex="0" onclick="window.voiceUI.toggleMobileDrawer()">
          <div class="vc-bottom-ch">
            <span class="vc-conn-dot" style="background:${connected ? 'var(--vc-speak)' : 'var(--vc-text-muted)'}"></span>
            <span>${esc(chTitle)}</span>
          </div>
          <div class="vc-bottom-speaker" id="vcBottomSpeakerLine">${esc(speakerLine)}</div>
        </div>

        <div class="vc-bottom-actions">
          ${connected
            ? `
              <button type="button" class="vc-icon-btn ${snap.selfMicMuted || snap.hostMutedMe ? 'is-danger-active' : 'is-speak-active'}" onclick="window.voiceManager.toggleSelfMic()" aria-label="麦克风开关">
                ${snap.hostMutedMe ? VOICE_ICONS.micLocked : (snap.selfMicMuted ? VOICE_ICONS.micOff : VOICE_ICONS.micOn)}
              </button>
              <button type="button" class="vc-icon-btn ${snap.deafened ? 'is-danger-active' : ''}" onclick="window.voiceManager.toggleDeafen()" aria-label="耳机静音开关">
                ${snap.deafened ? VOICE_ICONS.headsetOff : VOICE_ICONS.headsetOn}
              </button>
              <button type="button" class="vc-icon-btn is-danger-active" onclick="window.voiceManager.leaveVoice()" title="断开语音" aria-label="断开语音">
                ${VOICE_ICONS.phoneLeave}
              </button>
            `
            : `
              <button type="button" class="vc-host-btn" style="background:var(--vc-red);color:#fff;border-color:var(--vc-red);" onclick="window.voiceManager.joinVoice()">
                ${VOICE_ICONS.phoneJoin}<span>加入语音</span>
              </button>
            `
          }
          <button type="button" class="vc-icon-btn" onclick="window.voiceUI.openSettingsModal()" aria-label="语音设置">
            ${VOICE_ICONS.settings}
          </button>
        </div>
      </div>
    `;
  }

  // ========== 分队名单与内鬼名单卡片 6 态徽章同步与高频无重排讲话点亮 ==========
  syncExternalPlayerCards(snap) {
    if (!snap || !snap.room || !snap.room.active) return;
    const playerMap = new Map();
    (snap.room.players || []).forEach((p) => playerMap.set(String(p.user_id), p));

    document.querySelectorAll('[data-voice-uid]').forEach((cardEl) => {
      const uid = cardEl.getAttribute('data-voice-uid');
      if (!uid) return;
      const p = playerMap.get(String(uid));
      const v = p ? p.voice : { state: PLAYER_VOICE_STATES.OFFLINE, label: '未加入语音', level: 0 };
      cardEl.classList.toggle('vc-card-speaking', v.state === PLAYER_VOICE_STATES.SPEAKING);

      let slot = cardEl.querySelector('.js-vc-card-badge-slot');
      if (!slot) return;

      if (!snap.roomVoice.show_voice_status || (p && p.is_bot)) {
        slot.innerHTML = '';
        return;
      }

      const isSpeaking = v.state === PLAYER_VOICE_STATES.SPEAKING;
      slot.innerHTML = `
        <span class="vc-inline-badge state-${esc(v.state)}" title="${esc(v.label)}">
          ${this._getVoiceIconByVisualState(v.state)}
          <span class="vc-wave-bars${isSpeaking ? ' is-active' : ''}" style="--vc-level:${v.level || 0}"><span></span><span></span><span></span></span>
        </span>
      `;
    });
  }

  _updateSpeakingDomInPlace(userId, speaking, level) {
    const uid = String(userId || '');
    if (!uid) return;
    const snap = voiceManager.getStateSnapshot();
    const p = (snap.room.players || []).find((x) => String(x.user_id) === uid);
    const v = p ? p.voice : voiceManager.getPlayerVoiceVisualState(uid);
    const isSpk = v.state === PLAYER_VOICE_STATES.SPEAKING;

    // 1. 更新语音中心成员卡片
    document.querySelectorAll(`[data-vc-member-uid="${cssEsc(uid)}"]`).forEach((item) => {
      item.classList.toggle('is-speaking', isSpk);
      const wave = item.querySelector('.vc-wave-bars');
      if (wave) {
        wave.classList.toggle('is-active', isSpk);
        wave.style.setProperty('--vc-level', String(level || 0));
      }
      const iconWrap = item.querySelector('.js-vc-state-icon');
      if (iconWrap) {
        iconWrap.className = `vc-state-icon vc-state-${v.state} js-vc-state-icon`;
        iconWrap.innerHTML = this._getVoiceIconByVisualState(v.state);
      }
      const sub = item.querySelector('.js-vc-sub-label');
      if (sub) sub.textContent = v.label;
    });

    // 2. 更新外部原分队卡片与内鬼卡片
    document.querySelectorAll(`[data-voice-uid="${cssEsc(uid)}"]`).forEach((cardEl) => {
      cardEl.classList.toggle('vc-card-speaking', isSpk);
      const badge = cardEl.querySelector('.vc-inline-badge');
      if (badge) {
        badge.className = `vc-inline-badge state-${v.state}`;
        badge.title = v.label;
        badge.innerHTML = `
          ${this._getVoiceIconByVisualState(v.state)}
          <span class="vc-wave-bars${isSpk ? ' is-active' : ''}" style="--vc-level:${level || 0}"><span></span><span></span><span></span></span>
        `;
      }
    });

    // 3. 更新移动端底栏正在讲话者提示
    const bottomLine = document.getElementById('vcBottomSpeakerLine');
    if (bottomLine && snap.connState === VOICE_CONN_STATES.CONNECTED) {
      const names = (snap.room.players || [])
        .filter((x) => x.voice && x.voice.state === PLAYER_VOICE_STATES.SPEAKING)
        .map((x) => x.name);
      bottomLine.textContent = names.length ? `正在讲话：${names.join('、')}` : '当前无人讲话 · 点击展开列表';
    }
  }

  _updateNetworkDomInPlace(snap) {
    const el = document.getElementById('vcNetMiniText');
    if (!el) return;
    const connected = snap.connState === VOICE_CONN_STATES.CONNECTED;
    const rttText = (connected && !snap.isMock && snap.network && snap.network.rtt !== null)
      ? `${snap.network.rtt} ms`
      : '延迟: 暂不可用';
    el.innerHTML = `${VOICE_ICONS.signal}<span>${esc(rttText)}</span>`;
  }

  // ========== 分队比赛控制条 & 内鬼讨论/匿名投票语音阶段条 ==========
  _renderMatchAndSpyStageBars(snap) {
    // 1. 内战分队 5V5 结果页的“开始比赛 / 结束比赛 / 手动交换队员”联动栏
    const tsMount = document.getElementById('tsVoiceMatchStageMount');
    if (tsMount) {
      if (!snap.room.active || snap.room.source !== 'teamsplit') {
        tsMount.innerHTML = '';
      } else {
        const phase = snap.roomVoice.match_phase;
        const inMatch = phase === 'in_match';
        const isPost = phase === 'post_match';
        const statusDesc = inMatch
          ? '比赛进行中 · 双方语音已按 A/B 阵营自动隔离（互不可听）'
          : (isPost ? '比赛已结束 · 全员已返回公共语音频道进行复盘讨论' : '赛前准备阶段 · 当前保持全员公共语音频道');

        const swapHint = snap.isHost
          ? (this._selectedSwapUid
              ? `<span style="font-size:12px;color:var(--vc-amber);">已选待换队员，请点击另一名队员完成互换</span><button type="button" class="vc-swap-btn" onclick="window.voiceUI.cancelSwapSelect()">取消换人</button>`
              : `<span style="font-size:12px;color:var(--vc-text-sub);">提示：点击队员行右侧「换队」可手动调整阵营并自动同步语音</span>`)
          : '';

        tsMount.innerHTML = `
          <div class="vc-match-stage-bar${inMatch ? ' is-in-match' : ''}">
            <div class="vc-stage-meta">
              <span class="vc-stage-kicker" translate="no">${inMatch ? 'MATCH LIVE // TEAM COMMS ISOLATED' : 'MATCH VOICE STAGE'}</span>
              <span class="vc-stage-title">${esc(statusDesc)}</span>
              ${swapHint}
            </div>
            ${snap.isHost ? `
              <div class="vc-stage-ops">
                ${!inMatch
                  ? `<button type="button" class="btn-tac btn-tac-primary" style="min-height:38px;padding:0 18px;font-size:13.5px;" onclick="window.voiceManager.hostStartMatch()">开始比赛（自动隔离红蓝语音）</button>`
                  : `<button type="button" class="btn-tac btn-tac-ghost" style="min-height:38px;padding:0 18px;font-size:13.5px;border-color:var(--vc-speak);color:var(--vc-speak);" onclick="window.voiceManager.hostEndMatch()">结束比赛（恢复全员公共语音）</button>`
                }
              </div>
            ` : ''}
          </div>
        `;
      }
    }

    // 2. 内鬼模式（桥接 & 独立内鬼房间）的 6 阶段语音控制与讨论倒计时/匿名投票面板
    document.querySelectorAll('.js-vc-spy-stage-mount').forEach((mountEl) => {
      if (!snap.room.active || (snap.room.sitePhase !== 'spy_playing' && snap.room.sitePhase !== 'spy_revealed')) {
        mountEl.innerHTML = '';
        return;
      }
      mountEl.innerHTML = this._buildSpyStageControlHtml(snap);
    });
  }

  _buildSpyStageControlHtml(snap) {
    const rv = snap.roomVoice;
    const st = snap.spyStage;
    const phase = rv.match_phase;

    // 揭晓阶段：展示公开后的匿名投票结果（若有）
    if (snap.room.sitePhase === 'spy_revealed') {
      const tally = st.revealedVoteTally && st.revealedVoteTally.tally ? st.revealedVoteTally.tally : null;
      const tallyItems = tally ? Object.keys(tally) : [];
      const tallyHtml = tallyItems.length
        ? `<div class="vc-vote-candidates" style="margin-top:6px;">
            ${tallyItems.map((uid) => {
              const pl = (snap.room.players || []).find((x) => String(x.user_id) === String(uid));
              const name = pl ? pl.name : '选手';
              return `<span class="vc-vote-chip is-voted">${esc(name)}：${Number(tally[uid])} 票</span>`;
            }).join('')}
          </div>`
        : '<div class="vc-field-desc">本局未发起匿名投票或无人投票 · 语音已自动恢复全员公共频道。</div>';

      return `
        <div class="vc-spy-stage-bar">
          <div class="vc-spy-stage-top">
            <div>
              <div class="vc-stage-kicker" translate="no">STAGE 06 // DECLASSIFIED &amp; PUBLIC VOICE</div>
              <div class="vc-stage-title">身份揭晓阶段 · 已恢复全员公共语音共同复盘</div>
            </div>
          </div>
          ${tallyHtml}
        </div>
      `;
    }

    // 游戏中：阶段2(身份发放公共语音) -> 阶段3(正式比赛红蓝隔离) -> 阶段4(队内讨论倒计时) -> 阶段5(匿名投票)
    const stageTitles = {
      spy_assign: '阶段 2：身份发放（全员公共语音 · 严格零差异防泄密）',
      spy_match: '阶段 3：正式比赛（红蓝双方独立队内语音）',
      spy_discuss: '阶段 4：内鬼讨论（双方各自队内隔离讨论谁是内鬼）',
      spy_vote: `阶段 5：匿名投票（${rv.vote_silent_mode ? '全员静默禁言中' : '允许队内继续交流'}）`
    };
    const curTitle = stageTitles[phase] || '阶段 2：身份发放（全员公共语音）';

    const myTeam = (snap.room.players.find((x) => String(x.user_id) === String(snap.room.userId)) || {}).team;
    const teammates = (snap.room.players || []).filter((x) => x.team && x.team === myTeam && x.team !== 'REF');

    let voteSectionHtml = '';
    if (phase === 'spy_vote' && (myTeam === 'A' || myTeam === 'B')) {
      voteSectionHtml = `
        <div class="vc-spy-vote-box">
          <div class="vc-field-title">
            <span>本队匿名指认投票（仅投本队嫌疑人，揭晓前严格保密）</span>
            <span style="font-size:11.5px;color:var(--vc-text-sub);">已投人数：${st.votedUserIds.length}</span>
          </div>
          <div class="vc-vote-candidates">
            ${teammates.map((tm) => {
              const votedThis = String(st.myVoteTargetUid) === String(tm.user_id);
              return `<button type="button" class="vc-vote-chip${votedThis ? ' is-voted' : ''}" onclick="window.voiceManager.submitAnonymousSpyVote('${esc(tm.user_id)}')">
                ${votedThis ? '已指认：' : '指认 '}${esc(tm.name)}
              </button>`;
            }).join('')}
          </div>
        </div>
      `;
    }

    const canCtrl = snap.canManageStage;
    return `
      <div class="vc-spy-stage-bar">
        <div class="vc-spy-stage-top">
          <div>
            <div class="vc-stage-kicker" translate="no">COVERT VOICE PROTOCOL // 语音阶段联动</div>
            <div class="vc-stage-title">${esc(curTitle)}</div>
          </div>
          ${phase === 'spy_discuss' ? `<div class="vc-spy-countdown js-vc-discuss-countdown">${esc(formatSecondsClock(st.discussRemainSec))}</div>` : ''}
        </div>

        ${canCtrl ? `
          <div class="vc-spy-stage-controls">
            <button type="button" class="vc-host-btn${phase === 'spy_match' ? ' is-isolated' : ''}" onclick="window.voiceManager.spySetVoiceStage('match')">
              ${VOICE_ICONS.shieldSplit}<span>正式比赛（红蓝语音隔离）</span>
            </button>
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.spySetVoiceStage('discuss',{durationSec:30})">${VOICE_ICONS.timer}<span>讨论 30s</span></button>
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.spySetVoiceStage('discuss',{durationSec:60})">${VOICE_ICONS.timer}<span>讨论 60s</span></button>
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.spySetVoiceStage('discuss',{durationSec:90})">${VOICE_ICONS.timer}<span>讨论 90s</span></button>
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.spySetVoiceStage('discuss',{durationSec:120})">${VOICE_ICONS.timer}<span>讨论 120s</span></button>
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.promptCustomDiscussTimer()"><span>自定义时长</span></button>
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.spySetVoiceStage('vote',{silentMode:false})">${VOICE_ICONS.vote}<span>开启匿名投票（可交流）</span></button>
            <button type="button" class="vc-host-btn is-danger" onclick="window.voiceManager.spySetVoiceStage('vote',{silentMode:true})">${VOICE_ICONS.micLocked}<span>开启投票（全员静默）</span></button>
          </div>
        ` : ''}

        ${voteSectionHtml}
      </div>
    `;
  }

  promptCustomDiscussTimer() {
    const raw = window.prompt('请输入自定义队内讨论倒计时秒数（10 ~ 600 秒）：', String(this._customDiscussSec || 60));
    if (!raw) return;
    const sec = parseInt(raw, 10);
    if (!Number.isFinite(sec) || sec < 10 || sec > 600) {
      window.showToast && window.showToast('请输入 10 到 600 之间的有效秒数', 2200);
      return;
    }
    this._customDiscussSec = sec;
    voiceManager.spySetVoiceStage('discuss', { durationSec: sec });
  }

  // 分队结果页房主手动点选互换两名队员
  handleSwapClick(uid) {
    if (!voiceManager.isHost()) return;
    if (!this._selectedSwapUid) {
      this._selectedSwapUid = String(uid);
      this.renderAll(voiceManager.getStateSnapshot());
      if (typeof window.refreshTeamSplitSwapButtons === 'function') window.refreshTeamSplitSwapButtons();
      return;
    }
    const first = this._selectedSwapUid;
    this._selectedSwapUid = null;
    if (first !== String(uid) && typeof window.tsSwapTeamPlayers === 'function') {
      window.tsSwapTeamPlayers(first, String(uid));
    } else {
      this.renderAll(voiceManager.getStateSnapshot());
      if (typeof window.refreshTeamSplitSwapButtons === 'function') window.refreshTeamSplitSwapButtons();
    }
  }

  cancelSwapSelect() {
    this._selectedSwapUid = null;
    this.renderAll(voiceManager.getStateSnapshot());
    if (typeof window.refreshTeamSplitSwapButtons === 'function') window.refreshTeamSplitSwapButtons();
  }

  getSelectedSwapUid() {
    return this._selectedSwapUid;
  }

  // ========== 第十二节：独立五分区语音设置窗口 ==========
  async openSettingsModal(tab = 'input') {
    this._settingsTab = tab;
    this._settingsOpen = true;
    this._settingsModalEl.classList.add('is-open');
    await this._refreshDevicesList();
    this._renderSettingsModal(voiceManager.getStateSnapshot());
  }

  closeSettingsModal() {
    this._settingsOpen = false;
    this._recordingPttKey = false;
    if (this._micTesting) {
      this.toggleMicLoopbackTest(false);
    }
    this._settingsModalEl.classList.remove('is-open');
  }

  switchSettingsTab(tab) {
    this._settingsTab = tab;
    this._renderSettingsModal(voiceManager.getStateSnapshot());
  }

  async _refreshDevicesList() {
    try {
      const provider = voiceManager.getProvider();
      if (provider) {
        this._cachedDevices = await provider.enumerateDevices();
      } else if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
        const list = await navigator.mediaDevices.enumerateDevices();
        this._cachedDevices = {
          microphones: list.filter((d) => d.kind === 'audioinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `麦克风 ${i + 1}` })),
          speakers: list.filter((d) => d.kind === 'audiooutput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `扬声器/耳机 ${i + 1}` })),
          speakerSwitchSupported: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype
        };
      }
    } catch (e) {}
  }

  async toggleMicLoopbackTest(force) {
    const target = force !== undefined ? !!force : !this._micTesting;
    let provider = voiceManager.getProvider();
    if (!provider && target) {
      await voiceManager._ensureProviderInstance(true);
      provider = voiceManager.getProvider();
    }
    if (!provider) return;
    try {
      if (target) {
        await provider.startMicTest();
        this._micTesting = true;
      } else {
        await provider.stopMicTest();
        this._micTesting = false;
      }
    } catch (err) {
      this._micTesting = false;
      window.showToast && window.showToast((err && err.message) || '麦克风测试启动失败', 2800);
    }
    if (this._settingsOpen) {
      this._renderSettingsModal(voiceManager.getStateSnapshot());
    }
  }

  _renderSettingsModal(snap) {
    if (!this._settingsModalEl || !this._settingsOpen) return;
    if (this._suppressSliderRerender) return;
    if (this._activeSliderEl) {
      this._pendingRenderSnap = snap;
      return;
    }
    const s = snap.settings;
    const tab = this._settingsTab;
    const tabs = [
      ['input', '输入设备'],
      ['output', '输出设备'],
      ['processing', '音频处理'],
      ['network', '网络诊断'],
      ['privacy', '隐私设置']
    ];

    let bodyHtml = '';
    if (tab === 'input') {
      const micOpts = this._cachedDevices.microphones.length
        ? this._cachedDevices.microphones.map((d) => `<option value="${esc(d.deviceId)}" ${s.microphoneId === d.deviceId ? 'selected' : ''}>${esc(d.label)}</option>`).join('')
        : '<option value="">系统默认麦克风（授权后显示设备全称）</option>';

      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title"><span>当前麦克风设备</span></div>
          <select class="vc-select" onchange="window.voiceUI.onSelectMic(this.value)">
            <option value="">系统默认麦克风</option>
            ${micOpts}
          </select>
          <div class="vc-field-title" style="margin-top:4px;">
            <span>麦克风实时输入电平</span>
            <span id="vcMicMeterText" style="font-family:var(--font-tech);font-size:12px;">0%</span>
          </div>
          <div class="vc-level-meter">
            <div class="vc-level-fill" id="vcMicMeterFill"></div>
            ${s.micMode === MIC_MODES.VAD ? `<div class="vc-level-threshold-mark" style="left:${s.vadThreshold}%" title="语音激活阈值"></div>` : ''}
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <span class="vc-field-desc">佩戴耳机后可开启回路测试，检查人声清晰度与键盘声过滤效果。</span>
            <button type="button" class="vc-host-btn ${this._micTesting ? 'is-danger' : ''}" onclick="window.voiceUI.toggleMicLoopbackTest()">
              ${this._micTesting ? '停止麦克风测试' : '开始麦克风测试'}
            </button>
          </div>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title">
            <span>麦克风输入音量</span>
            <span>${s.inputVolume}%</span>
          </div>
          <input type="range" class="vc-vol-slider" min="0" max="150" value="${s.inputVolume}"
            onpointerdown="window.voiceUI.beginSliderDrag(this)"
            ontouchstart="window.voiceUI.beginSliderDrag(this)"
            oninput="window.voiceUI.onSettingSliderInput('inputVolume', Number(this.value), this)"
            onchange="window.voiceUI.onSettingSliderInput('inputVolume', Number(this.value), this)">
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title"><span>发言触发模式</span></div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
            <button type="button" class="vc-ctrl-btn ${s.micMode === MIC_MODES.FREE ? 'is-active-good' : ''}" onclick="window.voiceUI.updateSetting('micMode','free')">自由麦（默认）</button>
            <button type="button" class="vc-ctrl-btn ${s.micMode === MIC_MODES.VAD ? 'is-active-good' : ''}" onclick="window.voiceUI.updateSetting('micMode','vad')">语音激活</button>
            <button type="button" class="vc-ctrl-btn ${s.micMode === MIC_MODES.PTT ? 'is-active-good' : ''}" onclick="window.voiceUI.updateSetting('micMode','ptt')">按键说话</button>
          </div>

          ${s.micMode === MIC_MODES.VAD ? `
            <div style="margin-top:8px;">
              <div class="vc-field-title"><span>语音激活灵敏度阈值（过滤鼠标键盘敲击声）</span><span>${s.vadThreshold}%</span></div>
              <input type="range" class="vc-vol-slider" min="5" max="80" value="${s.vadThreshold}"
                onpointerdown="window.voiceUI.beginSliderDrag(this)"
                ontouchstart="window.voiceUI.beginSliderDrag(this)"
                oninput="window.voiceUI.onSettingSliderInput('vadThreshold', Number(this.value), this)"
                onchange="window.voiceUI.onSettingSliderInput('vadThreshold', Number(this.value), this)">
            </div>
          ` : ''}

          ${s.micMode === MIC_MODES.PTT ? `
            <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span>当前网页快捷键：<strong>${esc(formatPttKeyLabel(s.pttKey))}</strong></span>
                <button type="button" class="vc-host-btn" onclick="window.voiceUI.startRecordPttKey()">
                  ${this._recordingPttKey ? '请按下任意按键...' : '修改快捷键'}
                </button>
              </div>
              <div class="vc-field-desc" style="color:var(--vc-amber);">
                <strong>重要限制说明：</strong>受现代浏览器安全沙箱限制，纯网页快捷键仅在浏览器标签页获得焦点时响应，无法在《无畏契约》全屏游玩时监听操作系统全局按键。全屏打比赛强烈推荐使用<strong>自由麦</strong>或<strong>语音激活</strong>模式（无需安装任何桌面客户端）。
              </div>
            </div>
          ` : ''}

          <label class="vc-check-item" style="margin-top:6px;">
            <input type="checkbox" ${s.defaultMutedOnJoin ? 'checked' : ''} onchange="window.voiceUI.updateSetting('defaultMutedOnJoin', this.checked)">
            <span>每次加入语音时默认关闭麦克风</span>
          </label>
        </div>
      `;
    } else if (tab === 'output') {
      const spkSupported = this._cachedDevices.speakerSwitchSupported;
      const spkOpts = this._cachedDevices.speakers.map((d) => `<option value="${esc(d.deviceId)}" ${s.speakerId === d.deviceId ? 'selected' : ''}>${esc(d.label)}</option>`).join('');
      const maxVol = s.enableSafeBoost ? 200 : 100;
      const otherPlayers = (snap.room.players || []).filter((p) => !p.is_bot && String(p.user_id) !== String(snap.room.userId));

      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title"><span>扬声器 / 耳机输出设备</span></div>
          ${spkSupported
            ? `<select class="vc-select" onchange="window.voiceUI.onSelectSpeaker(this.value)">
                <option value="">系统默认输出设备</option>
                ${spkOpts}
              </select>`
            : `<div class="vc-field-desc">当前浏览器（如 Safari 或移动端浏览器）暂不支持网页内指定扬声器，音频输出将自动跟随系统耳机/蓝牙路由。</div>`
          }
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title">
            <span>全局总播放音量</span>
            <span>${s.masterOutputVolume}%</span>
          </div>
          <input type="range" class="vc-vol-slider" min="0" max="100" value="${s.masterOutputVolume}"
            onpointerdown="window.voiceUI.beginSliderDrag(this)"
            ontouchstart="window.voiceUI.beginSliderDrag(this)"
            oninput="window.voiceUI.onSettingSliderInput('masterOutputVolume', Number(this.value), this)"
            onchange="window.voiceUI.onSettingSliderInput('masterOutputVolume', Number(this.value), this)">

          <label class="vc-check-item" style="margin-top:6px;">
            <input type="checkbox" ${s.enableSafeBoost ? 'checked' : ''} onchange="window.voiceUI.updateSetting('enableSafeBoost', this.checked)">
            <span>启用高级安全音量放大（允许将声音过小的队友单独放大至 200%）</span>
          </label>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title"><span>玩家独立音量管理（按账号唯一 ID 永久记忆）</span></div>
          ${otherPlayers.length
            ? otherPlayers.map((p) => `
                <div class="vc-member-vol-row" style="padding:4px 0;">
                  <span style="width:96px;font-size:12.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.name)}</span>
                  <button type="button" class="vc-mini-op-btn${p.locallyMuted ? ' is-muted' : ''}" onclick="window.voiceManager.togglePlayerLocalMute('${esc(p.user_id)}')">
                    ${p.locallyMuted ? VOICE_ICONS.volumeMute : VOICE_ICONS.volume}
                  </button>
                  <input type="range" class="vc-vol-slider" data-vc-vol-uid="${esc(p.user_id)}" min="0" max="${maxVol}" value="${p.locallyMuted ? 0 : p.localVolume}"
                    onpointerdown="window.voiceUI.beginSliderDrag(this)"
                    ontouchstart="window.voiceUI.beginSliderDrag(this)"
                    oninput="window.voiceUI.onPlayerVolumeInput('${esc(p.user_id)}', Number(this.value), this)"
                    onchange="window.voiceUI.onPlayerVolumeInput('${esc(p.user_id)}', Number(this.value), this)">
                  <span class="vc-vol-pct">${p.locallyMuted ? '静音' : (p.localVolume + '%')}</span>
                </div>
              `).join('')
            : '<div class="vc-field-desc">当前房间暂无其他真人玩家。</div>'
          }
        </div>
      `;
    } else if (tab === 'processing') {
      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title"><span>FPS 游戏语音原生 3A 处理（免费能力）</span></div>
          <div class="vc-field-desc">仅调用 RTC SDK 与浏览器原生免费音频处理管线，不开启任何额外付费 AI 降噪或云端转写服务，兼顾低 CPU 占用与人声清晰度。</div>

          <label class="vc-check-item">
            <input type="checkbox" ${s.echoCancellation ? 'checked' : ''} onchange="window.voiceUI.updateSetting('echoCancellation', this.checked)">
            <span>回声消除（AEC）— 防止扬声器外放或耳机漏音产生回声</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${s.noiseSuppression ? 'checked' : ''} onchange="window.voiceUI.updateSetting('noiseSuppression', this.checked)">
            <span>普通背景噪声抑制（ANS）— 减弱风扇底噪与部分键鼠环境声</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${s.autoGainControl ? 'checked' : ''} onchange="window.voiceUI.updateSetting('autoGainControl', this.checked)">
            <span>自动增益控制（AGC）— 平衡远近讲话音量，防止炸麦或声音过轻</span>
          </label>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title"><span>音频编码档位（下次进房或重连生效）</span></div>
          <select class="vc-select" onchange="window.voiceUI.updateSetting('audioProfile', this.value)">
            <option value="standard" ${s.audioProfile === 'standard' ? 'selected' : ''}>标准战术人声（48kHz 单声道 · 48kbps，推荐无畏契约开黑）</option>
            <option value="fluent" ${s.audioProfile === 'fluent' ? 'selected' : ''}>极速省流模式（16kHz 单声道 · 24kbps，弱网/移动热点优选）</option>
          </select>
        </div>
      `;
    } else if (tab === 'network') {
      const net = snap.network || {};
      const connected = snap.connState === VOICE_CONN_STATES.CONNECTED;
      const upLabel = (!connected || snap.isMock) ? '暂不可用' : (NETWORK_QUALITY_LABELS[net.uplink] || '暂不可用');
      const downLabel = (!connected || snap.isMock) ? '暂不可用' : (NETWORK_QUALITY_LABELS[net.downlink] || '暂不可用');
      const rttLabel = (connected && !snap.isMock && net.rtt !== null) ? `${net.rtt} ms` : '暂不可用';
      const lossLabel = (connected && !snap.isMock && net.lossRate !== null) ? `${net.lossRate}%` : '暂不可用';
      const chLabel = connected && snap.actualChannel
        ? `${snap.room.roomCode}-${VOICE_CHANNEL_SHORT[snap.actualChannel]} (${VOICE_CHANNEL_LABELS[snap.actualChannel]})`
        : '未连接';

      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title">
            <span>实时 RTC 链路诊断（仅展示 SDK 真实返回指标，绝不伪造）</span>
            <span class="vc-mode-pill ${snap.isMock ? 'is-mock' : 'is-live'}">${snap.isMock ? '当前：模拟模式' : '当前：火山引擎 RTC'}</span>
          </div>
          <div class="vc-quota-grid">
            <div class="vc-quota-stat"><span class="vc-quota-k">连接状态</span><span class="vc-quota-v" style="font-size:15px;">${esc(snap.connState)}</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">当前语音频道</span><span class="vc-quota-v" style="font-size:14px;">${esc(chLabel)}</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">上下行网络质量</span><span class="vc-quota-v" style="font-size:14px;">↑${esc(upLabel)} / ↓${esc(downLabel)}</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">往返延迟 (RTT)</span><span class="vc-quota-v" style="font-size:16px;">${esc(rttLabel)}</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">音频丢包率</span><span class="vc-quota-v" style="font-size:16px;">${esc(lossLabel)}</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">累计重连次数</span><span class="vc-quota-v" style="font-size:16px;">${Number(net.reconnectCount) || 0}</span></div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:6px;flex-wrap:wrap;">
            <label class="vc-check-item">
              <input type="checkbox" ${snap.preferMockMode ? 'checked' : ''} onchange="window.voiceUI.onTogglePreferMock(this.checked)">
              <span>强制使用本地【模拟语音模式】（用于离线测试，零额度消耗）</span>
            </label>
            <button type="button" class="vc-host-btn" onclick="window.voiceManager.reconnectVoice()" ${!snap.room.active ? 'disabled' : ''}>
              ${VOICE_ICONS.sync}<span>立即重新连接</span>
            </button>
          </div>
        </div>
      `;
    } else if (tab === 'privacy') {
      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title"><span>隐私与本地偏好</span></div>
          <label class="vc-check-item">
            <input type="checkbox" ${s.defaultMutedOnJoin ? 'checked' : ''} onchange="window.voiceUI.updateSetting('defaultMutedOnJoin', this.checked)">
            <span>进入房间语音时默认关闭麦克风</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${s.autoReconnect ? 'checked' : ''} onchange="window.voiceUI.updateSetting('autoReconnect', this.checked)">
            <span>网络闪断或刷新页面后允许自动重回所属频道</span>
          </label>
          <label class="vc-check-item">
            <input type="checkbox" ${s.showSpeakingState ? 'checked' : ''} onchange="window.voiceUI.updateSetting('showSpeakingState', this.checked)">
            <span>在界面上显示实时发言声波动画</span>
          </label>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title"><span>重置当前设备语音偏好</span></div>
          <div class="vc-field-desc">清除本浏览器保存的麦克风/扬声器选择、玩家独立音量记忆与音频处理偏好。本系统绝不录制音频、绝不留存任何语音通话内容。</div>
          <div>
            <button type="button" class="vc-host-btn is-danger" onclick="window.voiceUI.clearDevicePrefs()">清除当前设备语音偏好</button>
          </div>
        </div>
      `;
    }

    this._settingsModalEl.innerHTML = `
      <div class="vc-modal-card">
        <div class="vc-modal-header">
          <div>
            <div class="vc-kicker" translate="no">AUDIO &amp; VOICE PREFERENCES</div>
            <div style="font-size:17px;font-weight:800;">战术语音设置</div>
          </div>
          <button type="button" class="vc-icon-btn" onclick="window.voiceUI.closeSettingsModal()" aria-label="关闭语音设置">${VOICE_ICONS.close}</button>
        </div>
        <div class="vc-modal-tabs" role="tablist">
          ${tabs.map(([k, label]) => `<button type="button" class="vc-modal-tab ${tab === k ? 'active' : ''}" onclick="window.voiceUI.switchSettingsTab('${k}')">${label}</button>`).join('')}
        </div>
        <div class="vc-modal-body">${bodyHtml}</div>
      </div>
    `;
  }

  updateSetting(key, val) {
    voiceSettings.update({ [key]: val });
    this._renderSettingsModal(voiceManager.getStateSnapshot());
  }

  async onSelectMic(deviceId) {
    voiceSettings.update({ microphoneId: deviceId });
    const provider = voiceManager.getProvider();
    if (provider) {
      try { await provider.selectMicrophone(deviceId); } catch (e) {}
    }
  }

  async onSelectSpeaker(deviceId) {
    voiceSettings.update({ speakerId: deviceId });
    const provider = voiceManager.getProvider();
    if (provider) {
      try {
        await provider.selectSpeaker(deviceId);
      } catch (err) {
        window.showToast && window.showToast((err && err.message) || '当前浏览器不支持切换输出设备', 2600);
      }
    }
  }

  startRecordPttKey() {
    this._recordingPttKey = true;
    this._renderSettingsModal(voiceManager.getStateSnapshot());
  }

  async onTogglePreferMock(enable) {
    const wasConnected = voiceManager.isConnectedOrConnecting();
    if (wasConnected) {
      await voiceManager.leaveVoice({ silentToast: true });
    }
    voiceManager.setPreferMockMode(enable);
    this._renderSettingsModal(voiceManager.getStateSnapshot());
    window.showToast && window.showToast(enable ? '已切换至【模拟语音模式】（不消耗任何 RTC 额度）' : '已切回标准模式（若后端已配密钥将连接火山引擎 RTC）', 2400);
  }

  clearDevicePrefs() {
    if (!window.confirm('确定清除当前浏览器保存的所有语音偏好与单人音量记录吗？')) return;
    voiceSettings.clearCurrentDevicePreferences();
    this._renderSettingsModal(voiceManager.getStateSnapshot());
    window.showToast && window.showToast('已清除当前设备语音偏好', 2000);
  }

  // ========== 第十三 & 十四节：管理员语音费用控制面板与白名单安全管理 ==========
  async openAdminModal(tab = 'quota') {
    this._adminTab = tab;
    this._adminOpen = true;
    this._adminModalEl.classList.add('is-open');
    await this._loadAdminDashboardData();
    this._renderAdminModal(voiceManager.getStateSnapshot());
  }

  closeAdminModal() {
    this._adminOpen = false;
    this._adminModalEl.classList.remove('is-open');
  }

  switchAdminTab(tab) {
    this._adminTab = tab;
    this._renderAdminModal(voiceManager.getStateSnapshot());
  }

  async _loadAdminDashboardData() {
    this._adminData.loading = true;
    this._adminData.error = '';
    this._renderAdminModal(voiceManager.getStateSnapshot());
    try {
      const sb = await window._getSupabase();
      if (sb) {
        await voicePermissions.refreshFromSupabase(sb);
        // PostgrestBuilder 为 thenable（仅有 .then 无 .catch），需用 Promise.resolve 包装；
        // 且顺序调用可避免两个 RPC 同时执行 voice_reconcile_usage() 竞争更新月/日统计行。
        const usageRes = await Promise.resolve(sb.rpc('voice_get_usage_overview'))
          .catch((err) => ({ data: null, error: err }));
        if (usageRes && usageRes.data) {
          voiceUsage.applyServerUsageSnapshot(usageRes.data);
        }
        const listRes = await Promise.resolve(sb.rpc('voice_admin_list_dashboard'))
          .catch((err) => ({ data: null, error: err }));
        if (listRes && listRes.data) {
          this._adminData.users = listRes.data.users || [];
          this._adminData.activeSessions = listRes.data.active_sessions || [];
        } else if (listRes && listRes.error) {
          this._adminData.error = listRes.error.message || '加载注册用户列表失败';
        }
      }
    } catch (e) {
      this._adminData.error = (e && e.message) || '加载管理数据异常';
    } finally {
      this._adminData.loading = false;
    }
  }

  async adminSaveQuotaSettings() {
    const freeMin = Number(document.getElementById('vcAdmFreeMin')?.value || 10000);
    const unitPrice = Number(document.getElementById('vcAdmPrice')?.value || 0.007);
    const warnTh = Number(document.getElementById('vcAdmWarn')?.value || 80);
    const critTh = Number(document.getElementById('vcAdmCrit')?.value || 90);
    const stopTh = Number(document.getElementById('vcAdmStop')?.value || 95);
    const maxRooms = Number(document.getElementById('vcAdmMaxRooms')?.value || 3);
    const maxUsers = Number(document.getElementById('vcAdmMaxUsers')?.value || 15);
    const svcOn = !!document.getElementById('vcAdmSvcEnabled')?.checked;
    const wlOn = !!document.getElementById('vcAdmWlEnforced')?.checked;

    const patch = {
      monthly_free_minutes: freeMin,
      audio_unit_price: unitPrice,
      warning_threshold: warnTh,
      critical_threshold: critTh,
      hard_stop_threshold: stopTh,
      max_concurrent_rooms: maxRooms,
      max_concurrent_users: maxUsers,
      service_enabled: svcOn,
      whitelist_enforced: wlOn
    };

    voiceUsage.updateQuotaConfig(patch);
    try {
      const sb = await window._getSupabase();
      const { error } = await sb.rpc('voice_admin_update_settings', { p_patch: patch });
      if (error && !/function .* does not exist/i.test(error.message || '')) throw error;
      if (!svcOn) {
        await sb.functions.invoke('voice-token', { body: { action: 'admin_emergency_stop_all' } }).catch(() => {});
      }
      await this._loadAdminDashboardData();
      window.showToast && window.showToast('语音费用保护配置已保存生效', 2400);
    } catch (err) {
      window.showToast && window.showToast('保存失败：' + ((err && err.message) || '未知错误'), 3000);
    }
    this._renderAdminModal(voiceManager.getStateSnapshot());
  }

  async adminEmergencyShutdownSiteVoice() {
    if (!window.confirm('【高危确认】确定一键关闭全站语音功能并强制终止所有活跃语音会话吗？')) return;
    try {
      const sb = await window._getSupabase();
      const { error: stopErr } = await Promise.resolve(
        sb.rpc('voice_admin_update_settings', { p_patch: { service_enabled: false } })
      ).catch((err) => ({ error: err }));
      if (stopErr && !/function .* does not exist/i.test(stopErr.message || '')) throw stopErr;
      await sb.functions.invoke('voice-token', { body: { action: 'admin_emergency_stop_all' } }).catch(() => {});
      voiceUsage.updateQuotaConfig({ service_enabled: false });
      if (voiceManager.isConnectedOrConnecting()) {
        await voiceManager.leaveVoice({ silentToast: true, reason: 'admin_site_shutdown' });
      }
      await this._loadAdminDashboardData();
      window.showToast && window.showToast('已关闭全站语音并强制结束所有活跃连接', 3000);
    } catch (err) {
      window.showToast && window.showToast('执行异常：' + ((err && err.message) || '未知错误'), 3000);
    }
    this._renderAdminModal(voiceManager.getStateSnapshot());
  }

  async adminSetWhitelistByNickname() {
    const inp = document.getElementById('vcAdmNickInput');
    const nick = inp ? inp.value.trim() : '';
    if (!nick) {
      window.showToast && window.showToast('请输入已注册的玩家昵称', 2000);
      return;
    }
    try {
      const sb = await window._getSupabase();
      const { error } = await sb.rpc('voice_admin_set_whitelist_by_nickname', {
        p_nickname: nick,
        p_allowed: true
      });
      if (error) throw error;
      if (inp) inp.value = '';
      await this._loadAdminDashboardData();
      this._renderAdminModal(voiceManager.getStateSnapshot());
      window.showToast && window.showToast(`已将「${nick}」添加至语音白名单`, 2400);
    } catch (err) {
      window.showToast && window.showToast('添加白名单失败：' + ((err && err.message) || '请确认该玩家已注册且已执行 SQL 迁移'), 3200);
    }
  }

  async adminUpdateUserPermission(targetUid, allowed, suspendHours = 0) {
    try {
      const sb = await window._getSupabase();
      const suspendedUntil = suspendHours > 0 ? new Date(Date.now() + suspendHours * 3600 * 1000).toISOString() : null;
      const { error } = await sb.rpc('voice_admin_set_user_permission', {
        p_target_user_id: targetUid,
        p_allowed: !!allowed,
        p_suspended_until: suspendedUntil
      });
      if (error) throw error;
      await this._loadAdminDashboardData();
      this._renderAdminModal(voiceManager.getStateSnapshot());
      window.showToast && window.showToast('用户语音权限已更新', 2000);
    } catch (err) {
      window.showToast && window.showToast('更新失败：' + ((err && err.message) || '权限不足'), 2800);
    }
  }

  async adminForceCloseSession(sessionId) {
    try {
      const sb = await window._getSupabase();
      await sb.functions.invoke('voice-token', {
        body: { action: 'admin_force_close_session', sessionId }
      });
      await this._loadAdminDashboardData();
      this._renderAdminModal(voiceManager.getStateSnapshot());
      window.showToast && window.showToast('已强制终止该语音会话', 2200);
    } catch (err) {
      window.showToast && window.showToast('终止会话失败：' + ((err && err.message) || '未知错误'), 2800);
    }
  }

  runQuotaSandbox(percent) {
    if (percent === 0) {
      voiceUsage.disableSandboxSimulation();
      voiceManager._quotaHardStopped = false;
    } else {
      const free = 100; // 使用缩小的 100 分钟测试阈值进行隔离费用演练，不消耗任何真实分钟数！
      const used = Math.round((free * percent) / 100);
      voiceUsage.enableSandboxSimulation({
        monthlyFreeMinutes: free,
        usedMinutes: used,
        onlineUsers: 10,
        activeRooms: 1
      });
    }
    this._renderAdminModal(voiceManager.getStateSnapshot());
    this.renderAll(voiceManager.getStateSnapshot());
  }

  _renderAdminModal(snap) {
    if (!this._adminModalEl || !this._adminOpen) return;
    const u = snap.usage;
    const perms = snap.permissions || {};
    const isAdmin = perms.role === 'super_admin' || perms.role === 'admin';
    const tab = this._adminTab;

    const unmigratedBanner = perms.unmigratedFallback
      ? `<div class="vc-alert-strip is-info">
          <div>提示：生产数据库尚未执行 <code>migrate-v5-voice-system.sql</code>（按要求需经你确认后再执行），当前面板展示本地默认额度配置与隔离费用沙盒演练能力。</div>
        </div>`
      : '';

    let bodyHtml = '';
    if (tab === 'quota') {
      const valCls = u.alertLevel === 'hard_stop' || u.alertLevel === 'critical'
        ? 'is-danger'
        : (u.alertLevel === 'warning' ? 'is-warn' : 'is-good');

      const dailyRows = (u.dailyRecords && u.dailyRecords.length)
        ? u.dailyRecords.map((r) => `
            <tr>
              <td>${esc(r.day)}</td>
              <td>${Number(r.estimated_minutes || 0)} 分钟</td>
              <td>${Number(r.peak_concurrent_users || 0)} 人</td>
            </tr>
          `).join('')
        : '<tr><td colspan="3" style="color:var(--vc-text-muted);">本月暂无真实火山引擎 RTC 通话消耗记录（0 分钟）</td></tr>';

      bodyHtml = `
        ${u.isSandbox ? `<div class="vc-alert-strip is-warn"><div><strong>当前处于费用沙盒模拟演练态</strong>（缩小阈值 100 分钟，不代表真实账单），测试完毕可点击“退出沙盒”恢复。</div></div>` : ''}
        <div class="vc-field-group">
          <div class="vc-field-title">
            <span>当月资源消耗总览（${esc(u.month)} · 预计用量）</span>
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.adminEmergencyShutdownSiteVoice()" style="color:var(--vc-red);border-color:var(--vc-red);">一键关闭全站语音</button>
          </div>

          <div class="vc-progress-bar">
            <div class="vc-progress-fill level-${esc(u.alertLevel)}" style="width:${Math.min(100, u.usedPercent)}%"></div>
          </div>

          <div class="vc-quota-grid">
            <div class="vc-quota-stat"><span class="vc-quota-k">本月免费额度</span><span class="vc-quota-v">${u.monthlyFreeMinutes} 分钟</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">预计已使用</span><span class="vc-quota-v ${valCls}">${u.estimatedUsedMinutes} 分钟</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">预计剩余额度</span><span class="vc-quota-v is-good">${u.estimatedRemainingMinutes} 分钟</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">已使用比例</span><span class="vc-quota-v ${valCls}">${u.usedPercent}%</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">预计本月超额费用</span><span class="vc-quota-v">${esc(u.estimatedCostYuan)} 元</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">剩余 10 人语音时长</span><span class="vc-quota-v is-good" style="font-size:16px;">${esc(u.tenPlayerDurationText)}</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">当前在线语音人数</span><span class="vc-quota-v">${u.onlineVoiceUsers} / ${u.maxConcurrentUsers} 人</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">当前活跃语音房间</span><span class="vc-quota-v">${u.activeVoiceRooms} / ${u.maxConcurrentRooms} 个</span></div>
            <div class="vc-quota-stat"><span class="vc-quota-k">今日预计消耗</span><span class="vc-quota-v">${u.todayUsedMinutes} 分钟</span></div>
          </div>

          <div class="vc-field-desc">
            计费口径说明：火山引擎 RTC 按实际在房人数×在房时长累计（10 人同时在房 1 分钟 = 10 人分钟，闭麦仍在房同样计入）。此处统计为后台<strong>预计用量</strong>，可能与官方秒级结算及自然日进位存在微小偏差，最终账单请以火山引擎控制台次月初账单为准。
          </div>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title"><span>免费额度保护与并发上限配置</span></div>
          <div class="vc-quota-grid">
            <div>
              <span class="vc-quota-k">每月免费额度（分钟）</span>
              <input id="vcAdmFreeMin" type="number" class="vc-input" value="${u.monthlyFreeMinutes}">
            </div>
            <div>
              <span class="vc-quota-k">纯音频单价（元/人/分）</span>
              <input id="vcAdmPrice" type="number" step="0.001" class="vc-input" value="${u.audioUnitPrice}">
            </div>
            <div>
              <span class="vc-quota-k">预警阈值 (%)</span>
              <input id="vcAdmWarn" type="number" class="vc-input" value="${u.warningThreshold}">
            </div>
            <div>
              <span class="vc-quota-k">严重告警阈值 (%)</span>
              <input id="vcAdmCrit" type="number" class="vc-input" value="${u.criticalThreshold}">
            </div>
            <div>
              <span class="vc-quota-k">硬停止阈值 (%)</span>
              <input id="vcAdmStop" type="number" class="vc-input" value="${u.hardStopThreshold}">
            </div>
            <div>
              <span class="vc-quota-k">最大并发房间 / 人数</span>
              <div style="display:flex;gap:6px;">
                <input id="vcAdmMaxRooms" type="number" class="vc-input" value="${u.maxConcurrentRooms}" title="最大并发活跃房间数">
                <input id="vcAdmMaxUsers" type="number" class="vc-input" value="${u.maxConcurrentUsers}" title="最大并发在线语音人数">
              </div>
            </div>
          </div>
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:4px;">
            <label class="vc-check-item"><input id="vcAdmSvcEnabled" type="checkbox" ${u.serviceEnabled ? 'checked' : ''}><span>启用全站语音服务</span></label>
            <label class="vc-check-item"><input id="vcAdmWlEnforced" type="checkbox" ${perms.whitelistEnforced !== false ? 'checked' : ''}><span>强制启用白名单防陌生人盗刷</span></label>
          </div>
          <div><button type="button" class="vc-join-btn" style="max-width:200px;" onclick="window.voiceUI.adminSaveQuotaSettings()">保存保护配置</button></div>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title"><span>每日预计使用记录</span></div>
          <table class="vc-whitelist-table">
            <thead><tr><th>日期</th><th>预计消耗（人分钟）</th><th>峰值并发人数</th></tr></thead>
            <tbody>${dailyRows}</tbody>
          </table>
        </div>
      `;
    } else if (tab === 'whitelist') {
      const usersList = this._adminData.users || [];
      const rows = usersList.map((usr) => {
        const suspended = usr.suspended_until && new Date(usr.suspended_until).getTime() > Date.now();
        const statusTxt = usr.role === 'super_admin'
          ? '超级管理员'
          : (suspended ? '已暂停权限' : (usr.allowed ? '白名单已授权' : '未授权普通用户'));
        let createdLabel = '';
        if (usr.created_at) {
          const dt = new Date(usr.created_at);
          if (!Number.isNaN(dt.getTime())) {
            createdLabel = dt.toLocaleString('zh-CN', {
              year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
            });
          }
        }
        return `
          <tr>
            <td>
              <strong>${esc(usr.display_name || '玩家')}</strong>
              ${createdLabel ? `<div style="font-size:11px;color:var(--vc-text-muted);margin-top:2px;">注册于 ${esc(createdLabel)}</div>` : ''}
            </td>
            <td>${esc(statusTxt)}</td>
            <td>
              ${usr.role === 'super_admin' ? '<span style="color:var(--vc-speak);">永久允许</span>' : `
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  ${usr.allowed
                    ? `<button type="button" class="vc-host-btn is-danger" onclick="window.voiceUI.adminUpdateUserPermission('${esc(usr.user_id)}', false, 0)">移除白名单</button>`
                    : `<button type="button" class="vc-host-btn" onclick="window.voiceUI.adminUpdateUserPermission('${esc(usr.user_id)}', true, 0)">加入白名单</button>`
                  }
                  <button type="button" class="vc-host-btn" onclick="window.voiceUI.adminUpdateUserPermission('${esc(usr.user_id)}', ${!!usr.allowed}, ${suspended ? 0 : 24})">
                    ${suspended ? '解除暂停' : '暂停24h'}
                  </button>
                </div>
              `}
            </td>
          </tr>
        `;
      }).join('');

      const emptyRowHtml = this._adminData.loading
        ? '<tr><td colspan="3" style="color:var(--vc-text-muted);">正在加载注册账号列表...</td></tr>'
        : (this._adminData.error
          ? `<tr><td colspan="3" style="color:var(--vc-red);">加载失败：${esc(this._adminData.error)}</td></tr>`
          : '<tr><td colspan="3" style="color:var(--vc-text-muted);">执行数据库迁移并由站长指定管理员后可在此管理全站注册用户白名单</td></tr>');

      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title"><span>按注册昵称添加语音白名单</span></div>
          <div style="display:flex;gap:8px;">
            <input id="vcAdmNickInput" type="text" class="vc-input" placeholder="输入朋友注册时的准确昵称（如：飞飞）" maxlength="16">
            <button type="button" class="vc-join-btn" style="width:140px;flex-shrink:0;" onclick="window.voiceUI.adminSetWhitelistByNickname()">添加白名单</button>
          </div>
          <div class="vc-field-desc">未在白名单内的陌生人依然可以使用网站的随机选图、随机特工与常规功能，但无法申请火山引擎 RTC 凭证消耗你的免费语音分钟数。</div>
        </div>

        <div class="vc-field-group">
          <div class="vc-field-title">
            <span>注册账号与语音权限列表${usersList.length ? `（共 ${usersList.length} 人）` : ''}</span>
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.openAdminModal('whitelist')">${VOICE_ICONS.sync}<span>刷新列表</span></button>
          </div>
          <table class="vc-whitelist-table">
            <thead><tr><th>玩家昵称</th><th>当前语音身份</th><th>管理操作</th></tr></thead>
            <tbody>${rows || emptyRowHtml}</tbody>
          </table>
        </div>
      `;
    } else if (tab === 'sessions') {
      const sRows = (this._adminData.activeSessions || []).map((s) => `
        <tr>
          <td>${esc(s.nickname || s.user_id)}</td>
          <td>${esc(s.room_code)} (${esc(s.logical_channel)})</td>
          <td>${esc(s.provider)}</td>
          <td>${Math.ceil((Number(s.elapsed_seconds) || 0) / 60)} 分钟</td>
          <td><button type="button" class="vc-host-btn is-danger" onclick="window.voiceUI.adminForceCloseSession('${esc(s.id)}')">强制断开</button></td>
        </tr>
      `).join('');

      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title">
            <span>当前全站活跃语音连接监控</span>
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.openAdminModal('sessions')">${VOICE_ICONS.sync}<span>刷新列表</span></button>
          </div>
          <table class="vc-whitelist-table">
            <thead><tr><th>玩家</th><th>房间与频道</th><th>引擎</th><th>已连时长</th><th>操作</th></tr></thead>
            <tbody>${sRows || '<tr><td colspan="5" style="color:var(--vc-text-muted);">当前没有活跃的服务端 RTC 语音会话</td></tr>'}</tbody>
          </table>
        </div>
      `;
    } else if (tab === 'sandbox') {
      bodyHtml = `
        <div class="vc-field-group">
          <div class="vc-field-title"><span>费用保护隔离沙盒测试（0 真实分钟数消耗）</span></div>
          <div class="vc-field-desc">
            用于在不消耗真实火山引擎 10,000 分钟免费额度的前提下，缩小测试阈值为 100 分钟，一键验证 80% 预警、90% 严重告警与 95% 硬停止（自动踢出已有语音连接并锁死新连接）：
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.runQuotaSandbox(50)">模拟 50% 正常态</button>
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.runQuotaSandbox(82)">模拟 82% 预警态</button>
            <button type="button" class="vc-host-btn" onclick="window.voiceUI.runQuotaSandbox(91)">模拟 91% 严重告警</button>
            <button type="button" class="vc-host-btn is-danger" onclick="window.voiceUI.runQuotaSandbox(96)">模拟 96% 硬停断连保护</button>
            <button type="button" class="vc-host-btn" style="border-color:var(--vc-speak);color:var(--vc-speak);" onclick="window.voiceUI.runQuotaSandbox(0)">退出沙盒恢复真实状态</button>
          </div>
        </div>
      `;
    }

    this._adminModalEl.innerHTML = `
      <div class="vc-modal-card is-wide">
        <div class="vc-modal-header">
          <div>
            <div class="vc-kicker" translate="no">ADMIN QUOTA &amp; WHITELIST GUARD</div>
            <div style="font-size:17px;font-weight:800;">语音费用控制与白名单安全后台</div>
          </div>
          <button type="button" class="vc-icon-btn" onclick="window.voiceUI.closeAdminModal()" aria-label="关闭管理面板">${VOICE_ICONS.close}</button>
        </div>

        ${unmigratedBanner}
        <div class="vc-modal-tabs" role="tablist">
          <button type="button" class="vc-modal-tab ${tab === 'quota' ? 'active' : ''}" onclick="window.voiceUI.switchAdminTab('quota')">额度监控与保护</button>
          <button type="button" class="vc-modal-tab ${tab === 'whitelist' ? 'active' : ''}" onclick="window.voiceUI.switchAdminTab('whitelist')">语音白名单管理</button>
          <button type="button" class="vc-modal-tab ${tab === 'sessions' ? 'active' : ''}" onclick="window.voiceUI.switchAdminTab('sessions')">活跃语音会话</button>
          <button type="button" class="vc-modal-tab ${tab === 'sandbox' ? 'active' : ''}" onclick="window.voiceUI.switchAdminTab('sandbox')">费用保护演练沙盒</button>
        </div>
        <div class="vc-modal-body">${bodyHtml}</div>
      </div>
    `;
  }
}

export const voiceUI = new VoiceUIController();
if (typeof window !== 'undefined') {
  window.voiceUI = voiceUI;
  window.voiceUsageConfirmStay = () => voiceUsage.confirmContinueStaying();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => voiceUI.init());
  } else {
    voiceUI.init();
  }
}

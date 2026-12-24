// ==========================================================================
// 无畏契约内战房 V5.0 · 独立实时语音系统 — 事件总线、枚举常量与战术 SVG 图标库
// 规范：全模块零 Emoji 功能图标，统一采用 VALORANT 几何线性 SVG
// ==========================================================================

export const VOICE_CHANNELS = {
  ALL: 'ALL',
  TEAM_A: 'TEAM_A',
  TEAM_B: 'TEAM_B',
  SPECTATOR: 'SPECTATOR'
};

export const VOICE_CHANNEL_LABELS = {
  ALL: '公共语音频道',
  TEAM_A: 'A队战术频道',
  TEAM_B: 'B队战术频道',
  SPECTATOR: '裁判/观战频道'
};

export const VOICE_CHANNEL_SHORT = {
  ALL: 'ALL',
  TEAM_A: 'A',
  TEAM_B: 'B',
  SPECTATOR: 'OB'
};

export const VOICE_CONN_STATES = {
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  SWITCHING: 'switching',
  RECONNECTING: 'reconnecting',
  ERROR: 'error'
};

// 玩家六种标准麦克风/语音视觉状态（严格对应第十一节设计要求）
export const PLAYER_VOICE_STATES = {
  OFFLINE: 'offline',         // 灰色断开：未加入语音
  IDLE: 'idle',               // 灰色麦克风：已连接，未发言
  SPEAKING: 'speaking',       // 青绿色麦克风 + 波形：正在讲话 (#00E5B0)
  SELF_MUTED: 'self_muted',   // 红色斜杠：主动闭麦
  HOST_MUTED: 'host_muted',   // 红色锁定：房主禁言（或投票静默期）
  WARNING: 'warning'          // 黄色警告：未授权麦克风或连接异常
};

export const MIC_MODES = {
  FREE: 'free',   // 自由麦（默认）
  VAD: 'vad',     // 语音激活
  PTT: 'ptt'      // 按键说话（网页焦点内生效）
};

export const NETWORK_QUALITY_LABELS = {
  0: '暂不可用',
  1: '极佳',
  2: '良好',
  3: '一般',
  4: '较差',
  5: '极差',
  6: '已断开'
};

export const VOICE_DEFAULT_QUOTA = {
  monthlyFreeMinutes: 10000,
  audioUnitPrice: 0.007,
  warningThreshold: 80,
  criticalThreshold: 90,
  hardStopThreshold: 95,
  paidBudget: 0,
  maxConcurrentRooms: 1,
  maxConcurrentUsers: 10,
  serviceEnabled: true,
  whitelistEnforced: true
};

// 统一 SVG 线性战术图标（零 Emoji）
export const VOICE_ICONS = {
  micOn: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><rect x="6.2" y="2.2" width="5.6" height="8.6" rx="2.8"/><path d="M3.8 8.6a5.2 5.2 0 0 0 10.4 0M9 13.8v2.2M6.2 16h5.6"/></svg>',
  micSpeaking: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><rect x="6.2" y="2.2" width="5.6" height="8.6" rx="2.8" fill="currentColor" fill-opacity="0.22"/><path d="M3.8 8.6a5.2 5.2 0 0 0 10.4 0M9 13.8v2.2M6.2 16h5.6"/></svg>',
  micOff: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M6.2 5a2.8 2.8 0 0 1 5.6 0v3.4M6.3 9.2a2.8 2.8 0 0 0 4.6 1.4"/><path d="M3.8 8.6a5.2 5.2 0 0 0 8.5 4M9 13.8v2.2M6.2 16h5.6"/><path d="M2.5 2.5l13 13" stroke-width="1.85"/></svg>',
  micLocked: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><rect x="3.5" y="8.2" width="11" height="7.3"/><path d="M6 8.2V5.6a3 3 0 0 1 6 0v2.6"/><circle cx="9" cy="11.8" r="1" fill="currentColor" stroke="none"/></svg>',
  micWarning: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M9 2.4L1.8 15.2h14.4L9 2.4z"/><path d="M9 7.2v3.8"/><circle cx="9" cy="13.2" r="0.9" fill="currentColor" stroke="none"/></svg>',
  micOffline: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square"><circle cx="9" cy="9" r="6" stroke-dasharray="2.5 2.5"/><path d="M6.5 9h5"/></svg>',
  headsetOn: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M3.2 10.2V9a5.8 5.8 0 0 1 11.6 0v1.2"/><rect x="2.4" y="9.8" width="2.8" height="4.8"/><rect x="12.8" y="9.8" width="2.8" height="4.8"/></svg>',
  headsetOff: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M3.2 10.2V9a5.8 5.8 0 0 1 10.2-3.7M14.8 9v1.2"/><rect x="2.4" y="9.8" width="2.8" height="4.8"/><rect x="12.8" y="9.8" width="2.8" height="4.8"/><path d="M2.4 2.4l13.2 13.2" stroke-width="1.85"/></svg>',
  phoneJoin: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="square"><path d="M4.2 3.2h3l1.3 3.2-1.8 1.4a9.2 9.2 0 0 0 3.5 3.5l1.4-1.8 3.2 1.3v3a1.6 1.6 0 0 1-1.7 1.6A12.4 12.4 0 0 1 2.6 4.9 1.6 1.6 0 0 1 4.2 3.2z"/></svg>',
  phoneLeave: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><path d="M2.2 10.8c3.8-3.1 9.8-3.1 13.6 0l-1.6 2.5-3.1-.9-.5-1.8a9.8 9.8 0 0 0-3.2 0l-.5 1.8-3.1.9-1.6-2.5z"/></svg>',
  settings: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><circle cx="9" cy="9" r="2.4"/><path d="M9 2.2v2M9 13.8v2M2.2 9h2M13.8 9h2M4.2 4.2l1.4 1.4M12.4 12.4l1.4 1.4M13.8 4.2l-1.4 1.4M5.6 12.4l-1.4 1.4"/></svg>',
  sync: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M14.6 6.8A6 6 0 0 0 4.2 5.2L3 6.5M3 3.2v3.3h3.3"/><path d="M3.4 11.2a6 6 0 0 0 10.4 1.6L15 11.5M15 14.8v-3.3h-3.3"/></svg>',
  shieldSplit: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M9 2.2L3.2 4.6v4.2c0 3.7 2.4 6.1 5.8 7.2 3.4-1.1 5.8-3.5 5.8-7.2V4.6L9 2.2z"/><path d="M9 2.6v12.8"/></svg>',
  gatherAll: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><circle cx="9" cy="6.2" r="2.3"/><circle cx="4.2" cy="8.2" r="1.7"/><circle cx="13.8" cy="8.2" r="1.7"/><path d="M5.2 14.6c.5-2.3 2-3.5 3.8-3.5s3.3 1.2 3.8 3.5"/><path d="M1.8 14.6c.3-1.6 1.2-2.5 2.5-2.6M16.2 14.6c-.3-1.6-1.2-2.5-2.5-2.6"/></svg>',
  powerOff: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="square"><path d="M9 2.2v6.4"/><path d="M5.1 4.5a6.2 6.2 0 1 0 7.8 0"/></svg>',
  signal: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M3 14.5v-2.2M7 14.5v-4.8M11 14.5V7M15 14.5V3.5"/></svg>',
  volume: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M3 6.8h3.2L10.2 3.5v11L6.2 11.2H3V6.8z"/><path d="M12.6 6.4a3.8 3.8 0 0 1 0 5.2M14.6 4.4a6.6 6.6 0 0 1 0 9.2"/></svg>',
  volumeMute: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><path d="M3 6.8h3.2L10.2 3.5v11L6.2 11.2H3V6.8z"/><path d="M12.4 6.8l3.6 4.4M16 6.8l-3.6 4.4"/></svg>',
  collapseRight: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><path d="M6.5 4.2L11.5 9l-5 4.8M13.8 4v10"/></svg>',
  expandLeft: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><path d="M11.5 4.2L6.5 9l5 4.8M4.2 4v10"/></svg>',
  adminQuota: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"><rect x="2.4" y="3" width="13.2" height="12"/><path d="M5.6 11.8V8.8M9 11.8V6.2M12.4 11.8V9.6"/></svg>',
  kickVoice: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><circle cx="7" cy="6" r="2.4"/><path d="M3 14.5c.6-2.4 2.1-3.6 4-3.6s3.4 1.2 4 3.6"/><path d="M12.2 6.5l3.4 3.4M15.6 6.5l-3.4 3.4"/></svg>',
  swapTeam: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><path d="M3 6h11l-2.6-2.6M15 12H4l2.6 2.6"/></svg>',
  timer: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><circle cx="9" cy="10" r="5.6"/><path d="M7 2.2h4M9 10V6.8M13.4 5.4l1.2-1.2"/></svg>',
  vote: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="square"><rect x="3" y="8.5" width="12" height="6.8"/><path d="M6.2 8.5l2.2-5 3.6 1.6-1.5 3.4"/><path d="M6.5 12h5"/></svg>',
  close: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><path d="M4 4l10 10M14 4L4 14"/></svg>'
};

// 轻量无依赖事件总线
export class VoiceEventBus {
  constructor() {
    this._listeners = new Map();
  }

  on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event).add(handler);
    return () => this.off(event, handler);
  }

  once(event, handler) {
    const off = this.on(event, (payload) => {
      off();
      handler(payload);
    });
    return off;
  }

  off(event, handler) {
    const set = this._listeners.get(event);
    if (!set) return;
    if (handler) set.delete(handler);
    else this._listeners.delete(event);
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set || !set.size) return;
    set.forEach((fn) => {
      try {
        fn(payload);
      } catch (err) {
        console.error('[VoiceEventBus] 事件回调异常:', event, err);
      }
    });
  }

  clear() {
    this._listeners.clear();
  }
}

export const voiceBus = new VoiceEventBus();

// 格式化按键说话快捷键显示名
export function formatPttKeyLabel(code) {
  if (!code) return 'V';
  if (code.startsWith('Key')) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit')) return code.slice(5);
  const map = {
    Space: '空格 (Space)',
    Backquote: '~ / `',
    CapsLock: 'CapsLock',
    ControlLeft: '左 Ctrl',
    ControlRight: '右 Ctrl',
    AltLeft: '左 Alt',
    AltRight: '右 Alt',
    ShiftLeft: '左 Shift',
    ShiftRight: '右 Shift'
  };
  return map[code] || code;
}

export function escapeVoiceHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

// ==========================================================================
// 无畏契约内战房 V5.0 · 麦克风权限分类诊断、白名单缓存与多标签页防回声互斥锁
// ==========================================================================

import { voiceBus } from './voice-events.js';

const TAB_CHANNEL_NAME = 'val_v5_voice_tab_guard';
const TAB_LOCK_KEY = 'val_v5_active_voice_tab';

function createTabId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'tab_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
}

export const TAB_INSTANCE_ID = createTabId();

// 精确分类浏览器麦克风采集错误（对应第十七节异常处理 1~3）
export function classifyMediaError(err) {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return {
      code: 'INSECURE_CONTEXT',
      permissionState: 'denied',
      userMessage: '当前页面非 HTTPS 或 localhost 安全环境，浏览器已禁用麦克风接口。请通过 HTTPS 正式地址或 localhost 访问。'
    };
  }
  const name = (err && (err.name || err.code)) ? String(err.name || err.code) : '';
  const msg = (err && err.message) ? String(err.message) : '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission|denied|not allowed/i.test(msg)) {
    return {
      code: 'MIC_PERMISSION_DENIED',
      permissionState: 'denied',
      userMessage: '麦克风权限已被拒绝。请在浏览器地址栏左侧点击锁形/设置图标，允许麦克风权限后点击重试（你仍可静音收听队友语音）。'
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /not found|requested device not found/i.test(msg)) {
    return {
      code: 'MIC_NOT_FOUND',
      permissionState: 'missing',
      userMessage: '未检测到可用的麦克风设备。请检查耳机/麦克风插头或蓝牙连接，你仍可以只听模式加入语音频道。'
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || /could not start audio source|in use|exclusive/i.test(msg)) {
    return {
      code: 'MIC_BUSY',
      permissionState: 'busy',
      userMessage: '麦克风正被其他软件独占（如系统声音设置开启了“允许应用程序独占控制”）。请关闭独占软件或在语音设置中切换其他麦克风设备。'
    };
  }
  if (name === 'OverconstrainedError') {
    return {
      code: 'MIC_INVALID_DEVICE',
      permissionState: 'missing',
      userMessage: '上次保存的麦克风设备已拔出或不可用，正在自动回退至系统默认麦克风。'
    };
  }
  return {
    code: 'MIC_UNKNOWN_ERROR',
    permissionState: 'error',
    userMessage: '麦克风初始化异常：' + (msg || name || '未知设备错误')
  };
}

export async function queryMicPermissionStatus() {
  if (typeof navigator === 'undefined') return 'unknown';
  if (!window.isSecureContext) return 'insecure';
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return 'unsupported';
  }
  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    try {
      const status = await navigator.permissions.query({ name: 'microphone' });
      return status.state || 'prompt'; // 'granted' | 'denied' | 'prompt'
    } catch (e) {
      return 'prompt';
    }
  }
  return 'prompt';
}

// 同一浏览器多标签页防重复加入/防回声互斥守护器（对应第十七节 #11）
export class MultiTabVoiceGuard {
  constructor() {
    this._bc = null;
    this._activeHere = false;
    this._currentUserId = null;
    this._currentRoomCode = null;
    this._onYieldCallback = null;

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this._bc = new BroadcastChannel(TAB_CHANNEL_NAME);
        this._bc.onmessage = (ev) => this._handleMessage(ev.data);
      } catch (e) {
        this._bc = null;
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (ev) => {
        if (ev.key === TAB_LOCK_KEY && ev.newValue) {
          try {
            const data = JSON.parse(ev.newValue);
            this._checkConflict(data);
          } catch (e) {}
        }
      });
    }
  }

  onYieldRequired(cb) {
    this._onYieldCallback = cb;
  }

  claimActiveSession(userId, roomCode) {
    this._activeHere = true;
    this._currentUserId = String(userId || '');
    this._currentRoomCode = String(roomCode || '');
    const payload = {
      type: 'CLAIM_VOICE',
      tabId: TAB_INSTANCE_ID,
      userId: this._currentUserId,
      roomCode: this._currentRoomCode,
      ts: Date.now()
    };
    try {
      localStorage.setItem(TAB_LOCK_KEY, JSON.stringify(payload));
    } catch (e) {}
    if (this._bc) {
      try {
        this._bc.postMessage(payload);
      } catch (e) {}
    }
  }

  releaseActiveSession() {
    this._activeHere = false;
    try {
      const raw = localStorage.getItem(TAB_LOCK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.tabId === TAB_INSTANCE_ID) {
          localStorage.removeItem(TAB_LOCK_KEY);
        }
      }
    } catch (e) {}
  }

  _handleMessage(data) {
    if (!data || data.type !== 'CLAIM_VOICE') return;
    this._checkConflict(data);
  }

  _checkConflict(data) {
    if (!this._activeHere || !data || data.tabId === TAB_INSTANCE_ID) return;
    // 同一浏览器下无论是相同账号还是同时打开两个房间页，一处接管语音则另一处立即释放，彻底杜绝双麦啸叫回声和双倍计费
    if (!this._currentUserId || !data.userId || data.userId === this._currentUserId) {
      this._activeHere = false;
      voiceBus.emit('tab:yielded', { takeoverRoom: data.roomCode, takeoverTabId: data.tabId });
      if (typeof this._onYieldCallback === 'function') {
        this._onYieldCallback(data);
      }
    }
  }

  destroy() {
    this.releaseActiveSession();
    if (this._bc) {
      try { this._bc.close(); } catch (e) {}
      this._bc = null;
    }
  }
}

// 用户语音白名单与管理员权限管理器
export class VoicePermissionClient {
  constructor() {
    this._cache = {
      loaded: false,
      userId: null,
      role: 'player',         // 'super_admin' | 'admin' | 'player'
      allowed: false,
      suspendedUntil: null,
      whitelistEnforced: true,
      serviceEnabled: true,
      canClaimBootstrapAdmin: false
    };
  }

  getState() {
    return { ...this._cache };
  }

  isAdmin() {
    return this._cache.role === 'super_admin' || this._cache.role === 'admin';
  }

  isSuperAdmin() {
    return this._cache.role === 'super_admin';
  }

  canUseVoice() {
    if (!this._cache.serviceEnabled) return { ok: false, reason: '管理员已临时关闭全站语音服务' };
    if (this.isAdmin()) return { ok: true, reason: '' };
    if (this._cache.suspendedUntil && new Date(this._cache.suspendedUntil).getTime() > Date.now()) {
      return { ok: false, reason: '你的语音权限已被管理员暂停至 ' + new Date(this._cache.suspendedUntil).toLocaleString('zh-CN') };
    }
    if (this._cache.whitelistEnforced && !this._cache.allowed) {
      return { ok: false, reason: '当前账号尚未加入语音白名单（公开站点防盗刷保护），请联系房主或网站管理员授权' };
    }
    return { ok: true, reason: '' };
  }

  async refreshFromSupabase(supabase) {
    const user = (typeof window !== 'undefined' && window._currentUser) ? window._currentUser : null;
    if (!user || !user.id) {
      this._cache = {
        loaded: true,
        userId: null,
        role: 'player',
        allowed: false,
        suspendedUntil: null,
        whitelistEnforced: true,
        serviceEnabled: true,
        canClaimBootstrapAdmin: false
      };
      voiceBus.emit('permissions:updated', this.getState());
      return this.getState();
    }

    if (supabase) {
      try {
        const { data, error } = await supabase.rpc('voice_get_my_permission');
        if (!error && data) {
          this._cache = {
            loaded: true,
            userId: user.id,
            role: data.role || 'player',
            allowed: !!data.allowed,
            suspendedUntil: data.suspended_until || null,
            whitelistEnforced: data.whitelist_enforced !== false,
            serviceEnabled: data.service_enabled !== false,
            canClaimBootstrapAdmin: !!data.can_claim_bootstrap
          };
          voiceBus.emit('permissions:updated', this.getState());
          return this.getState();
        }
      } catch (e) {
        // 数据库迁移尚未执行时的优雅本地降级（允许进入模拟模式预览 UI，不报错白屏）
      }
    }

    this._cache = {
      loaded: true,
      userId: user.id,
      role: 'player',
      allowed: true, // 未执行生产 SQL 迁移前仅对本地模拟模式放行，真实 Token 仍由服务端 Edge Function 严格拦截
      suspendedUntil: null,
      whitelistEnforced: false,
      serviceEnabled: true,
      canClaimBootstrapAdmin: false,
      unmigratedFallback: true
    };
    voiceBus.emit('permissions:updated', this.getState());
    return this.getState();
  }
}

export const voicePermissions = new VoicePermissionClient();
export const multiTabGuard = new MultiTabVoiceGuard();

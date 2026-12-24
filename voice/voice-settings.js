// ==========================================================================
// 无畏契约内战房 V5.0 · 个人语音设置与按账号唯一 ID 持久化管理
// 规范：
// 1. 玩家独立音量、个人屏蔽、个人语音偏好一律按 Supabase user_id 隔离存储，昵称修改不丢失；
// 2. 默认进入语音采用安全习惯（支持记住上次选择，首次默认不强制开启麦克风，支持默认闭麦配置）；
// 3. 基础音量 0~100%，开启“高级音量增益”后可扩展至 0~200%（对应火山引擎 SDK [0,400] 安全区间）。
// ==========================================================================

import { MIC_MODES, voiceBus } from './voice-events.js';

const STORAGE_PREFIX = 'val_v5_voice_prefs_';
const DEVICE_STORAGE_KEY = 'val_v5_voice_device_prefs';

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (e) {
    return fallback;
  }
}

function safeWriteJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) {}
}

function safeRemoveKey(key) {
  try {
    localStorage.removeItem(key);
  } catch (e) {}
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export const DEFAULT_USER_VOICE_SETTINGS = {
  // 输入设置
  inputVolume: 100,             // 采集输入音量 0~100%
  micMode: MIC_MODES.FREE,      // 默认自由麦 ('free' | 'vad' | 'ptt')
  vadThreshold: 18,             // 语音激活阈值 (5~80，对应归一化电平 0~100)
  pttKey: 'KeyV',               // 网页焦点内按键说话快捷键
  defaultMutedOnJoin: false,    // 进入房间是否强制闭麦（若 false 则记住上次麦克风开关，首次进房默认闭麦防隐私泄露）
  hasJoinedOnce: false,         // 是否已完成首次进房引导
  lastMicMuted: true,           // 上次麦克风静音状态（首次默认闭麦，绝不未经同意强制开麦）
  lastDeafened: false,          // 上次耳机静音状态

  // 输出设置
  masterOutputVolume: 100,      // 总输出音量 0~100%
  enableSafeBoost: false,       // 是否开启高级安全音量增益（开启后单人音量上限开放至 200%）
  userVolumes: {},              // { [targetUserId]: 0~200 }
  locallyMutedUsers: {},        // { [targetUserId]: true } 仅影响自己听到的声音

  // 音频处理（全部仅使用浏览器与 SDK 原生免费 3A，绝不开启付费云端 AI 降噪）
  echoCancellation: true,       // 回声消除 AEC
  noiseSuppression: true,       // 背景噪声抑制 ANS（普通免费降噪）
  autoGainControl: true,        // 自动增益 AGC
  audioProfile: 'standard',     // 'standard' (48kHz 48kbps 清晰人声) | 'fluent' (16kHz 24kbps 极低带宽)

  // 隐私与界面设置
  autoReconnect: true,          // 网络波动时自动重新连接
  showSpeakingState: true,      // 显示发言动态状态
  panelCollapsed: false         // 桌面端右侧语音中心折叠偏好
};

export const DEFAULT_DEVICE_SETTINGS = {
  microphoneId: '',
  speakerId: ''
};

export class VoiceSettingsStore {
  constructor() {
    this._userId = 'guest';
    this._settings = { ...DEFAULT_USER_VOICE_SETTINGS, userVolumes: {}, locallyMutedUsers: {} };
    this._devicePrefs = { ...DEFAULT_DEVICE_SETTINGS };
    this._loadDevicePrefs();
    this.setUserId(this._detectCurrentUserId());
  }

  _detectCurrentUserId() {
    if (typeof window !== 'undefined' && window._currentUser && window._currentUser.id) {
      return String(window._currentUser.id);
    }
    return 'guest';
  }

  _userStorageKey(uid) {
    return STORAGE_PREFIX + String(uid || 'guest');
  }

  _loadDevicePrefs() {
    const saved = safeReadJson(DEVICE_STORAGE_KEY, null);
    this._devicePrefs = {
      microphoneId: (saved && typeof saved.microphoneId === 'string') ? saved.microphoneId : '',
      speakerId: (saved && typeof saved.speakerId === 'string') ? saved.speakerId : ''
    };
  }

  setUserId(userId) {
    const nextId = String(userId || 'guest');
    this._userId = nextId;
    const saved = safeReadJson(this._userStorageKey(nextId), {});
    const enableSafeBoost = saved.enableSafeBoost === true;
    const maxPerUser = enableSafeBoost ? 200 : 100;

    const cleanVolumes = {};
    if (saved.userVolumes && typeof saved.userVolumes === 'object') {
      Object.keys(saved.userVolumes).forEach((k) => {
        cleanVolumes[k] = clampInt(saved.userVolumes[k], 0, 200, 100);
      });
    }

    const cleanMutes = {};
    if (saved.locallyMutedUsers && typeof saved.locallyMutedUsers === 'object') {
      Object.keys(saved.locallyMutedUsers).forEach((k) => {
        if (saved.locallyMutedUsers[k]) cleanMutes[k] = true;
      });
    }

    this._settings = {
      ...DEFAULT_USER_VOICE_SETTINGS,
      ...saved,
      inputVolume: clampInt(saved.inputVolume, 0, 150, 100),
      micMode: Object.values(MIC_MODES).includes(saved.micMode) ? saved.micMode : MIC_MODES.FREE,
      vadThreshold: clampInt(saved.vadThreshold, 5, 85, 18),
      pttKey: (typeof saved.pttKey === 'string' && saved.pttKey) ? saved.pttKey : 'KeyV',
      defaultMutedOnJoin: saved.defaultMutedOnJoin === true,
      hasJoinedOnce: saved.hasJoinedOnce === true,
      lastMicMuted: saved.lastMicMuted !== undefined ? !!saved.lastMicMuted : true,
      lastDeafened: saved.lastDeafened === true,
      masterOutputVolume: clampInt(saved.masterOutputVolume, 0, 100, 100),
      enableSafeBoost,
      userVolumes: cleanVolumes,
      locallyMutedUsers: cleanMutes,
      echoCancellation: saved.echoCancellation !== false,
      noiseSuppression: saved.noiseSuppression !== false,
      autoGainControl: saved.autoGainControl !== false,
      audioProfile: saved.audioProfile === 'fluent' ? 'fluent' : 'standard',
      autoReconnect: saved.autoReconnect !== false,
      showSpeakingState: saved.showSpeakingState !== false,
      panelCollapsed: saved.panelCollapsed === true
    };

    // 若关闭了高级增益，收敛超过 100% 的单人音量
    if (!enableSafeBoost) {
      Object.keys(this._settings.userVolumes).forEach((uid) => {
        if (this._settings.userVolumes[uid] > maxPerUser) {
          this._settings.userVolumes[uid] = maxPerUser;
        }
      });
    }

    voiceBus.emit('settings:loaded', this.getSnapshot());
  }

  syncWithAuth() {
    const uid = this._detectCurrentUserId();
    if (uid !== this._userId) {
      this.setUserId(uid);
    }
  }

  getSnapshot() {
    return {
      userId: this._userId,
      ...this._settings,
      userVolumes: { ...this._settings.userVolumes },
      locallyMutedUsers: { ...this._settings.locallyMutedUsers },
      microphoneId: this._devicePrefs.microphoneId,
      speakerId: this._devicePrefs.speakerId
    };
  }

  update(patch) {
    if (!patch || typeof patch !== 'object') return this.getSnapshot();

    if ('microphoneId' in patch) {
      this._devicePrefs.microphoneId = String(patch.microphoneId || '');
      safeWriteJson(DEVICE_STORAGE_KEY, this._devicePrefs);
    }
    if ('speakerId' in patch) {
      this._devicePrefs.speakerId = String(patch.speakerId || '');
      safeWriteJson(DEVICE_STORAGE_KEY, this._devicePrefs);
    }

    const next = { ...this._settings };
    if ('inputVolume' in patch) next.inputVolume = clampInt(patch.inputVolume, 0, 150, next.inputVolume);
    if ('micMode' in patch && Object.values(MIC_MODES).includes(patch.micMode)) next.micMode = patch.micMode;
    if ('vadThreshold' in patch) next.vadThreshold = clampInt(patch.vadThreshold, 5, 85, next.vadThreshold);
    if ('pttKey' in patch && patch.pttKey) next.pttKey = String(patch.pttKey);
    if ('defaultMutedOnJoin' in patch) next.defaultMutedOnJoin = !!patch.defaultMutedOnJoin;
    if ('hasJoinedOnce' in patch) next.hasJoinedOnce = !!patch.hasJoinedOnce;
    if ('lastMicMuted' in patch) next.lastMicMuted = !!patch.lastMicMuted;
    if ('lastDeafened' in patch) next.lastDeafened = !!patch.lastDeafened;
    if ('masterOutputVolume' in patch) next.masterOutputVolume = clampInt(patch.masterOutputVolume, 0, 100, next.masterOutputVolume);
    if ('enableSafeBoost' in patch) {
      next.enableSafeBoost = !!patch.enableSafeBoost;
      if (!next.enableSafeBoost) {
        const clamped = { ...next.userVolumes };
        Object.keys(clamped).forEach((k) => {
          if (clamped[k] > 100) clamped[k] = 100;
        });
        next.userVolumes = clamped;
      }
    }
    if ('echoCancellation' in patch) next.echoCancellation = !!patch.echoCancellation;
    if ('noiseSuppression' in patch) next.noiseSuppression = !!patch.noiseSuppression;
    if ('autoGainControl' in patch) next.autoGainControl = !!patch.autoGainControl;
    if ('audioProfile' in patch) next.audioProfile = patch.audioProfile === 'fluent' ? 'fluent' : 'standard';
    if ('autoReconnect' in patch) next.autoReconnect = !!patch.autoReconnect;
    if ('showSpeakingState' in patch) next.showSpeakingState = !!patch.showSpeakingState;
    if ('panelCollapsed' in patch) next.panelCollapsed = !!patch.panelCollapsed;

    this._settings = next;
    safeWriteJson(this._userStorageKey(this._userId), this._settings);
    const snap = this.getSnapshot();
    voiceBus.emit('settings:changed', snap);
    return snap;
  }

  getMaxUserVolume() {
    return this._settings.enableSafeBoost ? 200 : 100;
  }

  getUserVolume(targetUserId) {
    const key = String(targetUserId || '');
    if (!key) return 100;
    const raw = this._settings.userVolumes[key];
    return raw === undefined ? 100 : clampInt(raw, 0, this.getMaxUserVolume(), 100);
  }

  setUserVolume(targetUserId, volume) {
    const key = String(targetUserId || '');
    if (!key) return 100;
    const max = this.getMaxUserVolume();
    const v = clampInt(volume, 0, max, 100);
    this._settings.userVolumes = {
      ...this._settings.userVolumes,
      [key]: v
    };
    safeWriteJson(this._userStorageKey(this._userId), this._settings);
    voiceBus.emit('settings:user-volume', { targetUserId: key, volume: v, effectiveVolume: this.getEffectivePlaybackVolume(key) });
    return v;
  }

  isUserLocallyMuted(targetUserId) {
    const key = String(targetUserId || '');
    return !!(key && this._settings.locallyMutedUsers[key]);
  }

  setUserLocallyMuted(targetUserId, muted) {
    const key = String(targetUserId || '');
    if (!key) return false;
    const nextMap = { ...this._settings.locallyMutedUsers };
    if (muted) nextMap[key] = true;
    else delete nextMap[key];
    this._settings.locallyMutedUsers = nextMap;
    safeWriteJson(this._userStorageKey(this._userId), this._settings);
    voiceBus.emit('settings:user-mute', {
      targetUserId: key,
      muted: !!muted,
      effectiveVolume: this.getEffectivePlaybackVolume(key)
    });
    return !!muted;
  }

  // 计算最终送入 RTC 播放器的有效音量 (0~200)
  getEffectivePlaybackVolume(targetUserId) {
    if (this._settings.lastDeafened) return 0;
    if (this.isUserLocallyMuted(targetUserId)) return 0;
    const uVol = this.getUserVolume(targetUserId);
    const master = this._settings.masterOutputVolume;
    return clampInt((uVol * master) / 100, 0, 200, 100);
  }

  // 决定本次点击“加入语音”时的初始麦克风闭麦状态（绝不违反用户意愿强开麦克风）
  getInitialMicMutedOnJoin() {
    if (this._settings.defaultMutedOnJoin) return true;
    if (!this._settings.hasJoinedOnce) return false; // 用户主动点击“加入语音”并授权后可直接讲话；若勾选了默认闭麦则保持闭麦
    return !!this._settings.lastMicMuted;
  }

  clearCurrentDevicePreferences() {
    safeRemoveKey(this._userStorageKey(this._userId));
    safeRemoveKey(DEVICE_STORAGE_KEY);
    this._devicePrefs = { ...DEFAULT_DEVICE_SETTINGS };
    this._settings = { ...DEFAULT_USER_VOICE_SETTINGS, userVolumes: {}, locallyMutedUsers: {} };
    const snap = this.getSnapshot();
    voiceBus.emit('settings:changed', snap);
    return snap;
  }
}

export const voiceSettings = new VoiceSettingsStore();

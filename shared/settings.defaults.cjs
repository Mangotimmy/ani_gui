// shared/settings.defaults.cjs - Single source of truth for ANIFLIX application settings.
//
// Both the Electron main process (CJS) and the Express backend (ESM) load this file so the
// 60 requested settings + the 3 FSR settings always share the same keys, defaults and types.
// The renderer keeps a metadata-only mirror in src/utils/appSettings.js (labels/options);
// a verification step asserts both key lists are identical.

const SOURCE_IDS = ['anime1', '5dm', 'bahamut', 'hianime', 'allanime', 'gogoanime', 'framextv', 'youtube', 'webembed'];

const DEFAULT_APP_SETTINGS = {
  // 1. Startup & system tray (1-6)
  autoLaunchAtLogin: false,
  startMinimizedToTray: false,
  fastStartupPreload: true,
  startupPage: 'home',
  closeButtonAction: 'tray',
  showTrayNotifications: true,

  // 2. Performance & GPU (7-12) + FSR (61-63)
  hardwareVideoDecode: true,
  gpuRasterization: true,
  compactRamMode: true,
  maxV8HeapMB: '512',
  workerThreadPoolSize: 'auto',
  pauseAnimationsInBackground: true,
  enableFsrUpscaling: false,
  fsrSharpness: 0.5,
  fsrAutoEnableBelow1080p: true,

  // 3. Cache & storage (13-18)
  posterCacheLimitMB: 500,
  metadataCacheTtlHours: 6,
  hlsMaxBufferSeconds: 30,
  hlsBackBufferSeconds: 15,
  clearCacheOnExit: false,
  customCacheDirectory: '',

  // 4. Player core (19-24)
  defaultQuality: 'auto',
  defaultPlaybackSpeed: '1.0',
  autoPlayNextEpisode: true,
  rememberPlaybackPosition: true,
  autoResumeThresholdPercent: 90,
  doubleClickFullscreen: true,

  // 5. Skip intro/outro & seeking (25-30)
  skipIntroSeconds: 85,
  skipOutroSeconds: 90,
  autoSkipIntro: false,
  arrowKeySeekSeconds: 5,
  longPressFastForwardSpeed: '2.0',
  mouseWheelAction: 'volume',

  // 6. Subtitles & styling (31-36)
  defaultSubtitleLang: 'zh-TW',
  autoConvertSubtitlesTradSimp: 'off',
  subtitleFontSize: 20,
  subtitleTextColor: '#FFFFFF',
  subtitleBgOpacity: 65,
  subtitleSyncOffsetMs: 0,

  // 7. Audio & output (37-42)
  defaultVolume: 80,
  volumeBoostPercent: '100',
  normalizeAudioLoudness: false,
  preferredAudioLang: 'ja',
  pauseAudioOnMinimizeToTray: true,
  muteOnFocusLost: false,

  // 8. Sources & auto-resolver (43-48)
  primary5dmDomain: 'www.5dm.dev',
  autoConvertSearchTradToSimp: true,
  autoSourceFallback: true,
  sourcePriorityOrder: [...SOURCE_IDS],
  resolverTimeoutMs: 4500,
  circuitBreakerCooldownMinutes: 10,

  // 9. Network, proxy & security (49-54)
  proxyMode: 'system',
  customProxyUrl: '',
  customUserAgent: '',
  enableDohDns: true,
  maxStreamRetryCount: 3,
  shareSessionCookiesWithResolver: true,

  // 10. Downloads, HUD & UI (55-60)
  downloadDir: '',
  maxConcurrentDownloads: 2,
  downloadSpeedLimitMBps: 0,
  autoEmbedSubtitlesInDownload: true,
  showPerformanceHud: false,
  uiLanguage: 'zh-TW'
};

const SETTING_TYPES = {
  autoLaunchAtLogin: 'boolean',
  startMinimizedToTray: 'boolean',
  fastStartupPreload: 'boolean',
  startupPage: 'enum',
  closeButtonAction: 'enum',
  showTrayNotifications: 'boolean',
  hardwareVideoDecode: 'boolean',
  gpuRasterization: 'boolean',
  compactRamMode: 'boolean',
  maxV8HeapMB: 'enum',
  workerThreadPoolSize: 'enum',
  pauseAnimationsInBackground: 'boolean',
  enableFsrUpscaling: 'boolean',
  fsrSharpness: 'number',
  fsrAutoEnableBelow1080p: 'boolean',
  posterCacheLimitMB: 'number',
  metadataCacheTtlHours: 'number',
  hlsMaxBufferSeconds: 'number',
  hlsBackBufferSeconds: 'number',
  clearCacheOnExit: 'boolean',
  customCacheDirectory: 'path',
  defaultQuality: 'enum',
  defaultPlaybackSpeed: 'enum',
  autoPlayNextEpisode: 'boolean',
  rememberPlaybackPosition: 'boolean',
  autoResumeThresholdPercent: 'number',
  doubleClickFullscreen: 'boolean',
  skipIntroSeconds: 'number',
  skipOutroSeconds: 'number',
  autoSkipIntro: 'boolean',
  arrowKeySeekSeconds: 'number',
  longPressFastForwardSpeed: 'enum',
  mouseWheelAction: 'enum',
  defaultSubtitleLang: 'enum',
  autoConvertSubtitlesTradSimp: 'enum',
  subtitleFontSize: 'number',
  subtitleTextColor: 'color',
  subtitleBgOpacity: 'number',
  subtitleSyncOffsetMs: 'number',
  defaultVolume: 'number',
  volumeBoostPercent: 'enum',
  normalizeAudioLoudness: 'boolean',
  preferredAudioLang: 'enum',
  pauseAudioOnMinimizeToTray: 'boolean',
  muteOnFocusLost: 'boolean',
  primary5dmDomain: 'enum',
  autoConvertSearchTradToSimp: 'boolean',
  autoSourceFallback: 'boolean',
  sourcePriorityOrder: 'array',
  resolverTimeoutMs: 'number',
  circuitBreakerCooldownMinutes: 'number',
  proxyMode: 'enum',
  customProxyUrl: 'string',
  customUserAgent: 'string',
  enableDohDns: 'boolean',
  maxStreamRetryCount: 'number',
  shareSessionCookiesWithResolver: 'boolean',
  downloadDir: 'path',
  maxConcurrentDownloads: 'number',
  downloadSpeedLimitMBps: 'number',
  autoEmbedSubtitlesInDownload: 'boolean',
  showPerformanceHud: 'boolean',
  uiLanguage: 'enum'
};

const SETTING_OPTIONS = {
  startupPage: ['home', 'favorites', 'history'],
  closeButtonAction: ['tray', 'exit'],
  maxV8HeapMB: ['512', '1024', '2048', 'auto'],
  workerThreadPoolSize: ['1', '2', '4', 'auto'],
  defaultQuality: ['1080p', '720p', '480p', 'auto'],
  defaultPlaybackSpeed: ['0.75', '1.0', '1.25', '1.5', '2.0'],
  longPressFastForwardSpeed: ['2.0', '3.0', '4.0'],
  mouseWheelAction: ['volume', 'seek', 'none'],
  defaultSubtitleLang: ['zh-TW', 'zh-CN', 'ja', 'en', 'off'],
  autoConvertSubtitlesTradSimp: ['off', 'to-trad', 'to-simp'],
  volumeBoostPercent: ['100', '125', '150', '200'],
  preferredAudioLang: ['ja', 'zh', 'en'],
  primary5dmDomain: ['www.5dm.dev', 'www.5dm.me'],
  proxyMode: ['system', 'direct', 'custom'],
  uiLanguage: ['zh-TW', 'zh-CN', 'en']
};

// Numeric clamps: [min, max, step]
const SETTING_RANGES = {
  fsrSharpness: [0, 1, 0.05],
  posterCacheLimitMB: [50, 5000, 50],
  metadataCacheTtlHours: [0, 168, 1],
  hlsMaxBufferSeconds: [5, 120, 5],
  hlsBackBufferSeconds: [0, 60, 5],
  autoResumeThresholdPercent: [50, 100, 5],
  skipIntroSeconds: [0, 600, 5],
  skipOutroSeconds: [0, 600, 5],
  arrowKeySeekSeconds: [1, 60, 1],
  subtitleFontSize: [10, 48, 1],
  subtitleBgOpacity: [0, 100, 5],
  subtitleSyncOffsetMs: [-5000, 5000, 100],
  defaultVolume: [0, 100, 5],
  resolverTimeoutMs: [2000, 20000, 500],
  circuitBreakerCooldownMinutes: [0, 120, 1],
  maxStreamRetryCount: [0, 10, 1],
  maxConcurrentDownloads: [1, 5, 1],
  downloadSpeedLimitMBps: [0, 100, 1]
};

const LEGACY_DEFAULTS = {
  gpuProfile: 'igpu',
  upscaleEngine: 'off',
  enableUpscale: false,
  enableBackdropBlur: false,
  mpvProfile: 'igpu',
  uiScale: 1.0,
  enabledSources: {
    anime1: true,
    '5dm': true,
    bahamut: false,
    hianime: true,
    allanime: true,
    gogoanime: true,
    framextv: true,
    webembed: true
  },
  enableWebEmbedFallback: true,
  customEmbedTemplate: '',
  bahamutCookie: '',
  maxConcurrent: 3,
  theme: 'dark'
};

// Settings that only take effect after the Electron app / backend worker restarts.
const RESTART_REQUIRED_KEYS = [
  'hardwareVideoDecode',
  'gpuRasterization',
  'compactRamMode',
  'maxV8HeapMB',
  'workerThreadPoolSize',
  'posterCacheLimitMB',
  'metadataCacheTtlHours',
  'customCacheDirectory',
  'proxyMode',
  'customProxyUrl',
  'enableDohDns'
];

// Where each setting is applied/stored. The Settings UI uses this map to hide settings that
// do not exist in the current runtime mode (browser/server vs Electron desktop):
//   client       - browser/player preference, meaningful in every mode
//   desktop      - needs the Electron desktop shell (tray, auto-launch, Chromium flags)
//   desktop-host - needs the *local* Electron backend worker (cache dir, proxy env, thread pool)
//   server       - applied and stored by the active Express backend
const SETTING_SCOPE = {
  // startup & tray
  autoLaunchAtLogin: 'desktop',
  startMinimizedToTray: 'desktop',
  fastStartupPreload: 'desktop',
  startupPage: 'client',
  closeButtonAction: 'desktop',
  showTrayNotifications: 'desktop',

  // performance & GPU
  hardwareVideoDecode: 'desktop',
  gpuRasterization: 'desktop',
  compactRamMode: 'client',
  maxV8HeapMB: 'desktop',
  workerThreadPoolSize: 'desktop-host',
  pauseAnimationsInBackground: 'client',
  enableFsrUpscaling: 'client',
  fsrSharpness: 'client',
  fsrAutoEnableBelow1080p: 'client',

  // cache & storage
  posterCacheLimitMB: 'desktop-host',
  metadataCacheTtlHours: 'desktop-host',
  hlsMaxBufferSeconds: 'client',
  hlsBackBufferSeconds: 'client',
  clearCacheOnExit: 'desktop-host',
  customCacheDirectory: 'desktop-host',

  // player / skip / subtitles / audio
  defaultQuality: 'client',
  defaultPlaybackSpeed: 'client',
  autoPlayNextEpisode: 'client',
  rememberPlaybackPosition: 'client',
  autoResumeThresholdPercent: 'client',
  doubleClickFullscreen: 'client',
  skipIntroSeconds: 'client',
  skipOutroSeconds: 'client',
  autoSkipIntro: 'client',
  arrowKeySeekSeconds: 'client',
  longPressFastForwardSpeed: 'client',
  mouseWheelAction: 'client',
  defaultSubtitleLang: 'client',
  autoConvertSubtitlesTradSimp: 'client',
  subtitleFontSize: 'client',
  subtitleTextColor: 'client',
  subtitleBgOpacity: 'client',
  subtitleSyncOffsetMs: 'client',
  defaultVolume: 'client',
  volumeBoostPercent: 'client',
  normalizeAudioLoudness: 'client',
  preferredAudioLang: 'client',
  pauseAudioOnMinimizeToTray: 'desktop',
  muteOnFocusLost: 'client',

  // sources
  primary5dmDomain: 'server',
  autoConvertSearchTradToSimp: 'server',
  autoSourceFallback: 'server',
  sourcePriorityOrder: 'server',
  resolverTimeoutMs: 'server',
  circuitBreakerCooldownMinutes: 'server',

  // network
  proxyMode: 'desktop-host',
  customProxyUrl: 'desktop-host',
  customUserAgent: 'server',
  enableDohDns: 'desktop-host',
  maxStreamRetryCount: 'server',
  shareSessionCookiesWithResolver: 'server',

  // downloads & UI
  downloadDir: 'server',
  maxConcurrentDownloads: 'server',
  downloadSpeedLimitMBps: 'server',
  autoEmbedSubtitlesInDownload: 'server',
  showPerformanceHud: 'client',
  uiLanguage: 'client'
};

const LEGACY_SETTING_SCOPE = {
  gpuProfile: 'desktop',
  upscaleEngine: 'desktop',
  enableUpscale: 'desktop',
  enableBackdropBlur: 'desktop',
  mpvProfile: 'server',
  uiScale: 'desktop',
  bahamutCookie: 'server',
  enabledSources: 'server',
  enableWebEmbedFallback: 'server',
  customEmbedTemplate: 'server',
  theme: 'client'
};

const SETTING_KEYS = Object.keys(DEFAULT_APP_SETTINGS);

function coerceSettingValue(key, value) {
  const type = SETTING_TYPES[key];
  if (!type) return undefined;

  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 1 || value === '1') return true;
    if (value === 'false' || value === 0 || value === '0') return false;
    return undefined;
  }

  if (type === 'number') {
    const num = Number(value);
    if (!Number.isFinite(num)) return undefined;
    const range = SETTING_RANGES[key];
    if (range) {
      const [min, max, step] = range;
      const clamped = Math.min(max, Math.max(min, num));
      return step > 0 ? Math.round(clamped / step) * step : clamped;
    }
    return num;
  }

  if (type === 'enum') {
    const allowed = SETTING_OPTIONS[key] || [];
    return allowed.includes(String(value)) ? String(value) : undefined;
  }

  if (type === 'array') {
    if (!Array.isArray(value)) return undefined;
    const known = new Set(SOURCE_IDS);
    const cleaned = value.map(String).filter(id => known.has(id));
    return cleaned.length > 0 ? Array.from(new Set(cleaned)) : undefined;
  }

  if (type === 'color') {
    return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value).toUpperCase() : undefined;
  }

  if (type === 'path' || type === 'string') {
    return typeof value === 'string' ? value.slice(0, 4096) : undefined;
  }

  return undefined;
}

function sanitizeAppSettings(patch = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_APP_SETTINGS, key)) continue;
    const coerced = coerceSettingValue(key, value);
    if (coerced !== undefined) clean[key] = coerced;
  }
  return clean;
}

function mergeWithDefaults(saved = {}) {
  const merged = { ...DEFAULT_APP_SETTINGS };
  for (const [key, value] of Object.entries(saved || {})) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_APP_SETTINGS, key)) continue;
    const coerced = coerceSettingValue(key, value);
    if (coerced !== undefined) merged[key] = coerced;
  }
  return merged;
}

module.exports = {
  SOURCE_IDS,
  DEFAULT_APP_SETTINGS,
  SETTING_TYPES,
  SETTING_OPTIONS,
  SETTING_RANGES,
  LEGACY_DEFAULTS,
  RESTART_REQUIRED_KEYS,
  SETTING_KEYS,
  SETTING_SCOPE,
  LEGACY_SETTING_SCOPE,
  coerceSettingValue,
  sanitizeAppSettings,
  mergeWithDefaults
};

// src/utils/appSettings.js - Renderer-side mirror of the 63 shared application settings.
//
// The authoritative key/type/option/range table lives in `shared/settings.defaults.cjs`
// (shared by Electron main + Express). The renderer cannot import that CJS module through
// Vite, so this file keeps a metadata-only mirror: the exact same 63 keys in the same
// order, the same defaults (CRITICAL_DEFAULTS), plus labels / descriptions / control
// hints used by the Settings UI. A verification step asserts both key lists are identical.
//
// Persistence goes through the desktop bridge when it exists (Electron writes settings.json
// directly), otherwise through the Express REST API (/api/settings). Either way the merged
// 63-key object is returned so callers can treat the store as a single source of truth.

// ---------------------------------------------------------------------------
// Keys (exact 63, same order as shared/settings.defaults.cjs → DEFAULT_APP_SETTINGS)
// ---------------------------------------------------------------------------
export const SETTING_KEYS = [
  // 1. Startup & system tray (1-6)
  'autoLaunchAtLogin',
  'startMinimizedToTray',
  'fastStartupPreload',
  'startupPage',
  'closeButtonAction',
  'showTrayNotifications',

  // 2. Performance & GPU (7-12) + FSR (61-63)
  'hardwareVideoDecode',
  'gpuRasterization',
  'compactRamMode',
  'maxV8HeapMB',
  'workerThreadPoolSize',
  'pauseAnimationsInBackground',
  'enableFsrUpscaling',
  'fsrSharpness',
  'fsrAutoEnableBelow1080p',

  // 3. Cache & storage (13-18)
  'posterCacheLimitMB',
  'metadataCacheTtlHours',
  'hlsMaxBufferSeconds',
  'hlsBackBufferSeconds',
  'clearCacheOnExit',
  'customCacheDirectory',

  // 4. Player core (19-24)
  'defaultQuality',
  'defaultPlaybackSpeed',
  'autoPlayNextEpisode',
  'rememberPlaybackPosition',
  'autoResumeThresholdPercent',
  'doubleClickFullscreen',

  // 5. Skip intro/outro & seeking (25-30)
  'skipIntroSeconds',
  'skipOutroSeconds',
  'autoSkipIntro',
  'arrowKeySeekSeconds',
  'longPressFastForwardSpeed',
  'mouseWheelAction',

  // 6. Subtitles & styling (31-36)
  'defaultSubtitleLang',
  'autoConvertSubtitlesTradSimp',
  'subtitleFontSize',
  'subtitleTextColor',
  'subtitleBgOpacity',
  'subtitleSyncOffsetMs',

  // 7. Audio & output (37-42)
  'defaultVolume',
  'volumeBoostPercent',
  'normalizeAudioLoudness',
  'preferredAudioLang',
  'pauseAudioOnMinimizeToTray',
  'muteOnFocusLost',

  // 8. Sources & auto-resolver (43-48)
  'primary5dmDomain',
  'autoConvertSearchTradToSimp',
  'autoSourceFallback',
  'sourcePriorityOrder',
  'resolverTimeoutMs',
  'circuitBreakerCooldownMinutes',

  // 9. Network, proxy & security (49-54)
  'proxyMode',
  'customProxyUrl',
  'customUserAgent',
  'enableDohDns',
  'maxStreamRetryCount',
  'shareSessionCookiesWithResolver',

  // 10. Downloads, HUD & UI (55-60)
  'downloadDir',
  'maxConcurrentDownloads',
  'downloadSpeedLimitMBps',
  'autoEmbedSubtitlesInDownload',
  'showPerformanceHud',
  'uiLanguage'
];

// Legacy keys still persisted in settings.json for older features (GPU profile card, source
// toggles, Bahamut cookie, embed template). They are not part of the 63 shared keys but the
// server still accepts them, so the bridge must forward them unchanged.
export const LEGACY_SETTING_KEYS = [
  'gpuProfile',
  'enableUpscale',
  'enableBackdropBlur',
  'mpvProfile',
  'uiScale',
  'bahamutCookie',
  'enabledSources',
  'enableWebEmbedFallback',
  'customEmbedTemplate',
  'theme'
];

// Settings that only take effect after the Electron app / backend worker restarts.
export const RESTART_REQUIRED_KEYS = [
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

export const SOURCE_IDS = [
  'anime1',
  '5dm',
  'bahamut',
  'hianime',
  'allanime',
  'gogoanime',
  'framextv',
  'youtube',
  'webembed'
];

export const SOURCE_LABELS = {
  anime1: 'Anime1（繁中）',
  '5dm': '5dm.dev（繁中 MP4）',
  bahamut: '巴哈姆特動畫瘋 API（IP 保護）',
  hianime: 'HiAnime（國際 HLS）',
  allanime: 'Miruro / AllAnime（ani-cli）',
  gogoanime: 'Gogoanime（雙語）',
  framextv: 'FramexTV（備用）',
  youtube: 'YouTube（官方頻道）',
  webembed: '備用網頁內嵌（Embed）'
};

// ---------------------------------------------------------------------------
// Defaults — fallback copy of shared DEFAULT_APP_SETTINGS (exact same values)
// ---------------------------------------------------------------------------
export const CRITICAL_DEFAULTS = {
  autoLaunchAtLogin: false,
  startMinimizedToTray: false,
  fastStartupPreload: true,
  startupPage: 'home',
  closeButtonAction: 'tray',
  showTrayNotifications: true,

  hardwareVideoDecode: true,
  gpuRasterization: true,
  compactRamMode: true,
  maxV8HeapMB: '512',
  workerThreadPoolSize: 'auto',
  pauseAnimationsInBackground: true,
  enableFsrUpscaling: false,
  fsrSharpness: 0.5,
  fsrAutoEnableBelow1080p: true,

  posterCacheLimitMB: 500,
  metadataCacheTtlHours: 6,
  hlsMaxBufferSeconds: 30,
  hlsBackBufferSeconds: 15,
  clearCacheOnExit: false,
  customCacheDirectory: '',

  defaultQuality: 'auto',
  defaultPlaybackSpeed: '1.0',
  autoPlayNextEpisode: true,
  rememberPlaybackPosition: true,
  autoResumeThresholdPercent: 90,
  doubleClickFullscreen: true,

  skipIntroSeconds: 85,
  skipOutroSeconds: 90,
  autoSkipIntro: false,
  arrowKeySeekSeconds: 5,
  longPressFastForwardSpeed: '2.0',
  mouseWheelAction: 'volume',

  defaultSubtitleLang: 'zh-TW',
  autoConvertSubtitlesTradSimp: 'off',
  subtitleFontSize: 20,
  subtitleTextColor: '#FFFFFF',
  subtitleBgOpacity: 65,
  subtitleSyncOffsetMs: 0,

  defaultVolume: 80,
  volumeBoostPercent: '100',
  normalizeAudioLoudness: false,
  preferredAudioLang: 'ja',
  pauseAudioOnMinimizeToTray: true,
  muteOnFocusLost: false,

  primary5dmDomain: 'www.5dm.dev',
  autoConvertSearchTradToSimp: true,
  autoSourceFallback: true,
  sourcePriorityOrder: [...SOURCE_IDS],
  resolverTimeoutMs: 4500,
  circuitBreakerCooldownMinutes: 10,

  proxyMode: 'system',
  customProxyUrl: '',
  customUserAgent: '',
  enableDohDns: true,
  maxStreamRetryCount: 3,
  shareSessionCookiesWithResolver: true,

  downloadDir: '',
  maxConcurrentDownloads: 2,
  downloadSpeedLimitMBps: 0,
  autoEmbedSubtitlesInDownload: true,
  showPerformanceHud: false,
  uiLanguage: 'zh-TW'
};

// ---------------------------------------------------------------------------
// Categories: 10 spec categories + 3 utility panes
// ---------------------------------------------------------------------------
export const SETTING_CATEGORIES = [
  {
    id: 'startup',
    icon: 'rocket',
    label: '啟動與系統匣',
    labelEn: 'Startup & Tray',
    description: '開機行為、啟動頁面、關閉按鈕與系統匣通知。',
    keys: ['autoLaunchAtLogin', 'startMinimizedToTray', 'fastStartupPreload', 'startupPage', 'closeButtonAction', 'showTrayNotifications']
  },
  {
    id: 'performance',
    icon: 'gauge',
    label: '效能與 GPU',
    labelEn: 'Performance & GPU',
    description: '硬體解碼、GPU 點陣化、記憶體上限、背景動畫與 FSR 升頻。',
    keys: [
      'hardwareVideoDecode', 'gpuRasterization', 'compactRamMode', 'maxV8HeapMB',
      'workerThreadPoolSize', 'pauseAnimationsInBackground',
      'enableFsrUpscaling', 'fsrSharpness', 'fsrAutoEnableBelow1080p'
    ]
  },
  {
    id: 'storage',
    icon: 'database',
    label: '快取與儲存',
    labelEn: 'Cache & Storage',
    description: '封面快取、中繼資料時效、HLS 緩衝與自訂快取目錄。',
    keys: ['posterCacheLimitMB', 'metadataCacheTtlHours', 'hlsMaxBufferSeconds', 'hlsBackBufferSeconds', 'clearCacheOnExit', 'customCacheDirectory']
  },
  {
    id: 'player',
    icon: 'monitor',
    label: '播放器核心',
    labelEn: 'Player Core',
    description: '預設畫質、播放速度、自動接續與播放進度記憶。',
    keys: ['defaultQuality', 'defaultPlaybackSpeed', 'autoPlayNextEpisode', 'rememberPlaybackPosition', 'autoResumeThresholdPercent', 'doubleClickFullscreen']
  },
  {
    id: 'skip',
    icon: 'fastforward',
    label: '跳過片頭與快轉',
    labelEn: 'Skip & Seeking',
    description: '片頭 / 片尾跳過秒數、方向鍵快轉、長按倍速與滾輪行為。',
    keys: ['skipIntroSeconds', 'skipOutroSeconds', 'autoSkipIntro', 'arrowKeySeekSeconds', 'longPressFastForwardSpeed', 'mouseWheelAction']
  },
  {
    id: 'subtitles',
    icon: 'captions',
    label: '字幕與樣式',
    labelEn: 'Subtitles & Styling',
    description: '預設字幕語言、繁簡轉換、字級、顏色、背景透明度與同步偏移。',
    keys: ['defaultSubtitleLang', 'autoConvertSubtitlesTradSimp', 'subtitleFontSize', 'subtitleTextColor', 'subtitleBgOpacity', 'subtitleSyncOffsetMs']
  },
  {
    id: 'audio',
    icon: 'volume',
    label: '音訊與輸出',
    labelEn: 'Audio & Output',
    description: '預設音量、音量增強、響度標準化與背景靜音行為。',
    keys: ['defaultVolume', 'volumeBoostPercent', 'normalizeAudioLoudness', 'preferredAudioLang', 'pauseAudioOnMinimizeToTray', 'muteOnFocusLost']
  },
  {
    id: 'sources',
    icon: 'layers',
    label: '來源與自動解析',
    labelEn: 'Sources & Resolver',
    description: '5dm 網域、搜尋繁簡轉換、自動切換來源、來源優先順序與逾時。',
    keys: ['primary5dmDomain', 'autoConvertSearchTradToSimp', 'autoSourceFallback', 'sourcePriorityOrder', 'resolverTimeoutMs', 'circuitBreakerCooldownMinutes']
  },
  {
    id: 'network',
    icon: 'network',
    label: '網路、代理與安全',
    labelEn: 'Network & Proxy',
    description: '代理模式、DoH 加密 DNS、自訂 UA、重試次數與 Cookie 共用。',
    keys: ['proxyMode', 'customProxyUrl', 'customUserAgent', 'enableDohDns', 'maxStreamRetryCount', 'shareSessionCookiesWithResolver']
  },
  {
    id: 'downloads',
    icon: 'download',
    label: '下載、HUD 與介面',
    labelEn: 'Downloads & UI',
    description: '下載目錄、同時下載數、限速、字幕嵌入、效能 HUD 與介面語言。',
    keys: ['downloadDir', 'maxConcurrentDownloads', 'downloadSpeedLimitMBps', 'autoEmbedSubtitlesInDownload', 'showPerformanceHud', 'uiLanguage']
  },
  // ---- Utility panes (existing feature surfaces re-homed into categories) ----
  {
    id: 'content-safety',
    icon: 'shield',
    label: '內容分級與來源安全',
    labelEn: 'Content & Source Safety',
    description: 'R-18 過濾、串流來源啟用、備用網頁內嵌與巴哈姆特 Cookie。',
    utility: true,
    keys: []
  },
  {
    id: 'system',
    icon: 'cpu',
    label: '系統環境與組件',
    labelEn: 'System & Components',
    description: 'Docker / PC 架構、GPU 效能配置、外掛組件安裝更新與 PowerShell 部署。',
    utility: true,
    keys: []
  },
  {
    id: 'backup',
    icon: 'archive',
    label: '備份與快捷鍵',
    labelEn: 'Backup & Shortcuts',
    description: '使用者資料備份、設定匯出匯入與鍵盤快捷鍵說明。',
    utility: true,
    keys: []
  }
];

// Option display labels (values are validated by the shared SETTING_OPTIONS table).
const OPTION_LABELS = {
  startupPage: { home: '首頁', favorites: '我的收藏', history: '觀看紀錄' },
  closeButtonAction: { tray: '最小化至系統匣', exit: '結束程式' },
  maxV8HeapMB: { '512': '512 MB', '1024': '1 GB', '2048': '2 GB', auto: '自動' },
  workerThreadPoolSize: { '1': '1 條', '2': '2 條', '4': '4 條', auto: '自動' },
  defaultQuality: { '1080p': '1080p', '720p': '720p', '480p': '480p', auto: '自動（最佳）' },
  defaultPlaybackSpeed: { '0.75': '0.75x', '1.0': '1.0x（正常）', '1.25': '1.25x', '1.5': '1.5x', '2.0': '2.0x' },
  longPressFastForwardSpeed: { '2.0': '2.0x', '3.0': '3.0x', '4.0': '4.0x' },
  mouseWheelAction: { volume: '調整音量', seek: '快轉 / 倒轉', none: '停用' },
  defaultSubtitleLang: { 'zh-TW': '繁體中文', 'zh-CN': '簡體中文', ja: '日文', en: '英文', off: '關閉字幕' },
  autoConvertSubtitlesTradSimp: { off: '不轉換', 'to-trad': '轉為繁體', 'to-simp': '轉為簡體' },
  volumeBoostPercent: { '100': '100%（原始）', '125': '125%', '150': '150%', '200': '200%' },
  preferredAudioLang: { ja: '日語原音', zh: '中文配音', en: '英語配音' },
  primary5dmDomain: { 'www.5dm.dev': 'www.5dm.dev（主要）', 'www.5dm.me': 'www.5dm.me（備用）' },
  proxyMode: { system: '跟隨系統代理', direct: '直連（不使用代理）', custom: '自訂代理' },
  uiLanguage: { 'zh-TW': '繁體中文', 'zh-CN': '簡體中文', en: 'English' }
};

const RANGES = {
  fsrSharpness: { min: 0, max: 1, step: 0.05 },
  posterCacheLimitMB: { min: 50, max: 5000, step: 50 },
  metadataCacheTtlHours: { min: 0, max: 168, step: 1 },
  hlsMaxBufferSeconds: { min: 5, max: 120, step: 5 },
  hlsBackBufferSeconds: { min: 0, max: 60, step: 5 },
  autoResumeThresholdPercent: { min: 50, max: 100, step: 5 },
  skipIntroSeconds: { min: 0, max: 600, step: 5 },
  skipOutroSeconds: { min: 0, max: 600, step: 5 },
  arrowKeySeekSeconds: { min: 1, max: 60, step: 1 },
  subtitleFontSize: { min: 10, max: 48, step: 1 },
  subtitleBgOpacity: { min: 0, max: 100, step: 5 },
  subtitleSyncOffsetMs: { min: -5000, max: 5000, step: 100 },
  defaultVolume: { min: 0, max: 100, step: 5 },
  resolverTimeoutMs: { min: 2000, max: 20000, step: 500 },
  circuitBreakerCooldownMinutes: { min: 0, max: 120, step: 1 },
  maxStreamRetryCount: { min: 0, max: 10, step: 1 },
  maxConcurrentDownloads: { min: 1, max: 5, step: 1 },
  downloadSpeedLimitMBps: { min: 0, max: 100, step: 1 }
};

function options(key) {
  const values = {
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
  }[key] || [];

  return values.map(value => ({
    value,
    label: OPTION_LABELS[key]?.[value] || value
  }));
}

/**
 * Setting metadata. `control` overrides the default widget for a type:
 * toggle | select | number | slider | text | path | color | priority-list
 */
export const SETTING_META = {
  // 1. Startup & tray
  autoLaunchAtLogin: {
    type: 'boolean', control: 'toggle', label: '開機自動啟動', labelEn: 'Launch at login',
    description: '登入 Windows / macOS 後自動在背景啟動 AniFlix。'
  },
  startMinimizedToTray: {
    type: 'boolean', control: 'toggle', label: '啟動時最小化至系統匣', labelEn: 'Start minimized to tray',
    description: '啟動後不顯示主視窗，僅保留系統匣圖示。'
  },
  fastStartupPreload: {
    type: 'boolean', control: 'toggle', label: '快速啟動預載', labelEn: 'Fast startup preload',
    description: '預先載入首頁資料與播放器核心，讓第 F5 次開啟幾乎零等待。'
  },
  startupPage: {
    type: 'enum', control: 'select', label: '啟動頁面', labelEn: 'Startup page',
    description: '每次啟動或重新整理後預設停留的頁面。', options: options('startupPage')
  },
  closeButtonAction: {
    type: 'enum', control: 'select', label: '關閉按鈕行為', labelEn: 'Close button action',
    description: '按下視窗關閉鍵時要最小化到系統匣，或直接結束程式。', options: options('closeButtonAction')
  },
  showTrayNotifications: {
    type: 'boolean', control: 'toggle', label: '系統匣通知', labelEn: 'Tray notifications',
    description: '允許新集數上線時發送 Windows 原生通知；關閉後僅保留站內通知中心。'
  },

  // 2. Performance & GPU
  hardwareVideoDecode: {
    type: 'boolean', control: 'toggle', label: '硬體影片解碼', labelEn: 'Hardware video decode',
    description: '使用 Intel QuickSync / AMD / NVIDIA 硬體解碼，大幅降低 CPU 佔用。重啟後生效。', restartRequired: true
  },
  gpuRasterization: {
    type: 'boolean', control: 'toggle', label: 'GPU 點陣化加速', labelEn: 'GPU rasterization',
    description: '讓 Chromium 以 GPU 繪製介面，關閉可降低內顯 3D 負載。重啟後生效。', restartRequired: true
  },
  compactRamMode: {
    type: 'boolean', control: 'toggle', label: '精簡記憶體模式', labelEn: 'Compact RAM mode',
    description: '在背景時釋放影格與圖片快取，適合 8 GB 以下記憶體機種。重啟後生效。', restartRequired: true
  },
  maxV8HeapMB: {
    type: 'enum', control: 'select', label: 'V8 記憶體上限', labelEn: 'V8 heap limit',
    description: 'JavaScript 引擎可使用的最大記憶體。重啟後生效。', options: options('maxV8HeapMB'), restartRequired: true
  },
  workerThreadPoolSize: {
    type: 'enum', control: 'select', label: '工作執行緒數量', labelEn: 'Worker thread pool',
    description: '解析串流與抓取資料的背景執行緒數。重啟後生效。', options: options('workerThreadPoolSize'), restartRequired: true
  },
  pauseAnimationsInBackground: {
    type: 'boolean', control: 'toggle', label: '背景時暫停動畫', labelEn: 'Pause animations in background',
    description: '視窗最小化或被隱藏時暫停 CSS 動畫與跑馬燈，節省 GPU 與電力。'
  },
  enableFsrUpscaling: {
    type: 'boolean', control: 'toggle', label: 'FSR 影片升頻', labelEn: 'FSR upscaling',
    description: '以 FidelityFX Super Resolution 將低於螢幕解析度的影片即時升頻。'
  },
  fsrSharpness: {
    type: 'number', control: 'slider', label: 'FSR 銳利度', labelEn: 'FSR sharpness',
    description: '升頻後的銳利化強度，數值越高邊緣越銳利（可能出現光暈）。',
    min: 0, max: 1, step: 0.05, unit: ''
  },
  fsrAutoEnableBelow1080p: {
    type: 'boolean', control: 'toggle', label: '低於 1080p 自動啟用 FSR', labelEn: 'Auto FSR below 1080p',
    description: '僅在影片解析度低於 1080p 時啟用升頻，避免高效能浪費。'
  },

  // 3. Cache & storage
  posterCacheLimitMB: {
    type: 'number', control: 'number', label: '封面快取上限', labelEn: 'Poster cache limit',
    description: '封面縮圖快取可使用的最大磁碟空間。重啟後生效。',
    min: 50, max: 5000, step: 50, unit: 'MB', restartRequired: true
  },
  metadataCacheTtlHours: {
    type: 'number', control: 'number', label: '中繼資料快取時效', labelEn: 'Metadata cache TTL',
    description: '動畫資訊與搜尋結果在 SQLite 中的保留時數（0 = 每次重新抓取）。重啟後生效。',
    min: 0, max: 168, step: 1, unit: '小時', restartRequired: true
  },
  hlsMaxBufferSeconds: {
    type: 'number', control: 'number', label: 'HLS 最大緩衝', labelEn: 'HLS max buffer',
    description: '播放器願意預先緩衝的影片秒數，越高越不易卡頓但耗流量。',
    min: 5, max: 120, step: 5, unit: '秒'
  },
  hlsBackBufferSeconds: {
    type: 'number', control: 'number', label: 'HLS 回看緩衝', labelEn: 'HLS back buffer',
    description: '已播放段落保留在記憶體中的秒數，方便往回拖曳。',
    min: 0, max: 60, step: 5, unit: '秒'
  },
  clearCacheOnExit: {
    type: 'boolean', control: 'toggle', label: '結束時清除快取', labelEn: 'Clear cache on exit',
    description: '關閉程式時自動清除影片分段與封面快取。'
  },
  customCacheDirectory: {
    type: 'path', control: 'path', label: '自訂快取目錄', labelEn: 'Custom cache directory',
    description: '影片分段與封面快取的儲存位置；留空使用系統預設。重啟後生效。', restartRequired: true
  },

  // 4. Player core
  defaultQuality: {
    type: 'enum', control: 'select', label: '預設畫質', labelEn: 'Default quality',
    description: '開始播放時優先選擇的解析度。', options: options('defaultQuality')
  },
  defaultPlaybackSpeed: {
    type: 'enum', control: 'select', label: '預設播放速度', labelEn: 'Default playback speed',
    description: '每次開啟影片時的初始播放倍速。', options: options('defaultPlaybackSpeed')
  },
  autoPlayNextEpisode: {
    type: 'boolean', control: 'toggle', label: '自動播放下一集', labelEn: 'Auto play next episode',
    description: '本集播畢後自動接續下一集。'
  },
  rememberPlaybackPosition: {
    type: 'boolean', control: 'toggle', label: '記住播放進度', labelEn: 'Remember playback position',
    description: '下次開啟同一集時從上次中斷處繼續播放。'
  },
  autoResumeThresholdPercent: {
    type: 'number', control: 'number', label: '自動續播門檻', labelEn: 'Auto-resume threshold',
    description: '播放進度低於此百分比時才自動續播，接近片尾會視為已看完。',
    min: 50, max: 100, step: 5, unit: '%'
  },
  doubleClickFullscreen: {
    type: 'boolean', control: 'toggle', label: '雙擊進入全螢幕', labelEn: 'Double-click fullscreen',
    description: '在播放器上雙擊滑鼠左鍵切換全螢幕。'
  },

  // 5. Skip & seeking
  skipIntroSeconds: {
    type: 'number', control: 'number', label: '片頭跳過秒數', labelEn: 'Skip intro seconds',
    description: '按下跳過片頭時要前進的秒數。', min: 0, max: 600, step: 5, unit: '秒'
  },
  skipOutroSeconds: {
    type: 'number', control: 'number', label: '片尾跳過秒數', labelEn: 'Skip outro seconds',
    description: '按下跳過片尾時要前進的秒數。', min: 0, max: 600, step: 5, unit: '秒'
  },
  autoSkipIntro: {
    type: 'boolean', control: 'toggle', label: '自動跳過片頭 / 片尾', labelEn: 'Auto skip intro/outro',
    description: '偵測到 AniSkip 片頭片尾區間時自動略過。'
  },
  arrowKeySeekSeconds: {
    type: 'number', control: 'number', label: '方向鍵快轉秒數', labelEn: 'Arrow key seek seconds',
    description: '按一次左右方向鍵前進或後退的秒數。', min: 1, max: 60, step: 1, unit: '秒'
  },
  longPressFastForwardSpeed: {
    type: 'enum', control: 'select', label: '長按快轉倍速', labelEn: 'Long-press fast-forward speed',
    description: '長按方向鍵時的加速倍率。', options: options('longPressFastForwardSpeed')
  },
  mouseWheelAction: {
    type: 'enum', control: 'select', label: '滑鼠滾輪動作', labelEn: 'Mouse wheel action',
    description: '在播放器上滾動滾輪時要調整音量或快轉。', options: options('mouseWheelAction')
  },

  // 6. Subtitles
  defaultSubtitleLang: {
    type: 'enum', control: 'select', label: '預設字幕語言', labelEn: 'Default subtitle language',
    description: '自動挑選的字幕語言；off 表示預設關閉字幕。', options: options('defaultSubtitleLang')
  },
  autoConvertSubtitlesTradSimp: {
    type: 'enum', control: 'select', label: '字幕繁簡轉換', labelEn: 'Subtitle script conversion',
    description: '即時將字幕轉為繁體或簡體中文（使用 OpenCC，不需網路）。', options: options('autoConvertSubtitlesTradSimp')
  },
  subtitleFontSize: {
    type: 'number', control: 'slider', label: '字幕字級', labelEn: 'Subtitle font size',
    description: '字幕文字大小。', min: 10, max: 48, step: 1, unit: 'px'
  },
  subtitleTextColor: {
    type: 'color', control: 'color', label: '字幕文字顏色', labelEn: 'Subtitle text color',
    description: '字幕文字的顏色。'
  },
  subtitleBgOpacity: {
    type: 'number', control: 'slider', label: '字幕背景不透明度', labelEn: 'Subtitle background opacity',
    description: '字幕底色（黑底）的不透明度。', min: 0, max: 100, step: 5, unit: '%'
  },
  subtitleSyncOffsetMs: {
    type: 'number', control: 'number', label: '字幕同步偏移', labelEn: 'Subtitle sync offset',
    description: '字幕整體延遲或提前的毫秒數，負值代表提前。',
    min: -5000, max: 5000, step: 100, unit: 'ms'
  },

  // 7. Audio
  defaultVolume: {
    type: 'number', control: 'slider', label: '預設音量', labelEn: 'Default volume',
    description: '每次播放開始時的音量。', min: 0, max: 100, step: 5, unit: '%'
  },
  volumeBoostPercent: {
    type: 'enum', control: 'select', label: '音量增強', labelEn: 'Volume boost',
    description: '在原始音量上額外放大的比例。', options: options('volumeBoostPercent')
  },
  normalizeAudioLoudness: {
    type: 'boolean', control: 'toggle', label: '音量響度標準化', labelEn: 'Normalize loudness',
    description: '自動平衡不同來源的音量大小，避免忽大忽小。'
  },
  preferredAudioLang: {
    type: 'enum', control: 'select', label: '偏好音軌語言', labelEn: 'Preferred audio language',
    description: '多音軌時優先選擇的語言。', options: options('preferredAudioLang')
  },
  pauseAudioOnMinimizeToTray: {
    type: 'boolean', control: 'toggle', label: '最小化時暫停音訊', labelEn: 'Pause audio when minimized',
    description: '視窗縮到系統匣時暫停播放中的音訊。'
  },
  muteOnFocusLost: {
    type: 'boolean', control: 'toggle', label: '失焦時靜音', labelEn: 'Mute on focus lost',
    description: '切換到其他應用程式時自動靜音。'
  },

  // 8. Sources & resolver
  primary5dmDomain: {
    type: 'enum', control: 'select', label: '5dm 主要網域', labelEn: 'Primary 5dm domain',
    description: '5dm 來源優先使用的網域，遇到封鎖時可切換備用網域。', options: options('primary5dmDomain')
  },
  autoConvertSearchTradToSimp: {
    type: 'boolean', control: 'toggle', label: '搜尋繁轉簡', labelEn: 'Convert search to Simplified',
    description: '以繁體標題搜尋時自動產生簡體候選字，提高命中率。'
  },
  autoSourceFallback: {
    type: 'boolean', control: 'toggle', label: '自動切換備用來源', labelEn: 'Automatic source fallback',
    description: '主要來源失敗時自動依優先順序嘗試其他來源。'
  },
  sourcePriorityOrder: {
    type: 'array', control: 'priority-list', label: '來源優先順序', labelEn: 'Source priority order',
    description: '自動解析時的嘗試順序，可用上 / 下按鈕調整。'
  },
  resolverTimeoutMs: {
    type: 'number', control: 'number', label: '解析逾時', labelEn: 'Resolver timeout',
    description: '單一來源等待回應的最長時間。', min: 2000, max: 20000, step: 500, unit: 'ms'
  },
  circuitBreakerCooldownMinutes: {
    type: 'number', control: 'number', label: '斷路器冷卻時間', labelEn: 'Circuit breaker cooldown',
    description: '來源連續失敗後暫停嘗試的分鐘數（0 = 停用斷路器）。',
    min: 0, max: 120, step: 1, unit: '分鐘'
  },

  // 9. Network & proxy
  proxyMode: {
    type: 'enum', control: 'select', label: '代理模式', labelEn: 'Proxy mode',
    description: '系統代理、直連或自訂代理。重啟後生效。', options: options('proxyMode'), restartRequired: true
  },
  customProxyUrl: {
    type: 'string', control: 'text', label: '自訂代理網址', labelEn: 'Custom proxy URL',
    description: '例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080。重啟後生效。',
    placeholder: 'http://127.0.0.1:7890', restartRequired: true
  },
  customUserAgent: {
    type: 'string', control: 'text', label: '自訂 User-Agent', labelEn: 'Custom User-Agent',
    description: '覆寫所有串流請求的瀏覽器識別；留空使用內建 UA。',
    placeholder: 'Mozilla/5.0 ...'
  },
  enableDohDns: {
    type: 'boolean', control: 'toggle', label: 'DoH 加密 DNS', labelEn: 'DNS over HTTPS',
    description: '透過加密 DNS 解析被污染的網域（Bahamut / 5dm 等）。重啟後生效。', restartRequired: true
  },
  maxStreamRetryCount: {
    type: 'number', control: 'number', label: '串流重試次數', labelEn: 'Max stream retries',
    description: '串流請求失敗後的自動重試次數。', min: 0, max: 10, step: 1, unit: '次'
  },
  shareSessionCookiesWithResolver: {
    type: 'boolean', control: 'toggle', label: '與解析器共用 Cookie', labelEn: 'Share session cookies',
    description: '將目前的登入 Cookie 一併提供給串流解析器，提高成功率。'
  },

  // 10. Downloads & UI
  downloadDir: {
    type: 'path', control: 'path', label: '下載目錄', labelEn: 'Download directory',
    description: '批次下載的儲存位置；留空使用系統預設的下載資料夾。'
  },
  maxConcurrentDownloads: {
    type: 'number', control: 'number', label: '同時下載數', labelEn: 'Concurrent downloads',
    description: '同時進行的下載任務上限。', min: 1, max: 5, step: 1, unit: '個'
  },
  downloadSpeedLimitMBps: {
    type: 'number', control: 'number', label: '下載限速', labelEn: 'Download speed limit',
    description: '每個下載任務的速率上限，0 表示不限速。', min: 0, max: 100, step: 1, unit: 'MB/s'
  },
  autoEmbedSubtitlesInDownload: {
    type: 'boolean', control: 'toggle', label: '下載自動嵌入字幕', labelEn: 'Embed subtitles when downloading',
    description: '下載時同時寫入並嵌入字幕檔（--embed-subs）。'
  },
  showPerformanceHud: {
    type: 'boolean', control: 'toggle', label: '顯示效能 HUD', labelEn: 'Show performance HUD',
    description: '在播放器顯示即時位元率、解碼器與掉幀統計。'
  },
  uiLanguage: {
    type: 'enum', control: 'select', label: '介面語言', labelEn: 'UI language',
    description: 'AniFlix 介面顯示語言。', options: options('uiLanguage')
  }
};

// Every key must have metadata (build-time guard for future edits).
for (const key of SETTING_KEYS) {
  if (!SETTING_META[key]) {
    // Never throw at import time: a missing entry degrades to a text field.
    SETTING_META[key] = {
      type: typeof CRITICAL_DEFAULTS[key] === 'boolean' ? 'boolean' : 'string',
      control: 'text',
      label: key,
      labelEn: key,
      description: ''
    };
  }
  if (!SETTING_META[key].restartRequired && RESTART_REQUIRED_KEYS.includes(key)) {
    SETTING_META[key].restartRequired = true;
  }
}

const CACHE_KEY = 'aniflix_app_settings_cache';

// ---------------------------------------------------------------------------
// Coercion — mirrors shared/settings.defaults.cjs (kept small on purpose)
// ---------------------------------------------------------------------------
export function coerceSettingValue(key, value) {
  const meta = SETTING_META[key];
  if (!meta) return undefined;
  const type = meta.type;

  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 1 || value === '1') return true;
    if (value === 'false' || value === 0 || value === '0') return false;
    return undefined;
  }

  if (type === 'number') {
    const num = Number(value);
    if (!Number.isFinite(num)) return undefined;
    const range = RANGES[key] || (typeof meta.min === 'number' && typeof meta.max === 'number'
      ? { min: meta.min, max: meta.max, step: meta.step || 1 }
      : null);
    if (!range) return num;
    const clamped = Math.min(range.max, Math.max(range.min, num));
    const step = range.step || 1;
    return step > 0 ? Math.round(clamped / step) * step : clamped;
  }

  if (type === 'enum') {
    const allowed = (meta.options || []).map(o => String(o.value));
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

export function sanitizeAppSettings(patch = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (!SETTING_KEYS.includes(key)) continue;
    const coerced = coerceSettingValue(key, value);
    if (coerced !== undefined) clean[key] = coerced;
  }
  return clean;
}

/** Merge a persisted (possibly partial / corrupt) object onto CRITICAL_DEFAULTS. */
export function mergeWithDefaults(saved = {}) {
  const merged = { ...CRITICAL_DEFAULTS };
  if (saved && typeof saved === 'object') {
    for (const [key, value] of Object.entries(saved)) {
      if (!SETTING_KEYS.includes(key)) continue;
      const coerced = coerceSettingValue(key, value);
      if (coerced !== undefined) merged[key] = coerced;
    }
  }
  return merged;
}

export function isRestartRequired(key) {
  return Boolean(SETTING_META[key]?.restartRequired) || RESTART_REQUIRED_KEYS.includes(key);
}

export function getSettingMeta(key) {
  return SETTING_META[key] || null;
}

export function getCategoryById(id) {
  return SETTING_CATEGORIES.find(cat => cat.id === id) || SETTING_CATEGORIES[0];
}

/** All setting keys belonging to a category (utility panes have none). */
export function getCategoryKeys(categoryId) {
  const cat = getCategoryById(categoryId);
  return Array.isArray(cat?.keys) ? cat.keys.filter(key => SETTING_KEYS.includes(key)) : [];
}

// ---------------------------------------------------------------------------
// Desktop bridge detection
// ---------------------------------------------------------------------------
function getDesktopSettingsBridge() {
  if (typeof window === 'undefined') return null;
  const desktop = window.aniflixDesktop;
  if (!desktop) return null;

  const api = desktop.settings || {};
  const get = api.get || api.getAll || api.getSettings || desktop.getSettings;
  const set = api.set || api.update || api.save || api.setSettings || desktop.setSettings;
  const reset = api.reset || api.resetSettings || desktop.resetSettings;
  const onChanged = api.onChanged || api.onChange || api.subscribe || desktop.onSettingsChanged;

  if (typeof get !== 'function' && typeof set !== 'function') return null;
  return { get, set, reset, onChanged };
}

async function unwrapSettingsPayload(payload) {
  if (!payload) return null;
  let data = payload;
  if (typeof data === 'object' && data.settings && typeof data.settings === 'object') data = data.settings;
  else if (typeof data === 'object' && data.data && typeof data.data === 'object') data = data.data;
  if (!data || typeof data !== 'object') return null;
  return data;
}

function readCachedSettings() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCachedSettings(settings) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(settings));
  } catch {}
}

function notifySettingsChanged(settings, source = 'local') {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('aniflix:settings-changed', { detail: { settings, source } }));
  } catch {}
}

function splitLegacy(patch = {}) {
  const app = {};
  const legacy = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (SETTING_KEYS.includes(key)) app[key] = value;
    else if (LEGACY_SETTING_KEYS.includes(key)) legacy[key] = value;
  }
  return { app, legacy };
}

/** Last known settings from the local cache (merged with defaults). Synchronous. */
export function getCachedAppSettings() {
  return mergeWithDefaults(readCachedSettings() || {});
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Load the full 63-key settings object (always merged with defaults).
 * Never throws: falls back to localStorage cache, then CRITICAL_DEFAULTS.
 */
export async function loadAppSettings() {
  const bridge = getDesktopSettingsBridge();

  if (bridge?.get) {
    try {
      const data = await unwrapSettingsPayload(await bridge.get());
      if (data) {
        const merged = mergeWithDefaults(data);
        writeCachedSettings(merged);
        return merged;
      }
    } catch (err) {
      console.warn('[appSettings] desktop settings.get failed, falling back:', err?.message || err);
    }
  }

  try {
    const res = await fetch('/api/settings', { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const data = await unwrapSettingsPayload(await res.json());
      if (data) {
        const merged = mergeWithDefaults(data);
        writeCachedSettings(merged);
        return merged;
      }
    }
  } catch (err) {
    console.warn('[appSettings] GET /api/settings failed, using cache:', err?.message || err);
  }

  const cached = readCachedSettings();
  return mergeWithDefaults(cached || {});
}

/**
 * Persist a partial settings patch (app + legacy keys). Resolves to the merged
 * full settings object so callers can replace their state atomically.
 *
 * Two stores cooperate:
 *  - the Electron desktop bridge manages the 63 shared keys (WAL file + native flags);
 *  - the Express backend also persists legacy keys and applies downloader settings live.
 * We therefore always notify the backend as well (best effort) so settings such as
 * maxConcurrentDownloads / downloadDir take effect without a restart.
 */
export async function saveAppSettings(patch = {}) {
  const { app, legacy } = splitLegacy(patch);
  const cleanApp = sanitizeAppSettings(app);
  const payload = { ...cleanApp, ...legacy };
  const bridge = getDesktopSettingsBridge();

  let next = null;

  if (bridge?.set) {
    try {
      const res = await unwrapSettingsPayload(await bridge.set(payload));
      if (res) next = mergeWithDefaults(res);
    } catch (err) {
      console.warn('[appSettings] desktop settings.set failed, falling back to REST:', err?.message || err);
    }
  }

  // Backend sync: applies downloader settings and persists legacy keys. Even when the
  // desktop bridge already wrote the file, this keeps the running worker in sync.
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      const data = await unwrapSettingsPayload(await res.json());
      if (data) {
        const merged = mergeWithDefaults(data);
        next = next ? { ...next, ...merged } : merged;
      }
    }
  } catch (err) {
    console.warn('[appSettings] POST /api/settings failed:', err?.message || err);
  }

  if (!next) {
    // Offline: keep the optimistic value locally so the UI stays responsive.
    const cached = readCachedSettings() || {};
    next = mergeWithDefaults({ ...cached, ...cleanApp });
  }

  writeCachedSettings(next);
  notifySettingsChanged(next, 'save');
  return next;
}

/**
 * Reset all settings, or only the listed keys, back to defaults.
 * @param {string[]|null} keys
 */
export async function resetAppSettings(keys = null) {
  const list = Array.isArray(keys) && keys.length > 0
    ? keys.filter(key => SETTING_KEYS.includes(key) || LEGACY_SETTING_KEYS.includes(key))
    : [...SETTING_KEYS, ...LEGACY_SETTING_KEYS];
  const bridge = getDesktopSettingsBridge();

  let next = null;

  if (bridge?.reset) {
    try {
      const res = await unwrapSettingsPayload(await bridge.reset(keys ? list : undefined));
      if (res) next = mergeWithDefaults(res);
    } catch (err) {
      console.warn('[appSettings] desktop settings.reset failed, falling back to REST:', err?.message || err);
    }
  }

  // Always ask the backend too: it resets legacy keys and re-applies downloader settings.
  try {
    const res = await fetch('/api/settings/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(keys && keys.length > 0 ? { keys: list } : {})
    });
    if (res.ok) {
      const data = await unwrapSettingsPayload(await res.json());
      if (data) {
        const merged = mergeWithDefaults(data);
        next = next ? { ...next, ...merged } : merged;
      }
    }
  } catch (err) {
    console.warn('[appSettings] POST /api/settings/reset failed:', err?.message || err);
  }

  if (!next) {
    const patch = {};
    for (const key of list) {
      if (key in CRITICAL_DEFAULTS) patch[key] = CRITICAL_DEFAULTS[key];
    }
    const cached = readCachedSettings() || {};
    next = mergeWithDefaults({ ...cached, ...patch });
  }

  writeCachedSettings(next);
  notifySettingsChanged(next, 'reset');
  return next;
}

/**
 * Subscribe to settings changes from any source (desktop bridge, another tab, local save).
 * @returns {() => void} unsubscribe
 */
export function onSettingsChanged(callback) {
  if (typeof callback !== 'function') return () => {};
  const cleanups = [];

  const bridge = getDesktopSettingsBridge();
  if (bridge?.onChanged) {
    try {
      const off = bridge.onChanged((payload) => {
        Promise.resolve(unwrapSettingsPayload(payload)).then((data) => {
          const merged = mergeWithDefaults(data || readCachedSettings() || {});
          writeCachedSettings(merged);
          callback(merged, 'desktop');
        });
      });
      if (typeof off === 'function') cleanups.push(off);
    } catch (err) {
      console.warn('[appSettings] desktop onChanged subscribe failed:', err?.message || err);
    }
  }

  if (typeof window !== 'undefined') {
    const onCustom = (event) => {
      const detail = event?.detail;
      if (detail?.settings) callback(mergeWithDefaults(detail.settings), detail.source || 'local');
    };
    const onStorage = (event) => {
      if (event?.key !== CACHE_KEY || !event.newValue) return;
      try {
        callback(mergeWithDefaults(JSON.parse(event.newValue)), 'storage');
      } catch {}
    };
    window.addEventListener('aniflix:settings-changed', onCustom);
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('aniflix:settings-changed', onCustom));
    cleanups.push(() => window.removeEventListener('storage', onStorage));
  }

  return () => {
    for (const off of cleanups) {
      try { off(); } catch {}
    }
  };
}

/** Settings-only import/export payload used by the backup category. */
export function buildSettingsExport(settings) {
  return {
    type: 'aniflix-app-settings',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: mergeWithDefaults(settings || {})
  };
}

/** Returns only the recognised settings contained in an exported JSON payload. */
export function parseSettingsExport(json) {
  if (!json || typeof json !== 'object') return null;
  const source = json.settings && typeof json.settings === 'object' ? json.settings : json;
  const patch = {};
  for (const key of SETTING_KEYS) {
    if (key in source) patch[key] = source[key];
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

// src/components/SettingsModal.jsx - Settings & Universal Plugin Environment Manager
//
// Two-column shell: a fixed 232px category rail on the left (chips on mobile) and a
// scrollable settings pane on the right. All 63 shared app settings are rendered from
// src/utils/appSettings.js metadata with auto-save (250 ms debounce) + "✓ 已儲存".
// Existing feature surfaces (R-18 safety, source manager, GPU profile, environment /
// Docker / PowerShell, downloads + cache, backup, keyboard shortcuts) are re-homed into
// the three utility categories instead of the old tab strip.
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X, Settings, Folder, FolderPlus, Check, Terminal, Wrench, RefreshCw,
  DownloadCloud, AlertTriangle, CheckCircle, ExternalLink, Sparkles, Trash2,
  Shield, ShieldAlert, ShieldCheck, Database, FileText, UploadCloud, FileCode,
  Cpu, Zap, Gauge, Monitor, Sliders, Server, Layers, Copy, Network,
  Activity, Keyboard, Rocket, Captions, Volume2, Download, Archive, Search
} from 'lucide-react';
import {
  collectUserData, exportToXml, exportToCsv, downloadBackupFile,
  restoreFromJson, restoreFromXml
} from '../utils/dataExport.js';
import { getPlatformInfo } from '../utils/platform.js';
import BentoGrid from './animata/BentoGrid.jsx';
import SettingsSidebar from './settings/SettingsSidebar.jsx';
import SettingsCategoryPane from './settings/SettingsCategoryPane.jsx';
import {
  SETTING_KEYS,
  SETTING_META,
  CRITICAL_DEFAULTS,
  loadAppSettings,
  saveAppSettings,
  resetAppSettings,
  buildSettingsExport,
  parseSettingsExport,
  getCategoryById,
  getCategoryKeys,
  getVisibleSettingKeys,
  getVisibleCategories,
  getHiddenSettingLabels
} from '../utils/appSettings.js';
import { RUNTIME_MODES, getRuntimeModeMeta, isDesktopMode } from '../utils/deployment.js';

const I18N = {
  'zh-TW': {
    title: '系統設定與環境管理',
    searchPlaceholder: '搜尋設定',
    saved: '✓ 已儲存',
    saving: '儲存中…',
    autoSave: '變更會自動儲存',
    loadFailed: '無法載入設定，已套用預設值',
    resetCategory: '重設此分類',
    resetAll: '全部重設',
    confirmResetCategory: '確定重設此分類的全部設定？',
    confirmResetAll: '確定將所有設定回復預設值？',
    confirmYes: '確定重設',
    cancel: '取消',
    close: '關閉',
    exportSettings: '匯出設定 JSON',
    importSettings: '匯入設定 JSON',
    importSettingsOk: '設定已成功匯入並套用！',
    importSettingsFail: '匯入失敗：請確認檔案是否為 AniFlix 設定 JSON。',
    restartHint: '有設定需要重新啟動 AniFlix 才會生效。',
    tabContent: '內容偏好與分級',
    tabArchitecture: '連線架構與 Docker (PowerShell)',
    tabArchitectureDocker: '組件管理與 Docker 環境',
    tabGpu: 'GPU 與播放效能',
    tabPlugins: '組件管理與更新',
    tabDownloads: '下載儲存路徑',
    tabBackup: '資料備份與匯出',
    tabKeyboard: '快捷鍵與控制說明',
    r18Title: '過濾 R-18 成人內容 (安全模式)',
    r18Subtitle: '預設開啟隱藏。自動過濾 18禁、Hentai 及成人限制級動漫作品與種子資源。',
    r18Active: '安全防護中 (已隱藏 R-18 成人內容)',
    r18Inactive: '已解除限制 (顯示所有成人與全年齡作品)',
    r18Desc: '開啟此選項時，全站首頁推薦、每季新番、排行榜、搜尋結果以及 BT 磁力下載都會自動過濾並隱藏 R-18 成人限制級內容。',
    r18Warning: '注意：關閉此功能後，將會載入成人限制級動畫、封面及相關種子資源，請確保使用者已成年。',
    toggleOn: '已開啟隱藏',
    toggleOff: '已關閉隱藏 (允許成人內容)',
    saveDir: '下載目的地目錄：',
    saveBtn: '儲存設定',
    openFolder: '開啟資料夾',
    gpuTitle: 'GPU 效能配置 (Performance Profile)',
    gpuDesc: '針對筆記型電腦與迷你主機之內顯 (Intel Iris Xe / Arc / UHD / AMD Radeon) 提供專門省電與效能優化。',
    upscaleTitle: '影片超解析度 AI 升頻 (Video Super Resolution)',
    upscaleSubtitle: '關閉可防止 Intel 驅動對全螢幕視訊強制啟用 AI 升頻演算法，徹底解決 GPU 3D 飆到 98% 與卡頓發熱問題。',
    upscaleOn: '已啟用 AI 升頻 (需要獨立顯卡)',
    upscaleOff: '已關閉升頻 (推薦內顯使用者使用)',
    blurTitle: '介面毛玻璃即時模糊特效 (UI Backdrop Blur)',
    blurSubtitle: '關閉可停止視窗即時高斯模糊著色器，將 3D GPU 資源全力留給視訊解碼。',
    blurOn: '開啟毛玻璃特效',
    blurOff: '關閉毛玻璃特效 (省電極速)',
    mpvTitle: 'MPV 外部播放器渲染引擎',
    mpvDesc: '設定由外部 MPV 播放器啟動時的縮放著色演算法。',
    restartNotice: '提示：變更「GPU 效能配置」或「影片超解析度升頻」後，建議重新啟動 AniFlix 桌面版以確保 Chromium 旗標完整生效。',
    pluginsTitle: '串流組件狀態',
    pluginsSubtitle: '用於動畫串流解碼、MPV 硬體加速與批次下載的核心引擎。',
    updateAll: '更新所有組件',
    autoInstall: '一鍵自動安裝組件',
    checkUpdate: '檢查版本更新',
    checking: '檢查中...',
    backupTitle: '使用者資料備份與還原',
    backupSubtitle: '匯出或匯入您的動畫收藏清單、播放歷史紀錄、個人進度與系統設定。',
    exportJson: '匯出 JSON 格式',
    exportXml: '匯出 XML 格式',
    exportCsv: '匯出 CSV 表格',
    importBackup: '匯入備份檔案 (JSON / XML)',
    importSuccess: '備份資料已成功匯入！建議重新整理頁面以套用所有變更。',
    importFailed: '匯入失敗：請確認檔案是否為有效的 AniFlix JSON 或 XML 備份。'
  },
  'zh-CN': {
    title: '系统设置与环境管理',
    searchPlaceholder: '搜索设置',
    saved: '✓ 已保存',
    saving: '保存中…',
    autoSave: '变更会自动保存',
    loadFailed: '无法加载设置，已应用默认值',
    resetCategory: '重置此分类',
    resetAll: '全部重置',
    confirmResetCategory: '确定重置此分类的全部设置？',
    confirmResetAll: '确定将所有设置恢复默认值？',
    confirmYes: '确定重置',
    cancel: '取消',
    close: '关闭',
    exportSettings: '导出设置 JSON',
    importSettings: '导入设置 JSON',
    importSettingsOk: '设置已成功导入并应用！',
    importSettingsFail: '导入失败：请确认文件是否为 AniFlix 设置 JSON。',
    restartHint: '有设置需要重新启动 AniFlix 才会生效。',
    tabContent: '内容偏好与分级',
    tabArchitecture: '连接架构与 Docker (PowerShell)',
    tabArchitectureDocker: '组件管理与 Docker 环境',
    tabGpu: 'GPU 与播放性能',
    tabPlugins: '组件管理与更新',
    tabDownloads: '下载存储路径',
    tabBackup: '数据备份与导出',
    tabKeyboard: '快捷键与控制说明',
    r18Title: '过滤 R-18 成人内容 (安全模式)',
    r18Subtitle: '默认开启隐藏。自动过滤 18禁、Hentai 及成人限制级动漫作品与种子资源。',
    r18Active: '安全防护中 (已隐藏 R-18 成人内容)',
    r18Inactive: '已解除限制 (显示所有成人与全年龄作品)',
    r18Desc: '开启此选项时，全站首页推荐、每季新番、排行榜、搜索结果以及 BT 磁力下载都会自动过滤并隐藏 R-18 成人限制级内容。',
    r18Warning: '注意：关闭此功能后，将会加载成人限制级动画、封面及相关种子资源，请确保使用者已成年。',
    toggleOn: '已开启隐藏',
    toggleOff: '已关闭隐藏 (允许成人内容)',
    saveDir: '下载目的地目录：',
    saveBtn: '保存设置',
    openFolder: '打开文件夹',
    gpuTitle: 'GPU 性能配置 (Performance Profile)',
    gpuDesc: '针对笔记本与迷你主机核心显卡 (Intel Iris Xe / Arc / UHD / AMD Radeon) 提供专门省电与性能优化。',
    upscaleTitle: '视频超分辨率 AI 升频 (Video Super Resolution)',
    upscaleSubtitle: '关闭可防止 Intel 驱动对全屏视频强制启用 AI 升频算法，彻底解决 GPU 3D 飙到 98% 与卡顿发热问题。',
    upscaleOn: '已启用 AI 升频 (需要独立显卡)',
    upscaleOff: '已关闭升频 (推荐核显用户使用)',
    blurTitle: '界面毛玻璃实时模糊特效 (UI Backdrop Blur)',
    blurSubtitle: '关闭可停止窗口实时高斯模糊着色器，将 3D GPU 资源全力留给视频解码。',
    blurOn: '开启毛玻璃特效',
    blurOff: '关闭毛玻璃特效 (省电极速)',
    mpvTitle: 'MPV 外部播放器渲染引擎',
    mpvDesc: '设置由外部 MPV 播放器启动时的缩放着色算法。',
    restartNotice: '提示：变更“GPU 性能配置”或“视频超分辨率升频”后，建议重启 AniFlix 桌面版以确保 Chromium 标志完整生效。',
    pluginsTitle: '串流组件状态',
    pluginsSubtitle: '用于动画串流解码、MPV 硬件加速与批量下载的核心引擎。',
    updateAll: '更新所有组件',
    autoInstall: '一键自动安装组件',
    checkUpdate: '检查版本更新',
    checking: '检查中...',
    backupTitle: '用户数据备份与还原',
    backupSubtitle: '导出或导入您的动画收藏清单、播放历史记录、个人进度与系统设置。',
    exportJson: '导出 JSON 格式',
    exportXml: '导出 XML 格式',
    exportCsv: '导出 CSV 表格',
    importBackup: '导入备份文件 (JSON / XML)',
    importSuccess: '备份数据已成功导入！建议刷新页面以应用所有变更。',
    importFailed: '导入失败：请确认文件是否为有效的 AniFlix JSON 或 XML 备份。'
  },
  'ja': {
    title: '設定と動作環境',
    searchPlaceholder: '設定を検索',
    saved: '✓ 保存しました',
    saving: '保存中…',
    autoSave: '変更は自動保存されます',
    loadFailed: '設定を読み込めませんでした（既定値を使用）',
    resetCategory: 'このカテゴリをリセット',
    resetAll: 'すべてリセット',
    confirmResetCategory: 'このカテゴリの設定をすべてリセットしますか？',
    confirmResetAll: 'すべての設定を既定値に戻しますか？',
    confirmYes: 'リセットする',
    cancel: 'キャンセル',
    close: '閉じる',
    exportSettings: '設定 JSON をエクスポート',
    importSettings: '設定 JSON をインポート',
    importSettingsOk: '設定をインポートして適用しました！',
    importSettingsFail: 'インポート失敗：AniFlix の設定 JSON か確認してください。',
    restartHint: '一部の設定はアプリ再起動後に反映されます。',
    tabContent: 'コンテンツと安全設定',
    tabArchitecture: '接続構成と Docker (PowerShell)',
    tabArchitectureDocker: 'コンポーネント管理と Docker 環境',
    tabGpu: 'GPU と画質設定',
    tabPlugins: 'プラグインと更新',
    tabDownloads: 'ダウンロード保存先',
    tabBackup: 'バックアップと復元',
    tabKeyboard: 'キーボードショートカット',
    r18Title: 'R-18 成人向けコンテンツの制限 (セーフモード)',
    r18Subtitle: 'デフォルトで非表示。18禁・Hentai・成人向けアニメおよびトレントを自動的に非表示にします。',
    r18Active: 'セーフモード保護中 (R-18非表示)',
    r18Inactive: '制限解除 (すべての成人向け作品を表示)',
    r18Desc: '有効にすると、トップ画面、新作カタログ、ランキング、検索結果、トレントダウンロードから成人向けコンテンツが除外されます。',
    r18Warning: '注意：無効化すると成人向け作品が表示されます。18歳以上の方のみご利用ください。',
    toggleOn: '非表示（有効）',
    toggleOff: '表示を許可',
    saveDir: 'ダウンロード保存先フォルダ：',
    saveBtn: '設定を保存',
    openFolder: 'フォルダを開く',
    gpuTitle: 'GPU パフォーマンスモード',
    gpuDesc: '内蔵GPU（Intel Iris Xe / Arc / AMD Radeon）に特化した省電力・低負荷プロファイル。',
    upscaleTitle: '動画超解像 AI アップスケーリング',
    upscaleSubtitle: '無効化すると、Intel ドライバーによる強制 AI 処理を停止し、GPU負荷 98% とカクつきを解消します。',
    upscaleOn: 'AI アップスケーリング有効 (dGPU推奨)',
    upscaleOff: 'AI アップスケーリング無効 (iGPU推奨)',
    blurTitle: 'UI すりガラスぼかし効果 (Backdrop Blur)',
    blurSubtitle: '無効化するとリアルタイムぼかしシェーダーを停止し、内蔵GPUの負荷を低減します。',
    blurOn: 'ぼかし効果 有効',
    blurOff: 'ぼかし効果 無効 (高速・省電力)',
    mpvTitle: 'MPV 外部レンダラープロファイル',
    mpvDesc: 'MPV プレイヤー起動時の拡大アルゴリズムを指定します。',
    restartNotice: '※注：GPU設定やアップスケーリングの変更は、アプリの再起動後に完全に適用されます。',
    pluginsTitle: 'プラグイン動作状況',
    pluginsSubtitle: 'ストリーミング再生、MPV ハードウェア再生、バッチダウンロードに必要なエンジンです。',
    updateAll: 'すべてのプラグインを更新',
    autoInstall: '不足プラグインを一括インストール',
    checkUpdate: 'アプリアップデートを確認',
    checking: '確認中...',
    backupTitle: 'ユーザーデータバックアップと復元',
    backupSubtitle: 'お気に入り、視聴履歴、進行状況、システム設定の入出力。',
    exportJson: 'JSON 形式で出力',
    exportXml: 'XML 形式で出力',
    exportCsv: 'CSV 表形式で出力',
    importBackup: 'バックアップファイルを復元 (JSON / XML)',
    importSuccess: 'データが正常に復元されました！反映するにはページを再読み込みしてください。',
    importFailed: '復元失敗：有効な AniFlix JSON または XML ファイルを指定してください。'
  },
  'en': {
    title: 'Settings & Environment',
    searchPlaceholder: 'Search settings',
    saved: '✓ Saved',
    saving: 'Saving…',
    autoSave: 'Changes are saved automatically',
    loadFailed: 'Could not load settings; defaults applied',
    resetCategory: 'Reset category',
    resetAll: 'Reset all',
    confirmResetCategory: 'Reset every setting in this category?',
    confirmResetAll: 'Reset all settings to their defaults?',
    confirmYes: 'Reset',
    cancel: 'Cancel',
    close: 'Close',
    exportSettings: 'Export settings JSON',
    importSettings: 'Import settings JSON',
    importSettingsOk: 'Settings imported and applied!',
    importSettingsFail: 'Import failed: not a valid AniFlix settings JSON file.',
    restartHint: 'Some settings require restarting AniFlix to take effect.',
    tabContent: 'Content & Safety',
    tabArchitecture: 'Architecture & Docker (PowerShell)',
    tabArchitectureDocker: 'Components & Docker Environment',
    tabGpu: 'GPU & Playback',
    tabPlugins: 'Plugins & Auto-Updater',
    tabDownloads: 'Downloader Storage',
    tabBackup: 'Data & Backup',
    tabKeyboard: 'Keyboard Shortcuts',
    r18Title: 'Filter R-18 / Adult Content (Safe Mode)',
    r18Subtitle: 'Hidden by default. Automatically excludes 18+, Hentai, and adult anime titles and torrent resources.',
    r18Active: 'Safe Mode Active (R-18 content hidden)',
    r18Inactive: 'Restrictions Unlocked (Showing all adult content)',
    r18Desc: 'When enabled, adult anime is excluded from trending carousels, seasonal catalog, search results, and BitTorrent downloads.',
    r18Warning: 'Warning: Disabling this setting will load adult / NSFW content, banners, and magnet links. Must be 18+.',
    toggleOn: 'Hide R-18 (ON)',
    toggleOff: 'Allow R-18 (OFF)',
    saveDir: 'Downloads Destination Directory:',
    saveBtn: 'Save Settings',
    openFolder: 'Open',
    gpuTitle: 'GPU Performance Profile',
    gpuDesc: 'Optimized profiles for laptops and mini PCs running integrated GPUs (Intel Iris Xe, Arc, AMD Radeon).',
    upscaleTitle: 'Video Super Resolution (AI Upscaling)',
    upscaleSubtitle: 'Disabling prevents Intel driver from forcing AI scaling on video, dropping 3D engine load from 98% to ~0%.',
    upscaleOn: 'AI Upscaling ON (Requires Dedicated GPU)',
    upscaleOff: 'AI Upscaling OFF (Recommended for iGPU)',
    blurTitle: 'UI Backdrop Blur Effects',
    blurSubtitle: 'Disable to eliminate real-time CSS Gaussian blur shaders, freeing GPU shader cores.',
    blurOn: 'Backdrop Blur ON',
    blurOff: 'Backdrop Blur OFF (Fast & Low Power)',
    mpvTitle: 'MPV Player Rendering Profile',
    mpvDesc: 'Select video scaling algorithm for the external MPV player.',
    restartNotice: 'Note: Changing GPU Profile or Video Super Resolution requires restarting AniFlix Desktop to take effect.',
    pluginsTitle: 'Video Plugins Status',
    pluginsSubtitle: 'Core engines for anime stream decoding, MPV acceleration, and batch downloads.',
    updateAll: 'Update All Plugins',
    autoInstall: 'Auto Install Plugins',
    checkUpdate: 'Check App Update',
    checking: 'Connecting to GitHub...',
    backupTitle: 'User Data Backup & Restore',
    backupSubtitle: 'Export or import your favorites, watch history, playback progress, and settings.',
    exportJson: 'Export JSON Format',
    exportXml: 'Export XML Format',
    exportCsv: 'Export CSV Spreadsheet',
    importBackup: 'Import Backup File (JSON / XML)',
    importSuccess: 'Backup successfully restored! Refresh page to apply changes.',
    importFailed: 'Restore failed: Please check if the file is a valid AniFlix JSON or XML backup.'
  }
};

// Map the legacy tab ids (App passes 'content' | 'architecture' | 'gpu' | ...) onto the new
// category ids so existing deep links keep working.
const LEGACY_TAB_TO_CATEGORY = {
  content: 'content-safety',
  architecture: 'system',
  gpu: 'system',
  plugins: 'system',
  downloads: 'downloads',
  backup: 'backup',
  keyboard: 'backup'
};

const CATEGORY_ICONS = {
  'content-safety': Shield,
  system: Cpu,
  backup: Archive,
  startup: Rocket,
  performance: Gauge,
  storage: Database,
  player: Monitor,
  skip: Activity,
  subtitles: Captions,
  audio: Volume2,
  sources: Layers,
  network: Network,
  downloads: Download
};

function Card({ children, className = '' }) {
  return (
    <div className={`bg-zinc-900/80 border border-zinc-800 rounded-2xl p-4 ${className}`}>
      {children}
    </div>
  );
}

function CopyButton({ text, label = '複製指令', className = '' }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const el = document.createElement('textarea');
        el.value = text;
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!text}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 text-xs font-bold border border-zinc-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${className}`}
    >
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
      <span>{copied ? '✓ 已複製' : label}</span>
    </button>
  );
}

export default function SettingsModal({
  isOpen,
  onClose,
  currentDir,
  onSaveSettings,
  onOpenFolder,
  onOpenDownloadedFiles,
  hideR18 = true,
  onToggleHideR18,
  currentLang = 'zh-TW',
  gpuSettings,
  onUpdateGpuSettings,
  initialTab = 'content',
  serverInfo = { isContainer: false, platform: 'win32' },
  runtimeMode = RUNTIME_MODES.DETECTING,
  trendingCount = 0,
  activeDownloadsCount = 0,
  appSettings: appSettingsProp = null,
  onUpdateAppSettings,
  uiScale,
  onUpdateUiScale,
  theme,
  onUpdateTheme
}) {
  const txt = I18N[currentLang] || I18N['zh-TW'];
  const lang = currentLang;

  const [activeCategory, setActiveCategory] = useState(
    LEGACY_TAB_TO_CATEGORY[initialTab] || initialTab || 'startup'
  );
  const [settings, setSettings] = useState(() => appSettingsProp || { ...CRITICAL_DEFAULTS });
  const [isLoadingSettings, setIsLoadingSettings] = useState(!appSettingsProp);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState('');
  const [savedFlash, setSavedFlash] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(null); // 'category' | 'all' | null

  // Legacy settings that are not part of the 63 shared keys.
  const [bahamutCookie, setBahamutCookie] = useState('');
  const [enabledSources, setEnabledSources] = useState({
    anime1: true, '5dm': true, bahamut: false, hianime: true,
    allanime: true, gogoanime: true, framextv: true, youtube: true, webembed: true
  });
  const [enableWebEmbedFallback, setEnableWebEmbedFallback] = useState(true);
  const [customEmbedTemplate, setCustomEmbedTemplate] = useState('');
  const [legacySaved, setLegacySaved] = useState(false);

  const platformInfo = getPlatformInfo();
  const [sysInfo, setSysInfo] = useState(null);
  const [folderPresets, setFolderPresets] = useState([]);
  const [isPickingFolder, setIsPickingFolder] = useState(false);
  const [selectedFolderNotice, setSelectedFolderNotice] = useState('');
  const desktopShell = Boolean(
    (typeof window !== 'undefined' && window.aniflixDesktop?.isDesktop) ||
    platformInfo.isElectron
  );
  // The App is the source of truth; this fallback keeps the modal usable in tests and if it
  // is mounted without the prop. A browser is always web-server; a desktop shell waits for
  // /api/system/info before deciding local vs remote.
  const resolvedRuntimeMode = runtimeMode !== RUNTIME_MODES.DETECTING
    ? runtimeMode
    : (!desktopShell
      ? RUNTIME_MODES.WEB_SERVER
      : (sysInfo
        ? (sysInfo.isElectron ? RUNTIME_MODES.DESKTOP_LOCAL : RUNTIME_MODES.DESKTOP_REMOTE)
        : RUNTIME_MODES.DETECTING));
  const isDesktopLocal = resolvedRuntimeMode === RUNTIME_MODES.DESKTOP_LOCAL;
  const isDesktopRuntime = isDesktopMode(resolvedRuntimeMode);
  const modeMeta = getRuntimeModeMeta(resolvedRuntimeMode, currentLang);
  const visibleSettingKeys = useMemo(
    () => getVisibleSettingKeys(resolvedRuntimeMode),
    [resolvedRuntimeMode]
  );
  const visibleCategories = useMemo(
    () => getVisibleCategories(resolvedRuntimeMode),
    [resolvedRuntimeMode]
  );
  const hiddenSettingLabels = useMemo(
    () => getHiddenSettingLabels(resolvedRuntimeMode),
    [resolvedRuntimeMode]
  );
  const hiddenSettingCount = hiddenSettingLabels.length;

  const [cacheStats, setCacheStats] = useState({ videoMb: 0, videoCount: 0, imageMb: 0, imageCount: 0, totalMb: 0 });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [cacheClearNotice, setCacheClearNotice] = useState('');

  // Environment / plugin states
  const [envStatus, setEnvStatus] = useState(null);
  const [isLoadingEnv, setIsLoadingEnv] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [terminalLogs, setTerminalLogs] = useState('');
  const [envCommand, setEnvCommand] = useState('');
  const [showLogModal, setShowLogModal] = useState(false);
  const [appUpdateInfo, setAppUpdateInfo] = useState(null);
  const [isCheckingApp, setIsCheckingApp] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState('');
  const [pingLatency, setPingLatency] = useState(null);
  const [isPinging, setIsPinging] = useState(false);
  const [logConsoleNotice, setLogConsoleNotice] = useState('');

  // Backup states
  const [backupStatus, setBackupStatus] = useState(null);
  const fileImportRef = useRef(null);
  const settingsImportRef = useRef(null);

  const logBottomRef = useRef(null);
  const saveTimerRef = useRef(null);
  const pendingPatchRef = useRef({});
  const flashTimerRef = useRef(null);

  // GPU & performance profile states (legacy keys)
  const [gpuProfile, setGpuProfile] = useState(gpuSettings?.gpuProfile || 'igpu');
  const [upscaleEngine, setUpscaleEngine] = useState(gpuSettings?.upscaleEngine || 'off');
  const [enableUpscale, setEnableUpscale] = useState(gpuSettings?.enableUpscale ?? false);
  const [enableBackdropBlur, setEnableBackdropBlur] = useState(gpuSettings?.enableBackdropBlur ?? false);
  const [mpvProfile, setMpvProfile] = useState(gpuSettings?.mpvProfile || 'igpu');
  const [gpuSavedNotice, setGpuSavedNotice] = useState(false);
  const [gpuRestartNeeded, setGpuRestartNeeded] = useState(false);
  const [liveGpuStatus, setLiveGpuStatus] = useState(null);
  const [ffmpegGpuInfo, setFfmpegGpuInfo] = useState(null);

  const powershellSectionRef = useRef(null);
  const [isHighlightingPs, setIsHighlightingPs] = useState(false);

  // ---------------------------------------------------------------------------
  // Data loading
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    if (isDesktopRuntime && typeof window !== 'undefined' && window.aniflixDesktop?.desktop?.getGpuStatus) {
      window.aniflixDesktop.desktop.getGpuStatus()
        .then((status) => {
          if (!cancelled && status) setLiveGpuStatus(status);
        })
        .catch(() => {});
    }
    fetch('/api/system/gpu')
      .then(r => r.json())
      .then((d) => {
        if (!cancelled && d?.success && d.ffmpeg) setFfmpegGpuInfo(d.ffmpeg);
      })
      .catch(() => {});

    setIsLoadingSettings(true);
    setLoadError(false);
    loadAppSettings()
      .then((loaded) => {
        if (cancelled) return;
        setSettings(loaded);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
        setSettings({ ...CRITICAL_DEFAULTS });
      })
      .finally(() => {
        if (!cancelled) setIsLoadingSettings(false);
      });

    // Legacy settings (sources / Bahamut cookie / GPU profile) still live in /api/settings.
    fetch('/api/settings')
      .then(r => r.json())
      .then(d => {
        if (cancelled || !d) return;
        if (typeof d.bahamutCookie === 'string') setBahamutCookie(d.bahamutCookie);
        if (d.enabledSources && typeof d.enabledSources === 'object') {
          setEnabledSources(prev => ({ ...prev, ...d.enabledSources }));
        }
        if (typeof d.enableWebEmbedFallback === 'boolean') setEnableWebEmbedFallback(d.enableWebEmbedFallback);
        if (typeof d.customEmbedTemplate === 'string') setCustomEmbedTemplate(d.customEmbedTemplate);
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [isOpen]);

  // Keep in sync when the parent pushes newer settings.
  useEffect(() => {
    if (appSettingsProp && typeof appSettingsProp === 'object') {
      setSettings(prev => ({ ...(prev || {}), ...appSettingsProp }));
    }
  }, [appSettingsProp]);

  useEffect(() => {
    if (!gpuSettings) return;
    if (gpuSettings.gpuProfile) setGpuProfile(gpuSettings.gpuProfile);
    if (gpuSettings.upscaleEngine) setUpscaleEngine(gpuSettings.upscaleEngine);
    if (gpuSettings.enableUpscale !== undefined) setEnableUpscale(gpuSettings.enableUpscale);
    if (gpuSettings.enableBackdropBlur !== undefined) setEnableBackdropBlur(gpuSettings.enableBackdropBlur);
    if (gpuSettings.mpvProfile) setMpvProfile(gpuSettings.mpvProfile);
  }, [gpuSettings]);

  useEffect(() => {
    if (isOpen && initialTab) {
      setActiveCategory(LEGACY_TAB_TO_CATEGORY[initialTab] || initialTab);
    }
  }, [isOpen, initialTab]);

  const loadCacheStats = async () => {
    try {
      const res = await fetch('/api/cache/stats').then(r => r.json());
      if (res.success && res.stats) setCacheStats(res.stats);
    } catch {}
  };

  const fetchEnvStatus = async () => {
    setIsLoadingEnv(true);
    try {
      const res = await fetch('/api/environment/status');
      const data = await res.json();
      if (data.success) setEnvStatus(data);
    } catch (err) {
      console.warn('Failed to fetch environment status:', err);
    } finally {
      setIsLoadingEnv(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const loadSystemData = async () => {
      try {
        const [infoRes, presetsRes] = await Promise.all([
          fetch('/api/system/info').then(r => r.json()).catch(() => ({ success: false })),
          fetch('/api/system/folder-presets').then(r => r.json()).catch(() => ({ success: false }))
        ]);
        if (cancelled) return;
        if (infoRes.success) setSysInfo(infoRes);
        if (presetsRes.success) setFolderPresets(presetsRes.presets || []);
      } catch (err) {
        console.warn('Failed to load system info in modal:', err);
      }
    };

    loadSystemData();
    loadCacheStats();
    fetchEnvStatus();

    return () => { cancelled = true; };
  }, [isOpen]);

  useEffect(() => {
    if (showLogModal && logBottomRef.current) {
      logBottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [terminalLogs, showLogModal]);

  // Escape closes the console first, then the whole dialog.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (showLogModal) {
        event.stopPropagation();
        setShowLogModal(false);
      } else if (resetConfirm) {
        setResetConfirm(null);
      } else {
        handleCloseRef.current?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, showLogModal, resetConfirm]);

  // Flush any pending auto-save when the modal unmounts / closes.
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
  }, []);

  // ---------------------------------------------------------------------------
  // Auto-save (250 ms debounce)
  // ---------------------------------------------------------------------------
  const flashSaved = () => {
    setSavedFlash(true);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setSavedFlash(false), 1800);
  };

  const flushPendingPatch = async () => {
    const patch = pendingPatchRef.current;
    pendingPatchRef.current = {};
    if (!patch || Object.keys(patch).length === 0) return;
    try {
      const merged = await saveAppSettings(patch, { mode: resolvedRuntimeMode });
      setSettings(prev => ({ ...(prev || {}), ...merged }));
      onUpdateAppSettings?.(merged, { persisted: true });
      flashSaved();
    } catch (err) {
      console.warn('Failed to auto-save settings:', err);
    }
  };

  const updateSetting = (key, value) => {
    setSettings(prev => ({ ...(prev || {}), [key]: value }));
    pendingPatchRef.current = { ...pendingPatchRef.current, [key]: value };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { flushPendingPatch(); }, 250);
  };

  // Close = flush any debounced edit first so a fast close never loses the last change.
  const handleClose = () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (Object.keys(pendingPatchRef.current).length > 0) {
      flushPendingPatch();
    }
    onClose?.();
  };
  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  // Persist non-63 legacy keys (enabledSources / embed template / cookie / GPU profile).
  const saveLegacySettings = async (patch) => {
    try {
      const merged = await saveAppSettings(patch, { mode: resolvedRuntimeMode });
      setSettings(prev => ({ ...(prev || {}), ...merged }));
      onUpdateAppSettings?.(merged, { persisted: true });
      setLegacySaved(true);
      setTimeout(() => setLegacySaved(false), 1800);
      return merged;
    } catch (err) {
      console.warn('Failed to save legacy settings:', err);
      return null;
    }
  };

  const handleSaveSourceSettings = async (patch = {}) => {
    const nextEnabled = patch.enabledSources || enabledSources;
    const nextFallback = patch.enableWebEmbedFallback !== undefined ? patch.enableWebEmbedFallback : enableWebEmbedFallback;
    const nextTemplate = patch.customEmbedTemplate !== undefined ? patch.customEmbedTemplate : customEmbedTemplate;
    setEnabledSources(nextEnabled);
    setEnableWebEmbedFallback(nextFallback);
    setCustomEmbedTemplate(nextTemplate);
    await saveLegacySettings({
      enabledSources: nextEnabled,
      enableWebEmbedFallback: nextFallback,
      customEmbedTemplate: nextTemplate
    });
  };

  const handleSaveBahamutCookie = async (val = bahamutCookie) => {
    setBahamutCookie(val);
    await saveLegacySettings({ bahamutCookie: val });
  };

  // ---------------------------------------------------------------------------
  // Folder picker (downloadDir / customCacheDirectory)
  // ---------------------------------------------------------------------------
  const currentDownloadDir = settings.downloadDir || currentDir || '';

  const applyPickedFolder = (key, folder) => {
    if (!folder) return;
    if (key === 'customCacheDirectory') updateSetting(key, folder);
    else updateSetting('downloadDir', folder);
    setSelectedFolderNotice(`🟢 已選定目錄：${folder}`);
    setTimeout(() => setSelectedFolderNotice(''), 4000);
  };

  const handlePickPath = async (key = 'downloadDir') => {
    setIsPickingFolder(true);
    setSelectedFolderNotice('');

    // 1. Electron native dialog (preload: aniflixDesktop.desktop.selectFolder / legacy electronAPI)
    const selectFolder = typeof window.aniflixDesktop?.desktop?.selectFolder === 'function'
      ? window.aniflixDesktop.desktop.selectFolder
      : (typeof window.electronAPI?.selectFolder === 'function' ? window.electronAPI.selectFolder : null);
    if (selectFolder) {
      try {
        const folder = await selectFolder(settings[key] || currentDownloadDir);
        if (folder) applyPickedFolder(key, folder);
        else {
          setSelectedFolderNotice('ℹ️ 已取消選取');
          setTimeout(() => setSelectedFolderNotice(''), 2500);
        }
      } catch (err) {
        console.warn('Electron folder selection notice:', err);
      } finally {
        setIsPickingFolder(false);
      }
      return;
    }

    // 2. Browser File System Access API
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await window.showDirectoryPicker();
        if (dirHandle?.name) {
          try {
            const res = await fetch('/api/system/resolve-folder-name', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ folderName: dirHandle.name, currentDir: settings[key] || currentDownloadDir })
            });
            const data = await res.json();
            applyPickedFolder(key, data.path || dirHandle.name);
          } catch {
            applyPickedFolder(key, dirHandle.name);
          }
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          setSelectedFolderNotice('ℹ️ 已取消選取');
          setTimeout(() => setSelectedFolderNotice(''), 2500);
        } else {
          console.warn('Browser directory picker notice:', err?.message || err);
          setSelectedFolderNotice('ℹ️ 請從下方常用預設目錄選取，或直接輸入目標路徑');
          setTimeout(() => setSelectedFolderNotice(''), 3500);
        }
      } finally {
        setIsPickingFolder(false);
      }
      return;
    }

    // 3. Backend PowerShell dialog (Windows)
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch('/api/system/select-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentDir: settings[key] || currentDownloadDir }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (data.success && data.folder) applyPickedFolder(key, data.folder);
      else if (data.cancelled) {
        setSelectedFolderNotice('ℹ️ 已取消選取');
        setTimeout(() => setSelectedFolderNotice(''), 2500);
      } else {
        setSelectedFolderNotice('ℹ️ 請從下方常用預設目錄選取，或直接輸入目標路徑');
        setTimeout(() => setSelectedFolderNotice(''), 3500);
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err?.name !== 'AbortError') console.warn('Folder selection notice:', err?.message || err);
      setSelectedFolderNotice('ℹ️ 請從下方常用預設目錄選取，或直接輸入目標路徑');
      setTimeout(() => setSelectedFolderNotice(''), 3500);
    } finally {
      setIsPickingFolder(false);
    }
  };

  const handleSelectFolder = () => handlePickPath('downloadDir');

  // ---------------------------------------------------------------------------
  // Cache / env / update actions
  // ---------------------------------------------------------------------------
  const handleClearCache = async (type = 'all') => {
    setIsClearingCache(true);
    try {
      const res = await fetch('/api/cache/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type })
      }).then(r => r.json());

      if (typeof window !== 'undefined' && 'caches' in window && (type === 'all' || type === 'image')) {
        try { await caches.delete('aniflix-thumbnails-v1'); } catch {}
      }

      if (res.success && res.stats) {
        setCacheStats(res.stats);
        setCacheClearNotice(
          currentLang === 'ja'
            ? 'キャッシュを正常に削除しました！'
            : currentLang.startsWith('zh') ? '快取已成功清理！' : 'Cache cleared successfully!'
        );
        setTimeout(() => setCacheClearNotice(''), 3000);
      }
    } catch (e) {
      console.warn('Failed to clear cache:', e);
    } finally {
      setIsClearingCache(false);
    }
  };

  const handleCopyText = (text, key) => {
    if (!text) return;
    try {
      navigator.clipboard?.writeText(text);
      setCopiedCmd(key);
      setTimeout(() => setCopiedCmd(''), 2500);
    } catch {}
  };

  const handlePing = async () => {
    setIsPinging(true);
    const start = performance.now();
    try {
      const res = await fetch('/api/trending?limit=1');
      if (res.ok) setPingLatency(Math.round(performance.now() - start));
      else setPingLatency(-1);
    } catch {
      setPingLatency(-1);
    } finally {
      setIsPinging(false);
    }
  };

  const handleOpenLogConsole = async () => {
    try {
      const res = await fetch('/api/system/devtools', { method: 'POST' });
      const data = await res.json();
      if (data.opened) {
        setLogConsoleNotice('✅ 已開啟開發人員除錯主控台 (DevTools Console)！');
        setTimeout(() => setLogConsoleNotice(''), 3000);
        return;
      }
    } catch {}
    setLogConsoleNotice('💡 提示：請按鍵盤 F12 或 Ctrl+Shift+I 即可開啟除錯主控台 (Console)。');
    setTimeout(() => setLogConsoleNotice(''), 4500);
  };

  const handleScrollToPowerShell = () => {
    setActiveCategory('system');
    setTimeout(() => {
      if (powershellSectionRef.current) {
        powershellSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setIsHighlightingPs(true);
        setTimeout(() => setIsHighlightingPs(false), 2500);
      }
    }, 60);
  };

  const handleCheckAppUpdate = async () => {
    setIsCheckingApp(true);
    try {
      const res = await fetch('/api/app/check-update');
      const data = await res.json();
      if (data.success) setAppUpdateInfo(data);
    } catch {} finally {
      setIsCheckingApp(false);
    }
  };

  // Run an environment SSE stream, capturing the initial { command } event so the console
  // footer can copy the exact PowerShell script that is executing.
  const runEnvStream = (endpoint, busySetter, intro) => {
    busySetter(true);
    setTerminalLogs(`${intro}\n`);
    setEnvCommand('');
    setShowLogModal(true);

    const es = new EventSource(endpoint);
    es.onmessage = (event) => {
      try {
        const d = JSON.parse(event.data);
        if (typeof d.command === 'string' && d.command) setEnvCommand(d.command);
        if (d.text) setTerminalLogs(prev => prev + d.text);
        if (d.done) {
          es.close();
          busySetter(false);
          fetchEnvStatus();
        }
      } catch {}
    };
    es.onerror = () => {
      es.close();
      busySetter(false);
      setTerminalLogs(prev => prev + '\n[Stream closed or disconnected]\n');
      fetchEnvStatus();
    };
  };

  const handleUpdatePlugins = () => runEnvStream('/api/environment/update/stream', setIsUpdating, 'Connecting to plugin updater...');
  const handleInstallPlugins = () => runEnvStream('/api/environment/install/stream', setIsInstalling, 'Starting automated Windows environment installer...');
  const handleRemovePlugins = () => runEnvStream('/api/environment/remove/stream', setIsRemoving, 'Connecting to plugin cleaner...');

  // ---------------------------------------------------------------------------
  // GPU profile (legacy keys, applied through the App handler)
  // ---------------------------------------------------------------------------
  const handleUpdateGpuOption = (key, value) => {
    const nextGpuProfile = key === 'gpuProfile' ? value : gpuProfile;
    const nextUpscaleEngine = key === 'upscaleEngine' ? value : upscaleEngine;
    const nextEnableUpscale = key === 'enableUpscale'
      ? value
      : (key === 'upscaleEngine' ? value !== 'off' : enableUpscale);
    const nextEnableBackdropBlur = key === 'enableBackdropBlur' ? value : enableBackdropBlur;
    const nextMpvProfile = key === 'mpvProfile' ? value : mpvProfile;

    if (key === 'gpuProfile') {
      setGpuProfile(value);
      setGpuRestartNeeded(true);
    }
    if (key === 'upscaleEngine') {
      setUpscaleEngine(value);
      setEnableUpscale(value !== 'off');
      // Hardware VSR (Intel VSR / NVIDIA RTX VSR) runs on DirectComposition overlays (must keep WebGL2 FSR OFF);
      // selecting 'fsr' turns WebGL2 FSR ON; selecting 'off' turns both OFF.
      const fsrOn = value === 'fsr';
      setSettings(prev => ({ ...prev, enableFsrUpscaling: fsrOn }));
      onUpdateAppSettings?.({ enableFsrUpscaling: fsrOn }, { persisted: false });
      setGpuRestartNeeded(true);
    }
    if (key === 'enableUpscale') {
      setEnableUpscale(value);
      // Keep legacy GPU card upscale toggle synchronized with the real WebGL2 FSR setting.
      setSettings(prev => ({ ...prev, enableFsrUpscaling: Boolean(value) }));
      onUpdateAppSettings?.({ enableFsrUpscaling: Boolean(value) }, { persisted: false });
    }
    if (key === 'enableBackdropBlur') setEnableBackdropBlur(value);
    if (key === 'mpvProfile') setMpvProfile(value);

    onUpdateGpuSettings?.({
      gpuProfile: nextGpuProfile,
      upscaleEngine: nextUpscaleEngine,
      enableUpscale: nextEnableUpscale,
      enableBackdropBlur: nextEnableBackdropBlur,
      mpvProfile: nextMpvProfile,
      ...(key === 'enableUpscale' ? { enableFsrUpscaling: Boolean(value) } : {}),
      ...(key === 'upscaleEngine' ? { enableFsrUpscaling: value === 'fsr' } : {})
    });
    setGpuSavedNotice(true);
    setTimeout(() => setGpuSavedNotice(false), 2000);
  };

  // ---------------------------------------------------------------------------
  // Backup / export / import
  // ---------------------------------------------------------------------------
  const handleExport = (format) => {
    const data = collectUserData();
    const dateStr = new Date().toISOString().split('T')[0];
    if (format === 'json') {
      downloadBackupFile(JSON.stringify(data, null, 2), `aniflix_backup_${dateStr}.json`, 'application/json');
    } else if (format === 'xml') {
      downloadBackupFile(exportToXml(data), `aniflix_backup_${dateStr}.xml`, 'application/xml');
    } else if (format === 'csv') {
      downloadBackupFile(exportToCsv(data), `aniflix_library_${dateStr}.csv`, 'text/csv');
    }
  };

  const handleFileImport = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const content = evt.target?.result;
        let ok = false;
        if (typeof content === 'string') {
          if (content.trim().startsWith('<')) ok = restoreFromXml(content, { mode: resolvedRuntimeMode });
          else ok = restoreFromJson(JSON.parse(content), { mode: resolvedRuntimeMode });
        }
        setBackupStatus(ok
          ? { type: 'success', message: txt.importSuccess }
          : { type: 'error', message: txt.importFailed });
      } catch (err) {
        setBackupStatus({ type: 'error', message: `${txt.importFailed} (${err.message})` });
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  const handleExportSettings = () => {
    const payload = buildSettingsExport(settings, { mode: resolvedRuntimeMode });
    const dateStr = new Date().toISOString().split('T')[0];
    downloadBackupFile(JSON.stringify(payload, null, 2), `aniflix_settings_${dateStr}.json`, 'application/json');
  };

  const handleImportSettingsFile = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const parsed = JSON.parse(evt.target?.result);
        const patch = parseSettingsExport(parsed, { mode: resolvedRuntimeMode });
        if (!patch) {
          setBackupStatus({ type: 'error', message: txt.importSettingsFail });
          return;
        }
        const merged = await saveAppSettings(patch, { mode: resolvedRuntimeMode });
        setSettings(merged);
        onUpdateAppSettings?.(merged, { persisted: true });
        setBackupStatus({ type: 'success', message: txt.importSettingsOk });
        flashSaved();
      } catch (err) {
        setBackupStatus({ type: 'error', message: `${txt.importSettingsFail} (${err.message})` });
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  // ---------------------------------------------------------------------------
  // Reset (inline confirm in the footer)
  // ---------------------------------------------------------------------------
  const resetKeysForCategory = (categoryId) => {
    const cat = getCategoryById(categoryId);
    if (!cat?.utility) return getCategoryKeys(categoryId);
    if (categoryId === 'content-safety') {
      return ['enabledSources', 'enableWebEmbedFallback', 'customEmbedTemplate', 'bahamutCookie'];
    }
    if (categoryId === 'system') {
      return ['gpuProfile', 'upscaleEngine', 'enableUpscale', 'enableBackdropBlur', 'mpvProfile'];
    }
    return [];
  };

  const performReset = async (scope) => {
    setResetConfirm(null);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    pendingPatchRef.current = {};

    const keys = scope === 'all' ? null : resetKeysForCategory(activeCategory);
    if (scope !== 'all' && Array.isArray(keys) && keys.length === 0) {
      flashSaved();
      return;
    }

    try {
      const merged = await resetAppSettings(scope === 'all' ? null : keys, { mode: resolvedRuntimeMode });
      setSettings(merged);
      onUpdateAppSettings?.(merged, { persisted: true });

      // Legacy GPU values are not part of the 63-key response. Reset their local UI state
      // explicitly (desktop-remote cannot read them back from the remote /api/settings).
      const resetGpu = scope === 'all' || (Array.isArray(keys) && keys.some(key => (
        key === 'gpuProfile' || key === 'enableUpscale' || key === 'enableBackdropBlur'
      )));
      if (isDesktopRuntime && resetGpu) {
        setGpuProfile('igpu');
        setUpscaleEngine('off');
        setEnableUpscale(false);
        setEnableBackdropBlur(false);
      }

      // Re-sync the legacy toggles that were reset on the server.
      try {
        const res = await fetch('/api/settings');
        const data = await res.json();
        if (data) {
          if (typeof data.bahamutCookie === 'string') setBahamutCookie(data.bahamutCookie);
          if (data.enabledSources && typeof data.enabledSources === 'object') {
            setEnabledSources(prev => ({ ...prev, ...data.enabledSources }));
          }
          if (typeof data.enableWebEmbedFallback === 'boolean') setEnableWebEmbedFallback(data.enableWebEmbedFallback);
          if (typeof data.customEmbedTemplate === 'string') setCustomEmbedTemplate(data.customEmbedTemplate);
          // GPU profile/upscale are local-client flags; only hydrate them from the local
          // Electron backend. mpvProfile is a server-side playback option.
          if (isDesktopLocal && data.gpuProfile) setGpuProfile(data.gpuProfile);
          if (isDesktopLocal && data.enableUpscale !== undefined) setEnableUpscale(data.enableUpscale);
          if (isDesktopLocal && data.enableBackdropBlur !== undefined) setEnableBackdropBlur(data.enableBackdropBlur);
          if (data.mpvProfile) setMpvProfile(data.mpvProfile);
        }
      } catch {}
      flashSaved();
    } catch (err) {
      console.warn('Failed to reset settings:', err);
    }
  };

  // ---------------------------------------------------------------------------
  // Derived values
  // ---------------------------------------------------------------------------
  const searchResults = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return null;

    const matches = [];
    for (const category of visibleCategories) {
      for (const key of (category.keys || [])) {
        if (!SETTING_KEYS.includes(key) || !visibleSettingKeys.has(key)) continue;
        const meta = SETTING_META[key];
        const haystack = [
          key,
          meta?.label || '',
          meta?.labelEn || '',
          meta?.description || '',
          category.label || ''
        ].join(' ').toLowerCase();
        if (haystack.includes(query)) {
          matches.push({ key, meta, value: settings[key], categoryLabel: lang === 'en' && category.labelEn ? category.labelEn : category.label });
        }
      }
    }
    return matches;
  }, [search, settings, lang, visibleCategories, visibleSettingKeys]);

  const categoryCounts = useMemo(() => {
    const counts = {};
    const query = search.trim().toLowerCase();
    if (!query) return counts;
    for (const category of visibleCategories) {
      let count = 0;
      for (const key of (category.keys || [])) {
        if (!SETTING_KEYS.includes(key) || !visibleSettingKeys.has(key)) continue;
        const meta = SETTING_META[key];
        const haystack = [key, meta?.label || '', meta?.labelEn || '', meta?.description || ''].join(' ').toLowerCase();
        if (haystack.includes(query)) count++;
      }
      counts[category.id] = count;
    }
    return counts;
  }, [search, visibleCategories, visibleSettingKeys]);

  const restartDirty = useMemo(
    () => [...visibleSettingKeys].some(key => SETTING_META[key]?.restartRequired && settings[key] !== CRITICAL_DEFAULTS[key]),
    [settings, visibleSettingKeys]
  );

  const activeCat = getCategoryById(activeCategory, resolvedRuntimeMode);
  const activeFields = useMemo(() => {
    if (!activeCat || activeCat.utility) return [];
    return activeCat.keys
      .filter(key => SETTING_KEYS.includes(key) && visibleSettingKeys.has(key))
      .map(key => ({ key, meta: SETTING_META[key], value: settings[key] }));
  }, [activeCat, settings, visibleSettingKeys]);

  const hiddenInActiveCategory = useMemo(() => {
    if (!activeCat || activeCat.utility) return [];
    // activeCat.keys is already mode-filtered; compare against the unfiltered definition.
    const original = getCategoryById(activeCategory);
    return (original?.keys || []).filter(key => SETTING_KEYS.includes(key) && !visibleSettingKeys.has(key));
  }, [activeCat, activeCategory, visibleSettingKeys]);

  if (!isOpen) return null;

  const ActiveIcon = CATEGORY_ICONS[activeCategory] || Gauge;

  // ---------------------------------------------------------------------------
  // Panes
  // ---------------------------------------------------------------------------
  const renderContentSafetyPane = () => (
    <SettingsCategoryPane
      id="content-safety"
      title={lang === 'en' ? 'Content & Source Safety' : '內容分級與來源安全'}
      description="R-18 過濾、串流來源啟用、備用網頁內嵌與巴哈姆特 Cookie。"
      icon={Shield}
      fields={[]}
    >
      <div className="space-y-3">
        {/* R-18 safety */}
        <Card>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className={`p-2.5 rounded-xl border mt-0.5 shrink-0 ${
                hideR18
                  ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-400'
                  : 'bg-amber-950/40 border-amber-700/50 text-amber-400'
              }`}>
                {hideR18 ? <ShieldCheck className="w-6 h-6" /> : <ShieldAlert className="w-6 h-6" />}
              </div>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h4 className="text-sm font-bold text-white">{txt.r18Title}</h4>
                  <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                    hideR18
                      ? 'bg-emerald-900/40 border-emerald-600/50 text-emerald-300'
                      : 'bg-amber-900/40 border-amber-600/50 text-amber-300'
                  }`}>
                    {hideR18 ? txt.r18Active : txt.r18Inactive}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">{txt.r18Subtitle}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onToggleHideR18 && onToggleHideR18(!hideR18)}
              className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
                hideR18 ? 'bg-emerald-500' : 'bg-zinc-700'
              }`}
              role="switch"
              aria-checked={hideR18}
              aria-label={txt.r18Title}
              title={hideR18 ? txt.toggleOn : txt.toggleOff}
            >
              <span className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg transition duration-200 ease-in-out ${hideR18 ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>

          <div className="pt-3 mt-3 border-t border-zinc-800 text-xs text-zinc-400 space-y-2.5">
            <p className="leading-relaxed">{txt.r18Desc}</p>
            {!hideR18 && (
              <div className="flex items-center gap-2.5 p-3 rounded-xl bg-amber-950/30 border border-amber-800/40 text-amber-300 text-xs">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
                <span>{txt.r18Warning}</span>
              </div>
            )}
          </div>
        </Card>

        {/* Streaming sources */}
        <Card>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <span>串流來源管理與 IP 安全保護</span>
                {legacySaved && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                    已儲存 ✓
                  </span>
                )}
              </h4>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                控制自動線路 (Auto Failover) 會嘗試哪些來源。巴哈姆特動畫瘋預設關閉以避免觸發 <code className="text-zinc-200 bg-zinc-800 px-1 py-0.5 rounded">code=1018</code> IP 封鎖。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
            {[
              { id: 'anime1', label: 'Anime1', tag: '繁中' },
              { id: '5dm', label: '5dm.dev', tag: '繁中 MP4' },
              { id: 'hianime', label: 'HiAnime', tag: '國際 HLS' },
              { id: 'allanime', label: 'Miruro', tag: 'ani-cli' },
              { id: 'gogoanime', label: 'Gogoanime', tag: '雙語' },
              { id: 'framextv', label: 'FramexTV', tag: '備用' },
              { id: 'youtube', label: 'YouTube', tag: '官方' },
              { id: 'webembed', label: '備用網頁', tag: 'Embed' },
              { id: 'bahamut', label: '動畫瘋 API', tag: 'IP 保護' }
            ].map(item => {
              const isOn = Boolean(enabledSources[item.id]);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSaveSourceSettings({ enabledSources: { ...enabledSources, [item.id]: !isOn } })}
                  aria-pressed={isOn}
                  className={`px-2.5 py-2 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
                    isOn
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-white'
                      : 'bg-zinc-950/70 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold truncate">{item.label}</span>
                    <span className={`w-2 h-2 rounded-full shrink-0 ${isOn ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                  </div>
                  <span className="text-[10px] opacity-75">{item.tag} · {isOn ? '啟用' : '停用'}</span>
                </button>
              );
            })}
          </div>

          <div className="pt-3 mt-3 border-t border-zinc-800/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-white">自動啟用備用網頁內嵌播放器 (Web Embed Fallback)</div>
                <div className="text-[11px] text-zinc-400 mt-0.5">當所有直接串流 (HLS / MP4) 失敗時，自動切換至內嵌網頁播放器繼續觀看。</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enableWebEmbedFallback}
                aria-label="備用網頁內嵌播放器"
                onClick={() => handleSaveSourceSettings({ enableWebEmbedFallback: !enableWebEmbedFallback })}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
                  enableWebEmbedFallback ? 'bg-emerald-500' : 'bg-zinc-700'
                }`}
              >
                <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${enableWebEmbedFallback ? 'translate-x-5' : 'translate-x-0'}`} />
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="settings-embed-template" className="block text-[11px] font-semibold text-zinc-300">
                自訂備用內嵌播放網址範本（選填，留空使用內建 VidLink 內嵌）
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="settings-embed-template"
                  type="text"
                  value={customEmbedTemplate}
                  onChange={(e) => setCustomEmbedTemplate(e.target.value)}
                  placeholder="例如：https://vidlink.pro/anime/{anilistId}/{episode}/{mode}"
                  className="flex-1 bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => handleSaveSourceSettings({ customEmbedTemplate })}
                  className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold border border-zinc-700 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                >
                  儲存範本
                </button>
              </div>
            </div>
          </div>
        </Card>

        {/* Bahamut cookie */}
        <Card>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <span>巴哈姆特動畫瘋 VIP Cookie (選填)</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  ani.gamer.com.tw
                </span>
              </h4>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                填入您的巴哈姆特 <code className="text-zinc-200 bg-zinc-800 px-1 py-0.5 rounded">BAHAID</code> + <code className="text-zinc-200 bg-zinc-800 px-1 py-0.5 rounded">BAHARUNE</code>（或完整 Cookie 字串）可免除廣告等待並直接播放 1080p 正版繁中串流（需台灣網路環境；若非台灣 IP，自動線路會自動切換至其他來源）。
              </p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-2 mt-3">
            <input
              type="password"
              value={bahamutCookie}
              onChange={(e) => setBahamutCookie(e.target.value)}
              placeholder="貼上 BAHAENUR 值或完整 Cookie 字串..."
              autoComplete="off"
              aria-label="巴哈姆特 Cookie"
              className="flex-1 bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            />
            <div className="flex gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleSaveBahamutCookie(bahamutCookie)}
                className="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              >
                {legacySaved ? '已儲存 ✓' : '儲存 Cookie'}
              </button>
              {bahamutCookie && (
                <button
                  type="button"
                  onClick={() => handleSaveBahamutCookie('')}
                  className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-semibold border border-zinc-700 transition-colors"
                >
                  清除
                </button>
              )}
            </div>
          </div>
        </Card>
      </div>
    </SettingsCategoryPane>
  );

  const renderSystemPane = () => (
    <SettingsCategoryPane
      id="system"
      title={lang === 'en' ? 'System & Components' : '系統環境與組件'}
      description="Docker / PC 架構、GPU 效能配置、外掛組件安裝更新與 PowerShell 部署。"
      icon={Cpu}
      fields={[]}
    >
      <div className="space-y-3">
        <BentoGrid
          compact={true}
          isContainer={envStatus?.isContainer ?? serverInfo?.isContainer}
          containerType={(envStatus?.platform || serverInfo?.platform) === 'linux' ? 'Linux Alpine / Synology NAS' : 'Windows Host'}
          onScrollToPowerShell={!isDesktopLocal ? handleScrollToPowerShell : undefined}
          runtimeMode={resolvedRuntimeMode}
          currentLang={currentLang}
          trendingCount={trendingCount}
          activeDownloadsCount={activeDownloadsCount}
        />

        {/* Live environment status */}
        <Card>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-start gap-3.5">
              <div className={`p-2.5 rounded-xl border mt-0.5 shrink-0 ${
                envStatus?.isContainer
                  ? 'bg-sky-950/40 border-sky-600/50 text-sky-400'
                  : 'bg-purple-950/40 border-purple-600/50 text-purple-400'
              }`}>
                {envStatus?.isContainer ? <Server className="w-6 h-6" /> : <Monitor className="w-6 h-6" />}
              </div>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h4 className="text-sm font-bold text-white">
                    {envStatus?.isContainer
                      ? '🐳 Docker 容器化伺服器環境'
                      : isDesktopLocal
                        ? '💻 PC 本地桌面客戶端 (App) 環境'
                        : isDesktopRuntime
                          ? '🌐 遠端伺服器環境 (Remote Server)'
                          : '🖥️ Web 伺服器模式 (Browser Client)'}
                  </h4>
                  <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                    envStatus?.isContainer || (!isDesktopRuntime)
                      ? 'bg-sky-900/40 border-sky-600/50 text-sky-300'
                      : 'bg-purple-900/40 border-purple-600/50 text-purple-300'
                  }`}>
                    {envStatus?.isContainer ? 'Docker Server' : isDesktopLocal ? 'PC Desktop App' : isDesktopRuntime ? 'Remote Server' : 'Web Server'}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  {envStatus?.isContainer
                    ? '伺服器端正運行於 Docker 容器中 (Synology NAS / Linux)。負責影音抓取、轉發串流與批次下載。'
                    : isDesktopLocal
                      ? '本機桌面環境運行中。具備本地 Direct3D 11 / Intel QuickSync 硬體加速、MPV 外顯著色器與本機 Scoop 依賴。'
                      : isDesktopRuntime
                        ? 'Electron 桌面客戶端連線遠端伺服器：GPU/Tray 屬本機，串流解析與下載由伺服器執行。'
                        : '瀏覽器客戶端；桌面版專用設定已隱藏，串流解析與下載由伺服器執行。'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handlePing}
                disabled={isPinging}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <Activity className={`w-3.5 h-3.5 text-emerald-400 ${isPinging ? 'animate-spin' : ''}`} />
                <span>測試連線延遲</span>
              </button>
              {pingLatency !== null && (
                <span className={`text-xs font-mono font-bold px-2.5 py-1 rounded-lg border ${
                  pingLatency >= 0 && pingLatency < 100
                    ? 'bg-emerald-950/40 border-emerald-600/50 text-emerald-300'
                    : pingLatency >= 100
                      ? 'bg-amber-950/40 border-amber-600/50 text-amber-300'
                      : 'bg-red-950/40 border-red-600/50 text-red-300'
                }`}>
                  {pingLatency >= 0 ? `🟢 ${pingLatency} ms` : '🔴 連線逾時'}
                </span>
              )}
              {isDesktopLocal && (
                <button
                  type="button"
                  onClick={handleOpenLogConsole}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  title="開啟開發人員除錯控制台 (F12 / Ctrl+Shift+I)"
                >
                  <Terminal className="w-3.5 h-3.5 text-sky-400" />
                  <span>開啟除錯主控台 (F12)</span>
                </button>
              )}
              {logConsoleNotice && (
                <span className="text-xs text-sky-300 font-bold bg-sky-950/60 border border-sky-800/50 px-2.5 py-1 rounded-lg">
                  {logConsoleNotice}
                </span>
              )}
            </div>
          </div>

          {/* OS / runtime cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mt-3 pt-3 border-t border-zinc-800">
            <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800/80">
              <span className="text-[11px] text-zinc-500 font-medium block">伺服器主機作業系統 (Host OS)</span>
              <span className="text-xs font-mono font-bold text-zinc-100 mt-0.5 block truncate">
                🖥️ {sysInfo?.osName || (envStatus?.platform === 'win32' ? 'Windows' : 'Linux')}
              </span>
              <span className="text-[10px] text-zinc-400 font-mono">
                架構：{sysInfo?.arch || 'x64'} / Node.js：{sysInfo?.nodeVersion || 'v20+'}
                {typeof sysInfo?.cpuLoad === 'number' ? ` / CPU：${sysInfo.cpuLoad}%` : ''}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800/80">
              <span className="text-[11px] text-zinc-500 font-medium block">目前瀏覽端模式 (Client Mode)</span>
              <span className="text-xs font-mono font-bold text-zinc-100 mt-0.5 block truncate">
                {desktopShell
                  ? (isDesktopLocal ? '💻 Electron 原生桌面核心 · 本機後端' : '💻 Electron 桌面客戶端 · 遠端後端')
                  : `📱 ${platformInfo.clientOS} · ${platformInfo.browserName}`}
              </span>
              <span className="text-[10px] text-zinc-400 font-mono">
                GPU 配置：{isDesktopRuntime ? '由本機 Electron 旗標控制' : '瀏覽器原生 / 無桌面旗標'}
              </span>
            </div>
          </div>
        </Card>

        {/* System topology (clients vs Docker server) */}
        <Card>
          <div className="flex items-center gap-2 border-b border-zinc-800 pb-2.5">
            <Network className="w-4 h-4 text-sky-400" />
            <h4 className="text-xs font-bold text-white uppercase tracking-wider">
              🌐 系統連線與權責拓撲架構圖 (System Architecture Topology)
            </h4>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
            <div className="p-3.5 rounded-xl bg-zinc-950/80 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-zinc-200 pb-1 border-b border-zinc-800/80">
                <span>多終端連線 (Clients)</span>
                <span className="text-[10px] text-zinc-500 font-mono">Mobile / PC</span>
              </div>
              <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                <span className="font-bold text-white block text-xs">📱 Mobile (iOS / Android)</span>
                <span className="text-[11px] text-zinc-400">行動端手勢快進 • 縮圖預覽 • 支援外部 VLC / Infuse 播放</span>
              </div>
              <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                <span className="font-bold text-white block text-xs">💻 PC 瀏覽器 (Web Client)</span>
                <span className="text-[11px] text-zinc-400">直接連線 Docker 伺服器 • 跨網域存取與遠端管理</span>
              </div>
              <div className="p-2.5 rounded-lg bg-purple-950/30 border border-purple-800/40">
                <span className="font-bold text-purple-200 block text-xs">🖥️ PC 桌面端 (Electron App)</span>
                <span className="text-[11px] text-zinc-300">本機 GPU 硬體著色 • MPV 外顯播放器 • 本機 Scoop 組件</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-zinc-950/80 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-zinc-200 pb-1 border-b border-zinc-800/80">
                <span>🐳 伺服器 (Server)</span>
                <span className="text-[10px] text-zinc-500 font-mono">NAS / Linux / VPS</span>
              </div>
              <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                <span className="font-bold text-zinc-200 flex items-center gap-1.5 text-xs">
                  <Wrench className="w-3.5 h-3.5 text-amber-400" />
                  <span>容器內置組件 (Plugins Update &amp; Install)</span>
                </span>
                <p className="text-[11px] text-zinc-400 mt-1">
                  容器內置 <code className="text-zinc-200 font-mono">ffmpeg</code>、<code className="text-zinc-200 font-mono">yt-dlp</code>、<code className="text-zinc-200 font-mono">aria2c</code>，由映像檔自動管理與更新。
                </p>
              </div>
              <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                <span className="font-bold text-zinc-200 flex items-center gap-1.5 text-xs">
                  <Folder className="w-3.5 h-3.5 text-sky-400" />
                  <span>持久化儲存 (Volumes)</span>
                </span>
                <p className="text-[11px] text-zinc-400 mt-1 font-mono">/data (設定/歷史) &amp; /downloads (下載影片檔)</p>
              </div>
              <div className="p-2.5 rounded-lg bg-emerald-950/30 border border-emerald-800/40">
                <span className="font-bold text-emerald-300 flex items-center gap-1.5 text-xs">
                  <Zap className="w-3.5 h-3.5 text-emerald-400" />
                  <span>無頭運作 (Headless Daemon)</span>
                </span>
                <p className="text-[11px] text-zinc-300 mt-1">無視窗與 3D 著色器開銷，低功耗提供 HTTP 206 串流與背景下載。</p>
              </div>
            </div>
          </div>
        </Card>

        {/* GPU profile card: Electron client flags only; hidden in the web/server build. */}
        {isDesktopRuntime && (
        <Card>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-red-950/40 border border-red-700/50 text-red-400">
                <Gauge className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-white">{txt.gpuTitle}</h4>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {liveGpuStatus?.detectedGpuName
                    ? `偵測到顯卡：${liveGpuStatus.detectedGpuName}`
                    : txt.gpuDesc}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {liveGpuStatus && (
                <span
                  title={`Renderer: ${liveGpuStatus.glRenderer || '—'} | video_decode: ${liveGpuStatus.features?.video_decode || 'unknown'}`}
                  className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1.5 ${
                    liveGpuStatus.hwDecodeActive
                      ? 'text-emerald-300 bg-emerald-950/40 border-emerald-600/50'
                      : 'text-amber-300 bg-amber-950/40 border-amber-600/50'
                  }`}
                >
                  <span>
                    {liveGpuStatus.hwDecodeActive
                      ? `GPU 硬解: 啟用${liveGpuStatus.hwDecodeCodecs?.length ? ` (${liveGpuStatus.hwDecodeCodecs.join('/')})` : ''}`
                      : 'GPU 硬解: 軟體/停用'}
                  </span>
                </span>
              )}
              {ffmpegGpuInfo?.encode && (ffmpegGpuInfo.encode.nvenc || ffmpegGpuInfo.encode.qsv || ffmpegGpuInfo.encode.amf) && (
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border border-sky-600/50 bg-sky-950/40 text-sky-300">
                  編碼: {[
                    ffmpegGpuInfo.encode.nvenc && 'NVENC',
                    ffmpegGpuInfo.encode.qsv && 'QSV',
                    ffmpegGpuInfo.encode.amf && 'AMF'
                  ].filter(Boolean).join(' / ')}
                </span>
              )}
              {gpuSavedNotice && (
                <span className="text-xs font-bold text-emerald-400 bg-emerald-950/40 border border-emerald-600/50 px-2.5 py-0.5 rounded-full flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  已儲存設定
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-3">
            {[
              { id: 'auto', aliases: ['standard'], title: '自動偵測 (Auto)', badge: 'D3D11', desc: '自動依顯卡套用最佳硬體解碼與編碼', icon: Sparkles },
              { id: 'intel-igpu', aliases: ['igpu'], title: 'Intel iGPU 省電', badge: 'QuickSync', desc: 'Intel UHD / Iris Xe 硬解編碼，0% 3D 負載', icon: Zap },
              { id: 'intel-arc', aliases: [], title: 'Intel Arc 獨顯', badge: 'QSV + AV1', desc: 'Intel Arc A/B 系列 QSV 硬解與 AV1 加速', icon: Monitor },
              { id: 'nvidia', aliases: [], title: 'NVIDIA GeForce', badge: 'NVDEC/NVENC', desc: 'NVIDIA CUDA / NVDEC 硬解與 NVENC 編碼', icon: Monitor },
              { id: 'amd', aliases: [], title: 'AMD Radeon', badge: 'VCN / AMF', desc: 'AMD D3D11VA 硬解與 AMF 硬體編碼', icon: Monitor },
              { id: 'software', aliases: [], title: 'CPU 軟體相容', badge: '停用 GPU', desc: '純軟體渲染，相容性除錯模式', icon: Cpu }
            ].map((item) => {
              const isSelected = gpuProfile === item.id || item.aliases.includes(gpuProfile);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleUpdateGpuOption('gpuProfile', item.id)}
                  aria-pressed={isSelected}
                  className={`flex flex-col text-left p-3 rounded-xl border transition-colors cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                    isSelected
                      ? 'bg-red-950/40 border-red-500 ring-1 ring-red-500/70 text-white'
                      : 'bg-zinc-800/40 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 hover:bg-zinc-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between w-full mb-1">
                    <item.icon className={`w-4 h-4 ${isSelected ? 'text-red-400' : 'text-zinc-500'}`} />
                    <span className={`text-[9px] px-1.5 py-0.5 rounded font-mono font-bold ${
                      isSelected ? 'bg-red-500/20 text-red-300' : 'bg-zinc-800 text-zinc-500'
                    }`}>
                      {item.badge}
                    </span>
                  </div>
                  <span className="text-xs font-bold text-white flex items-center justify-between">
                    <span>{item.title}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-red-400" />}
                  </span>
                  <span className="text-[11px] text-zinc-400 mt-1 leading-snug">{item.desc}</span>
                </button>
              );
            })}
          </div>

          {/* Upscaling Engine Selector: Intel VSR / NVIDIA RTX VSR / WebGL2 FSR */}
          <div className="mt-3 pt-3 border-t border-zinc-800/80">
            <div className="text-xs font-bold text-zinc-200 mb-2 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>超解析度升頻引擎 (VSR / FSR)</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { id: 'off', title: '關閉 (原生)', desc: '零額外 GPU 負載' },
                { id: 'intel-vsr', title: 'Intel VSR', desc: 'Intel iGPU / Arc 硬體超解析度' },
                { id: 'nvidia-vsr', title: 'NVIDIA RTX VSR', desc: 'RTX 顯卡硬體 AI 超解析度' },
                { id: 'fsr', title: 'AMD / WebGL FSR', desc: '全顯卡通用 EASU+RCAS' }
              ].map((eng) => {
                const active = upscaleEngine === eng.id;
                return (
                  <button
                    key={eng.id}
                    type="button"
                    onClick={() => handleUpdateGpuOption('upscaleEngine', eng.id)}
                    aria-pressed={active}
                    className={`text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      active
                        ? 'bg-amber-950/35 border-amber-500/70 text-white'
                        : 'bg-zinc-800/40 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    <div className="text-xs font-bold flex items-center justify-between">
                      <span>{eng.title}</span>
                      {active && <Check className="w-3.5 h-3.5 text-amber-400" />}
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-0.5 leading-snug">{eng.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
            <button
              type="button"
              onClick={() => handleUpdateGpuOption('enableUpscale', !enableUpscale)}
              aria-pressed={enableUpscale}
              className={`text-left p-3 rounded-xl border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                enableUpscale ? 'bg-amber-950/30 border-amber-600/60' : 'bg-zinc-800/40 border-zinc-800'
              }`}
            >
              <span className="text-xs font-bold text-white flex items-center justify-between">
                <span className="flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5 text-amber-400" />{txt.upscaleTitle}</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${enableUpscale ? 'bg-amber-500/20 text-amber-300' : 'bg-zinc-800 text-zinc-500'}`}>
                  {enableUpscale ? 'ON' : 'OFF'}
                </span>
              </span>
              <span className="text-[11px] text-zinc-400 mt-1 block leading-snug">{txt.upscaleSubtitle}</span>
            </button>

            <button
              type="button"
              onClick={() => handleUpdateGpuOption('enableBackdropBlur', !enableBackdropBlur)}
              aria-pressed={enableBackdropBlur}
              className={`text-left p-3 rounded-xl border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                enableBackdropBlur ? 'bg-sky-950/30 border-sky-600/60' : 'bg-zinc-800/40 border-zinc-800'
              }`}
            >
              <span className="text-xs font-bold text-white flex items-center justify-between">
                <span className="flex items-center gap-1.5"><Sliders className="w-3.5 h-3.5 text-sky-400" />{txt.blurTitle}</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${enableBackdropBlur ? 'bg-sky-500/20 text-sky-300' : 'bg-zinc-800 text-zinc-500'}`}>
                  {enableBackdropBlur ? 'ON' : 'OFF'}
                </span>
              </span>
              <span className="text-[11px] text-zinc-400 mt-1 block leading-snug">{txt.blurSubtitle}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
            {[
              { id: 'igpu', title: '⚡ iGPU 雙線性 (Bilinear)', sub: '0% 3D 著色，純 QuickSync 硬體解碼，省電不卡' },
              { id: 'high-quality', title: '🎬 高畫質 Spline36 (進階)', sub: 'gpu-next 渲染與重取樣，適合獨立顯卡' }
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleUpdateGpuOption('mpvProfile', item.id)}
                aria-pressed={mpvProfile === item.id}
                className={`text-left p-3 rounded-xl border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                  mpvProfile === item.id
                    ? 'bg-red-950/40 border-red-500 ring-1 ring-red-500/70 text-white'
                    : 'bg-zinc-800/40 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                <span className="text-xs font-bold text-white flex items-center justify-between">
                  <span>{item.title}</span>
                  {mpvProfile === item.id && <Check className="w-3.5 h-3.5 text-red-400" />}
                </span>
                <span className="text-[11px] text-zinc-400 mt-1 block leading-snug">{item.sub}</span>
              </button>
            ))}
          </div>

          <div className="mt-3 p-2.5 rounded-xl bg-zinc-800/60 border border-zinc-700/60 text-[11px] text-zinc-300 flex items-center justify-between gap-2 flex-wrap">
            <span className="flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <span>{txt.restartNotice}</span>
            </span>
            {gpuRestartNeeded && typeof window !== 'undefined' && window.aniflixDesktop?.desktop?.relaunch && (
              <button
                type="button"
                onClick={() => window.aniflixDesktop.desktop.relaunch()}
                className="px-2.5 py-1 rounded-lg bg-[#E50914] hover:bg-red-700 text-white font-bold text-[11px] transition-colors cursor-pointer shrink-0"
              >
                立即重啟套用
              </button>
            )}
          </div>
        </Card>
        )}

        {/* Plugin status / installer */}
        <Card>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h4 className="text-sm font-bold text-white">{txt.pluginsTitle}</h4>
              <p className="text-xs text-zinc-400 mt-0.5">{txt.pluginsSubtitle}</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={fetchEnvStatus}
                disabled={isLoadingEnv}
                className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700 text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                title="重新整理狀態"
                aria-label="重新整理組件狀態"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingEnv ? 'animate-spin' : ''}`} />
              </button>
              <button
                onClick={handleUpdatePlugins}
                disabled={isUpdating || isRemoving}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-400 hover:text-emerald-300 border border-zinc-700 text-xs font-bold transition-colors disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isUpdating ? 'animate-spin' : ''}`} />
                <span>{txt.updateAll}</span>
              </button>
              <button
                onClick={handleRemovePlugins}
                disabled={isRemoving || isUpdating}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-red-400 border border-zinc-700 text-xs font-bold transition-colors disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                title="移除或清理選配外掛"
              >
                <Trash2 className={`w-3.5 h-3.5 ${isRemoving ? 'animate-spin' : ''}`} />
                <span>{isRemoving ? '清理中...' : '移除/清理外掛'}</span>
              </button>
            </div>
          </div>

          {envStatus?.isContainer && (
            <div className="mt-3 bg-sky-950/40 border border-sky-600/50 rounded-2xl p-3.5 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-sky-500/20 text-sky-400 flex items-center justify-center font-bold text-base shrink-0">
                  🐳
                </div>
                <div>
                  <span className="font-bold text-sky-300 block">Docker 容器環境化運行 ({envStatus.containerType || 'Linux Alpine / Synology NAS'})</span>
                  <p className="text-[11px] text-zinc-300 mt-0.5">影音解碼組件 (ffmpeg, yt-dlp, aria2) 均已由 Docker 容器內置就緒，無需另行安裝。</p>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
            {envStatus?.tools && Object.values(envStatus.tools)
              .filter((tool) => !(tool.desktopOnly && !isDesktopLocal))
              .map((tool) => (
                <div
                  key={tool.name}
                  className={`p-3 rounded-xl border flex items-center justify-between ${
                    tool.installed ? 'bg-zinc-900/80 border-emerald-800/40' : 'bg-zinc-900/50 border-zinc-800/80'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-xs text-white">{tool.name}</span>
                      <span className={`text-[10px] px-1.5 py-0.2 rounded font-semibold border ${
                        tool.installed
                          ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/40'
                          : 'bg-zinc-800 text-zinc-400 border-zinc-700/40'
                      }`}>
                        {tool.installed ? '已就緒' : '選配'}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400 truncate mt-0.5 font-mono">
                      {tool.installed ? (tool.version || 'Installed') : (tool.purpose || '未安裝（選配）')}
                    </p>
                  </div>
                  <div>
                    {tool.installed
                      ? <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                      : <span className="text-[10px] text-zinc-500 font-mono">選配</span>}
                  </div>
                </div>
              ))}
          </div>

          {envStatus && !envStatus.allInstalled && (
            <div className="mt-3 bg-zinc-900/90 border border-zinc-800 rounded-xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-5 h-5 text-emerald-400 shrink-0" />
                <div>
                  <h5 className="text-xs font-bold text-white flex items-center gap-2 flex-wrap">
                    <span>無須額外外掛即可直接觀看</span>
                    <span className="text-[10px] bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 px-1.5 py-0.2 rounded">內建播放器就緒</span>
                  </h5>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    AniFlix 內建原生 HTML5 串流核心，不需安裝任何外掛即可播放。若無使用外部 MPV 播放器或批次下載之需求，無需理會或安裝此處組件。
                  </p>
                </div>
              </div>
              <button
                onClick={handleInstallPlugins}
                disabled={isInstalling || isRemoving}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white border border-zinc-700 rounded-lg text-xs font-bold transition-colors disabled:opacity-50 shrink-0 self-end sm:self-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <DownloadCloud className="w-4 h-4 text-emerald-400" />
                <span>安裝選配外掛</span>
              </button>
            </div>
          )}

          <div className="pt-3 mt-3 border-t border-zinc-800 flex items-center justify-between gap-2 flex-wrap">
            <div>
              <span className="text-xs font-bold text-white block">AniFlix Application</span>
              <span className="text-[11px] text-zinc-400">
                Current version: v{appUpdateInfo?.currentVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.4.8')}
              </span>
            </div>
            <button
              onClick={handleCheckAppUpdate}
              disabled={isCheckingApp}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white rounded-lg text-xs font-bold border border-zinc-700 transition-colors disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <Sparkles className={`w-3.5 h-3.5 text-amber-400 ${isCheckingApp ? 'animate-spin' : ''}`} />
              <span>{isCheckingApp ? txt.checking : txt.checkUpdate}</span>
            </button>
          </div>

          {appUpdateInfo && (
            <div className={`mt-3 rounded-xl p-3.5 text-xs space-y-2 border ${
              appUpdateInfo.hasUpdate ? 'bg-amber-950/30 border-amber-500/40' : 'bg-zinc-900 border-zinc-700'
            }`}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  {appUpdateInfo.hasUpdate ? (
                    <span className="font-bold text-amber-400">Update Available: v{appUpdateInfo.latestVersion}</span>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <CheckCircle className="w-4 h-4 text-emerald-400" />
                      <span className="font-bold text-emerald-400">Up to date: v{appUpdateInfo.currentVersion}</span>
                    </div>
                  )}
                  {appUpdateInfo.connectedToGitHub && (
                    <span className="text-[10px] bg-zinc-800 text-zinc-400 px-1.5 py-0.5 rounded font-mono border border-zinc-700/60">
                      GitHub Connected
                    </span>
                  )}
                </div>
                {appUpdateInfo.releaseUrl && (
                  <a
                    href={appUpdateInfo.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300 font-semibold"
                  >
                    <span>View Release</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              <p className="text-zinc-300 text-[11px] whitespace-pre-wrap">{appUpdateInfo.releaseNotes}</p>
              {appUpdateInfo.checkedAt && (
                <p className="text-[10px] text-zinc-500 font-mono">
                  Checked at {new Date(appUpdateInfo.checkedAt).toLocaleTimeString()}
                </p>
              )}
            </div>
          )}
        </Card>

        {/* PowerShell deployment snippets: server-host only, hidden in local desktop mode. */}
        {!isDesktopLocal && (
        <div
          ref={powershellSectionRef}
          id="powershell-deployment-section"
          className={`bg-zinc-900/80 border rounded-2xl p-4 transition-all duration-500 ${
            isHighlightingPs ? 'border-sky-500 ring-2 ring-sky-400/80 shadow-lg shadow-sky-500/20' : 'border-zinc-800'
          }`}
        >
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <Terminal className="w-4 h-4 text-sky-400" />
                <span>PowerShell Docker 部署工作站 (Windows PowerShell)</span>
              </h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                在 Windows PowerShell 中直接執行以下指令進行容器啟動、管理與組件更新。
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopyText('powershell -ExecutionPolicy Bypass -File .\\scripts\\deploy-docker.ps1', 'deploy-script')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold shadow-md shadow-sky-600/30 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
            >
              {copiedCmd === 'deploy-script' ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Terminal className="w-3.5 h-3.5" />}
              <span>{copiedCmd === 'deploy-script' ? '已複製執行指令！' : '複製一鍵部署腳本 (deploy-docker.ps1)'}</span>
            </button>
          </div>

          <div className="space-y-3 mt-3">
            {[
              {
                id: 'docker-run',
                title: '1. 一鍵 Docker Run 啟動指令 (PowerShell 反引號 ` 換行語法)',
                code: 'docker run -d --name aniflix `\n  -p 3000:3000 `\n  -v ${PWD}/data:/data `\n  -v ${PWD}/downloads:/downloads `\n  --restart unless-stopped `\n  ghcr.io/atszl/aniflix:latest'
              },
              {
                id: 'docker-compose',
                title: '2. Docker Compose 部署 (PowerShell)',
                code: 'docker compose pull; docker compose up -d'
              },
              {
                id: 'docker-update',
                title: '3. 更新容器內部影音組件 (PowerShell)',
                code: 'docker exec -it aniflix yt-dlp -U'
              }
            ].map((snippet) => (
              <div key={snippet.id} className="p-3.5 rounded-xl bg-black/60 border border-zinc-800">
                <div className="flex items-center justify-between mb-2 gap-2">
                  <span className="text-xs font-bold text-zinc-300">{snippet.title}</span>
                  <button
                    type="button"
                    onClick={() => handleCopyText(snippet.code, snippet.id)}
                    className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold shrink-0"
                  >
                    {copiedCmd === snippet.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCmd === snippet.id ? '已複製！' : '複製指令'}</span>
                  </button>
                </div>
                <pre className="text-xs font-mono text-emerald-400 overflow-x-auto whitespace-pre p-2 bg-zinc-950/80 rounded border border-zinc-900">
                  {snippet.code}
                </pre>
              </div>
            ))}
          </div>
        </div>
        )}
      </div>
    </SettingsCategoryPane>
  );

  const renderDownloadsExtras = () => (
    <div className="space-y-3 mt-3">
      {/* Folder presets */}
      {folderPresets.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-zinc-400 font-medium">常用預設目錄：</span>
          {folderPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => updateSetting('downloadDir', preset.path)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                currentDownloadDir === preset.path
                  ? 'bg-red-950/60 border-red-600/70 text-red-300 font-bold'
                  : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 border-zinc-700/80'
              }`}
            >
              {preset.name}
            </button>
          ))}
        </div>
      )}

      <div
        id="folderSelectionNotice"
        role="status"
        aria-live="polite"
        className={`transition-all ${selectedFolderNotice ? 'opacity-100' : 'opacity-0 h-0 overflow-hidden m-0'}`}
      >
        {selectedFolderNotice && (
          <div className="text-xs font-mono font-bold text-emerald-400 bg-emerald-950/40 border border-emerald-600/50 px-3 py-1.5 rounded-xl">
            {selectedFolderNotice}
          </div>
        )}
      </div>

      {isDesktopLocal ? (
      <div className="flex flex-col sm:flex-row gap-2">
        <button
          type="button"
          onClick={handleSelectFolder}
          disabled={isPickingFolder}
          className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 rounded-xl text-xs font-semibold text-emerald-400 border border-zinc-700 flex items-center justify-center gap-1.5 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          <FolderPlus className={`w-4 h-4 ${isPickingFolder ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{isPickingFolder ? '選取中...' : '選擇下載資料夾'}</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenFolder && onOpenFolder(currentDownloadDir)}
          className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 rounded-xl text-xs font-semibold text-zinc-200 border border-zinc-700 flex items-center justify-center gap-1.5 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          <Folder className="w-4 h-4 text-amber-400" aria-hidden="true" />
          <span>{txt.openFolder}</span>
        </button>
      </div>
      ) : (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px] text-zinc-400 leading-relaxed">
          Web / 遠端模式：請直接輸入伺服器上的下載目錄路徑。原生資料夾選擇器只會在桌面本機後端模式開啟。
        </div>
      )}

      {/* Mobile / web downloads browser */}
      <div className="p-3.5 bg-zinc-900/60 border border-zinc-800 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
        <div className="text-zinc-400">
          <span className="text-zinc-200 font-bold block mb-0.5">行動裝置 / 網頁下載檔案管理</span>
          <span className="text-[11px] text-zinc-400">在 iOS / Android 或 Docker 網頁環境免接傳輸線，直接瀏覽、串流播放或保存已下載檔案。</span>
        </div>
        <button
          type="button"
          onClick={() => onOpenDownloadedFiles && onOpenDownloadedFiles()}
          className="px-3.5 py-2 bg-[#E50914]/20 hover:bg-[#E50914] text-[#E50914] hover:text-white border border-red-500/40 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center justify-center gap-1.5"
        >
          <Folder className="w-3.5 h-3.5" />
          <span>瀏覽已下載影片</span>
        </button>
      </div>

      {/* Cache management */}
      <div className="p-4 bg-zinc-900/80 border border-zinc-800 rounded-2xl space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-rose-500" />
            <span className="text-xs font-bold text-white uppercase tracking-wider">
              {currentLang === 'ja' ? 'メディア＆サムネイルキャッシュ管理' : currentLang.startsWith('zh') ? '本地暫存與快取管理 (Media & Thumbnail Cache)' : 'Media & Thumbnail Cache'}
            </span>
          </div>
          <span className="text-xs font-mono font-bold text-rose-400 bg-rose-950/60 px-2.5 py-0.5 rounded-full border border-rose-500/30">
            {cacheStats.totalMb} MB
          </span>
        </div>

        <p className="text-[11px] text-zinc-400">
          {currentLang === 'ja'
            ? '再生済みのHLS動画フラグメントとアニメ表紙画像をPC/ブラウザにキャッシュし、次回以降の読み込みを0秒高速化します。'
            : currentLang.startsWith('zh')
              ? '已播放的 HLS 影片分段與動漫封面縮圖會自動持久化快取於本地磁碟與瀏覽器，重播或往回拖拉進度條 0 秒秒開，大幅節省頻寬。'
              : 'Played HLS video segments and cover thumbnails are cached locally on disk and browser storage for instant zero-buffer seeking and offline speed.'}
        </p>

        {cacheClearNotice && (
          <div className="text-xs font-bold text-emerald-400 bg-emerald-950/40 border border-emerald-500/40 px-3 py-1.5 rounded-xl">
            {cacheClearNotice}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <div className="bg-zinc-950/60 p-2.5 rounded-xl border border-zinc-800/80 flex items-center justify-between">
            <div>
              <span className="text-zinc-300 font-semibold block">🎬 影片分段快取</span>
              <span className="text-[10px] text-zinc-500 font-mono">{cacheStats.videoCount} 個分段檔案 ({cacheStats.videoMb} MB)</span>
            </div>
            <button
              type="button"
              disabled={isClearingCache || cacheStats.videoCount === 0}
              onClick={() => handleClearCache('video')}
              className="px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white rounded-lg text-[11px] font-semibold border border-zinc-700 transition-all disabled:opacity-40"
            >
              清理
            </button>
          </div>

          <div className="bg-zinc-950/60 p-2.5 rounded-xl border border-zinc-800/80 flex items-center justify-between">
            <div>
              <span className="text-zinc-300 font-semibold block">🖼️ 封面縮圖快取</span>
              <span className="text-[10px] text-zinc-500 font-mono">{cacheStats.imageCount} 張圖片 ({cacheStats.imageMb} MB)</span>
            </div>
            <button
              type="button"
              disabled={isClearingCache || (cacheStats.imageCount === 0 && cacheStats.imageMb === 0)}
              onClick={() => handleClearCache('image')}
              className="px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white rounded-lg text-[11px] font-semibold border border-zinc-700 transition-all disabled:opacity-40"
            >
              清理
            </button>
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            disabled={isClearingCache || (cacheStats.videoCount === 0 && cacheStats.imageCount === 0)}
            onClick={() => handleClearCache('all')}
            className="px-3 py-1.5 bg-rose-950/50 hover:bg-rose-900/70 text-rose-300 hover:text-white border border-rose-800/50 rounded-xl text-xs font-bold transition-all disabled:opacity-40 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isClearingCache ? 'animate-spin' : ''}`} />
            <span>{isClearingCache ? '清理中...' : '清空所有快取'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  const renderBackupPane = () => (
    <SettingsCategoryPane
      id="backup"
      title={lang === 'en' ? 'Backup & Shortcuts' : '備份與快捷鍵'}
      description="使用者資料備份、設定匯出匯入與鍵盤快捷鍵說明。"
      icon={Archive}
      fields={[]}
    >
      <div className="space-y-3">
        <Card>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h4 className="text-sm font-bold text-white">{txt.backupTitle}</h4>
              <p className="text-xs text-zinc-400 mt-0.5">{txt.backupSubtitle}</p>
            </div>
            {backupStatus && (
              <div className={`p-2 rounded-xl border text-xs flex items-center gap-2 ${
                backupStatus.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300'
                  : 'bg-red-950/40 border-red-700/50 text-red-300'
              }`}>
                {backupStatus.type === 'success'
                  ? <CheckCircle className="w-4 h-4 shrink-0 text-emerald-400" />
                  : <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />}
                <span>{backupStatus.message}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-3">
            <button
              type="button"
              onClick={() => handleExport('json')}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all"
            >
              <FileCode className="w-4 h-4 text-emerald-400" />
              <span>{txt.exportJson}</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('xml')}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all"
            >
              <FileText className="w-4 h-4 text-amber-400" />
              <span>{txt.exportXml}</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all"
            >
              <Database className="w-4 h-4 text-sky-400" />
              <span>{txt.exportCsv}</span>
            </button>
          </div>

          <input
            id="settings-backup-file-import"
            name="backupFile"
            type="file"
            ref={fileImportRef}
            onChange={handleFileImport}
            accept=".json,.xml"
            aria-label="匯入備份檔案"
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileImportRef.current?.click()}
            className="w-full mt-2.5 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white shadow-lg transition-all"
          >
            <UploadCloud className="w-4 h-4" />
            <span>{txt.importBackup}</span>
          </button>
        </Card>

        {/* Settings-only export / import */}
        <Card>
          <span className="text-xs font-bold uppercase tracking-wider text-zinc-300 flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#E50914]" />
            設定匯出與匯入 (Settings JSON)
          </span>
          <p className="text-[11px] text-zinc-400 mt-1.5">
            僅匯出 / 匯入 63 項應用程式設定，方便在同一帳號的多台裝置間同步或備份調校結果。
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
            <button
              type="button"
              onClick={handleExportSettings}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all"
            >
              <DownloadCloud className="w-4 h-4 text-emerald-400" />
              <span>{txt.exportSettings}</span>
            </button>
            <input
              id="settings-json-import"
              type="file"
              ref={settingsImportRef}
              onChange={handleImportSettingsFile}
              accept=".json,application/json"
              aria-label="匯入設定 JSON"
              className="hidden"
            />
            <button
              type="button"
              onClick={() => settingsImportRef.current?.click()}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all"
            >
              <UploadCloud className="w-4 h-4 text-indigo-400" />
              <span>{txt.importSettings}</span>
            </button>
          </div>
        </Card>

        {/* Keyboard shortcuts */}
        <Card>
          <div className="flex items-center gap-2 border-b border-zinc-800 pb-2.5">
            <Keyboard className="w-4 h-4 text-red-500" />
            <h4 className="text-xs font-bold text-white uppercase tracking-wider">🎬 播放器控制快捷鍵 (Video Player Shortcuts)</h4>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2.5">
            {[
              { keys: ['Space', 'K'], desc: '播放 / 暫停影片' },
              { keys: ['←', 'J'], desc: '快退 5 秒 / 10 秒' },
              { keys: ['→', 'L'], desc: '快進 5 秒 / 10 秒' },
              { keys: ['↑'], desc: '音量增加 5%' },
              { keys: ['↓'], desc: '音量降低 5%' },
              { keys: ['M'], desc: '靜音 / 取消靜音' },
              { keys: ['F'], desc: '切換全螢幕模式' },
              { keys: ['S'], desc: '跳過片頭 OP / 片尾 ED' },
              { keys: ['C'], desc: '切換字幕軌道 / 關閉字幕' },
              { keys: ['D'], desc: '開啟 / 關閉專業除錯面板' },
              { keys: ['Esc'], desc: '關閉選單、退出全螢幕或關閉播放器' }
            ].map((item, idx) => (
              <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-zinc-800/60 border border-zinc-800 hover:border-zinc-700 transition-colors">
                <span className="text-xs text-zinc-300 font-medium">{item.desc}</span>
                <div className="flex items-center gap-1 shrink-0 ml-3">
                  {item.keys.map((k, ki) => (
                    <kbd key={ki} className="px-2 py-0.5 rounded-md bg-black/60 border border-zinc-700 text-zinc-200 font-mono text-[11px] shadow-sm font-bold">
                      {k}
                    </kbd>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 border-b border-zinc-800 pb-2.5 mt-4">
            <Sliders className="w-4 h-4 text-indigo-400" />
            <h4 className="text-xs font-bold text-white uppercase tracking-wider">🖥️ 頁面導航與全域快捷鍵 (Page & Global)</h4>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2.5">
            {[
              { keys: ['/', 'Ctrl + K'], desc: '快速聚焦頂部搜尋欄' },
              { keys: ['Ctrl + +'], desc: '介面放大縮放' },
              { keys: ['Ctrl + -'], desc: '介面縮小縮放' },
              { keys: ['Ctrl + 0'], desc: '重設介面縮放為 100%' },
              { keys: ['T'], desc: '切換深色 / 淺色外觀主題' },
              { keys: ['Esc'], desc: '關閉彈出視窗或對話框' },
              { keys: ['F5', 'Ctrl + R'], desc: '重新整理頁面與目錄' }
            ].map((item, idx) => (
              <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-zinc-800/60 border border-zinc-800 hover:border-zinc-700 transition-colors">
                <span className="text-xs text-zinc-300 font-medium">{item.desc}</span>
                <div className="flex items-center gap-1 shrink-0 ml-3">
                  {item.keys.map((k, ki) => (
                    <kbd key={ki} className="px-2 py-0.5 rounded-md bg-black/60 border border-zinc-700 text-zinc-200 font-mono text-[11px] shadow-sm font-bold">
                      {k}
                    </kbd>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </SettingsCategoryPane>
  );

  const renderSearchPane = () => (
    <SettingsCategoryPane
      id={activeCategory}
      title={`搜尋結果：「${search.trim()}」`}
      description={`找到 ${searchResults?.length || 0} 項設定`}
      icon={Search}
      fields={searchResults || []}
      onChange={updateSetting}
      onPickPath={handlePickPath}
      lang={lang}
      searchMode
      emptyMessage={
        hiddenSettingCount > 0
          ? `沒有符合的設定；此模式已隱藏 ${hiddenSettingCount} 項桌面版/本機後端設定。`
          : '沒有符合的設定，試試其他關鍵字。'
      }
    />
  );

  const renderCategoryPane = () => {
    if (search.trim()) return renderSearchPane();
    if (activeCategory === 'content-safety') return renderContentSafetyPane();
    if (activeCategory === 'system') return renderSystemPane();
    if (activeCategory === 'backup') return renderBackupPane();

    const hiddenLabels = hiddenInActiveCategory.map(key => SETTING_META[key]?.label || key);
    const envHint = activeCategory === 'storage'
      ? '（主機端：ANIFLIX_IMAGE_CACHE_BYTES / ANIFLIX_METADATA_TTL_HOURS / ANIFLIX_CACHE_DIR）'
      : activeCategory === 'network'
        ? '（主機端：ANIFLIX_PROXY_URL / ANIFLIX_ENABLE_DOH）'
        : '';
    const notice = hiddenLabels.length > 0
      ? (lang === 'en'
        ? `${hiddenLabels.length} setting(s) are hidden in this mode: ${hiddenLabels.join(', ')}. ${envHint}`
        : `此模式已隱藏 ${hiddenLabels.length} 項：${hiddenLabels.join('、')}。${envHint}`)
      : null;

    const isDownloads = activeCategory === 'downloads';
    return (
      <SettingsCategoryPane
        id={activeCategory}
        title={lang === 'en' && activeCat.labelEn ? activeCat.labelEn : activeCat.label}
        description={activeCat.description}
        icon={ActiveIcon}
        fields={activeFields}
        notice={notice}
        onChange={updateSetting}
        onPickPath={handlePickPath}
        lang={lang}
      >
        {isDownloads ? renderDownloadsExtras() : null}
      </SettingsCategoryPane>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm"
      onMouseDown={(event) => { if (event.target === event.currentTarget) handleClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="w-[min(1180px,calc(100vw-0.75rem))] h-[min(820px,calc(100dvh-0.75rem))] max-h-[calc(100dvh-0.75rem)] max-w-full bg-[#141414] rounded-3xl border border-zinc-800 shadow-2xl text-zinc-100 flex flex-col overflow-hidden animate-in fade-in zoom-in-95"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-3 sm:px-5 py-3 border-b border-zinc-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Settings className="w-5 h-5 text-[#E50914] shrink-0" />
            <h2 id="settings-modal-title" className="text-sm sm:text-base font-bold text-white truncate">
              {txt.title}
            </h2>
            <span
              title={modeMeta.description}
              className={`hidden sm:inline-flex shrink-0 items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                modeMeta.tone === 'emerald'
                  ? 'bg-emerald-950/40 text-emerald-300 border-emerald-700/50'
                  : modeMeta.tone === 'purple'
                    ? 'bg-purple-950/40 text-purple-300 border-purple-700/50'
                    : modeMeta.tone === 'sky'
                      ? 'bg-sky-950/40 text-sky-300 border-sky-700/50'
                      : 'bg-zinc-800 text-zinc-400 border-zinc-700'
              }`}
            >
              {modeMeta.displayLabel}
            </span>
            {hiddenSettingCount > 0 && (
              <span className="hidden md:inline shrink-0 text-[10px] text-zinc-500">
                {lang === 'en' ? `Hidden: ${hiddenSettingCount}` : `已隱藏 ${hiddenSettingCount} 項`}
              </span>
            )}
            {savedFlash && (
              <span
                role="status"
                aria-live="polite"
                className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
              >
                {txt.saved}
              </span>
            )}
            {restartDirty && (
              <span className="hidden sm:inline shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-950/50 text-amber-300 border border-amber-700/50">
                {txt.restartHint}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-full hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
            aria-label={txt.close}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {hiddenSettingCount > 0 && (
          <div className="lg:hidden shrink-0 px-3 py-1.5 text-[10px] leading-relaxed text-zinc-400 bg-zinc-900/80 border-b border-zinc-800">
            <span className="font-bold text-zinc-300">{modeMeta.displayLabel}</span>
            {' · '}
            {lang === 'en'
              ? `${hiddenSettingCount} desktop-only settings are hidden in this mode.`
              : `此模式已隱藏 ${hiddenSettingCount} 項不適用設定。`}
          </div>
        )}

        {/* Two-column body */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
          <SettingsSidebar
            categories={visibleCategories}
            activeId={activeCategory}
            onSelect={(id) => {
              setSearch('');
              setActiveCategory(id);
            }}
            search={search}
            onSearchChange={setSearch}
            lang={lang}
            searchPlaceholder={txt.searchPlaceholder}
            counts={categoryCounts}
          />

          <div className="flex-1 min-w-0 flex flex-col min-h-0">
            {isLoadingSettings || resolvedRuntimeMode === RUNTIME_MODES.DETECTING ? (
              <div className="flex-1 flex items-center justify-center gap-2 text-zinc-400 text-xs">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>載入設定中…</span>
              </div>
            ) : (
              <>
                {loadError && (
                  <div className="mx-3 sm:mx-5 mt-3 p-2.5 rounded-xl bg-amber-950/40 border border-amber-700/50 text-amber-300 text-[11px] flex items-center gap-2 shrink-0">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{txt.loadFailed}</span>
                  </div>
                )}
                {renderCategoryPane()}
              </>
            )}

            {/* Footer */}
            <div className="settings-safe-footer shrink-0 border-t border-zinc-800 px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11px] text-zinc-400 truncate">
                  {savedFlash ? <span className="text-emerald-400 font-bold">{txt.saved}</span> : txt.autoSave}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {resetConfirm ? (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-bold text-amber-300">
                      {resetConfirm === 'all' ? txt.confirmResetAll : txt.confirmResetCategory}
                    </span>
                    <button
                      type="button"
                      onClick={() => performReset(resetConfirm)}
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold transition-colors"
                    >
                      {txt.confirmYes}
                    </button>
                    <button
                      type="button"
                      onClick={() => setResetConfirm(null)}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold border border-zinc-700 transition-colors"
                    >
                      {txt.cancel}
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setResetConfirm('category')}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold border border-zinc-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                    >
                      {txt.resetCategory}
                    </button>
                    <button
                      type="button"
                      onClick={() => setResetConfirm('all')}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-red-300 text-xs font-bold border border-zinc-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    >
                      {txt.resetAll}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#B81D24] text-white text-xs font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  {txt.close}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Terminal Live Output Modal */}
      {showLogModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
          <div className="bg-[#141414] border border-zinc-700 rounded-2xl w-full max-w-xl p-5 shadow-2xl flex flex-col max-h-[80vh]">
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800 mb-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-emerald-400" />
                <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                  PowerShell Environment Console
                </h4>
              </div>
              <button
                onClick={() => setShowLogModal(false)}
                className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white"
                aria-label="關閉主控台"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <pre className="flex-1 bg-black/80 rounded-xl p-3.5 text-[11px] font-mono text-zinc-300 overflow-y-auto custom-scrollbar whitespace-pre-wrap leading-relaxed border border-zinc-800">
              {terminalLogs}
              <div ref={logBottomRef} />
            </pre>

            <div className="pt-3 flex flex-wrap items-center justify-end gap-2">
              <CopyButton text={envCommand} label="複製指令" />
              <CopyButton text={terminalLogs} label="複製日誌" />
              <button
                onClick={() => setShowLogModal(false)}
                className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold"
              >
                Close Console
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

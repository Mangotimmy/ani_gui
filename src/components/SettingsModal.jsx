// src/components/SettingsModal.jsx - Settings & Universal Plugin Environment Manager
import React, { useState, useEffect, useRef } from 'react';
import { 
  X, Settings, Folder, FolderPlus, Check, Terminal, Wrench, RefreshCw, 
  DownloadCloud, AlertTriangle, CheckCircle, ExternalLink, Sparkles, Trash2,
  Shield, ShieldAlert, ShieldCheck, Database, FileText, UploadCloud, FileCode,
  Cpu, Zap, Gauge, Monitor, Sliders, Server, Layers, Copy, Smartphone, Network, Activity, Keyboard
} from 'lucide-react';
import { 
  collectUserData, exportToXml, exportToCsv, downloadBackupFile, 
  restoreFromJson, restoreFromXml 
} from '../utils/dataExport.js';
import { getPlatformInfo } from '../utils/platform.js';
import BentoGrid from './animata/BentoGrid.jsx';

const I18N = {
  'zh-TW': {
    title: '系統設定與環境管理',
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
    saved: '已儲存！',
    close: '關閉',
    openFolder: '開啟資料夾',
    gpuTitle: 'GPU 效能配置 (Performance Profile)',
    gpuDesc: '針對筆記型電腦與迷你主機之內顯 (Intel Iris Xe / Arc / UHD / AMD Radeon) 提供專門省電與效能優化。',
    gpuIgpu: '⚡ 內顯極限省電 (Intel QuickSync / AMD iGPU - 最低 3D 負載)',
    gpuStandard: '🚀 標準硬體加速 (Direct3D 11 / 獨立顯卡)',
    gpuSoftware: '💻 純 CPU 軟體相容模式 (停用 GPU)',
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
    mpvIgpu: '⚡ iGPU 雙線性 (Bilinear - 0% 3D 著色，純硬體解碼)',
    mpvHigh: '🎬 高畫質 Spline36 著色 (GPU 運算較高)',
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
    importFailed: '匯入失敗：請確認檔案是否為有效的 AniFlix JSON 或 XML 備份。',
  },
  'zh-CN': {
    title: '系统设置与环境管理',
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
    saved: '已保存！',
    close: '关闭',
    openFolder: '打开文件夹',
    gpuTitle: 'GPU 性能配置 (Performance Profile)',
    gpuDesc: '针对笔记本与迷你主机核心显卡 (Intel Iris Xe / Arc / UHD / AMD Radeon) 提供专门省电与性能优化。',
    gpuIgpu: '⚡ 核显极限省电 (Intel QuickSync / AMD iGPU - 最低 3D 负载)',
    gpuStandard: '🚀 标准硬件加速 (Direct3D 11 / 独立显卡)',
    gpuSoftware: '💻 纯 CPU 软件兼容模式 (停用 GPU)',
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
    mpvIgpu: '⚡ iGPU 双线性 (Bilinear - 0% 3D 着色，纯硬件解码)',
    mpvHigh: '🎬 高画质 Spline36 着色 (GPU 计算较高)',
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
    importFailed: '导入失败：请确认文件是否为有效的 AniFlix JSON 或 XML 备份。',
  },
  'ja': {
    title: '設定と動作環境',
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
    saved: '保存完了！',
    close: '閉じる',
    openFolder: 'フォルダを開く',
    gpuTitle: 'GPU パフォーマンスモード',
    gpuDesc: '内蔵GPU（Intel Iris Xe / Arc / AMD Radeon）に特化した省電力・低負荷プロファイル。',
    gpuIgpu: '⚡ 内蔵GPU省電力 (Intel QuickSync / AMD iGPU - 3D負荷極小)',
    gpuStandard: '🚀 標準ハードウェア加速 (Direct3D 11 / 独立GPU)',
    gpuSoftware: '💻 ソフトウェア互換モード (CPUのみ)',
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
    mpvIgpu: '⚡ iGPU バイリニア (低負荷・純ハードウェアデコード)',
    mpvHigh: '🎬 高画質 Spline36 (GPU負荷高)',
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
    importFailed: '復元失敗：有効な AniFlix JSON または XML ファイルを指定してください。',
  },
  'en': {
    title: 'Settings & Environment',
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
    saved: 'Saved!',
    close: 'Close',
    openFolder: 'Open',
    gpuTitle: 'GPU Performance Profile',
    gpuDesc: 'Optimized profiles for laptops and mini PCs running integrated GPUs (Intel Iris Xe, Arc, AMD Radeon).',
    gpuIgpu: '⚡ iGPU Low-Power (Intel QuickSync / AMD iGPU - Minimized 3D Load)',
    gpuStandard: '🚀 Standard Hardware Acceleration (Direct3D 11 / Dedicated GPU)',
    gpuSoftware: '💻 CPU Software Compatibility (GPU Disabled)',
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
    mpvIgpu: '⚡ iGPU Bilinear (0% 3D shader load, pure HW decode)',
    mpvHigh: '🎬 High Quality Spline36 (Demanding)',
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
    importFailed: 'Restore failed: Please check if the file is a valid AniFlix JSON or XML backup.',
  }
};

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
  trendingCount = 0,
  activeDownloadsCount = 0
}) {
  const txt = I18N[currentLang] || I18N['zh-TW'];
  const [activeTab, setActiveTab] = useState(initialTab || 'content'); // 'content' | 'architecture' | 'gpu' | 'plugins' | 'downloads' | 'backup' | 'keyboard'
  const [downloadDir, setDownloadDir] = useState(currentDir || '');
  const [saved, setSaved] = useState(false);
  const [bahamutCookie, setBahamutCookie] = useState('');
  const [bahamutSaved, setBahamutSaved] = useState(false);
  const [enabledSources, setEnabledSources] = useState({
    anime1: true,
    '5dm': true,
    bahamut: false,
    hianime: true,
    allanime: true,
    gogoanime: true,
    framextv: true,
    webembed: true
  });
  const [enableWebEmbedFallback, setEnableWebEmbedFallback] = useState(true);
  const [customEmbedTemplate, setCustomEmbedTemplate] = useState('');
  const [sourceSettingsSaved, setSourceSettingsSaved] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/settings')
      .then(r => r.json())
      .then(d => {
        if (d?.success) {
          if (typeof d.bahamutCookie === 'string') setBahamutCookie(d.bahamutCookie);
          if (d.enabledSources && typeof d.enabledSources === 'object') {
            setEnabledSources(prev => ({ ...prev, ...d.enabledSources }));
          }
          if (typeof d.enableWebEmbedFallback === 'boolean') {
            setEnableWebEmbedFallback(d.enableWebEmbedFallback);
          }
          if (typeof d.customEmbedTemplate === 'string') {
            setCustomEmbedTemplate(d.customEmbedTemplate);
          }
        }
      })
      .catch(() => {});
  }, [isOpen]);

  const handleSaveSourceSettings = async (patch = {}) => {
    const nextEnabled = patch.enabledSources || enabledSources;
    const nextFallback = patch.enableWebEmbedFallback !== undefined ? patch.enableWebEmbedFallback : enableWebEmbedFallback;
    const nextTemplate = patch.customEmbedTemplate !== undefined ? patch.customEmbedTemplate : customEmbedTemplate;
    setEnabledSources(nextEnabled);
    setEnableWebEmbedFallback(nextFallback);
    setCustomEmbedTemplate(nextTemplate);
    try {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabledSources: nextEnabled,
          enableWebEmbedFallback: nextFallback,
          customEmbedTemplate: nextTemplate
        })
      });
      setSourceSettingsSaved(true);
      setTimeout(() => setSourceSettingsSaved(false), 1600);
    } catch {}
  };

  const handleSaveBahamutCookie = async (val = bahamutCookie) => {
    try {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bahamutCookie: val })
      });
      setBahamutCookie(val);
      setBahamutSaved(true);
      setTimeout(() => setBahamutSaved(false), 1800);
    } catch {}
  };

  const platformInfo = getPlatformInfo();
  const [sysInfo, setSysInfo] = useState(null);
  const [folderPresets, setFolderPresets] = useState([]);
  const [isPickingFolder, setIsPickingFolder] = useState(false);

  // Electron desktop environment check (GPU tab is only available in Electron)
  const isElectron = platformInfo.isElectron || Boolean(sysInfo?.isElectron);

  const [cacheStats, setCacheStats] = useState({ videoMb: 0, videoCount: 0, imageMb: 0, imageCount: 0, totalMb: 0 });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [cacheClearNotice, setCacheClearNotice] = useState('');

  const loadCacheStats = async () => {
    try {
      const res = await fetch('/api/cache/stats').then(r => r.json());
      if (res.success && res.stats) setCacheStats(res.stats);
    } catch {}
  };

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
        setCacheClearNotice(currentLang === 'ja' ? 'キャッシュを正常に削除しました！' : currentLang.startsWith('zh') ? '快取已成功清理！' : 'Cache cleared successfully!');
        setTimeout(() => setCacheClearNotice(''), 3000);
      }
    } catch (e) {
      console.warn('Failed to clear cache:', e);
    } finally {
      setIsClearingCache(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      const loadSysInfo = async () => {
        try {
          const [infoRes, presetsRes] = await Promise.all([
            fetch('/api/system/info').then(r => r.json()).catch(() => ({ success: false })),
            fetch('/api/system/folder-presets').then(r => r.json()).catch(() => ({ success: false }))
          ]);
          if (infoRes.success) setSysInfo(infoRes);
          if (presetsRes.success) setFolderPresets(presetsRes.presets || []);
        } catch (e) {
          console.warn('Failed to load system info in modal:', e);
        }
      };
      loadSysInfo();
      loadCacheStats();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isElectron && activeTab === 'gpu') {
      setActiveTab('content');
    }
  }, [isElectron, activeTab]);

  const [selectedFolderNotice, setSelectedFolderNotice] = useState('');

  const handleSelectFolder = async () => {
    setIsPickingFolder(true);
    setSelectedFolderNotice('');

    // 1. If running in Electron: Pure JavaScript Electron native dialog
    if (window.electronAPI?.selectFolder) {
      try {
        const folder = await window.electronAPI.selectFolder(downloadDir);
        if (folder) {
          setDownloadDir(folder);
          setSelectedFolderNotice(`🟢 已選定目錄：${folder}`);
          setTimeout(() => setSelectedFolderNotice(''), 4000);
        } else {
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

    // 2. If modern browser supports File System Access API (Chrome, Edge, Opera, Brave): Pure Client JS!
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await window.showDirectoryPicker();
        if (dirHandle && dirHandle.name) {
          // Resolve full disk path via pure JS backend resolver
          try {
            const res = await fetch('/api/system/resolve-folder-name', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ folderName: dirHandle.name, currentDir: downloadDir })
            });
            const data = await res.json();
            const targetPath = data.path || dirHandle.name;
            setDownloadDir(targetPath);
            setSelectedFolderNotice(`🟢 已選定目錄：${targetPath}`);
            setTimeout(() => setSelectedFolderNotice(''), 4000);
          } catch {
            setDownloadDir(dirHandle.name);
            setSelectedFolderNotice(`🟢 已選定資料夾：${dirHandle.name}`);
            setTimeout(() => setSelectedFolderNotice(''), 4000);
          }
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          // User clicked Cancel in browser folder picker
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

    // 3. Fallback for older browsers: Call backend with safe timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch('/api/system/select-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentDir: downloadDir }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (data.success && data.folder) {
        setDownloadDir(data.folder);
        setSelectedFolderNotice(`🟢 已選定目錄：${data.folder}`);
        setTimeout(() => setSelectedFolderNotice(''), 4000);
      } else if (data.cancelled) {
        setSelectedFolderNotice('ℹ️ 已取消選取');
        setTimeout(() => setSelectedFolderNotice(''), 2500);
      } else {
        setSelectedFolderNotice('ℹ️ 請從下方常用預設目錄選取，或直接輸入目標路徑');
        setTimeout(() => setSelectedFolderNotice(''), 3500);
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err?.name !== 'AbortError') {
        console.warn('Folder selection notice:', err?.message || err);
      }
      setSelectedFolderNotice('ℹ️ 請從下方常用預設目錄選取，或直接輸入目標路徑');
      setTimeout(() => setSelectedFolderNotice(''), 3500);
    } finally {
      setIsPickingFolder(false);
    }
  };

  const powershellSectionRef = useRef(null);
  const [isHighlightingPs, setIsHighlightingPs] = useState(false);

  const handleScrollToPowerShell = () => {
    setActiveTab('architecture');
    setTimeout(() => {
      if (powershellSectionRef.current) {
        powershellSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setIsHighlightingPs(true);
        setTimeout(() => setIsHighlightingPs(false), 2500);
      }
    }, 60);
  };

  useEffect(() => {
    if (isOpen && initialTab) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // GPU & Performance Profile states
  const [gpuProfile, setGpuProfile] = useState(gpuSettings?.gpuProfile || 'igpu');
  const [enableUpscale, setEnableUpscale] = useState(gpuSettings?.enableUpscale ?? false);
  const [enableBackdropBlur, setEnableBackdropBlur] = useState(gpuSettings?.enableBackdropBlur ?? false);
  const [mpvProfile, setMpvProfile] = useState(gpuSettings?.mpvProfile || 'igpu');
  const [gpuSavedNotice, setGpuSavedNotice] = useState(false);

  useEffect(() => {
    if (gpuSettings) {
      if (gpuSettings.gpuProfile) setGpuProfile(gpuSettings.gpuProfile);
      if (gpuSettings.enableUpscale !== undefined) setEnableUpscale(gpuSettings.enableUpscale);
      if (gpuSettings.enableBackdropBlur !== undefined) setEnableBackdropBlur(gpuSettings.enableBackdropBlur);
      if (gpuSettings.mpvProfile) setMpvProfile(gpuSettings.mpvProfile);
    }
  }, [gpuSettings]);

  const handleUpdateGpuOption = (key, value) => {
    const nextGpuProfile = key === 'gpuProfile' ? value : gpuProfile;
    const nextEnableUpscale = key === 'enableUpscale' ? value : enableUpscale;
    const nextEnableBackdropBlur = key === 'enableBackdropBlur' ? value : enableBackdropBlur;
    const nextMpvProfile = key === 'mpvProfile' ? value : mpvProfile;

    if (key === 'gpuProfile') setGpuProfile(value);
    if (key === 'enableUpscale') setEnableUpscale(value);
    if (key === 'enableBackdropBlur') setEnableBackdropBlur(value);
    if (key === 'mpvProfile') setMpvProfile(value);

    const updated = {
      gpuProfile: nextGpuProfile,
      enableUpscale: nextEnableUpscale,
      enableBackdropBlur: nextEnableBackdropBlur,
      mpvProfile: nextMpvProfile
    };

    onUpdateGpuSettings?.(updated);
    setGpuSavedNotice(true);
    setTimeout(() => setGpuSavedNotice(false), 2000);
  };

  // Backup & Export states
  const [backupStatus, setBackupStatus] = useState(null);
  const fileImportRef = useRef(null);

  const handleExport = (format) => {
    const data = collectUserData();
    const dateStr = new Date().toISOString().split('T')[0];
    if (format === 'json') {
      downloadBackupFile(JSON.stringify(data, null, 2), `aniflix_backup_${dateStr}.json`, 'application/json');
    } else if (format === 'xml') {
      const xml = exportToXml(data);
      downloadBackupFile(xml, `aniflix_backup_${dateStr}.xml`, 'application/xml');
    } else if (format === 'csv') {
      const csv = exportToCsv(data);
      downloadBackupFile(csv, `aniflix_library_${dateStr}.csv`, 'text/csv');
    }
  };

  const handleFileImport = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = event.target?.result;
        let ok = false;
        if (typeof content === 'string') {
          if (content.trim().startsWith('<')) {
            ok = restoreFromXml(content);
          } else {
            const parsed = JSON.parse(content);
            ok = restoreFromJson(parsed);
          }
        }
        if (ok) {
          setBackupStatus({ type: 'success', message: txt.importSuccess });
        } else {
          setBackupStatus({ type: 'error', message: txt.importFailed });
        }
      } catch (err) {
        setBackupStatus({ type: 'error', message: `${txt.importFailed} (${err.message})` });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Environment & Plugin states
  const [envStatus, setEnvStatus] = useState(null);
  const [isLoadingEnv, setIsLoadingEnv] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [terminalLogs, setTerminalLogs] = useState('');
  const [showLogModal, setShowLogModal] = useState(false);
  const [appUpdateInfo, setAppUpdateInfo] = useState(null);
  const [isCheckingApp, setIsCheckingApp] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState('');
  const [pingLatency, setPingLatency] = useState(null);
  const [isPinging, setIsPinging] = useState(false);

  const handleCopyText = (text, key) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedCmd(key);
      setTimeout(() => setCopiedCmd(''), 2500);
    }
  };

  const handlePing = async () => {
    setIsPinging(true);
    const start = performance.now();
    try {
      const res = await fetch('/api/trending?limit=1');
      if (res.ok) {
        const end = performance.now();
        setPingLatency(Math.round(end - start));
      } else {
        setPingLatency(-1);
      }
    } catch {
      setPingLatency(-1);
    } finally {
      setIsPinging(false);
    }
  };

  const [logConsoleNotice, setLogConsoleNotice] = useState('');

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

  const logBottomRef = useRef(null);

  // Fetch Environment Status
  const fetchEnvStatus = async () => {
    setIsLoadingEnv(true);
    try {
      const res = await fetch('/api/environment/status');
      const data = await res.json();
      if (data.success) {
        setEnvStatus(data);
      }
    } catch (err) {
      console.warn('Failed to fetch environment status:', err);
    } finally {
      setIsLoadingEnv(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchEnvStatus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (showLogModal && logBottomRef.current) {
      logBottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [terminalLogs, showLogModal]);

  if (!isOpen) return null;

  // Handle Update All Plugins via SSE
  const handleUpdatePlugins = () => {
    setIsUpdating(true);
    setTerminalLogs('Connecting to plugin updater...\n');
    setShowLogModal(true);

    const es = new EventSource('/api/environment/update/stream');

    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.text) {
          setTerminalLogs(prev => prev + d.text);
        }
        if (d.done) {
          es.close();
          setIsUpdating(false);
          fetchEnvStatus();
        }
      } catch {}
    };

    es.onerror = () => {
      es.close();
      setIsUpdating(false);
      setTerminalLogs(prev => prev + '\n[Stream closed or disconnected]\n');
      fetchEnvStatus();
    };
  };

  // Handle 1-Click Install via SSE
  const handleInstallPlugins = () => {
    setIsInstalling(true);
    setTerminalLogs('Starting automated Windows environment installer...\n');
    setShowLogModal(true);

    const es = new EventSource('/api/environment/install/stream');

    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.text) {
          setTerminalLogs(prev => prev + d.text);
        }
        if (d.done) {
          es.close();
          setIsInstalling(false);
          fetchEnvStatus();
        }
      } catch {}
    };

    es.onerror = () => {
      es.close();
      setIsInstalling(false);
      setTerminalLogs(prev => prev + '\n[Installer process finished]\n');
      fetchEnvStatus();
    };
  };

  // Handle Remove / Clean Up Plugins via SSE
  const handleRemovePlugins = () => {
    setIsRemoving(true);
    setTerminalLogs('Connecting to plugin cleaner...\n');
    setShowLogModal(true);

    const es = new EventSource('/api/environment/remove/stream');

    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.text) {
          setTerminalLogs(prev => prev + d.text);
        }
        if (d.done) {
          es.close();
          setIsRemoving(false);
          fetchEnvStatus();
        }
      } catch {}
    };

    es.onerror = () => {
      es.close();
      setIsRemoving(false);
      setTerminalLogs(prev => prev + '\n[Cleanup finished]\n');
      fetchEnvStatus();
    };
  };

  // Handle Check App Update
  const handleCheckAppUpdate = async () => {
    setIsCheckingApp(true);
    try {
      const res = await fetch('/api/app/check-update');
      const data = await res.json();
      if (data.success) {
        setAppUpdateInfo(data);
      }
    } catch {} finally {
      setIsCheckingApp(false);
    }
  };

  const handleSaveDownloads = (e) => {
    e.preventDefault();
    onSaveSettings({ downloadDir });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm cursor-pointer"
      onClick={onClose}
    >
      <div 
        className="w-full max-w-2xl bg-[#181818] rounded-3xl border border-zinc-800 shadow-2xl p-4 sm:p-6 text-zinc-100 animate-in fade-in zoom-in-95 cursor-default max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 sm:pb-4 border-b border-zinc-800 shrink-0">
          <div className="flex items-center gap-2.5">
            <Settings className="w-5 h-5 text-[#E50914]" />
            <h3 className="text-base sm:text-lg font-bold text-white">{txt.title}</h3>
          </div>
          <button 
            onClick={onClose} 
            className="p-1 rounded-full hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Selection (Horizontally scrollable on mobile) */}
        <div className="flex items-center gap-1.5 sm:gap-2 mt-3 sm:mt-4 border-b border-zinc-800 pb-3 overflow-x-auto no-scrollbar scroll-smooth flex-nowrap shrink-0">
          <button
            onClick={() => setActiveTab('content')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
              activeTab === 'content'
                ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>{txt.tabContent}</span>
          </button>

          <button
            onClick={() => setActiveTab('architecture')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
              activeTab === 'architecture'
                ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{(envStatus?.isContainer || serverInfo?.isContainer) ? (txt.tabArchitectureDocker || '組件管理與 Docker 環境') : txt.tabArchitecture}</span>
          </button>

          {/* Only render GPU & Performance profile tab in Electron Desktop app */}
          {isElectron && (
            <button
              onClick={() => setActiveTab('gpu')}
              className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
                activeTab === 'gpu'
                  ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                  : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>{txt.tabGpu}</span>
            </button>
          )}

          <button
            onClick={() => setActiveTab('plugins')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
              activeTab === 'plugins'
                ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>{txt.tabPlugins}</span>
          </button>

          <button
            onClick={() => setActiveTab('downloads')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
              activeTab === 'downloads'
                ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
            }`}
          >
            <Folder className="w-3.5 h-3.5" />
            <span>{txt.tabDownloads}</span>
          </button>

          <button
            onClick={() => setActiveTab('backup')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
              activeTab === 'backup'
                ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>{txt.tabBackup}</span>
          </button>

          <button
            onClick={() => setActiveTab('keyboard')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 whitespace-nowrap ${
              activeTab === 'keyboard'
                ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>{txt.tabKeyboard || '快捷鍵與控制'}</span>
          </button>
        </div>

        {/* Scrollable Tab Body Area */}
        <div className="flex-1 overflow-y-auto custom-scrollbar pr-1 mt-2">

        {/* Tab 0: Content & Safety Preferences */}
        {activeTab === 'content' && (
          <div className="mt-5 space-y-4">
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 shadow-inner space-y-4">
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
                    <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                      {txt.r18Subtitle}
                    </p>
                  </div>
                </div>

                {/* Modern iOS / Netflix Style Toggle Switch */}
                <button
                  type="button"
                  onClick={() => onToggleHideR18 && onToggleHideR18(!hideR18)}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none shadow-md ${
                    hideR18 ? 'bg-emerald-500' : 'bg-zinc-700'
                  }`}
                  role="switch"
                  aria-checked={hideR18}
                  title={hideR18 ? txt.toggleOn : txt.toggleOff}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                      hideR18 ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="pt-3 border-t border-zinc-800 text-xs text-zinc-400 space-y-2.5">
                <p className="leading-relaxed">{txt.r18Desc}</p>
                {!hideR18 && (
                  <div className="flex items-center gap-2.5 p-3 rounded-xl bg-amber-950/30 border border-amber-800/40 text-amber-300 text-xs">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
                    <span>{txt.r18Warning}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Streaming Sources Safety & Backup Web Embed Settings */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 space-y-4 shadow-inner">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <span>串流來源管理與 IP 安全保護</span>
                    {sourceSettingsSaved && (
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

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { id: 'anime1', label: 'Anime1', tag: '繁中' },
                  { id: '5dm', label: '5dm.dev', tag: '繁中 MP4' },
                  { id: 'hianime', label: 'HiAnime', tag: '國際 HLS' },
                  { id: 'allanime', label: 'Miruro', tag: 'ani-cli' },
                  { id: 'gogoanime', label: 'Gogoanime', tag: '雙語' },
                  { id: 'framextv', label: 'FramexTV', tag: '備用' },
                  { id: 'webembed', label: '備用網頁', tag: 'Embed' },
                  { id: 'bahamut', label: '動畫瘋 API', tag: 'IP 保護' }
                ].map(item => {
                  const isOn = Boolean(enabledSources[item.id]);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSaveSourceSettings({
                        enabledSources: { ...enabledSources, [item.id]: !isOn }
                      })}
                      className={`px-2.5 py-2 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-0.5 ${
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

              <div className="pt-3 border-t border-zinc-800/80 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-white">自動啟用備用網頁內嵌播放器 (Web Embed Fallback)</div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">當所有直接串流 (HLS / MP4) 失敗時，自動切換至內嵌網頁播放器繼續觀看。</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enableWebEmbedFallback}
                    onClick={() => handleSaveSourceSettings({ enableWebEmbedFallback: !enableWebEmbedFallback })}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                      enableWebEmbedFallback ? 'bg-emerald-500' : 'bg-zinc-700'
                    }`}
                  >
                    <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${enableWebEmbedFallback ? 'translate-x-5' : 'translate-x-0'}`} />
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-zinc-300">
                    自訂備用內嵌播放網址範本（選填，留空使用內建 VidLink 內嵌）
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={customEmbedTemplate}
                      onChange={(e) => setCustomEmbedTemplate(e.target.value)}
                      placeholder="例如：https://vidlink.pro/anime/{anilistId}/{episode}/{mode}"
                      className="flex-1 bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveSourceSettings({ customEmbedTemplate })}
                      className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold border border-zinc-700 transition-colors cursor-pointer shrink-0"
                    >
                      儲存範本
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Optional Bahamut (ani.gamer.com.tw) VIP Cookie Setting */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 space-y-3 shadow-inner">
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
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={bahamutCookie}
                  onChange={(e) => setBahamutCookie(e.target.value)}
                  placeholder="貼上 BAHAENUR 值或完整 Cookie 字串..."
                  autoComplete="off"
                  className="flex-1 bg-zinc-950 border border-zinc-700/80 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
                />
                <div className="flex gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleSaveBahamutCookie(bahamutCookie)}
                    className="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold transition-colors cursor-pointer"
                  >
                    {bahamutSaved ? '已儲存 ✓' : '儲存 Cookie'}
                  </button>
                  {bahamutCookie && (
                    <button
                      type="button"
                      onClick={() => handleSaveBahamutCookie('')}
                      className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-semibold border border-zinc-700 transition-colors cursor-pointer"
                    >
                      清除
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab 0.2: Connection & Environment Architecture (Docker vs PC App) */}
        {activeTab === 'architecture' && (
          <div className="mt-5 space-y-4">
            {/* Animata BentoGrid Dashboard embedded directly in Settings */}
            <BentoGrid
              compact={true}
              isContainer={envStatus?.isContainer ?? serverInfo?.isContainer}
              containerType={(envStatus?.platform || serverInfo?.platform) === 'linux' ? 'Linux Alpine / Synology NAS' : 'Windows Host'}
              onScrollToPowerShell={handleScrollToPowerShell}
              currentLang={currentLang}
              trendingCount={trendingCount}
              activeDownloadsCount={activeDownloadsCount}
            />

            {/* 1. Header & Live Environment Status */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 shadow-inner space-y-4">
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
                        {envStatus?.isContainer ? '🐳 Docker 容器化伺服器環境' : '💻 PC 本地桌面客戶端 (App) 環境'}
                      </h4>
                      <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                        envStatus?.isContainer
                          ? 'bg-sky-900/40 border-sky-600/50 text-sky-300'
                          : 'bg-purple-900/40 border-purple-600/50 text-purple-300'
                      }`}>
                        {envStatus?.isContainer ? 'Docker Server' : 'PC Desktop App'}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                      {envStatus?.isContainer 
                        ? '伺服器端正運行於 Docker 容器中 (Synology NAS / Linux)。負責影音抓取、轉發串流與批次下載。' 
                        : '本機桌面環境運行中。具備本地 Direct3D 11 / Intel QuickSync 硬體加速、MPV 外顯著色器與本機 Scoop 依賴。'}
                    </p>
                  </div>
                </div>

                {/* Live Ping Test Button */}
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={handlePing}
                    disabled={isPinging}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 text-xs font-bold transition-all motion-safe:active:scale-[0.96]"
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

                  {/* Open DevTools Log Console button */}
                  <button
                    type="button"
                    onClick={handleOpenLogConsole}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 text-xs font-bold transition-all motion-safe:active:scale-[0.96] cursor-pointer"
                    title="開啟開發人員除錯控制台 (F12 / Ctrl+Shift+I)"
                  >
                    <Terminal className="w-3.5 h-3.5 text-sky-400" />
                    <span>開啟除錯主控台 (F12)</span>
                  </button>

                  {logConsoleNotice && (
                    <span className="text-xs text-sky-300 font-bold bg-sky-950/60 border border-sky-800/50 px-2.5 py-1 rounded-lg animate-in fade-in">
                      {logConsoleNotice}
                    </span>
                  )}
                </div>
              </div>

              {/* 2. Interactive Topology Visualizer (Matching Hand-Drawn Diagrams) */}
              <div className="pt-3 border-t border-zinc-800 space-y-3">
                <span className="text-xs font-bold text-zinc-300 block">
                  🌐 系統連線與權責拓撲架構圖 (System Architecture Topology)
                </span>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Left Box: Client Access Modes */}
                  <div className="p-4 rounded-xl bg-zinc-950/80 border border-zinc-800 space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-zinc-200 pb-1 border-b border-zinc-800/80">
                      <span className="flex items-center gap-1.5">
                        <Smartphone className="w-4 h-4 text-sky-400" />
                        <span>多終端連線 (Clients)</span>
                      </span>
                      <span className="text-[10px] text-zinc-500 font-mono">Mobile / PC</span>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-between">
                        <div>
                          <span className="font-bold text-white block">📱 Mobile (iOS / Android)</span>
                          <span className="text-[11px] text-zinc-400">行動端手勢快進 (±10s) • 縮圖預覽 • 支援外部 VLC / Infuse 播放</span>
                        </div>
                        <span className="text-[10px] font-bold text-sky-400 bg-sky-950/60 px-2 py-0.5 rounded border border-sky-800/40 shrink-0">
                          Web / HLS
                        </span>
                      </div>

                      <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-between">
                        <div>
                          <span className="font-bold text-white block">💻 PC 瀏覽器 (Web Client)</span>
                          <span className="text-[11px] text-zinc-400">直接連線 Docker 伺服器 • 跨網域存取與遠端管理</span>
                        </div>
                        <span className="text-[10px] font-bold text-purple-400 bg-purple-950/60 px-2 py-0.5 rounded border border-purple-800/40 shrink-0">
                          Port 3000
                        </span>
                      </div>

                      <div className="p-2.5 rounded-lg bg-purple-950/30 border border-purple-800/40 flex items-center justify-between">
                        <div>
                          <span className="font-bold text-purple-200 block">🖥️ PC 桌面端 (Electron App)</span>
                          <span className="text-[11px] text-zinc-300">本機 GPU 硬體著色 • MPV 外顯播放器 • 本機 Scoop 組件</span>
                        </div>
                        <span className="text-[10px] font-bold text-purple-300 bg-purple-900/60 px-2 py-0.5 rounded border border-purple-600/40 shrink-0">
                          Desktop Native
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Right Box: Docker Server Environment */}
                  <div className="p-4 rounded-xl bg-zinc-950/80 border border-zinc-800 space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-zinc-200 pb-1 border-b border-zinc-800/80">
                      <span className="flex items-center gap-1.5">
                        <Server className="w-4 h-4 text-red-400" />
                        <span>🐳 Docker 伺服器 (Server)</span>
                      </span>
                      <span className="text-[10px] text-zinc-500 font-mono">NAS / Linux / VPS</span>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                        <span className="font-bold text-zinc-200 flex items-center gap-1.5">
                          <Wrench className="w-3.5 h-3.5 text-amber-400" />
                          <span>容器內置組件 (Plugins Update & Install)</span>
                        </span>
                        <p className="text-[11px] text-zinc-400 mt-1">
                          容器內置 <code className="text-zinc-200 font-mono">ffmpeg</code>、<code className="text-zinc-200 font-mono">yt-dlp</code>、<code className="text-zinc-200 font-mono">aria2c</code>，由映像檔自動管理與更新。
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-zinc-900 border border-zinc-800">
                        <span className="font-bold text-zinc-200 flex items-center gap-1.5">
                          <Folder className="w-3.5 h-3.5 text-sky-400" />
                          <span>持久化儲存 (Volumes)</span>
                        </span>
                        <p className="text-[11px] text-zinc-400 mt-1 font-mono">
                          /data (設定/歷史) & /downloads (下載影片檔)
                        </p>
                      </div>

                      <div className="p-2.5 rounded-lg bg-emerald-950/30 border border-emerald-800/40">
                        <span className="font-bold text-emerald-300 flex items-center gap-1.5">
                          <Zap className="w-3.5 h-3.5 text-emerald-400" />
                          <span>無頭運作 (Headless Daemon)</span>
                        </span>
                        <p className="text-[11px] text-zinc-300 mt-1">
                          無視窗與 3D 著色器開銷，低功耗提供 HTTP 206 串流與背景下載。
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. PowerShell Deployment Station (while use docker server, show the installation but use powershell) */}
            <div 
              ref={powershellSectionRef}
              id="powershell-deployment-section"
              className={`bg-zinc-900/90 border rounded-2xl p-5 shadow-inner space-y-4 transition-all duration-500 ${
                isHighlightingPs 
                  ? 'border-sky-500 ring-2 ring-sky-400/80 shadow-lg shadow-sky-500/20' 
                  : 'border-zinc-800'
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

                {/* 1-Click deploy-docker.ps1 execution snippet button */}
                <button
                  type="button"
                  onClick={() => handleCopyText('powershell -ExecutionPolicy Bypass -File .\\scripts\\deploy-docker.ps1', 'deploy-script')}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold shadow-md shadow-sky-600/30 motion-safe:active:scale-[0.96] transition-all cursor-pointer"
                >
                  {copiedCmd === 'deploy-script' ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Terminal className="w-3.5 h-3.5" />}
                  <span>{copiedCmd === 'deploy-script' ? '已複製執行指令！' : '複製一鍵部署腳本 (deploy-docker.ps1)'}</span>
                </button>
              </div>

              <div className="space-y-3">
                {/* PowerShell Snippet 1: Docker Run */}
                <div className="p-3.5 rounded-xl bg-black/60 border border-zinc-800">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-zinc-300">
                      1. 一鍵 Docker Run 啟動指令 (PowerShell 反引號 ` 換行語法)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyText(`docker run -d --name aniflix \`\n  -p 3000:3000 \`\n  -v \${PWD}/data:/data \`\n  -v \${PWD}/downloads:/downloads \`\n  --restart unless-stopped \`\n  ghcr.io/atszl/aniflix:latest`, 'docker-run')}
                      className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold"
                    >
                      {copiedCmd === 'docker-run' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedCmd === 'docker-run' ? '已複製！' : '複製指令'}</span>
                    </button>
                  </div>
                  <pre className="text-xs font-mono text-emerald-400 overflow-x-auto whitespace-pre p-2 bg-zinc-950/80 rounded border border-zinc-900">
{`docker run -d --name aniflix \`
  -p 3000:3000 \`
  -v \${PWD}/data:/data \`
  -v \${PWD}/downloads:/downloads \`
  --restart unless-stopped \`
  ghcr.io/atszl/aniflix:latest`}
                  </pre>
                </div>

                {/* PowerShell Snippet 2: Docker Compose */}
                <div className="p-3.5 rounded-xl bg-black/60 border border-zinc-800">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-zinc-300">
                      2. Docker Compose 部署 (PowerShell)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyText(`docker compose pull; docker compose up -d`, 'docker-compose')}
                      className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold"
                    >
                      {copiedCmd === 'docker-compose' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedCmd === 'docker-compose' ? '已複製！' : '複製指令'}</span>
                    </button>
                  </div>
                  <pre className="text-xs font-mono text-emerald-400 overflow-x-auto whitespace-pre p-2 bg-zinc-950/80 rounded border border-zinc-900">
{`docker compose pull; docker compose up -d`}
                  </pre>
                </div>

                {/* PowerShell Snippet 3: Update Container Plugins */}
                <div className="p-3.5 rounded-xl bg-black/60 border border-zinc-800">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-zinc-300">
                      3. 更新容器內部影音組件 (PowerShell)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyText(`docker exec -it aniflix yt-dlp -U`, 'docker-update')}
                      className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold"
                    >
                      {copiedCmd === 'docker-update' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedCmd === 'docker-update' ? '已複製！' : '複製指令'}</span>
                    </button>
                  </div>
                  <pre className="text-xs font-mono text-emerald-400 overflow-x-auto whitespace-pre p-2 bg-zinc-950/80 rounded border border-zinc-900">
{`docker exec -it aniflix yt-dlp -U`}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab 0.5: GPU & Playback Performance */}
        {activeTab === 'gpu' && (
          <div className="mt-5 space-y-4 max-h-[60vh] overflow-y-auto pr-1">
            {/* Header info with instant saved toast */}
            <div className="flex items-center justify-between pb-1">
              <span className="text-xs text-zinc-400">
                即時套用變更 (Changes apply immediately)
              </span>
              {gpuSavedNotice && (
                <span className="text-xs font-bold text-emerald-400 bg-emerald-950/40 border border-emerald-600/50 px-2.5 py-0.5 rounded-full flex items-center gap-1.5 animate-in fade-in">
                  <Check className="w-3.5 h-3.5" />
                  已儲存設定 (Saved)
                </span>
              )}
            </div>

            {/* 1. GPU Performance Profile */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-red-950/40 border border-red-700/50 text-red-400">
                  <Gauge className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white">{txt.gpuTitle}</h4>
                  <p className="text-xs text-zinc-400 mt-0.5">{txt.gpuDesc}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                {[
                  { id: 'igpu', title: 'iGPU 極限省電', badge: '推薦內顯', desc: 'Intel QuickSync / AMD 內顯，0% 3D 負載', icon: Zap },
                  { id: 'standard', title: '標準硬體加速', badge: 'Direct3D 11', desc: '適合 NVIDIA / AMD 獨立顯卡', icon: Monitor },
                  { id: 'software', title: 'CPU 軟體相容', badge: '停用 GPU', desc: '純軟體渲染，相容性除錯', icon: Cpu },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleUpdateGpuOption('gpuProfile', item.id)}
                    className={`flex flex-col text-left p-3.5 rounded-xl border transition-all cursor-pointer select-none active:scale-95 ${
                      gpuProfile === item.id
                        ? 'bg-red-950/40 border-red-500 ring-2 ring-red-500/70 text-white shadow-xl shadow-red-950/50 scale-[1.01]'
                        : 'bg-zinc-800/40 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 hover:bg-zinc-800/60'
                    }`}
                  >
                    <div className="flex items-center justify-between w-full mb-1">
                      <item.icon className={`w-4 h-4 ${gpuProfile === item.id ? 'text-red-400' : 'text-zinc-500'}`} />
                      <span className={`text-[9px] px-1.5 py-0.5 rounded font-mono font-bold ${
                        gpuProfile === item.id ? 'bg-red-500/20 text-red-300' : 'bg-zinc-800 text-zinc-500'
                      }`}>
                        {item.badge}
                      </span>
                    </div>
                    <span className="text-xs font-bold text-white flex items-center justify-between">
                      <span>{item.title}</span>
                      {gpuProfile === item.id && <Check className="w-3.5 h-3.5 text-red-400" />}
                    </span>
                    <span className="text-[11px] text-zinc-400 mt-1 leading-snug">{item.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 2. Video Super Resolution (AI Upscaling) Toggle */}
            <div 
              onClick={() => handleUpdateGpuOption('enableUpscale', !enableUpscale)}
              className={`bg-zinc-900/90 border rounded-2xl p-4 space-y-3 cursor-pointer select-none transition-all hover:bg-zinc-800/40 ${
                enableUpscale ? 'border-amber-600/70 shadow-lg shadow-amber-950/20' : 'border-zinc-800'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className={`p-2 rounded-xl border mt-0.5 shrink-0 ${
                    enableUpscale
                      ? 'bg-amber-950/40 border-amber-700/50 text-amber-400'
                      : 'bg-emerald-950/40 border-emerald-700/50 text-emerald-400'
                  }`}>
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-white">{txt.upscaleTitle}</h4>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        enableUpscale
                          ? 'bg-amber-900/40 border-amber-600/50 text-amber-300'
                          : 'bg-emerald-900/40 border-emerald-600/50 text-emerald-300'
                      }`}>
                        {enableUpscale ? txt.upscaleOn : txt.upscaleOff}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                      {txt.upscaleSubtitle}
                    </p>
                  </div>
                </div>

                {/* Toggle switch */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleUpdateGpuOption('enableUpscale', !enableUpscale);
                  }}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none shadow-md ${
                    enableUpscale ? 'bg-amber-500' : 'bg-zinc-700'
                  }`}
                  role="switch"
                  aria-checked={enableUpscale}
                  title={enableUpscale ? '關閉 AI 升頻' : '開啟 AI 升頻'}
                >
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                      enableUpscale ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Tip alert */}
              <div className="bg-zinc-800/40 border border-zinc-700/60 rounded-xl p-3 text-[11px] text-zinc-400 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  若使用 Intel Iris Xe / Arc 內顯，關閉此選項可防止驅動強制執行 AI 畫質超取樣，將 Task Manager 的 3D 負載從 98% 降低至 0%~3%，並完整釋放 QuickSync 硬體解碼器。
                </span>
              </div>
            </div>

            {/* 3. Backdrop Blur Toggle */}
            <div 
              onClick={() => handleUpdateGpuOption('enableBackdropBlur', !enableBackdropBlur)}
              className={`bg-zinc-900/90 border rounded-2xl p-4 cursor-pointer select-none transition-all hover:bg-zinc-800/40 ${
                enableBackdropBlur ? 'border-sky-600/70 shadow-lg shadow-sky-950/20' : 'border-zinc-800'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className={`p-2 rounded-xl border mt-0.5 shrink-0 ${
                    enableBackdropBlur
                      ? 'bg-sky-950/40 border-sky-700/50 text-sky-400'
                      : 'bg-emerald-950/40 border-emerald-700/50 text-emerald-400'
                  }`}>
                    <Sliders className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-white">{txt.blurTitle}</h4>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        enableBackdropBlur
                          ? 'bg-sky-900/40 border-sky-600/50 text-sky-300'
                          : 'bg-emerald-900/40 border-emerald-600/50 text-emerald-300'
                      }`}>
                        {enableBackdropBlur ? txt.blurOn : txt.blurOff}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                      {txt.blurSubtitle}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleUpdateGpuOption('enableBackdropBlur', !enableBackdropBlur);
                  }}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none shadow-md ${
                    enableBackdropBlur ? 'bg-sky-500' : 'bg-zinc-700'
                  }`}
                  role="switch"
                  aria-checked={enableBackdropBlur}
                  title={enableBackdropBlur ? '關閉毛玻璃特效' : '開啟毛玻璃特效'}
                >
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                      enableBackdropBlur ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* 4. MPV Player Video Scaler Profile */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-4 space-y-3">
              <div>
                <h4 className="text-sm font-bold text-white">{txt.mpvTitle}</h4>
                <p className="text-xs text-zinc-400 mt-0.5">{txt.mpvDesc}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  { id: 'igpu', title: '⚡ iGPU 雙線性 (Bilinear)', sub: '0% 3D 著色，純 QuickSync 硬體解碼，省電不卡' },
                  { id: 'high-quality', title: '🎬 高畫質 Spline36 (進階)', sub: 'gpu-next 渲染與重取樣，適合獨立顯卡' }
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleUpdateGpuOption('mpvProfile', item.id)}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer select-none active:scale-95 ${
                      mpvProfile === item.id
                        ? 'bg-red-950/40 border-red-500 ring-2 ring-red-500/70 text-white shadow-xl shadow-red-950/50 scale-[1.01]'
                        : 'bg-zinc-800/40 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 hover:bg-zinc-800/60'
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
            </div>

            {/* Restart notice banner */}
            <div className="p-3 rounded-xl bg-zinc-800/60 border border-zinc-700/60 text-xs text-zinc-300 flex items-center gap-2.5">
              <RefreshCw className="w-4 h-4 text-red-400 shrink-0" />
              <span>{txt.restartNotice}</span>
            </div>
          </div>
        )}


        {/* Tab 1: Plugins & Environment */}
        {activeTab === 'plugins' && (
          <div className="mt-5 space-y-4">
            {/* System & OS Environment Detection Card */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-3.5 shadow-xl space-y-2.5">
              <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-bold text-white uppercase tracking-wider">作業系統與運行環境 (System & OS)</span>
                </div>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  sysInfo?.isContainer 
                    ? 'bg-sky-950/60 border-sky-600/50 text-sky-300' 
                    : isElectron
                    ? 'bg-purple-950/60 border-purple-600/50 text-purple-300'
                    : 'bg-emerald-950/60 border-emerald-600/50 text-emerald-300'
                }`}>
                  {sysInfo?.isContainer ? '🐳 Docker 容器' : isElectron ? '⚡ Electron 桌面版' : '🌐 Web 伺服器'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800/80">
                  <span className="text-[11px] text-zinc-500 font-medium block">伺服器主機作業系統 (Host OS)</span>
                  <span className="text-xs font-mono font-bold text-zinc-100 mt-0.5 block truncate">
                    🖥️ {sysInfo?.osName || (envStatus?.platform === 'win32' ? 'Windows' : 'Linux')}
                  </span>
                  <span className="text-[10px] text-zinc-400 font-mono">
                    架構：{sysInfo?.arch || 'x64'} / Node.js：{sysInfo?.nodeVersion || 'v20+'}
                  </span>
                </div>

                <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800/80">
                  <span className="text-[11px] text-zinc-500 font-medium block">目前瀏覽端模式 (Client Mode)</span>
                  <span className="text-xs font-mono font-bold text-zinc-100 mt-0.5 block truncate">
                    {isElectron ? '💻 Electron 原生桌面核心' : `📱 ${platformInfo.clientOS} · ${platformInfo.browserName}`}
                  </span>
                  <span className="text-[10px] text-zinc-400 font-mono">
                    GPU 標籤頁：{isElectron ? '已啟用硬體加速配置' : '純 Web 模式已自動隱藏'}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-sm font-bold text-white">{txt.pluginsTitle}</h4>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {txt.pluginsSubtitle}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={fetchEnvStatus}
                  disabled={isLoadingEnv}
                  className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700 text-xs"
                  title="Refresh status"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingEnv ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={handleUpdatePlugins}
                  disabled={isUpdating || isRemoving}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-400 hover:text-emerald-300 border border-zinc-700 text-xs font-bold transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isUpdating ? 'animate-spin' : ''}`} />
                  <span>{txt.updateAll}</span>
                </button>
                <button
                  onClick={handleRemovePlugins}
                  disabled={isRemoving || isUpdating}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-red-400 border border-zinc-700 text-xs font-bold transition-colors"
                  title="移除或清理選配外掛"
                >
                  <Trash2 className={`w-3.5 h-3.5 ${isRemoving ? 'animate-spin' : ''}`} />
                  <span>{isRemoving ? '清理中...' : '移除/清理外掛'}</span>
                </button>
              </div>
            </div>

            {/* Docker Container Status Banner */}
            {envStatus?.isContainer && (
              <div className="bg-sky-950/40 border border-sky-600/50 rounded-2xl p-3.5 flex items-center justify-between gap-3 text-xs">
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

            {/* Plugin Cards Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {envStatus?.tools && Object.values(envStatus.tools)
                .filter((tool) => !(tool.desktopOnly && !isElectron && !platformInfo.supportsLocalMpv))
                .map((tool) => (
                <div 
                  key={tool.name}
                  className={`p-3 rounded-xl border flex items-center justify-between ${
                    tool.installed 
                      ? 'bg-zinc-900/80 border-emerald-800/40' 
                      : 'bg-zinc-900/50 border-zinc-800/80'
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
                    {tool.installed ? (
                      <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <span className="text-[10px] text-zinc-500 font-mono">選配</span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Optional Tools Notice & 1-Click Install */}
            {envStatus && !envStatus.allInstalled && (
              <div className="bg-zinc-900/90 border border-zinc-800 rounded-xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Sparkles className="w-5 h-5 text-emerald-400 shrink-0" />
                  <div>
                    <h5 className="text-xs font-bold text-white flex items-center gap-2">
                      <span>無須額外外掛即可直接觀看</span>
                      <span className="text-[10px] bg-emerald-950/80 text-emerald-400 border border-emerald-800/60 px-1.5 py-0.2 rounded">內建播放器就緒</span>
                    </h5>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      AniFlix 內建原生 HTML5 串流核心，不需安裝任何外掛即可播放。若無使用外部 MPV 播放器或批次下載之需求，無需理會或安裝此處組件。
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                  <button
                    onClick={handleInstallPlugins}
                    disabled={isInstalling || isRemoving}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white border border-zinc-700 rounded-lg text-xs font-bold transition-colors"
                  >
                    <DownloadCloud className="w-4 h-4 text-emerald-400" />
                    <span>安裝選配外掛</span>
                  </button>
                </div>
              </div>
            )}

            {/* App Updates Section */}
            <div className="pt-3 border-t border-zinc-800 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-white block">AniFlix Application</span>
                <span className="text-[11px] text-zinc-400">Current version: v{appUpdateInfo?.currentVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.4.8')}</span>
              </div>

              <button
                onClick={handleCheckAppUpdate}
                disabled={isCheckingApp}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white rounded-lg text-xs font-bold border border-zinc-700 transition-colors disabled:opacity-50"
              >
                <Sparkles className={`w-3.5 h-3.5 text-amber-400 ${isCheckingApp ? 'animate-spin' : ''}`} />
                <span>{isCheckingApp ? 'Connecting to GitHub...' : 'Check App Update'}</span>
              </button>
            </div>

            {appUpdateInfo && (
              <div className={`rounded-xl p-3.5 text-xs space-y-2 border ${
                appUpdateInfo.hasUpdate
                  ? 'bg-amber-950/30 border-amber-500/40'
                  : 'bg-zinc-900 border-zinc-700'
              }`}>
                <div className="flex items-center justify-between">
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
          </div>
        )}

        {/* Tab 2: Downloader Settings */}
        {activeTab === 'downloads' && (
          <form onSubmit={handleSaveDownloads} className="mt-5 space-y-4">
            <div>
              <label htmlFor="downloadDirInput" className="block text-xs font-bold uppercase tracking-wider text-zinc-400 mb-2">
                {txt.saveDir}
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="downloadDirInput"
                  name="downloadDir"
                  type="text"
                  autoComplete="off"
                  value={downloadDir}
                  onChange={(e) => setDownloadDir(e.target.value)}
                  placeholder="C:\Users\...\Downloads\Anime 或 /downloads"
                  aria-describedby={selectedFolderNotice ? "folderSelectionNotice" : undefined}
                  className="flex-1 bg-zinc-900 border border-zinc-700 rounded-xl px-3.5 py-2.5 text-xs font-mono text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] focus-visible:border-transparent shadow-inner transition-shadow"
                />
                <button
                  type="button"
                  onClick={handleSelectFolder}
                  disabled={isPickingFolder}
                  aria-busy={isPickingFolder}
                  className="px-3.5 py-2.5 bg-zinc-800 hover:bg-zinc-700 active:scale-95 disabled:opacity-60 rounded-xl text-xs font-semibold text-emerald-400 border border-zinc-700 flex items-center justify-center gap-1.5 shrink-0 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 cursor-pointer disabled:cursor-not-allowed"
                  title="選擇目錄 / 瀏覽資料夾"
                >
                  <FolderPlus className={`w-4 h-4 ${isPickingFolder ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{isPickingFolder ? '選取中...' : '選擇資料夾'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenFolder && onOpenFolder(downloadDir)}
                  className="px-3.5 py-2.5 bg-zinc-800 hover:bg-zinc-700 active:scale-95 rounded-xl text-xs font-semibold text-zinc-200 border border-zinc-700 flex items-center justify-center gap-1.5 shrink-0 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer"
                  title={txt.openFolder}
                >
                  <Folder className="w-4 h-4 text-amber-400" aria-hidden="true" />
                  <span>{txt.openFolder}</span>
                </button>
              </div>

              {/* Folder Selection Feedback Notice with Screen Reader Live Announcement */}
              <div 
                id="folderSelectionNotice"
                role="status" 
                aria-live="polite" 
                className={`mt-2 transition-all ${selectedFolderNotice ? 'opacity-100' : 'opacity-0 h-0 overflow-hidden m-0'}`}
              >
                {selectedFolderNotice && (
                  <div className="text-xs font-mono font-bold text-emerald-400 bg-emerald-950/40 border border-emerald-600/50 px-3 py-1.5 rounded-xl animate-in fade-in">
                    {selectedFolderNotice}
                  </div>
                )}
              </div>

              {/* Quick Directory Presets */}
              {folderPresets.length > 0 && (
                <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] text-zinc-400 font-medium">常用預設目錄：</span>
                  {folderPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setDownloadDir(preset.path)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 cursor-pointer ${
                        downloadDir === preset.path
                          ? 'bg-red-950/60 border-red-600/70 text-red-300 font-bold'
                          : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 border-zinc-700/80'
                      }`}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              )}

              {/* In-App Mobile & Web Download File Manager Helper */}
              <div className="mt-3.5 p-3.5 bg-zinc-900/60 border border-zinc-800 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                <div className="text-zinc-400">
                  <span className="text-zinc-200 font-bold block mb-0.5">行動裝置 / 網頁下載檔案管理</span>
                  <span className="text-[11px] text-zinc-400">在 iOS / Android 或 Docker 網頁環境免接傳輸線，直接瀏覽、串流播放或保存已下載檔案。</span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDownloadedFiles && onOpenDownloadedFiles()}
                  className="px-3.5 py-2 bg-[#E50914]/20 hover:bg-[#E50914] text-[#E50914] hover:text-white border border-red-500/40 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center justify-center gap-1.5 shadow-sm"
                >
                  <Folder className="w-3.5 h-3.5" />
                  <span>瀏覽已下載影片</span>
                </button>
              </div>

              {/* Media & Thumbnail Cache Management */}
              <div className="mt-4 p-4 bg-zinc-900/80 border border-zinc-800 rounded-2xl space-y-3">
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

            <div className="flex items-center justify-end gap-3 pt-4 border-t border-zinc-800">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-bold text-zinc-400 hover:text-white"
              >
                {txt.close}
              </button>
              <button
                type="submit"
                className="flex items-center gap-1.5 bg-[#E50914] hover:bg-[#B81D24] text-white font-bold px-5 py-2 rounded-lg text-xs shadow-md transition-transform hover:scale-105"
              >
                {saved ? <Check className="w-4 h-4" /> : null}
                <span>{saved ? txt.saved : txt.saveBtn}</span>
              </button>
            </div>
          </form>
        )}

        {/* Tab 3: Data Backup & Export */}
        {activeTab === 'backup' && (
          <div className="mt-5 space-y-4">
            <div>
              <h4 className="text-sm font-bold text-white">{txt.backupTitle}</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                {txt.backupSubtitle}
              </p>
            </div>

            {backupStatus && (
              <div className={`p-3 rounded-xl border text-xs flex items-center gap-2.5 ${
                backupStatus.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-300'
                  : 'bg-red-950/40 border-red-700/50 text-red-300'
              }`}>
                {backupStatus.type === 'success' ? (
                  <CheckCircle className="w-4 h-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                )}
                <span className="flex-1">{backupStatus.message}</span>
              </div>
            )}

            {/* Export Section */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-4 space-y-3">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-300 flex items-center gap-2">
                <DownloadCloud className="w-4 h-4 text-[#E50914]" />
                Export Data / 匯出資料
              </span>
              <p className="text-[11px] text-zinc-400">
                將您的最愛收藏、觀看紀錄、播放進度與設定打包備份為不同格式檔案。
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleExport('json')}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all hover:scale-[1.02]"
                >
                  <FileCode className="w-4 h-4 text-emerald-400" />
                  <span>{txt.exportJson}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('xml')}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all hover:scale-[1.02]"
                >
                  <FileText className="w-4 h-4 text-amber-400" />
                  <span>{txt.exportXml}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('csv')}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-xs font-bold text-white border border-zinc-700 transition-all hover:scale-[1.02]"
                >
                  <Database className="w-4 h-4 text-sky-400" />
                  <span>{txt.exportCsv}</span>
                </button>
              </div>
            </div>

            {/* Import / Restore Section */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-4 space-y-3">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-300 flex items-center gap-2">
                <UploadCloud className="w-4 h-4 text-indigo-400" />
                Import / Restore Backup / 還原備份
              </span>
              <p className="text-[11px] text-zinc-400">
                支援匯入本站導出的 JSON 或 XML 格式備份檔，自動還原或合併個人收藏與觀看紀錄。
              </p>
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
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white shadow-lg transition-all hover:scale-[1.01]"
              >
                <UploadCloud className="w-4 h-4" />
                <span>{txt.importBackup}</span>
              </button>
            </div>
          </div>
        )}

        {/* Tab 6: Keyboard Shortcuts & Controls */}
        {activeTab === 'keyboard' && (
          <div className="space-y-6 animate-in fade-in duration-200 pb-6">
            {/* Header Banner */}
            <div className="bg-gradient-to-r from-red-950/40 via-zinc-900 to-zinc-900 border border-red-500/20 rounded-2xl p-4 sm:p-5">
              <div className="flex items-center gap-3 mb-2">
                <div className="p-2.5 rounded-xl bg-red-600/20 text-red-500 border border-red-500/30">
                  <Keyboard className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-white">
                    鍵盤快捷鍵與控制說明 (Keyboard Shortcuts)
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    掌握全套播放器與全域導航快速鍵，享受最極致流暢的操作體驗。
                  </p>
                </div>
              </div>
            </div>

            {/* Section 1: Player Shortcuts */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                <div className="flex items-center gap-2">
                  <Monitor className="w-4 h-4 text-red-500" />
                  <h4 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                    🎬 播放器控制快捷鍵 (Video Player Shortcuts)
                  </h4>
                </div>
                <span className="text-[11px] text-zinc-500 font-mono">Video Controls</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {[
                  { keys: ['Space', 'K'], desc: '播放 / 暫停影片 (Play / Pause)' },
                  { keys: ['←', 'J'], desc: '快退 5 秒 / 10 秒 (Seek -5s / -10s)' },
                  { keys: ['→', 'L'], desc: '快進 5 秒 / 10 秒 (Seek +5s / +10s)' },
                  { keys: ['↑'], desc: '音量增加 5% (Volume +5%)' },
                  { keys: ['↓'], desc: '音量降低 5% (Volume -5%)' },
                  { keys: ['M'], desc: '靜音 / 取消靜音 (Mute / Unmute)' },
                  { keys: ['F'], desc: '切換全螢幕模式 (Toggle Fullscreen)' },
                  { keys: ['S'], desc: '跳過片頭 OP / 片尾 ED (Skip Intro/Outro)' },
                  { keys: ['C'], desc: '切換字幕軌道 / 關閉字幕 (Toggle Subtitles)' },
                  { keys: ['D'], desc: '開啟 / 關閉專業除錯面板 (Stats for Nerds)' },
                  { keys: ['Esc'], desc: '關閉選單、退出全螢幕或關閉播放器 (Exit / Close)' },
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
            </div>

            {/* Section 2: Page & Global Navigation */}
            <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                <div className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-indigo-400" />
                  <h4 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                    🖥️ 頁面導航與全域快捷鍵 (Page & Global Shortcuts)
                  </h4>
                </div>
                <span className="text-[11px] text-zinc-500 font-mono">App Controls</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {[
                  { keys: ['/', 'Ctrl + K'], desc: '快速聚焦頂部搜尋欄 (Focus Search Bar)' },
                  { keys: ['Ctrl + +'], desc: '介面放大縮放 (UI Zoom In)' },
                  { keys: ['Ctrl + -'], desc: '介面縮小縮放 (UI Zoom Out)' },
                  { keys: ['Ctrl + 0'], desc: '重設介面縮放為 100% (Reset Zoom 100%)' },
                  { keys: ['T'], desc: '切換深色 / 淺色外觀主題 (Toggle Dark/Light)' },
                  { keys: ['Esc'], desc: '關閉彈出視窗或對話框 (Close Active Modal)' },
                  { keys: ['F5', 'Ctrl + R'], desc: '重新整理頁面與目錄 (Reload Page)' },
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
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Terminal Live Output Modal */}
      {showLogModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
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
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <pre className="flex-1 bg-black/80 rounded-xl p-3.5 text-[11px] font-mono text-zinc-300 overflow-y-auto custom-scrollbar whitespace-pre-wrap leading-relaxed border border-zinc-800">
              {terminalLogs}
              <div ref={logBottomRef} />
            </pre>

            <div className="pt-3 flex items-center justify-end">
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

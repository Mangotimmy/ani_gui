import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import { 
  X, Play, Pause, RotateCcw, RotateCw, Volume1, Volume2, VolumeX, 
  Maximize, Minimize, SkipBack, SkipForward, MonitorPlay, 
  Settings, Loader2, Copy, Check, Link2, ExternalLink, SlidersHorizontal, FastForward,
  Subtitles, Upload, FileUp, Tv, Smartphone, Zap, Sparkles,
  MoreVertical, Film, AlertTriangle, Radio, ChevronDown,
  PictureInPicture2, Minimize2, Maximize2, Globe
} from 'lucide-react';
import { getPlatformInfo, getExternalPlayerLinks } from '../utils/platform.js';
import { toCachedImageUrl, getAnimeCoverUrl } from '../utils/image.js';
import { getActiveNextAiring, getMaxAiredCap } from '../utils/schedule.js';
import { pickAnimeTitle } from '../utils/titles.js';
import { ThumbnailImage } from './ThumbnailImage.jsx';
import SubtitleOverlay from './player/SubtitleOverlay.jsx';
import { createFsrUpscaler } from '../utils/fsrUpscaler.js';
import {
  MEDIA_KINDS,
  resolveMediaKind,
  resolvePlaybackEngine,
  toAbsoluteStreamUrl
} from '../utils/mediaType.js';


const isTradZh = (lang = '') => {
  if (/\bdutch\b/i.test(lang)) return false;
  return /(繁|繁體|繁体|traditional|\b(cht|tc|tw|hk|zh-tw|zh-hk)\b)/i.test(lang);
};

const isSimpZh = (lang = '') => {
  return /(简|簡|简体|簡體|simplified|\b(chs|sc|cn|zh-cn|zh-sg)\b)/i.test(lang);
};

const isJapanese = (lang = '') => {
  return /(japanese|japan|\b(ja|jp|jpn)\b|日本語)/i.test(lang);
};

// Client-side ASS/SSA to WebVTT converter
function convertAssToVtt(assContent) {
  const lines = (assContent || '').split(/\r?\n/);
  const cues = [];
  let inEvents = false;
  let formatKeys = ['Start', 'End', 'Text'];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[Events]')) {
      inEvents = true;
      continue;
    }
    if (inEvents && trimmed.startsWith('Format:')) {
      formatKeys = trimmed.replace(/^Format:\s*/, '').split(',').map(k => k.trim());
      continue;
    }
    if (inEvents && (trimmed.startsWith('Dialogue:') || trimmed.startsWith('Comment:'))) {
      if (trimmed.startsWith('Comment:')) continue;
      const rawValues = trimmed.replace(/^Dialogue:\s*/, '');
      const commaLimit = formatKeys.length - 1;
      let parts = [];
      let cur = '';
      for (let i = 0; i < rawValues.length; i++) {
        if (rawValues[i] === ',' && parts.length < commaLimit) {
          parts.push(cur.trim());
          cur = '';
        } else {
          cur += rawValues[i];
        }
      }
      parts.push(cur.trim());

      const startIdx = formatKeys.indexOf('Start');
      const endIdx = formatKeys.indexOf('End');
      const textIdx = formatKeys.indexOf('Text') !== -1 ? formatKeys.indexOf('Text') : parts.length - 1;

      if (startIdx !== -1 && endIdx !== -1 && parts[startIdx] && parts[endIdx]) {
        const toVttTime = (t) => {
          const p = t.split(':');
          if (p.length === 3) {
            const h = p[0].padStart(2, '0');
            const m = p[1].padStart(2, '0');
            const secParts = p[2].split('.');
            const s = secParts[0].padStart(2, '0');
            const ms = (secParts[1] || '0').padEnd(3, '0').slice(0, 3);
            return `${h}:${m}:${s}.${ms}`;
          }
          return t;
        };

        const cleanText = (parts[textIdx] || '')
          .replace(/\{[^\}]*\}/g, '') // remove ASS style tags {\...}
          .replace(/\\N/gi, '\n')
          .replace(/\\n/gi, '\n')
          .replace(/\\h/gi, ' ')
          .trim();

        if (cleanText) {
          cues.push(`${toVttTime(parts[startIdx])} --> ${toVttTime(parts[endIdx])}\n${cleanText}`);
        }
      }
    }
  }

  return 'WEBVTT\n\n' + cues.map((c, i) => `${i + 1}\n${c}`).join('\n\n');
}

// Format seconds into mm:ss or hh:mm:ss
function formatTime(seconds) {
  if (seconds === null || seconds === undefined || isNaN(seconds) || !isFinite(seconds)) {
    return '00:00';
  }
  const total = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

// Pick the best subtitle track for the active UI language. Shared by the initial
// resolution and the live language switch so both behave identically.
function preferredSubtitleIndex(list, lang) {
  if (!Array.isArray(list) || list.length === 0) return -1;
  const matches = {
    'zh-TW': (s) => isTradZh(s.lang),
    'zh-CN': (s) => isSimpZh(s.lang),
    'ja': (s) => isJapanese(s.lang),
    'en': (s) => /(eng|english|\ben\b)/i.test(s.lang || '')
  }[lang] || ((s) => /(eng|english|\ben\b)/i.test(s.lang || ''));

  const exact = list.findIndex(s => matches(s) && !s.isAi && !s.isAutoTranslated);
  if (exact !== -1) return exact;
  const anyLang = list.findIndex(s => matches(s));
  if (anyLang !== -1) return anyLang;
  return 0;
}

// FSR presets exposed in the player's picture menu (writes enableFsrUpscaling + fsrSharpness).
const FSR_PRESETS = [
  { id: 'off', label: '關閉', sharpness: 0.5, enabled: false },
  { id: 'low', label: '低', sharpness: 0.2, enabled: true },
  { id: 'medium', label: '中', sharpness: 0.5, enabled: true },
  { id: 'high', label: '高', sharpness: 0.8, enabled: true }
];

// Settings arrive asynchronously (and may be absent in the browser build), so every
// read is defensive and falls back to the shared default.
function readSettingNumber(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function readSettingBoolean(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

// Appends &convert=to-trad|to-simp to already-proxied subtitle URLs. /api/proxy and
// /api/subtitles/proxy both perform the OpenCC conversion server-side.
function withSubtitleScriptConversion(url, mode) {
  if (!url || typeof url !== 'string') return url;
  if (mode !== 'to-trad' && mode !== 'to-simp') return url;
  if (!url.startsWith('/api/proxy') && !url.startsWith('/api/subtitles/proxy') && !url.startsWith('/api/subtitles/local/file')) return url;
  if (/(?:[?&]convert=)(?:to-trad|to-simp)\b/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}convert=${mode}`;
}

function isLocalSubtitleTrack(sub) {
  return Boolean(sub?.isLocal) || String(sub?.lang || '').startsWith('[本地');
}

// Only hls.js-provided tracks (with an index into hls.subtitleTracks) are real embedded
// tracks. Sources also report "embedded" label-only entries without any subtitle file.
function isHlsEmbeddedSubtitle(sub) {
  return Boolean(sub?.isEmbedded) && Number.isInteger(sub?.hlsTrackId);
}

function isNativeEmbeddedSubtitle(sub) {
  return Boolean(sub?.isEmbedded) && Boolean(sub?.isNativeHls) && Number.isInteger(sub?.nativeTrackId);
}

export default function VideoPlayer({ 
  anime, 
  episode = 1, 
  audioMode = 'sub',
  directStreamUrl = '',
  onClose, 
  onNextEpisode, 
  onPrevEpisode,
  onSelectEpisode,
  totalEpisodes,
  onLaunchMpv,
  currentLang = 'zh-TW',
  gpuSettings,
  onUpdateGpuSettings,
  appSettings,
  onUpdateAppSettings,
  t = (k) => k
}) {
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const hlsRef = useRef(null);
  const controlsTimeoutRef = useRef(null);
  const fileInputRef = useRef(null);
  const subMenuRef = useRef(null);
  const fsrCanvasRef = useRef(null);
  const previewBubbleRef = useRef(null);
  const previewArrowRef = useRef(null);
  const previewTimeLabelRef = useRef(null);
  const previewPercentLabelRef = useRef(null);
  const gpuDecodeStatusRef = useRef(null);
  const fsrUpscalerRef = useRef(null);
  const fsrManualOffRef = useRef(false);
  const clickTimerRef = useRef(null);
  const autoSkippedIntroRef = useRef(false);
  const audioGraphRef = useRef(null);
  const subtitlesRef = useRef([]);
  const selectedSubIndexRef = useRef(-1);
  const currentLangRef = useRef(currentLang);
  const trackElementRefs = useRef(new Map());
  const streamTelemetryRef = useRef({ fragRttMs: 0, fragBwBps: 0, firstFrameLatencyMs: 0, engine: '' });
  const streamLoadStartRef = useRef(0);

  // Settings are read from a ref inside event handlers / HLS callbacks so a slow
  // settings load never restarts playback (and never leaves a stale closure behind).
  const appSettingsRef = useRef(appSettings || {});
  useEffect(() => {
    appSettingsRef.current = appSettings || {};
  }, [appSettings]);

  const getAppSetting = useCallback((key, fallback) => {
    const source = appSettingsRef.current || {};
    const value = source[key];
    return value === undefined || value === null ? fallback : value;
  }, []);

  const updateAppSettings = useCallback((patch) => {
    if (!patch || typeof patch !== 'object') return;
    if (typeof onUpdateAppSettings === 'function') {
      try { onUpdateAppSettings(patch); } catch {}
    }
  }, [onUpdateAppSettings]);

  // FSR state used when the host app does not persist settings yet (plain web build).
  const [localFsrSettings, setLocalFsrSettings] = useState({ enabled: false, sharpness: 0.5 });
  // Remember an explicit "關閉" so fsrAutoEnableBelow1080p does not silently re-enable it.
  useEffect(() => {
    try {
      fsrManualOffRef.current = localStorage.getItem('aniflix_fsr_manual_off') === '1';
    } catch {}
  }, []);

  // Derived (reactive) player setting values used by the render tree.
  const settings = appSettings || {};
  const subtitleTextColor = /^#[0-9a-f]{6}$/i.test(String(settings.subtitleTextColor || ''))
    ? settings.subtitleTextColor
    : '#FFFFFF';
  const subtitleFontSizeValue = readSettingNumber(settings.subtitleFontSize, 20, 10, 48);
  const subtitleBgOpacityValue = readSettingNumber(settings.subtitleBgOpacity, 65, 0, 100);
  const subtitleSyncOffsetMsValue = readSettingNumber(settings.subtitleSyncOffsetMs, 0, -5000, 5000);
  const autoConvertSubtitleMode = ['to-trad', 'to-simp'].includes(String(settings.autoConvertSubtitlesTradSimp || ''))
    ? String(settings.autoConvertSubtitlesTradSimp)
    : '';
  const fsrSettingEnabled = settings.enableFsrUpscaling === undefined
    ? Boolean(localFsrSettings.enabled)
    : readSettingBoolean(settings.enableFsrUpscaling, false);
  const fsrSharpnessValue = settings.fsrSharpness === undefined
    ? localFsrSettings.sharpness
    : readSettingNumber(settings.fsrSharpness, 0.5, 0, 1);
  const fsrAutoEnableSetting = readSettingBoolean(settings.fsrAutoEnableBelow1080p, true);
  const doubleClickFullscreenEnabled = readSettingBoolean(settings.doubleClickFullscreen, true);
  const showPerformanceHud = readSettingBoolean(settings.showPerformanceHud, false);

  // Local fall-backs keep the subtitle controls usable when the host app does not
  // provide appSettings / onUpdateAppSettings (web build before settings load).
  const [localSubtitleSyncMs, setLocalSubtitleSyncMs] = useState(0);
  const [localSubtitleFontSize, setLocalSubtitleFontSize] = useState(20);
  const effectiveSubtitleSyncMs = Number.isFinite(Number(settings.subtitleSyncOffsetMs))
    ? subtitleSyncOffsetMsValue
    : localSubtitleSyncMs;
  const effectiveSubtitleFontSize = Number.isFinite(Number(settings.subtitleFontSize))
    ? subtitleFontSizeValue
    : localSubtitleFontSize;

  const changeSubtitleSync = useCallback((deltaMs) => {
    const current = Number.isFinite(Number(appSettingsRef.current?.subtitleSyncOffsetMs))
      ? readSettingNumber(appSettingsRef.current?.subtitleSyncOffsetMs, 0, -5000, 5000)
      : localSubtitleSyncMs;
    const next = Math.min(5000, Math.max(-5000, Math.round(current + deltaMs)));
    if (Number.isFinite(Number(appSettingsRef.current?.subtitleSyncOffsetMs))) {
      updateAppSettings({ subtitleSyncOffsetMs: next });
    } else {
      setLocalSubtitleSyncMs(next);
    }
  }, [localSubtitleSyncMs, updateAppSettings]);

  const changeSubtitleFontSize = useCallback((delta) => {
    const current = Number.isFinite(Number(appSettingsRef.current?.subtitleFontSize))
      ? readSettingNumber(appSettingsRef.current?.subtitleFontSize, 20, 10, 48)
      : localSubtitleFontSize;
    const next = Math.min(48, Math.max(10, Math.round(current + delta)));
    if (Number.isFinite(Number(appSettingsRef.current?.subtitleFontSize))) {
      updateAppSettings({ subtitleFontSize: next });
    } else {
      setLocalSubtitleFontSize(next);
    }
  }, [localSubtitleFontSize, updateAppSettings]);

  // FSR preset 關閉/低/中/高 -> enableFsrUpscaling + fsrSharpness (0.2 / 0.5 / 0.8).
  const applyFsrPreset = useCallback((preset) => {
    if (!preset) return;
    const enabled = Boolean(preset.enabled);
    fsrManualOffRef.current = !enabled;
    setFsrRevision(revision => revision + 1);
    try { localStorage.setItem('aniflix_fsr_manual_off', enabled ? '0' : '1'); } catch {}
    const source = appSettingsRef.current || {};
    if (source.enableFsrUpscaling === undefined || typeof onUpdateAppSettings !== 'function') {
      setLocalFsrSettings({ enabled, sharpness: preset.sharpness });
      return;
    }
    updateAppSettings({ enableFsrUpscaling: enabled, fsrSharpness: preset.sharpness });
  }, [onUpdateAppSettings, updateAppSettings]);

  const [streamUrl, setStreamUrl] = useState('');
  const [rawStreamUrl, setRawStreamUrl] = useState('');
  const [referer, setReferer] = useState('https://zokoanime.video/');
  const [currentAudioMode, setCurrentAudioMode] = useState(audioMode || 'sub');

  useEffect(() => {
    if (audioMode) setCurrentAudioMode(audioMode);
  }, [audioMode]);

  const [subtitles, setSubtitles] = useState([]);
  const [selectedSubIndex, setSelectedSubIndex] = useState(0);
  const [showSubtitlesMenu, setShowSubtitlesMenu] = useState(false);

  // Mirrors of the subtitle state for non-React callbacks (hls.js event handlers run
  // outside React's render cycle).
  useEffect(() => {
    subtitlesRef.current = subtitles;
  }, [subtitles]);
  useEffect(() => {
    selectedSubIndexRef.current = selectedSubIndex;
  }, [selectedSubIndex]);
  useEffect(() => {
    currentLangRef.current = currentLang;
  }, [currentLang]);
  const [errorMessage, setErrorMessage] = useState('');
  const [audioNotice, setAudioNotice] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [bufferPercent, setBufferPercent] = useState(0);
  const [displayBufferPercent, setDisplayBufferPercent] = useState(0);
  const targetBufferPercentRef = useRef(0);
  const [skipTimes, setSkipTimes] = useState(null);
  const [activeSkipType, setActiveSkipType] = useState(null);
  const [showEndScreen, setShowEndScreen] = useState(false);
  const [endScreenCountdown, setEndScreenCountdown] = useState(10);
  const [endScreenRecommendations, setEndScreenRecommendations] = useState([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(() => {
    const initial = readSettingNumber(appSettingsRef.current?.defaultVolume, 100, 0, 100);
    return Math.min(1, Math.max(0, initial / 100));
  });
  const [isMuted, setIsMuted] = useState(false);
  const [volumeHud, setVolumeHud] = useState(null); // { level: number, isMuted: boolean }
  const volumeHudTimerRef = useRef(null);
  const defaultVolumeAppliedRef = useRef(false);

  // defaultVolume may arrive after mount (settings load), so apply it once when known.
  useEffect(() => {
    if (defaultVolumeAppliedRef.current) return;
    const raw = appSettingsRef.current?.defaultVolume;
    if (raw === undefined || raw === null) return;
    defaultVolumeAppliedRef.current = true;
    const next = Math.min(1, Math.max(0, readSettingNumber(raw, 100, 0, 100) / 100));
    setVolume(next);
    if (videoRef.current) videoRef.current.volume = next;
  }, [appSettings]);

  const showVolumeHud = useCallback((vol, muted) => {
    if (volumeHudTimerRef.current) clearTimeout(volumeHudTimerRef.current);
    setVolumeHud({ level: Math.round(vol * 100), isMuted: Boolean(muted) });
    volumeHudTimerRef.current = setTimeout(() => {
      setVolumeHud(null);
      volumeHudTimerRef.current = null;
    }, 1500);
  }, []);

  const adjustVolume = useCallback((delta) => {
    const video = videoRef.current;
    setVolume(prev => {
      const next = Math.max(0, Math.min(1, Math.round((prev + delta) * 20) / 20)); // 5% steps
      if (video) {
        video.volume = next;
        if (delta > 0 && (video.muted || isMuted)) {
          video.muted = false;
          setIsMuted(false);
          showVolumeHud(next, false);
          return next;
        }
        showVolumeHud(next, video.muted || isMuted);
      } else {
        showVolumeHud(next, isMuted);
      }
      return next;
    });
  }, [isMuted, showVolumeHud]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume;
    }
  }, [volume]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);

  useEffect(() => {
    const syncFullscreen = () => {
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null;
      setIsFullscreen(Boolean(fsEl));
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
    };
  }, []);

  // ─── Floating (mini) player ────────────────────────────────────────────────
  // Keeps the stream alive in a draggable picture-in-picture-style window while the
  // user keeps browsing the catalogue. Position is persisted per device.
  const [isMini, setIsMini] = useState(false);
  const [miniPos, setMiniPos] = useState({ x: null, y: null });
  const miniDragRef = useRef(null);

  const toggleMiniPlayer = useCallback(() => {
    setIsMini(prev => {
      const next = !prev;
      if (next) {
        try {
          const saved = localStorage.getItem('aniflix_mini_pos');
          if (saved) {
            const parsed = JSON.parse(saved);
            if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) setMiniPos(parsed);
          }
        } catch {}
      }
      return next;
    });
    setShowControls(true);
  }, []);

  const handleMiniPointerDown = useCallback((e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = containerRef.current?.getBoundingClientRect?.();
    miniDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseX: rect ? rect.left : window.innerWidth - 440,
      baseY: rect ? rect.top : window.innerHeight - 280,
      moved: false
    };
    const onMove = (ev) => {
      const drag = miniDragRef.current;
      if (!drag) return;
      const width = rect ? rect.width : 420;
      const height = rect ? rect.height : 236;
      const nx = Math.max(4, Math.min(window.innerWidth - width - 4, drag.baseX + ev.clientX - drag.startX));
      const ny = Math.max(4, Math.min(window.innerHeight - height - 4, drag.baseY + ev.clientY - drag.startY));
      if (Math.abs(ev.clientX - drag.startX) > 3 || Math.abs(ev.clientY - drag.startY) > 3) drag.moved = true;
      setMiniPos({ x: nx, y: ny });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const drag = miniDragRef.current;
      miniDragRef.current = null;
      if (drag?.moved) {
        setMiniPos(current => {
          try { localStorage.setItem('aniflix_mini_pos', JSON.stringify(current)); } catch {}
          return current;
        });
      }
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
  }, []);

  const togglePictureInPicture = useCallback(async () => {
    try {
      const video = videoRef.current;
      if (!video) return;
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        return;
      }
      if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') {
        await video.requestPictureInPicture();
      } else if (typeof video.webkitSetPresentationMode === 'function') {
        // iOS Safari fallback (inline -> picture-in-picture)
        video.webkitSetPresentationMode(
          video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture'
        );
      }
    } catch (err) {
      console.warn('[PiP] Not available:', err?.message || err);
    }
  }, []);

  // M3U8 link & quality features
  const [copiedLink, setCopiedLink] = useState(false);
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [customInputUrl, setCustomInputUrl] = useState('');
  const [availableQualities, setAvailableQualities] = useState([]);
  const [currentQualityIndex, setCurrentQualityIndex] = useState(-1); // -1 = Auto
  const [showQualityMenu, setShowQualityMenu] = useState(false);

  // Stream Source Switcher state (HiAnime, Anime1.me, FramexTV)
  // activeSource is the source the USER picked. It is never overwritten by a server
  // response (doing so re-triggered the resolver and reloaded the video mid-playback,
  // which is exactly what made "switching source" feel broken).
  const [activeSource, setActiveSource] = useState('auto');
  const [resolvedSource, setResolvedSource] = useState('');
  const resolveSeqRef = useRef(0);
  const pendingSeekRef = useRef(null);
  const [availableSources, setAvailableSources] = useState([]);
  const [showSourceMenu, setShowSourceMenu] = useState(false);
  const [isEmbedSource, setIsEmbedSource] = useState(false);
  const [isMp4, setIsMp4] = useState(false);
  const [mediaType, setMediaType] = useState('');
  const mediaTypeRef = useRef('');
  const [serverPlaybackUrl, setServerPlaybackUrl] = useState('');
  const [needsUserGesture, setNeedsUserGesture] = useState(false);
  const [fsrBackend, setFsrBackend] = useState('');
  const [fsrNotice, setFsrNotice] = useState('');
  const [embedMeta, setEmbedMeta] = useState(null); // { watchUrl, videoId, channel, videoTitle }
  const [ytGeoBlocked, setYtGeoBlocked] = useState(false);
  const [errorDetails, setErrorDetails] = useState(null); // { reasonCode, statusCode, externalSearchUrl, attempts: [], playbackError }
  const [copiedDebug, setCopiedDebug] = useState(false);
  const sourceMenuRef = useRef(null);

  // Listen for YouTube iframe player postMessage events (e.g. error code 150/101 for geo-block)
  useEffect(() => {
    const handleYouTubeMessage = (event) => {
      if (!event.origin || (!event.origin.includes('youtube.com') && !event.origin.includes('youtube-nocookie.com'))) {
        return;
      }
      let payload = event.data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (!payload) return;

      // Detect YouTube error event: code 150 (not allowed in embedded or geo-blocked in country),
      // 101 (same as 150), 100 (not found/removed)
      if (payload.event === 'onError' || (payload.info && [150, 101, 100, 2].includes(payload.info))) {
        console.warn('[VideoPlayer] YouTube player onError event captured:', payload);
        setYtGeoBlocked(true);
      }
    };

    window.addEventListener('message', handleYouTubeMessage);
    return () => window.removeEventListener('message', handleYouTubeMessage);
  }, []);

  // In-Player Episode Drawer state
  const [showEpisodeDrawer, setShowEpisodeDrawer] = useState(false);
  const [episodeDrawerChunk, setEpisodeDrawerChunk] = useState(0);
  const [uploadedEpisodes, setUploadedEpisodes] = useState([]);

  // Auto-play next episode countdown
  const [autoPlayCountdown, setAutoPlayCountdown] = useState(null);
  const countdownTimerRef = useRef(null);

  // Official Trailer PV mode
  const [isPlayingTrailer, setIsPlayingTrailer] = useState(false);

  // Resume playback timestamp
  const [resumedTime, setResumedTime] = useState(null);
  const [showResumeNotice, setShowResumeNotice] = useState(false);

  // Dynamic Chinese title resolution
  const [chineseInfo, setChineseInfo] = useState(null);

  // Platform & External Players Detection
  const platform = getPlatformInfo();
  const [showExternalMenu, setShowExternalMenu] = useState(false);
  const externalMenuRef = useRef(null);

  // Screen Size & Orientation Auto-Detection
  const [screenInfo, setScreenInfo] = useState(() => {
    if (typeof window === 'undefined') return { width: 1920, height: 1080, isLandscape: true, isMobile: false, isSmallScreen: false };
    const w = window.innerWidth;
    const h = window.innerHeight;
    const mobileUA = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return {
      width: w,
      height: h,
      isLandscape: w > h,
      isMobile: mobileUA || w < 768,
      isSmallScreen: w < 640
    };
  });

  useEffect(() => {
    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const mobileUA = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      setScreenInfo({
        width: w,
        height: h,
        isLandscape: w > h,
        isMobile: mobileUA || w < 768,
        isSmallScreen: w < 640
      });
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  // Debug overlay & hidden options
  const [showDebugPanel, setShowDebugPanel] = useState(false);
  const [showHiddenOptions, setShowHiddenOptions] = useState(false);
  const [contextMenuPos, setContextMenuPos] = useState({ x: 0, y: 0 });
  const [showContextMenu, setShowContextMenu] = useState(false);
  const [debugStats, setDebugStats] = useState({});
  const debugIntervalRef = useRef(null);

  const getClampedMenuPos = (rawX, rawY) => {
    const menuWidth = 220;
    const menuHeight = 320;
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1920;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 1080;
    const x = Math.min(Math.max(12, rawX), winW - menuWidth - 12);
    const y = (rawY + menuHeight + 12 > winH)
      ? Math.max(12, rawY - menuHeight - 8)
      : Math.min(rawY, winH - menuHeight - 12);
    return { x, y };
  };

  // Touch screen gestures & Double-Tap ripple state
  const [seekRipple, setSeekRipple] = useState(null); // { type, text, side }
  const seekRippleTimeoutRef = useRef(null);
  const durationRef = useRef(duration);
  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);
  const lastTapTimeRef = useRef(0);
  const singleTapTimerRef = useRef(null);
  const longPressTimerRef = useRef(null);
  const showControlsRef = useRef(showControls);
  useEffect(() => {
    showControlsRef.current = showControls;
  }, [showControls]);
  const touchStartedControlsVisibleRef = useRef(false);
  const touchStartedOnInteractiveRef = useRef(false);
  const lastTouchTimeRef = useRef(0);

  // Interactive scrubber with thumbnail preview & buffer tracking
  const seekbarRef = useRef(null);
  const previewVideoRef = useRef(null);
  const previewHlsRef = useRef(null);
  const [previewActivated, setPreviewActivated] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const pendingPreviewSeekRef = useRef(null);
  const [videoFit, setVideoFit] = useState('contain'); // 'contain' | 'cover' | 'fill'
  const [isFsrActive, setIsFsrActive] = useState(false);
  const [showFsrMenu, setShowFsrMenu] = useState(false);
  // Bumped whenever the user changes the FSR preset so the lifecycle effect re-evaluates
  // immediately (instead of waiting for the periodic resolution poll).
  const [fsrRevision, setFsrRevision] = useState(0);
  // 'overlay' => SubtitleOverlay draws the cue text (native cues hidden),
  // 'native'  => the browser paints ::cue because the cue list was not readable.
  const [subtitleRenderMode, setSubtitleRenderMode] = useState('native');
  const [perfHudStats, setPerfHudStats] = useState(null);
  const [hoverTime, setHoverTime] = useState(null);
  const [hoverPercent, setHoverPercent] = useState(0);
  const [hoverPixelX, setHoverPixelX] = useState(0);
  const [isHoveringSeekbar, setIsHoveringSeekbar] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const isScrubbingRef = useRef(false);
  useEffect(() => {
    isScrubbingRef.current = isScrubbing;
  }, [isScrubbing]);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const lastScrubPreviewTimeRef = useRef(0);
  const lastMainSeekTimeRef = useRef(0);
  const scrubThrottleTimerRef = useRef(null);

  // Reliably extract preview poster artwork (supports banner, image, or AniList coverImage object)
  const previewPosterUrl = useMemo(() => {
    let raw = '';
    if (typeof anime?.bannerImage === 'string' && anime.bannerImage) raw = anime.bannerImage;
    else if (typeof anime?.image === 'string' && anime.image) raw = anime.image;
    else if (typeof anime?.coverImage === 'string' && anime.coverImage) raw = anime.coverImage;
    else if (anime?.coverImage?.extraLarge) raw = anime.coverImage.extraLarge;
    else if (anime?.coverImage?.large) raw = anime.coverImage.large;
    else if (anime?.coverImage?.medium) raw = anime.coverImage.medium;
    return toCachedImageUrl(raw);
  }, [anime]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (externalMenuRef.current && !externalMenuRef.current.contains(e.target)) {
        setShowExternalMenu(false);
      }
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(e.target)) {
        setShowSourceMenu(false);
      }
      if (subMenuRef.current && !subMenuRef.current.contains(e.target)) {
        setShowSubtitlesMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  // Debug stats polling (only when panel is open)
  useEffect(() => {
    if (!showDebugPanel) {
      clearInterval(debugIntervalRef.current);
      return;
    }
    const updateStats = () => {
      const video = videoRef.current;
      const hls = hlsRef.current;
      const effectiveLevel = hls
        ? (hls.currentLevel >= 0
            ? hls.currentLevel
            : (hls.loadLevel >= 0 ? hls.loadLevel : (hls.nextLoadLevel >= 0 ? hls.nextLoadLevel : -1)))
        : -1;
      const activeLvl = (hls && hls.levels && effectiveLevel >= 0) ? hls.levels[effectiveLevel] : null;

      // Stream native resolution
      const streamRes = (video && video.videoWidth && video.videoHeight)
        ? `${video.videoWidth} × ${video.videoHeight}`
        : activeLvl
        ? `${activeLvl.width || 0} × ${activeLvl.height || 0}`
        : '—';

      // Rendered / viewport resolution
      const renderRes = video
        ? `${Math.round(video.clientWidth)} × ${Math.round(video.clientHeight)}`
        : '—';

      // Windowed / screen resolution & DPR
      const windowRes = typeof window !== 'undefined'
        ? `${window.innerWidth} × ${window.innerHeight} (DPR ${window.devicePixelRatio || 1})`
        : '—';

      // Frame Drop & Playback Quality
      let frameStats = '0 / 0 (0.00%)';
      if (video && typeof video.getVideoPlaybackQuality === 'function') {
        const q = video.getVideoPlaybackQuality();
        const total = q.totalVideoFrames || 0;
        const dropped = q.droppedVideoFrames || 0;
        const rate = total > 0 ? ((dropped / total) * 100).toFixed(2) : '0.00';
        frameStats = `${dropped} / ${total} (${rate}%)`;
      }

      // Audio Sampling Rate & Channel Configuration
      let audioHz = '48,000 Hz';
      try {
        const audioCtx = window._aniAudioCtx || (window._aniAudioCtx = new (window.AudioContext || window.webkitAudioContext)());
        if (audioCtx && audioCtx.sampleRate) {
          audioHz = `${audioCtx.sampleRate.toLocaleString()} Hz`;
        }
      } catch {}

      const activeAudioTrack = (hls && hls.audioTracks && hls.audioTracks.length > 0)
        ? hls.audioTracks[hls.audioTrack >= 0 ? hls.audioTrack : 0]
        : null;
      const audioTrackInfo = activeAudioTrack
        ? `${activeAudioTrack.name || activeAudioTrack.lang || '立體聲'} · ${audioHz}`
        : `立體聲 (2ch) · ${audioHz}`;

      // Video Codec Info
      const isMp4Stream = isMp4 || mediaType === MEDIA_KINDS.MP4;
      const videoCodec = activeLvl?.videoCodec
        ? activeLvl.videoCodec.split('.')[0].toUpperCase() + ` (${activeLvl.videoCodec})`
        : (activeLvl?.codecSet || (isMp4Stream ? 'MP4 (H.264 / AVC)' : 'H.264 / AVC'));

      // Live HLS / VOD / Native MP4 Telemetry
      const telemetry = streamTelemetryRef.current || {};
      let hlsLevelText = '—';
      let hlsBandwidthText = '—';
      let hlsLatencyText = '—';

      if (hls) {
        const heightTag = activeLvl?.height ? ` · ${activeLvl.height}p` : '';
        if (hls.currentLevel === -1) {
          hlsLevelText = effectiveLevel >= 0
            ? `Auto (Level ${effectiveLevel}${heightTag})`
            : 'Auto (ABR)';
        } else {
          hlsLevelText = `Level ${hls.currentLevel}${heightTag}`;
        }

        const bwBps = hls.bandwidthEstimate || telemetry.fragBwBps || activeLvl?.bitrate || 0;
        hlsBandwidthText = bwBps > 0 ? `${Math.round(bwBps / 1000)} kbps` : '測速中…';

        if (Number.isFinite(hls.latency) && hls.latency > 0) {
          hlsLatencyText = `${hls.latency.toFixed(2)}s`;
        } else if (telemetry.fragRttMs > 0) {
          hlsLatencyText = `${(telemetry.fragRttMs / 1000).toFixed(2)}s`;
        } else if (telemetry.firstFrameLatencyMs > 0) {
          hlsLatencyText = `${(telemetry.firstFrameLatencyMs / 1000).toFixed(2)}s`;
        } else {
          hlsLatencyText = '0.00s';
        }
      } else {
        const engineLabel = telemetry.engine === 'native-hls'
          ? 'Native HLS'
          : isMp4Stream
          ? 'MP4'
          : 'Native';
        const sourceTag = resolvedSource || (isMp4Stream ? 'Direct' : 'Stream');
        hlsLevelText = `${engineLabel} · ${sourceTag}`;

        let matchedEntry = null;
        try {
          const entries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
            ? performance.getEntriesByType('resource')
            : [];
          const targetHint = streamUrl || rawStreamUrl || '';
          for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (!entry?.name) continue;
            if ((targetHint && entry.name.includes(targetHint)) || entry.name.includes('/api/proxy')) {
              matchedEntry = entry;
              break;
            }
          }
        } catch {}

        if (matchedEntry && matchedEntry.transferSize > 0 && matchedEntry.duration > 0) {
          const kbps = Math.round((matchedEntry.transferSize * 8) / matchedEntry.duration);
          hlsBandwidthText = kbps > 0 ? `${kbps} kbps` : 'Direct Stream';
        } else if (typeof navigator !== 'undefined' && navigator.connection?.downlink > 0) {
          hlsBandwidthText = `~${Math.round(navigator.connection.downlink * 1000)} kbps`;
        } else {
          hlsBandwidthText = isMp4Stream ? 'Direct MP4' : 'Native Stream';
        }

        if (matchedEntry && matchedEntry.responseStart > matchedEntry.requestStart) {
          const rttMs = matchedEntry.responseStart - matchedEntry.requestStart;
          hlsLatencyText = `${(rttMs / 1000).toFixed(2)}s`;
        } else if (matchedEntry && matchedEntry.duration > 0) {
          hlsLatencyText = `${(matchedEntry.duration / 1000).toFixed(2)}s`;
        } else if (telemetry.firstFrameLatencyMs > 0) {
          hlsLatencyText = `${(telemetry.firstFrameLatencyMs / 1000).toFixed(2)}s`;
        } else {
          hlsLatencyText = '0.00s';
        }
      }

      setDebugStats({
        currentTime: video ? video.currentTime.toFixed(2) : '—',
        duration: video ? video.duration?.toFixed(2) : '—',
        buffered: video && video.buffered.length > 0
          ? `${video.buffered.start(0).toFixed(1)}s – ${video.buffered.end(video.buffered.length - 1).toFixed(1)}s`
          : '—',
        readyState: video ? ['HAVE_NOTHING','HAVE_METADATA','HAVE_CURRENT_DATA','HAVE_FUTURE_DATA','HAVE_ENOUGH_DATA'][video.readyState] : '—',
        networkState: video ? ['EMPTY','IDLE','LOADING','NO_SOURCE'][video.networkState] : '—',
        streamRes,
        renderRes,
        windowRes,
        frameStats,
        audioTrackInfo,
        videoCodec,
        playbackRate: video ? video.playbackRate : '—',
        volume: video ? (video.muted ? 'MUTED' : `${Math.round(video.volume * 100)}%`) : '—',
        hlsLevel: hlsLevelText,
        hlsBandwidth: hlsBandwidthText,
        hlsLatency: hlsLatencyText,
        subtitles: subtitles.length,
        selectedSub: selectedSubIndex === -1 ? 'Off' : subtitles[selectedSubIndex]?.lang || '—',
        streamUrl: rawStreamUrl ? rawStreamUrl.slice(0, 60) + '…' : streamUrl ? streamUrl.slice(0, 60) + '…' : '—',
        gpuProfile: gpuSettings?.gpuProfile || '—',
        hwDecode: gpuDecodeStatusRef.current?.hwDecodeActive === true
          ? `ON${gpuDecodeStatusRef.current?.hwDecodeCodecs?.length ? ` (${gpuDecodeStatusRef.current.hwDecodeCodecs.slice(0, 3).join('/')})` : ''}`
          : gpuDecodeStatusRef.current?.hwDecodeActive === false
            ? 'SW'
            : 'AUTO',
        upscale: gpuSettings?.upscaleEngine === 'nvidia-vsr'
          ? 'RTX VSR'
          : gpuSettings?.upscaleEngine === 'intel-vsr'
            ? 'Intel VSR'
            : (isFsrActive ? 'FSR ON' : (gpuSettings?.enableUpscale ? 'ON' : 'OFF')),
        audioMode,
        episode,
      });
    };
    if (gpuDecodeStatusRef.current === null && typeof window !== 'undefined' && window.aniflixDesktop?.desktop?.getGpuStatus) {
      window.aniflixDesktop.desktop.getGpuStatus()
        .then((res) => {
          if (res && typeof res.hwDecodeActive === 'boolean') {
            gpuDecodeStatusRef.current = res;
            updateStats();
          }
        })
        .catch(() => {});
    }
    updateStats();
    debugIntervalRef.current = setInterval(updateStats, 800);
    return () => clearInterval(debugIntervalRef.current);
  }, [showDebugPanel, subtitles, selectedSubIndex, rawStreamUrl, streamUrl, gpuSettings, isFsrActive, audioMode, episode, resolvedSource, mediaType, isMp4]);

  // Close context menu on click elsewhere
  useEffect(() => {
    const handler = () => setShowContextMenu(false);
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);


  useEffect(() => {
    if (!anime?.id || anime.titleZhTW || anime.titleZhCN || anime.titleZh) return;
    let cancelled = false;
    const romaji = anime.title?.romaji || '';
    const native = anime.title?.native || '';
    const english = anime.title?.english || '';
    const targetLang = currentLang === 'zh-CN' ? 'zh-CN' : 'zh-TW';

    fetch(`/api/anime/${anime.id}/chinese-info?romaji=${encodeURIComponent(romaji)}&native=${encodeURIComponent(native)}&english=${encodeURIComponent(english)}&lang=${targetLang}`)
      .then(r => r.json())
      .then(d => {
        if (!cancelled && d.success) {
          setChineseInfo(d);
        }
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [anime, currentLang]);

  const rawTitle = anime?.title?.english || anime?.title?.romaji || anime?.title?.native || 'Anime';
  
  // Localized title (prioritizes Traditional or Simplified Chinese when active, or Japanese if ja)
  const displayTitle = (
    currentLang === 'ja'
      ? (anime?.title?.native || anime?.title?.romaji || anime?.title?.english)
      : currentLang === 'zh-CN'
      ? (anime?.titleZhCN || chineseInfo?.titleZh || anime?.titleZh || anime?.titleZhTW || chineseInfo?.titleZhTW)
      : currentLang === 'zh-TW'
      ? (anime?.titleZhTW || chineseInfo?.titleZh || anime?.titleZh || anime?.titleZhCN || chineseInfo?.titleZhCN)
      : (anime?.title?.english || anime?.title?.romaji || anime?.title?.native)
  ) || rawTitle;

  const subTitle = (currentLang === 'ja')
    ? (anime?.title?.romaji && anime?.title?.romaji !== displayTitle ? anime?.title?.romaji : anime?.title?.english || '')
    : (currentLang === 'zh-TW' || currentLang === 'zh-CN')
    ? (anime?.title?.english || anime?.title?.romaji || (displayTitle !== anime?.title?.native ? anime?.title?.native : ''))
    : (anime?.titleZhTW || chineseInfo?.titleZh || anime?.title?.romaji || '');

  const progressKey = `aniflix_progress_${anime?.id || rawTitle}_${episode}`;

  // Helper to ensure any external stream URL routes via backend proxy
  const toPlayableUrl = (url, ref = referer) => {
    if (!url || typeof url !== 'string') return '';
    let trimmed = url.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('//')) {
      trimmed = `https:${trimmed}`;
    }
    if (
      trimmed.startsWith('/api/proxy') ||
      trimmed.startsWith('/api/subtitles/') ||
      trimmed.startsWith('/api/downloads/')
    ) {
      return trimmed;
    }
    if (typeof window !== 'undefined' && window.location?.origin) {
      try {
        const parsed = new URL(trimmed, window.location.origin);
        if (parsed.origin === window.location.origin && /^\/api\/(proxy|subtitles|downloads)\b/i.test(parsed.pathname)) {
          return `${parsed.pathname}${parsed.search}`;
        }
      } catch {}
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return `/api/proxy?url=${encodeURIComponent(trimmed)}&referer=${encodeURIComponent(ref || 'https://zokoanime.video/')}`;
    }
    return trimmed;
  };

  // iOS Safari rejects play() if the async stream resolution outlived the opening tap.
  // Surface a real "tap to play" overlay instead of silently showing a frozen frame.
  const safePlay = useCallback((videoEl) => {
    if (!videoEl) return;
    try {
      const promise = videoEl.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch((err) => {
          if (err?.name === 'NotAllowedError') {
            setNeedsUserGesture(true);
            setIsPlaying(false);
            setIsBuffering(false);
          }
        });
      }
    } catch {}
  }, []);

  // Localized title as a ref: the resolver must not re-run just because the async
  // Chinese-title lookup finished (that used to restart playback a second after opening).
  const displayTitleRef = useRef(displayTitle);
  useEffect(() => {
    displayTitleRef.current = displayTitle;
  }, [displayTitle]);

  // Fetch Stream & Local Subtitles concurrently
  useEffect(() => {
    let isCancelled = false;
    let resolved = false;
    // Generation token: a slow resolution for source A must never overwrite source B.
    const seq = ++resolveSeqRef.current;
    // Keep the playhead when the user switches line/source or the episode reloads.
    const previousVideo = videoRef.current;
    if (previousVideo && Number.isFinite(previousVideo.currentTime) && previousVideo.currentTime > 3) {
      pendingSeekRef.current = previousVideo.currentTime;
    }
    setSubtitles([]);
    setSelectedSubIndex(-1);
    autoSkippedIntroRef.current = false;
    setSubtitleRenderMode('native');
    setIsBuffering(true);
    setBufferPercent(0);
    setDisplayBufferPercent(0);
    targetBufferPercentRef.current = 0;
    setErrorMessage('');
    setResolvedSource('');
    setYtGeoBlocked(false);
    setEmbedMeta(null);
    if (!directStreamUrl) {
      // Tear down the previous line immediately; leaving it running behind an error (or
      // behind the newly resolved line) made switching sources look like it did nothing.
      setStreamUrl('');
      setRawStreamUrl('');
    }
    setAvailableQualities([]);
    setCurrentQualityIndex(-1);
    setIsMp4(false);
    setIsEmbedSource(false);
    mediaTypeRef.current = '';
    setMediaType('');
    setServerPlaybackUrl('');
    setNeedsUserGesture(false);

    async function loadStream() {
      if (directStreamUrl) {
        setStreamUrl(directStreamUrl);
        setRawStreamUrl(directStreamUrl);
        setIsBuffering(false);
        return;
      }

      // Check if anime is unreleased beforehand
      if (anime?.status === 'NOT_YET_RELEASED' || anime?.episodes === 0) {
        setIsBuffering(false);
        setErrorMessage(`《${displayTitleRef.current || rawTitle}》本季尚未正式開播 (Coming Soon)。您可以搶先欣賞官方宣傳預告片 (PV)！`);
        return;
      }

      const timeoutId = setTimeout(() => {
        if (!isCancelled && !resolved && seq === resolveSeqRef.current) {
          setIsBuffering(false);
          setErrorMessage(prev => prev || '串流載入逾時。您可以嘗試切換備用線路、使用備用網頁播放器或外部 MPV 播放器。');
        }
      }, 25000);

      try {
        const candidateTitles = [
          anime?.title?.romaji,
          anime?.title?.english,
          anime?.title?.native,
          anime?.titleZhTW,
          anime?.titleZhCN,
          chineseInfo?.titleZh
        ].filter(Boolean);

        const maxAiredCap = getMaxAiredCap(anime);

        const streamPromise = fetch('/api/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeTitle: rawTitle,
            episode,
            mode: currentAudioMode,
            candidates: candidateTitles,
            maxAiredCap,
            source: activeSource,
            anilistId: anime?.id,
            season: anime?.seasonNumber || anime?.season || 1,
            synonyms: anime?.synonyms || [],
            trailer: anime?.trailer || null,
            lang: (typeof localStorage !== 'undefined' && localStorage.getItem('aniflix_lang')) || 'zh-TW'
          })
        }).then(r => r.json());

        // Concurrently query local subtitles on user's machine (e.g. downloads folder)
        const localSubsPromise = fetch(`/api/subtitles/local?animeTitle=${encodeURIComponent(displayTitleRef.current || rawTitle)}&episode=${episode}`)
          .then(r => r.json())
          .catch(() => ({ success: false, subtitles: [] }));

        const [streamRes, localSubsRes] = await Promise.all([streamPromise, localSubsPromise]);
        clearTimeout(timeoutId);

        if (!isCancelled && seq === resolveSeqRef.current) {
          resolved = true;
          const hasValidStream = streamRes.success && streamRes.data && (streamRes.data.proxiedStreamUrl || streamRes.data.streamUrl);
          if (hasValidStream) {
            const raw = streamRes.data.streamUrl;
            const proxied = streamRes.data.proxiedStreamUrl || toPlayableUrl(raw, streamRes.data.referer);
            const refHeader = streamRes.data.referer || 'https://zokoanime.video/';

            if (streamRes.data.availableSources) {
              setAvailableSources(streamRes.data.availableSources);
            }
            // Display only — never feed the resolved source back into activeSource.
            setResolvedSource(streamRes.data.activeSource || '');
            const resolvedType = String(streamRes.data.type || '').toLowerCase();
            const resolvedKind = resolveMediaKind({
              type: resolvedType,
              isMp4: Boolean(streamRes.data.isMp4),
              isEmbed: Boolean(streamRes.data.isEmbed),
              rawUrl: raw,
              proxiedUrl: proxied
            });
            setIsEmbedSource(resolvedKind === MEDIA_KINDS.EMBED || Boolean(streamRes.data.isEmbed));
            setIsMp4(resolvedKind === MEDIA_KINDS.MP4);
            mediaTypeRef.current = resolvedKind;
            setMediaType(resolvedKind);
            setServerPlaybackUrl(streamRes.data.playbackUrl || '');
            setEmbedMeta(streamRes.data.isEmbed ? {
              watchUrl: streamRes.data.watchUrl,
              videoId: streamRes.data.videoId,
              channel: streamRes.data.channel,
              videoTitle: streamRes.data.videoTitle
            } : null);
            setYtGeoBlocked(false);

            setRawStreamUrl(raw);
            setStreamUrl(proxied);
            setReferer(refHeader);
            setCustomInputUrl(raw);
            setAudioNotice(streamRes.data.audioNotice || null);

            const rawRemoteSubs = Array.isArray(streamRes.data.subtitles) ? streamRes.data.subtitles : [];
            const hasProxiedList = Array.isArray(streamRes.data.proxiedSubtitles) && streamRes.data.proxiedSubtitles.length > 0;
            const normalizeRemoteSub = (s) => {
              if (!s) return s;
              const rawUrl = s.proxyUrl || s.url || '';
              if (!rawUrl) return { ...s, url: '' };
              const finalUrl = /^\/(?:api|subtitles)\//i.test(rawUrl)
                ? rawUrl
                : toPlayableUrl(rawUrl, refHeader);
              return { ...s, url: finalUrl };
            };
            const remoteSubs = hasProxiedList
              ? streamRes.data.proxiedSubtitles.map(normalizeRemoteSub)
              : rawRemoteSubs.map(normalizeRemoteSub);

            const localSubs = (localSubsRes.success && Array.isArray(localSubsRes.subtitles))
              ? localSubsRes.subtitles
              : [];

            let combinedSubs = [...localSubs, ...remoteSubs];

            // Detect existing subtitle languages
            const hasTw = combinedSubs.some(s => isTradZh(s.lang));
            const hasCn = combinedSubs.some(s => isSimpZh(s.lang));
            const hasJa = combinedSubs.some(s => isJapanese(s.lang));

            // Pick the best base track for on-the-fly AI translation. Prefer the ORIGINAL
            // upstream URL (streamRes.data.subtitles) over the already-proxied one: the old
            // code wrapped "/api/proxy?..." inside another /api/subtitles/translate URL,
            // which the server could not fetch (relative URL -> HTTP 500 -> no subtitles).
            const candidatesForTranslation = [
              ...rawRemoteSubs.filter(s => s && s.url),
              ...remoteSubs.filter(s => s && s.url)
            ];
            const translateSource =
              candidatesForTranslation.find(s => /(eng|english|\ben\b)/i.test(s.lang || '')) ||
              candidatesForTranslation[0];

            if (translateSource && translateSource.url) {
              // Unwrap a proxied URL so the server talks to the CDN directly.
              const baseSubUrl = translateSource.url;
              const aiTracks = [];
              const mkAi = (lang, code) => ({
                lang,
                url: `/api/subtitles/translate?url=${encodeURIComponent(baseSubUrl)}&referer=${encodeURIComponent(refHeader)}&targetLang=${code}`,
                isAi: true
              });
              if (!hasTw) aiTracks.push(mkAi('繁體中文 (AI 翻譯)', 'zh-TW'));
              if (!hasCn) aiTracks.push(mkAi('简体中文 (AI 翻译)', 'zh-CN'));
              if (!hasJa) aiTracks.push(mkAi('日本語 (AI 翻訳)', 'ja'));
              // Preserve valid embedded label entries alongside URL tracks.
              combinedSubs = [...localSubs, ...aiTracks, ...remoteSubs.filter(s => s && (s.url || s.isEmbedded))];
              // De-duplicate by language label so the menu is not flooded.
              const seenLabels = new Set();
              combinedSubs = combinedSubs.filter(s => {
                const key = String(s.lang || '').trim();
                if (!key || seenLabels.has(key)) return false;
                seenLabels.add(key);
                return true;
              });
            }

            setSubtitles(combinedSubs);

            // Auto-select the preferred track: the explicit defaultSubtitleLang setting
            // wins over the UI language, and "off" starts with subtitles disabled.
            const preferredLang = String(appSettingsRef.current?.defaultSubtitleLang || currentLang || 'zh-TW');
            setSelectedSubIndex(preferredLang === 'off' ? -1 : preferredSubtitleIndex(combinedSubs, preferredLang));
          } else {
            if (streamRes.data?.availableSources) {
              setAvailableSources(streamRes.data.availableSources);
            }
            const rawErr = streamRes.error || streamRes.data?.error || '';
            const isAiredErr = rawErr.includes('not officially aired');
            const isGeoErr = rawErr.toLowerCase().includes('country') || rawErr.toLowerCase().includes('unavailable') || activeSource === 'youtube';
            if (isGeoErr && activeSource === 'youtube') {
              setYtGeoBlocked(true);
            }
            const friendlyErr = isAiredErr
              ? `《${displayTitleRef.current || rawTitle}》第 ${episode} 集目前尚未正式播映 (未發行)。`
              : (rawErr || '來源端查無此集數之串流資源，您可以嘗試其他集數或欣賞官方預告片。');
            setErrorMessage(friendlyErr);
            setErrorDetails({
              reasonCode: streamRes.data?.reasonCode || null,
              statusCode: streamRes.data?.statusCode || null,
              externalSearchUrl: streamRes.data?.externalSearchUrl || null,
              attempts: Array.isArray(streamRes.data?.attemptErrors) ? streamRes.data.attemptErrors : [],
              playbackError: null
            });
          }
        }
      } catch (err) {
        console.error('Failed to load stream:', err);
        if (!isCancelled) {
          setErrorMessage(err.message || '網路連線異常，無法取得串流位址。');
          setErrorDetails({
            reasonCode: 'NETWORK_ERROR',
            statusCode: null,
            externalSearchUrl: null,
            attempts: [{ source: activeSource, name: activeSource, reasonCode: 'NETWORK_ERROR', reason: err.message || '網路連線異常' }],
            playbackError: null
          });
        }
      } finally {
        if (!isCancelled) setIsBuffering(false);
      }
    }

    loadStream();
    return () => { isCancelled = true; };
    // NOTE: displayTitle / currentLang are intentionally NOT dependencies — they change
    // asynchronously and must never trigger a re-resolve + playback restart.
  }, [anime?.id, episode, currentAudioMode, rawTitle, directStreamUrl, activeSource]);

  // Load live uploaded episodes list
  useEffect(() => {
    let active = true;
    async function loadEpisodes() {
      try {
        const candidateTitles = [
          anime?.title?.romaji,
          anime?.title?.english,
          anime?.title?.native,
          anime?.titleZhTW,
          anime?.titleZhCN,
          chineseInfo?.titleZh
        ].filter(Boolean);

        const maxAiredCap = getMaxAiredCap(anime);

        const params = new URLSearchParams();
        if (candidateTitles.length > 0) params.set('candidates', JSON.stringify(candidateTitles));
        if (maxAiredCap) params.set('maxAiredCap', String(maxAiredCap));

        const res = await fetch(`/api/anime/${encodeURIComponent(rawTitle)}/episodes?${params.toString()}`);
        const data = await res.json();
        if (active && data.success && Array.isArray(data.uploadedEpisodes)) {
          const filtered = maxAiredCap ? data.uploadedEpisodes.filter(e => e <= maxAiredCap) : data.uploadedEpisodes;
          setUploadedEpisodes(filtered);
        }
      } catch {}
    }
    loadEpisodes();
    return () => { active = false; };
  }, [rawTitle, anime, chineseInfo]);

  const maxEp = Math.max(
    totalEpisodes || anime?.episodes || 12,
    uploadedEpisodes.length > 0 ? Math.max(...uploadedEpisodes) : 1
  );

  const EP_CHUNK_SIZE = 50;
  const totalEpChunks = Math.ceil(maxEp / EP_CHUNK_SIZE);
  const allEpisodes = Array.from({ length: maxEp }, (_, i) => i + 1);

  // Sync initial drawer chunk to current episode
  useEffect(() => {
    const chunkIdx = Math.floor((episode - 1) / EP_CHUNK_SIZE);
    setEpisodeDrawerChunk(chunkIdx);
  }, [episode]);

  // Auto-play next episode countdown
  const handleVideoEnded = () => {
    try { localStorage.removeItem(progressKey); } catch {}
    if (readSettingBoolean(appSettingsRef.current?.autoPlayNextEpisode, true) && onNextEpisode && episode < maxEp) {
      setAutoPlayCountdown(5);
    }
  };

  useEffect(() => {
    if (autoPlayCountdown === null) return;
    if (autoPlayCountdown > 0) {
      countdownTimerRef.current = setTimeout(() => {
        setAutoPlayCountdown(c => (c !== null ? c - 1 : null));
      }, 1000);
      return () => clearTimeout(countdownTimerRef.current);
    } else if (autoPlayCountdown === 0) {
      setAutoPlayCountdown(null);
      if (onNextEpisode) onNextEpisode();
    }
  }, [autoPlayCountdown, onNextEpisode]);

    // Load AniSkip intervals (OP / ED timestamps)
  useEffect(() => {
    let cancelled = false;
    const animeId = anime?.id;
    if (!animeId) return;
    fetch("/api/anime/" + animeId + "/skip-times?episode=" + episode + "&duration=" + (duration || 1440))
      .then(r => r.json())
      .then(d => {
        if (!cancelled && d.success && Array.isArray(d.intervals)) {
          const op = d.intervals.find(i => i.type === "op");
          const ed = d.intervals.find(i => i.type === "ed");
          setSkipTimes({ op: op || null, ed: ed || null });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [anime?.id, episode, duration]);

  // Handle Skip OP / Skip ED action (AniSkip markers, else the configured fallback window)
  const handleSkipOpOrEd = () => {
    const video = videoRef.current;
    if (!video) return;
    const totalDuration = video.duration || 0;
    if (activeSkipType === "op") {
      const end = skipTimes?.op
        ? skipTimes.op.end
        : readSettingNumber(getAppSetting('skipIntroSeconds', 85), 85, 0, 600);
      if (end > 0) {
        video.currentTime = end + 0.5;
        setCurrentTime(end + 0.5);
      }
      setActiveSkipType(null);
    } else if (activeSkipType === "ed") {
      const start = skipTimes?.ed
        ? skipTimes.ed.start
        : Math.max(0, totalDuration - readSettingNumber(getAppSetting('skipOutroSeconds', 90), 90, 0, 600));
      if (totalDuration > 0) {
        video.currentTime = start + 0.5;
        setCurrentTime(start + 0.5);
      }
      setActiveSkipType(null);
    }
  };

    // End-Screen recommendation auto-play countdown effect
  useEffect(() => {
    if (!showEndScreen) return;
    if (endScreenCountdown > 0) {
      const t = setTimeout(() => setEndScreenCountdown(c => c - 1), 1000);
      return () => clearTimeout(t);
    } else if (endScreenCountdown === 0) {
      if (endScreenRecommendations.length > 0) {
        const nextTarget = endScreenRecommendations[0];
        setShowEndScreen(false);
        if (onSelectEpisode) onSelectEpisode(nextTarget, 1);
      }
    }
  }, [showEndScreen, endScreenCountdown, endScreenRecommendations, onSelectEpisode]);

  const cancelAutoPlay = () => {
    if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    setAutoPlayCountdown(null);
  };

  // Resume progress logic
  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    setDuration(video.duration || 0);
    if (streamLoadStartRef.current > 0 && streamTelemetryRef.current.firstFrameLatencyMs === 0) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      streamTelemetryRef.current.firstFrameLatencyMs = Math.max(0, now - streamLoadStartRef.current);
    }

    // defaultPlaybackSpeed applies per episode (a manual change during playback
    // still wins until the next episode loads).
    try {
      const preferredRate = Number(getAppSetting('defaultPlaybackSpeed', '1.0'));
      if (Number.isFinite(preferredRate) && preferredRate > 0.1) {
        video.playbackRate = preferredRate;
      }
    } catch {}

    // A source/line switch keeps the playhead: seek straight back to where the user was.
    const pending = pendingSeekRef.current;
    if (pending && Number.isFinite(video.duration) && pending < video.duration - 2) {
      try {
        video.currentTime = pending;
        setCurrentTime(pending);
      } catch {}
      pendingSeekRef.current = null;
      return;
    }
    pendingSeekRef.current = null;

    if (readSettingBoolean(getAppSetting('rememberPlaybackPosition', true), true) === false) {
      try { localStorage.removeItem(progressKey); } catch {}
      return;
    }

    try {
      const saved = localStorage.getItem(progressKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        const totalDuration = video.duration || 0;
        // autoResumeThresholdPercent: never auto-resume something that was watched
        // almost to the end (the user would land on the credits).
        const threshold = readSettingNumber(getAppSetting('autoResumeThresholdPercent', 90), 90, 50, 100);
        const watchedPercent = totalDuration > 0 ? (parsed.time / totalDuration) * 100 : 0;
        if (
          parsed.time &&
          parsed.time > 10 &&
          parsed.time < (totalDuration || 1000) - 20 &&
          watchedPercent <= threshold
        ) {
          video.currentTime = parsed.time;
          setCurrentTime(parsed.time);
          setResumedTime(parsed.time);
          setShowResumeNotice(true);
          setTimeout(() => setShowResumeNotice(false), 6000);
        }
      }
    } catch {}
  };

  // Real-time Buffer Progress Calculation & Tracking
  const updateBufferProgress = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;

    const cur = video.currentTime || 0;
    const dur = video.duration || 0;

    let curBufEnd = cur;
    if (video.buffered && video.buffered.length > 0) {
      try {
        for (let i = 0; i < video.buffered.length; i++) {
          if (video.buffered.start(i) <= cur + 0.5 && video.buffered.end(i) >= cur) {
            curBufEnd = video.buffered.end(i);
            break;
          }
        }
      } catch {}
    }

    setBufferedEnd(curBufEnd);

    const aheadSec = Math.max(0, curBufEnd - cur);
    const remainingSec = dur > cur ? dur - cur : 10;
    const targetSec = Math.max(2, Math.min(8, remainingSec));

    let targetPct = 0;
    if (video.readyState >= 3) {
      targetPct = 100;
      if (!video.seeking) {
        setIsBuffering(false);
      }
    } else {
      targetPct = Math.min(99, Math.round((aheadSec / targetSec) * 100));
    }

    targetBufferPercentRef.current = targetPct;
    setBufferPercent(targetPct);
  }, []);

  // Smooth real-time buffer progress animation loop (50 -> 85 -> 97 -> 100%)
  useEffect(() => {
    if (!isBuffering) {
      targetBufferPercentRef.current = 100;
      setDisplayBufferPercent(100);
      return;
    }

    updateBufferProgress();

    const interval = setInterval(() => {
      updateBufferProgress();

      const video = videoRef.current;
      if (video && video.readyState >= 3 && !video.seeking) {
        setDisplayBufferPercent(100);
        setIsBuffering(false);
        return;
      }

      setDisplayBufferPercent((prev) => {
        const target = targetBufferPercentRef.current;
        if (prev >= target) {
          if (target >= 100) {
            setIsBuffering(false);
            return 100;
          }
          // Gently creep forward while buffering before playback is ready so UI feels active
          if (prev < 97 && target < 97) {
            return prev + 1;
          }
          return prev;
        }
        const diff = target - prev;
        const step = Math.max(1, Math.ceil(diff * 0.25));
        const next = Math.min(100, prev + step);
        if (next >= 100) {
          setIsBuffering(false);
        }
        return next;
      });
    }, 70);

    return () => clearInterval(interval);
  }, [isBuffering, updateBufferProgress]);

  const handleTimeUpdate = () => {
    if (isScrubbingRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    const cur = video.currentTime;
    setCurrentTime(cur);

    if (isBuffering && video.readyState >= 3) {
      setIsBuffering(false);
    }

    // Buffer percentage & buffered range calculation
    updateBufferProgress();

    // Skip OP / ED detection. AniSkip markers win; otherwise the configured
    // skipIntroSeconds / skipOutroSeconds windows provide a usable fallback button.
    const totalDuration = video.duration || 0;
    const fallbackIntro = readSettingNumber(getAppSetting('skipIntroSeconds', 85), 85, 0, 600);
    const fallbackOutro = readSettingNumber(getAppSetting('skipOutroSeconds', 90), 90, 0, 600);
    const opWindow = skipTimes?.op
      || (fallbackIntro > 2 ? { start: 0, end: Math.min(fallbackIntro, totalDuration > 0 ? totalDuration : fallbackIntro) } : null);
    const edWindow = skipTimes?.ed
      || (fallbackOutro > 2 && totalDuration > fallbackOutro
        ? { start: Math.max(0, totalDuration - fallbackOutro), end: totalDuration }
        : null);

    let nextSkipType = null;
    if (opWindow && cur >= opWindow.start && cur < opWindow.end - 1) {
      nextSkipType = 'op';
    } else if (edWindow && cur >= edWindow.start && cur < edWindow.end - 1) {
      nextSkipType = 'ed';
    }
    setActiveSkipType(nextSkipType);

    // autoSkipIntro jumps the fallback intro window once per episode.
    if (
      nextSkipType === 'op' &&
      readSettingBoolean(getAppSetting('autoSkipIntro', false), false) &&
      !autoSkippedIntroRef.current &&
      opWindow
    ) {
      autoSkippedIntroRef.current = true;
      try {
        video.currentTime = opWindow.end + 0.5;
        setCurrentTime(opWindow.end + 0.5);
      } catch {}
      return;
    }

    setDuration(totalDuration);

    if (cur > 5 && readSettingBoolean(getAppSetting('rememberPlaybackPosition', true), true)) {
      try {
        localStorage.setItem(progressKey, JSON.stringify({
          time: cur,
          duration: video.duration || 0,
          updatedAt: Date.now()
        }));
      } catch {}
    }
  };

  const handleRestartFromBeginning = () => {
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
      setCurrentTime(0);
      setShowResumeNotice(false);
    }
  };

  // ─── HLS helpers (embedded subtitle / audio / quality preferences) ─────────

  // Embedded (in-manifest) subtitle tracks announced by hls.js. Appended AFTER the
  // external tracks so the existing index-based selection stays valid.
  const mergeEmbeddedSubtitleTracks = useCallback((hlsInstance) => {
    const rawTracks = Array.isArray(hlsInstance?.subtitleTracks) ? hlsInstance.subtitleTracks : [];
    if (rawTracks.length === 0) return;
    const embedded = rawTracks.map((track, index) => ({
      isEmbedded: true,
      hlsTrackId: index,
      lang: track?.name || track?.lang || `內嵌字幕 ${index + 1}`,
      label: track?.name || track?.lang || '',
      hlsLang: track?.lang || '',
      url: ''
    }));

    const external = (subtitlesRef.current || []).filter(sub => !isHlsEmbeddedSubtitle(sub));
    const merged = [...external, ...embedded];
    subtitlesRef.current = merged;
    setSubtitles(merged);

    // Nothing selected yet (stream only ships embedded tracks): honour defaultSubtitleLang.
    if (selectedSubIndexRef.current !== -1) return;
    const preferredLang = String(appSettingsRef.current?.defaultSubtitleLang || currentLangRef.current || 'zh-TW');
    if (preferredLang === 'off') return;
    const matchesLang = (label) => {
      if (preferredLang === 'zh-TW') return isTradZh(label);
      if (preferredLang === 'zh-CN') return isSimpZh(label);
      if (preferredLang === 'ja') return isJapanese(label);
      return /(eng|english|\ben\b)/i.test(label);
    };
    const match = embedded.find(track => matchesLang(`${track.lang} ${track.label}`));
    if (!match) return;
    const mergedIndex = merged.indexOf(match);
    if (mergedIndex >= 0) setSelectedSubIndex(mergedIndex);
  }, []);

  // Native HLS (iOS Safari) announces in-manifest subtitle tracks on video.textTracks
  // without hls.js. Collect any non-<track> subtitle/caption TextTracks and merge them.
  const mergeNativeHlsEmbeddedTracks = useCallback((videoEl) => {
    if (!videoEl || !videoEl.textTracks || hlsRef.current) return;
    const domTracks = new Set();
    trackElementRefs.current?.forEach?.((el) => {
      if (el?.track) domTracks.add(el.track);
    });
    const embedded = [];
    for (let i = 0; i < videoEl.textTracks.length; i++) {
      const track = videoEl.textTracks[i];
      if (!track || domTracks.has(track)) continue;
      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;
      embedded.push({
        isEmbedded: true,
        isNativeHls: true,
        nativeTrackId: i,
        lang: track.label || track.language || `內嵌字幕 ${embedded.length + 1}`,
        label: track.label || track.language || '',
        hlsLang: track.language || '',
        url: ''
      });
    }
    if (embedded.length === 0) return;

    const external = (subtitlesRef.current || []).filter(sub => !isNativeEmbeddedSubtitle(sub));
    const merged = [...external, ...embedded];
    subtitlesRef.current = merged;
    setSubtitles(merged);

    if (selectedSubIndexRef.current !== -1) return;
    const preferredLang = String(appSettingsRef.current?.defaultSubtitleLang || currentLangRef.current || 'zh-TW');
    if (preferredLang === 'off') return;
    const matchesLang = (label) => {
      if (preferredLang === 'zh-TW') return isTradZh(label);
      if (preferredLang === 'zh-CN') return isSimpZh(label);
      if (preferredLang === 'ja') return isJapanese(label);
      return /(eng|english|\ben\b)/i.test(label);
    };
    const match = embedded.find(track => matchesLang(`${track.lang} ${track.label}`));
    if (!match) return;
    const mergedIndex = merged.indexOf(match);
    if (mergedIndex >= 0) setSelectedSubIndex(mergedIndex);
  }, []);

  // defaultQuality caps ABR instead of hard-locking a level, so adaptive switching
  // still works *below* the user's preferred ceiling.
  const applyDefaultQualityCap = useCallback((hlsInstance, levels) => {
    const preferred = String(appSettingsRef.current?.defaultQuality || 'auto');
    if (!hlsInstance || preferred === 'auto') return;
    const targetHeight = parseInt(preferred, 10);
    if (!Number.isFinite(targetHeight) || targetHeight <= 0) return;
    let bestIndex = -1;
    let bestDelta = Infinity;
    (levels || []).forEach((level, index) => {
      const height = Number(level?.height) || 0;
      if (!height) return;
      const delta = Math.abs(height - targetHeight);
      if (delta < bestDelta) {
        bestDelta = delta;
        bestIndex = index;
      }
    });
    if (bestIndex < 0) return;
    try { hlsInstance.autoLevelCapping = bestIndex; } catch {}
  }, []);

  // preferredAudioLang: pick the matching audio rendition (if the stream has any).
  const applyPreferredAudioTrack = useCallback((hlsInstance) => {
    if (!hlsInstance) return;
    const tracks = Array.isArray(hlsInstance.audioTracks) ? hlsInstance.audioTracks : [];
    if (tracks.length === 0) return;
    const preferredAudio = String(appSettingsRef.current?.preferredAudioLang || 'ja').toLowerCase();
    const index = tracks.findIndex(track => {
      const label = `${track?.name || ''} ${track?.lang || ''}`.toLowerCase();
      if (preferredAudio === 'ja') return /(japanese|\bja\b|日本語)/.test(label);
      if (preferredAudio === 'zh') return /(chinese|\bzh\b|中文|國語|粤|粵)/.test(label);
      if (preferredAudio === 'en') return /(english|\ben\b)/.test(label);
      return false;
    });
    if (index >= 0) {
      try { hlsInstance.audioTrack = index; } catch {}
    }
  }, []);

  // Setup HLS or Native Video (Supporting HLS .m3u8 & direct .mp4 streams)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamUrl || isEmbedSource) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      // Release the previous stream/media element source: keeping the old decoder
      // alive is what made long binge sessions grow the process memory.
      if (video && !isEmbedSource) {
        try { video.pause(); } catch {}
        try { video.removeAttribute('src'); } catch {}
        try { video.srcObject = null; } catch {}
        try { video.load(); } catch {}
      }
      return;
    }

    const playable = toPlayableUrl(streamUrl, referer);
    const playbackKind = mediaType || mediaTypeRef.current || resolveMediaKind({
      isMp4,
      rawUrl: rawStreamUrl,
      proxiedUrl: streamUrl
    });
    const hlsSupported = Hls.isSupported();
    const nativeHlsSupported = Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
    const engine = resolvePlaybackEngine({
      kind: playbackKind,
      proxied: playable.includes('/api/proxy'),
      hlsSupported,
      nativeHls: nativeHlsSupported
    });

    streamLoadStartRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
    streamTelemetryRef.current = {
      fragRttMs: 0,
      fragBwBps: 0,
      firstFrameLatencyMs: 0,
      engine
    };

    // Imperatively enforce inline playback & CORS before attaching stream source (R8 iOS Safari).
    video.playsInline = true;
    try {
      video.crossOrigin = 'anonymous';
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.setAttribute('x5-playsinline', 'true');
    } catch {}

    let cleanupNativeHlsTrackListeners = null;

    if (engine === 'native' || engine === 'native-hls') {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (engine === 'native-hls') {
        const onNativeTrackUpdate = () => mergeNativeHlsEmbeddedTracks(video);
        video.addEventListener('loadedmetadata', onNativeTrackUpdate);
        video.textTracks?.addEventListener?.('addtrack', onNativeTrackUpdate);
        cleanupNativeHlsTrackListeners = () => {
          video.removeEventListener('loadedmetadata', onNativeTrackUpdate);
          video.textTracks?.removeEventListener?.('addtrack', onNativeTrackUpdate);
        };
      }
      video.src = playable;
      setIsBuffering(false);
      safePlay(video);
    } else if (engine === 'hls') {
      if (hlsRef.current) hlsRef.current.destroy();

      // Buffer budget comes from the app settings (defaults 30s forward / 15s back).
      // Both are clamped AND the byte budget is capped, so a long binge cannot grow
      // the renderer heap without bound.
      const maxBufferSeconds = readSettingNumber(appSettingsRef.current?.hlsMaxBufferSeconds, 30, 5, 120);
      const backBufferSeconds = readSettingNumber(appSettingsRef.current?.hlsBackBufferSeconds, 15, 0, 60);
      // compactRamMode caps the buffers + byte budget regardless of a larger user value.
      // It defaults ON (the "keep the renderer lean" profile); users who want long readahead
      // can turn it off in Performance settings.
      const compactRamMode = readSettingBoolean(appSettingsRef.current?.compactRamMode, true);
      const effectiveMaxBufferSeconds = compactRamMode ? Math.min(maxBufferSeconds, 30) : maxBufferSeconds;
      const effectiveBackBufferSeconds = compactRamMode ? Math.min(backBufferSeconds, 15) : backBufferSeconds;
      const maxBufferBytes = Math.min(
        compactRamMode ? 96 * 1024 * 1024 : 192 * 1024 * 1024,
        Math.max(16 * 1024 * 1024, Math.round(effectiveMaxBufferSeconds * 2 * 1024 * 1024))
      );

      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        // Start-up oriented tuning: cap the rendition to the real element size (a 1080p
        // stream on a 720p phone/NAS-transcoded box only adds latency), keep a compact
        // forward buffer, and use generous but bounded retries so one slow segment does
        // not surface as a fatal error.
        capLevelToPlayerSize: true,
        startLevel: -1,
        abrEwmaDefaultEstimate: 1500000,
        maxStarvationDelay: 4,
        maxLoadingDelay: 4,
        backBufferLength: effectiveBackBufferSeconds,
        maxBufferLength: Math.max(4, Math.min(effectiveMaxBufferSeconds, compactRamMode ? 30 : 60)),
        maxMaxBufferLength: Math.max(6, effectiveMaxBufferSeconds),
        maxBufferSize: maxBufferBytes,
        enableSoftwareAES: false,
        manifestLoadingTimeOut: 15000,
        manifestLoadingMaxRetry: 3,
        levelLoadingTimeOut: 15000,
        levelLoadingMaxRetry: 3,
        fragLoadingTimeOut: 25000,
        fragLoadingMaxRetry: 4
      });
      hlsRef.current = hls;

      hls.loadSource(playable);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (event, data) => {
        setIsBuffering(false);
        if (data.levels && data.levels.length > 0) {
          setAvailableQualities(data.levels.map((lvl, index) => ({
            id: index,
            height: lvl.height || 0,
            name: lvl.height ? `${lvl.height}p` : `Level ${index + 1}`
          })));
          applyDefaultQualityCap(hls, data.levels);
        }
        applyPreferredAudioTrack(hls);
        // Some packs ship subtitles inside the manifest instead of sidecar files.
        mergeEmbeddedSubtitleTracks(hls);
        safePlay(video);
      });

      if (Hls.Events.SUBTITLE_TRACKS_UPDATED) {
        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => mergeEmbeddedSubtitleTracks(hls));
      }
      if (Hls.Events.AUDIO_TRACKS_UPDATED) {
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => applyPreferredAudioTrack(hls));
      }

      hls.on(Hls.Events.LEVEL_SWITCHED, (event, data) => {
        setCurrentQualityIndex(data.level);
      });

      hls.on(Hls.Events.BUFFER_STALLED, () => {
        setIsBuffering(true);
        updateBufferProgress();
      });
      hls.on(Hls.Events.BUFFER_APPENDED, () => {
        updateBufferProgress();
        if (video.readyState >= 3) {
          targetBufferPercentRef.current = 100;
          setDisplayBufferPercent(100);
          setIsBuffering(false);
        }
      });
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        updateBufferProgress();
        if (video.readyState >= 3) {
          targetBufferPercentRef.current = 100;
          setDisplayBufferPercent(100);
          setIsBuffering(false);
        }
      });
      hls.on(Hls.Events.FRAG_LOADED, (event, data) => {
        const stats = data?.frag?.stats;
        if (stats) {
          const loading = stats.loading;
          const rttMs = loading && Number.isFinite(loading.end) && Number.isFinite(loading.start)
            ? Math.max(0, loading.end - loading.start)
            : 0;
          const segBwBps = (stats.loaded > 0 && rttMs > 0)
            ? (stats.loaded * 8 * 1000) / rttMs
            : (Number(stats.bwEstimate) || 0);
          if (rttMs > 0) streamTelemetryRef.current.fragRttMs = rttMs;
          if (segBwBps > 0) streamTelemetryRef.current.fragBwBps = segBwBps;
        }
        updateBufferProgress();
      });
      hls.on(Hls.Events.FRAG_LOAD_PROGRESS, (event, data) => {
        updateBufferProgress();
        if (data?.stats?.total > 0) {
          const fragPct = Math.min(99, Math.round((data.stats.loaded / data.stats.total) * 100));
          if (fragPct > targetBufferPercentRef.current) {
            targetBufferPercentRef.current = Math.max(targetBufferPercentRef.current, Math.round(fragPct * 0.75));
          }
        }
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.details === 'bufferStalledError') {
          setIsBuffering(true);
          updateBufferProgress();
          return;
        }
        if (data.details === 'bufferSeekOverHole') {
          return;
        }
        if (!data.fatal && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          return;
        }
        console.warn('[HLS Error Event]', data.type, data.details, data.fatal);
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              console.log('[HLS] Attempting network error recovery...');
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              console.log('[HLS] Attempting media error recovery...');
              hls.recoverMediaError();
              break;
            default:
              console.error('[HLS] Fatal unrecoverable error:', data);
              hls.destroy();
              setIsBuffering(false);
              setErrorMessage(`Playback error: ${data.details || 'stream failure'}. You can try opening with MPV.`);
            setErrorDetails({
              reasonCode: 'HLS_ERROR',
              statusCode: data?.response?.code || null,
              externalSearchUrl: null,
              attempts: [],
              playbackError: `${data.type || 'HLS'} / ${data.details || 'unknown'}${data?.response?.code ? ` (HTTP ${data.response.code})` : ''}`
            });
              break;
          }
        }
      });
    } else {
      // Unknown/custom URL: let the browser try it natively (Safari HLS included).
      video.src = playable;
      safePlay(video);
    }

    return () => {
      if (cleanupNativeHlsTrackListeners) cleanupNativeHlsTrackListeners();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      // Episode switch / unmount: tear the media element source down completely.
      try { video.pause(); } catch {}
      try { video.removeAttribute('src'); } catch {}
      try { video.srcObject = null; } catch {}
      try { video.load(); } catch {}
    };
  }, [streamUrl, rawStreamUrl, mediaType]);

  // Reset lazy hover-preview activation when switching streams/episodes.
  useEffect(() => {
    setPreviewActivated(false);
  }, [streamUrl]);

  // Activate hover-preview HLS only after the user interacts with the seekbar,
  // avoiding a second simultaneous proxy stream during passive playback.
  useEffect(() => {
    if ((isHoveringSeekbar || isScrubbing) && !previewActivated && streamUrl && !isEmbedSource) {
      setPreviewActivated(true);
    }
  }, [isHoveringSeekbar, isScrubbing, previewActivated, streamUrl, isEmbedSource]);

  // Setup Preview HLS instance for hover thumbnail seekbar (lazy on first hover/scrub)
  useEffect(() => {
    const previewVideo = previewVideoRef.current;
    if (!previewActivated || !previewVideo || !streamUrl || isEmbedSource) {
      if (previewHlsRef.current) {
        previewHlsRef.current.destroy();
        previewHlsRef.current = null;
      }
      return;
    }

    previewVideo.muted = true;
    previewVideo.defaultMuted = true;
    previewVideo.playsInline = true;
    try {
      previewVideo.setAttribute('playsinline', '');
      previewVideo.setAttribute('webkit-playsinline', '');
    } catch {}

    setPreviewReady(false);
    setIsPreviewLoading(false);
    pendingPreviewSeekRef.current = null;
    const playable = toPlayableUrl(streamUrl, referer);
    const previewKind = mediaType || mediaTypeRef.current || resolveMediaKind({ isMp4, rawUrl: rawStreamUrl, proxiedUrl: streamUrl });
    const isDirectMp4 = previewKind === MEDIA_KINDS.MP4;

    if (isDirectMp4) {
      if (previewHlsRef.current) {
        previewHlsRef.current.destroy();
        previewHlsRef.current = null;
      }
      previewVideo.src = playable;
      try { previewVideo.load(); } catch {}
    } else if (Hls.isSupported() && (playable.includes('.m3u8') || playable.includes('/api/proxy'))) {
      if (previewHlsRef.current) previewHlsRef.current.destroy();

      // The hover-preview only needs a couple of seconds around the cursor, so it gets
      // a deliberately tiny buffer (independent of the main player's settings).
      const previewMaxBuffer = Math.max(3, Math.min(6, readSettingNumber(appSettingsRef.current?.hlsMaxBufferSeconds, 30, 5, 120)));
      const previewHls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        autoStartLoad: true,
        backBufferLength: Math.min(4, Math.max(0, readSettingNumber(appSettingsRef.current?.hlsBackBufferSeconds, 15, 0, 60))),
        maxBufferLength: previewMaxBuffer,
        maxMaxBufferLength: previewMaxBuffer + 6,
        maxBufferSize: 12 * 1024 * 1024,
        enableSoftwareAES: false,
      });
      previewHlsRef.current = previewHls;

      previewHls.loadSource(playable);
      previewHls.attachMedia(previewVideo);

      previewHls.on(Hls.Events.MANIFEST_PARSED, (e, data) => {
        if (data.levels && data.levels.length > 0) {
          // Select lowest video resolution level for fast thumbnail rendering
          const videoLevels = data.levels
            .map((lvl, idx) => ({ lvl, idx }))
            .filter(item => (item.lvl.height || 0) > 0);
          const candidates = videoLevels.length > 0 ? videoLevels : data.levels.map((lvl, idx) => ({ lvl, idx }));
          let lowestIndex = candidates[0].idx;
          let lowestScore = Infinity;
          candidates.forEach(({ lvl, idx }) => {
            const score = (lvl.height || 0) * 1000000 + (lvl.bitrate || 0);
            if (score < lowestScore) {
              lowestScore = score;
              lowestIndex = idx;
            }
          });
          previewHls.currentLevel = lowestIndex;
        }
      });

      previewHls.on(Hls.Events.ERROR, (e, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            previewHls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            previewHls.recoverMediaError();
          }
        }
      });
    } else {
      previewVideo.src = playable;
    }

    return () => {
      if (previewHlsRef.current) {
        previewHlsRef.current.destroy();
        previewHlsRef.current = null;
      }
    };
  }, [previewActivated, streamUrl, referer, mediaType]);

  // Keep preview video in sync with real stream playback position when idle (only once activated)
  useEffect(() => {
    if (previewActivated && previewReady && videoRef.current && previewVideoRef.current && !isHoveringSeekbar && !isScrubbing) {
      try {
        if (Math.abs(previewVideoRef.current.currentTime - currentTime) > 5) {
          previewVideoRef.current.currentTime = currentTime;
        }
      } catch {}
    }
  }, [previewActivated, previewReady, currentTime, isHoveringSeekbar, isScrubbing]);

  // Tracks that can actually be attached to <video> (some sources list an embedded /
  // hardcoded track with an empty URL, which would otherwise render <track src=""> and
  // request the app HTML as if it were WebVTT).
  const playableSubtitles = useMemo(
    () => (Array.isArray(subtitles) ? subtitles.filter(s => s && s.url && !s.isEmbedded) : []),
    [subtitles]
  );

  const selectedSubtitle = selectedSubIndex >= 0 ? subtitles[selectedSubIndex] : null;
  const selectedEmbeddedSubtitle = isHlsEmbeddedSubtitle(selectedSubtitle) || isNativeEmbeddedSubtitle(selectedSubtitle);

  // Synchronize the selected subtitle track.
  //   * embedded (hls.js) track -> hls.subtitleTrack + subtitleDisplay = false
  //   * native-hls / external / local <track> -> mode "hidden" + SubtitleOverlay (styled cue text)
  //   * While FSR is active, NEVER revert to 'native' because the <video> sits behind the opaque FSR <canvas>.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !video.textTracks) return;
    const hls = hlsRef.current;
    const selected = selectedSubIndex >= 0 ? subtitles[selectedSubIndex] : null;

    if (isHlsEmbeddedSubtitle(selected)) {
      if (hls) {
        try {
          hls.subtitleDisplay = false;
          if (typeof selected.hlsTrackId === 'number') hls.subtitleTrack = selected.hlsTrackId;
        } catch {}
      }
      setSubtitleRenderMode('overlay');

      if (isFsrActive) {
        return;
      }

      // If hls.js never exposes parseable cues when FSR is OFF, fall back to its native renderer,
      // and recover back to 'overlay' as soon as cues arrive.
      let cancelled = false;
      const hasEmbeddedCues = () => {
        for (let i = 0; i < video.textTracks.length; i++) {
          const track = video.textTracks[i];
          if (track && track.kind !== 'metadata' && track.cues && track.cues.length > 0) {
            return true;
          }
        }
        return false;
      };
      const recoverOverlay = () => {
        if (cancelled) return;
        if (hasEmbeddedCues()) {
          if (hls) {
            try { hls.subtitleDisplay = false; } catch {}
          }
          setSubtitleRenderMode('overlay');
        }
      };
      const timer = setTimeout(() => {
        if (cancelled) return;
        if (!hasEmbeddedCues() && hls) {
          try { hls.subtitleDisplay = true; } catch {}
          setSubtitleRenderMode('native');
        }
      }, 1500);

      video.textTracks.addEventListener?.('addtrack', recoverOverlay);
      const trackCleanups = [];
      for (let i = 0; i < video.textTracks.length; i++) {
        const t = video.textTracks[i];
        if (!t || t.kind === 'metadata') continue;
        t.addEventListener?.('cuechange', recoverOverlay);
        trackCleanups.push(() => t.removeEventListener?.('cuechange', recoverOverlay));
      }

      return () => {
        cancelled = true;
        clearTimeout(timer);
        video.textTracks.removeEventListener?.('addtrack', recoverOverlay);
        trackCleanups.forEach(fn => fn());
      };
    }

    // External or native-hls track selected: stop hls.js from rendering an embedded track on top.
    if (hls) {
      try { hls.subtitleDisplay = true; } catch {}
      if (typeof hls.subtitleTrack === 'number' && hls.subtitleTrack !== -1) {
        try { hls.subtitleTrack = -1; } catch {}
      }
    }

    const nativeSelected = isNativeEmbeddedSubtitle(selected);
    const targetTrackEl = selected && !nativeSelected ? trackElementRefs.current.get(selected) : null;
    const targetLabel = String(selected?.lang || selected?.label || '').trim();

    const resolveTargetTrack = () => {
      if (!selected) return null;
      if (nativeSelected) {
        return video.textTracks[selected.nativeTrackId] || null;
      }
      if (targetTrackEl?.track) return targetTrackEl.track;
      if (targetLabel) {
        for (let i = 0; i < video.textTracks.length; i++) {
          const t = video.textTracks[i];
          if (t && t.kind !== 'metadata' && t.label === targetLabel) return t;
        }
      }
      return null;
    };

    const hasSelectableExternal = Boolean(selected && !nativeSelected && playableSubtitles.includes(selected));
    if (!selected || (!nativeSelected && !hasSelectableExternal)) {
      for (let i = 0; i < video.textTracks.length; i++) {
        const t = video.textTracks[i];
        if (t && t.kind !== 'metadata') t.mode = 'disabled';
      }
      setSubtitleRenderMode('native');
      return;
    }

    const cuesAccessible = (track) => Boolean(track && track.cues && track.cues.length > 0);

    const syncTracks = (mode) => {
      const targetTrack = resolveTargetTrack();
      for (let i = 0; i < video.textTracks.length; i++) {
        const t = video.textTracks[i];
        if (!t || t.kind === 'metadata') continue;
        const isMatch = targetTrack
          ? t === targetTrack
          : (Boolean(targetLabel) && t.label === targetLabel);
        t.mode = isMatch ? mode : 'disabled';
      }
      return targetTrack;
    };

    let cancelled = false;
    let fallbackTimer = null;

    const initialTrack = syncTracks('hidden');
    setSubtitleRenderMode('overlay');

    // With FSR active, SubtitleOverlay owns cue rendering unconditionally (direct VTT fetch
    // fallback covers empty/slow/iOS TextTrack.cues). Never switch to 'native'.
    if (isFsrActive) {
      const onTrackReady = () => {
        if (!cancelled) syncTracks('hidden');
      };
      initialTrack?.addEventListener?.('load', onTrackReady);
      video.textTracks.addEventListener?.('addtrack', onTrackReady);
      return () => {
        cancelled = true;
        initialTrack?.removeEventListener?.('load', onTrackReady);
        video.textTracks.removeEventListener?.('addtrack', onTrackReady);
      };
    }

    const checkAccess = () => {
      if (cancelled) return;
      const track = syncTracks('hidden') || resolveTargetTrack();
      if (cuesAccessible(track)) {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        syncTracks('hidden');
        setSubtitleRenderMode('overlay');
        return;
      }
      // Do not prematurely fall back while <track> is still loading (readyState === 1).
      if (targetTrackEl && targetTrackEl.readyState === 1) return;
      if (fallbackTimer) return;
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (cancelled) return;
        const latestTrack = resolveTargetTrack();
        if (targetTrackEl && targetTrackEl.readyState === 1) return;
        if (!cuesAccessible(latestTrack) && !selected?.url) {
          syncTracks('showing');
          setSubtitleRenderMode('native');
        }
      }, 1500);
    };

    const onTrackCueOrLoad = () => checkAccess();
    initialTrack?.addEventListener?.('load', onTrackCueOrLoad);
    initialTrack?.addEventListener?.('cuechange', onTrackCueOrLoad);
    targetTrackEl?.addEventListener?.('load', onTrackCueOrLoad);
    video.textTracks.addEventListener?.('addtrack', onTrackCueOrLoad);
    checkAccess();
    const retryTimer = setTimeout(checkAccess, 400);

    return () => {
      cancelled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      clearTimeout(retryTimer);
      initialTrack?.removeEventListener?.('load', onTrackCueOrLoad);
      initialTrack?.removeEventListener?.('cuechange', onTrackCueOrLoad);
      targetTrackEl?.removeEventListener?.('load', onTrackCueOrLoad);
      video.textTracks.removeEventListener?.('addtrack', onTrackCueOrLoad);
    };
  }, [selectedSubIndex, subtitles, playableSubtitles, isFsrActive, autoConvertSubtitleMode]);

  // Switching the UI language (or the defaultSubtitleLang setting) re-picks the matching
  // track instantly — the stream itself must NOT be re-resolved (that used to restart
  // playback from scratch). A manual pick / local import is never overridden.
  const lastSubtitleLangRef = useRef(null);
  useEffect(() => {
    const preferredLang = String((appSettings && appSettings.defaultSubtitleLang) || currentLang || 'zh-TW');
    if (preferredLang === 'off' || subtitles.length === 0) return;
    const langChanged = lastSubtitleLangRef.current !== preferredLang;
    lastSubtitleLangRef.current = preferredLang;
    if (!langChanged) return;
    setSelectedSubIndex(prev => {
      const next = preferredSubtitleIndex(subtitles, preferredLang);
      return next === -1 ? prev : next;
    });
  }, [currentLang, subtitles, appSettings?.defaultSubtitleLang]);

  // A subtitle file that fails to load (expired CDN link, translation timeout, ...) must
  // fall back to another working track instead of leaving the user with silent captions.
  const handleSubtitleTrackError = (failedUrl) => {
    const failedIndex = subtitles.findIndex(s => s.url === failedUrl);
    if (failedIndex === -1) return;
    const fallbackIndex = subtitles.findIndex((s, i) => i !== failedIndex && s.url);
    if (fallbackIndex === -1) return;
    setSelectedSubIndex(current => (current === failedIndex ? fallbackIndex : current));
  };

  // Handle local subtitle file import (.vtt / .srt / .ass / .ssa)
  const handleImportSubtitle = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      let content = event.target.result;
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.srt')) {
        content = 'WEBVTT\n\n' + content
          .replace(/\r\n|\r/g, '\n')
          .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      } else if (lower.endsWith('.ass') || lower.endsWith('.ssa')) {
        content = convertAssToVtt(content);
      }
      const blob = new Blob([content], { type: 'text/vtt;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      const isTw = isTradZh(file.name);
      const isCn = isSimpZh(file.name);
      const cleanName = file.name.replace(/\.[^/.]+$/, '');
      let tag = `[本地字幕] ${cleanName}`;
      if (isTw) tag = `[本地繁中] ${cleanName}`;
      else if (isCn) tag = `[本地簡中] ${cleanName}`;

      const newTrack = {
        lang: tag,
        url: objectUrl,
        default: true,
        isLocal: true
      };
      setSubtitles(prev => [newTrack, ...prev]);
      setSelectedSubIndex(0);
      setSubtitleRenderMode('overlay');
      // A manual import is an explicit choice: do not let the language auto-pick
      // immediately override it when the track list changes.
      lastSubtitleLangRef.current = String(appSettingsRef.current?.defaultSubtitleLang || currentLangRef.current || 'zh-TW');
      setShowSubtitlesMenu(false);
    };
    reader.readAsText(file);
  };

  // Handle Quality Selection
  const handleSelectQuality = (levelIndex) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
      setCurrentQualityIndex(levelIndex);
      setShowQualityMenu(false);
    }
  };

  // Handle Copying M3U8 Stream URL
  // Copy/external players need a URL that works without the app's Referer/Cookie injection.
  // Prefer the absolute local proxy URL (Range + CORS handled by /api/proxy), never the raw
  // CDN URL that 403s outside the player.
  const getShareableStreamUrl = () => {
    if (serverPlaybackUrl) return toAbsoluteStreamUrl(serverPlaybackUrl);
    const candidate = streamUrl && streamUrl.startsWith('/api/proxy')
      ? streamUrl
      : (rawStreamUrl ? toPlayableUrl(rawStreamUrl, referer) : streamUrl);
    return toAbsoluteStreamUrl(candidate);
  };

  const handleCopyLink = () => {
    const linkToCopy = getShareableStreamUrl();
    if (linkToCopy) {
      navigator.clipboard.writeText(linkToCopy).then(() => {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2200);
      }).catch(err => {
        console.error('Failed to copy link:', err);
      });
    }
  };

  // Handle Custom M3U8 Link Playback
  const handleApplyCustomLink = (e) => {
    e.preventDefault();
    if (!customInputUrl.trim()) return;
    setErrorMessage('');
    setIsBuffering(true);
    setBufferPercent(0);
    setDisplayBufferPercent(0);
    targetBufferPercentRef.current = 0;
    const proxied = toPlayableUrl(customInputUrl.trim(), referer);
    mediaTypeRef.current = '';
    setMediaType('');
    setServerPlaybackUrl('');
    setRawStreamUrl(customInputUrl.trim());
    setStreamUrl(proxied);
    setShowLinkModal(false);
  };

  // Controls Visibility Timeout (10 seconds when playing, 30 seconds when paused)
  const resetControlsTimeout = useCallback((customTimeoutMs) => {
    setShowControls(true);
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
      controlsTimeoutRef.current = null;
    }

    const video = videoRef.current;
    const isCurrentlyPlaying = video ? !video.paused : isPlaying;
    const timeoutMs = customTimeoutMs !== undefined 
      ? customTimeoutMs 
      : (isCurrentlyPlaying ? 10000 : 30000);

    controlsTimeoutRef.current = setTimeout(() => {
      // Do not hide if interactive menus, drawers, or scrubbers are active
      if (
        !showLinkModal &&
        !showQualityMenu &&
        !showSourceMenu &&
        !showContextMenu &&
        !showSubtitlesMenu &&
        !showEpisodeDrawer &&
        !showExternalMenu &&
        !showDebugPanel &&
        !showHiddenOptions &&
        !isScrubbing
      ) {
        setShowControls(false);
      }
    }, timeoutMs);
  }, [
    isPlaying,
    showLinkModal,
    showQualityMenu,
    showSourceMenu,
    showContextMenu,
    showSubtitlesMenu,
    showEpisodeDrawer,
    showExternalMenu,
    showDebugPanel,
    showHiddenOptions,
    isScrubbing
  ]);

  const handleMouseMove = () => {
    resetControlsTimeout();
  };

  // Automatically adjust timeout whenever playback state toggles (10s on play, 30s on pause)
  useEffect(() => {
    resetControlsTimeout();
    return () => {
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
        controlsTimeoutRef.current = null;
      }
    };
  }, [isPlaying, resetControlsTimeout]);

  // Synchronous relative seek with instant scrubber bar & knob follow
  const seekRelative = (seconds) => {
    const video = videoRef.current;
    if (!video) return;
    const maxDur = durationRef.current || video.duration || 0;
    const current = video.currentTime;
    const target = Math.max(0, maxDur > 0 ? Math.min(maxDur, current + seconds) : Math.max(0, current + seconds));
    
    video.currentTime = target;
    setCurrentTime(target);
    handleMouseMove();

    // Check if target is already within buffered range to prevent freeze
    let isAlreadyBuffered = false;
    if (video.buffered && video.buffered.length > 0) {
      for (let i = 0; i < video.buffered.length; i++) {
        if (video.buffered.start(i) <= target && video.buffered.end(i) >= target + 1) {
          isAlreadyBuffered = true;
          break;
        }
      }
    }
    if (isAlreadyBuffered && video.readyState >= 3) {
      setIsBuffering(false);
    }

    const sign = seconds > 0 ? `+${seconds}s` : `${seconds}s`;
    setSeekRipple({
      type: seconds < 0 ? 'rewind' : 'forward',
      text: sign,
      side: seconds < 0 ? 'left' : 'right'
    });
    if (seekRippleTimeoutRef.current) clearTimeout(seekRippleTimeoutRef.current);
    seekRippleTimeoutRef.current = setTimeout(() => {
      setSeekRipple(null);
    }, 700);
  };

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      const video = videoRef.current;
      if (!video) return;
      const arrowStep = readSettingNumber(appSettingsRef.current?.arrowKeySeekSeconds, 5, 1, 60);

      switch (e.key) {
        case 's':
        case 'S':
          if (activeSkipType) {
            e.preventDefault();
            handleSkipOpOrEd();
          }
          break;
        case ' ':
        case 'k':
        case 'K':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          seekRelative(e.shiftKey ? -arrowStep * 2 : -arrowStep);
          break;
        case 'ArrowRight':
          e.preventDefault();
          seekRelative(e.shiftKey ? arrowStep * 2 : arrowStep);
          break;
        case 'j':
        case 'J':
          e.preventDefault();
          seekRelative(-10);
          break;
        case 'l':
        case 'L':
          e.preventDefault();
          seekRelative(10);
          break;
        case 'ArrowUp':
          e.preventDefault();
          adjustVolume(0.05);
          break;
        case 'ArrowDown':
          e.preventDefault();
          adjustVolume(-0.05);
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 'm':
        case 'M':
          e.preventDefault();
          toggleMute();
          break;
        case 'Escape':
          if (showEpisodeDrawer) {
            setShowEpisodeDrawer(false);
          } else if (showLinkModal) {
            setShowLinkModal(false);
          } else if (showQualityMenu) {
            setShowQualityMenu(false);
          } else if (showSubtitlesMenu) {
            setShowSubtitlesMenu(false);
          } else if (!isFullscreen) {
            onClose();
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPlaying, isFullscreen, showLinkModal, showQualityMenu, showSubtitlesMenu, showEpisodeDrawer]);

  // Player Actions
  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleSeek = (e) => {
    const video = videoRef.current;
    if (!video) return;
    const time = parseFloat(e.target.value);
    video.currentTime = time;
    setCurrentTime(time);
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !isMuted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    showVolumeHud(volume, nextMuted);
  };

  const toggleFullscreen = () => {
    const container = containerRef.current;
    if (!container) return;
    if (!document.fullscreenElement) {
      container.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  const handleVideoClick = (e) => {
    // If a touch tap occurred within 650ms, ignore synthetic browser click
    // so tapping to show controls on touch monitor does not accidentally toggle playback
    if (Date.now() - lastTouchTimeRef.current < 650) {
      return;
    }
    // With double-click-to-fullscreen enabled the single-click play/pause is delayed a
    // beat, so the second click of a double click does not toggle playback on the way in.
    if (!doubleClickFullscreenEnabled) {
      togglePlay();
      return;
    }
    if (clickTimerRef.current) return;
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      togglePlay();
    }, 220);
  };

  const handleVideoDoubleClick = () => {
    if (!doubleClickFullscreenEnabled) return;
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    toggleFullscreen();
  };

  useEffect(() => () => {
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }, []);

  // Touch Gestures: Single Tap (Controls), Double Tap (Seek Left/Right, Play/Pause), Long Press (Menu)
  const handleTouchStart = (e) => {
    if (e.touches.length !== 1) return;
    lastTouchTimeRef.current = Date.now();

    // Check if touch target is inside interactive controls (buttons, inputs, sliders, drawers, menus)
    const isInteractive = !!e.target?.closest?.('button, input, select, a, [role="button"], [role="slider"], .interactive-control, .interactive');
    touchStartedOnInteractiveRef.current = isInteractive;
    touchStartedControlsVisibleRef.current = showControlsRef.current;

    if (isInteractive) {
      // User tapped or dragged an interactive button/slider.
      // Reset the 10s/30s inactivity timer so controls stay visible while interacting!
      handleMouseMove();
      return;
    }

    const touch = e.touches[0];
    const touchX = touch.clientX;
    const touchY = touch.clientY;

    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      setContextMenuPos(getClampedMenuPos(touchX, touchY));
      setShowContextMenu(true);
    }, 550);
  };

  const handleTouchMove = () => {
    lastTouchTimeRef.current = Date.now();
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchEnd = (e) => {
    lastTouchTimeRef.current = Date.now();
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }

    if (touchStartedOnInteractiveRef.current) {
      // User tapped or dragged an interactive button/slider.
      // Keep controls visible for 10s/30s, do not toggle or hide controls!
      handleMouseMove();
      return;
    }

    const now = Date.now();
    const timeDiff = now - lastTapTimeRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const touch = e.changedTouches?.[0];
    if (!touch) return;
    const x = touch.clientX - rect.left;
    const widthRatio = x / rect.width;

    if (timeDiff < 300) {
      // Double tap! Cancel single tap controls timer
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }

      if (widthRatio < 0.35) {
        // Double tap left: Seek backward 10s
        seekRelative(-10);
      } else if (widthRatio > 0.65) {
        // Double tap right: Seek forward 10s
        seekRelative(10);
      } else {
        // Double tap center: Toggle play/pause
        togglePlay();
        setSeekRipple({ type: isPlaying ? 'pause' : 'play', text: isPlaying ? '暫停' : '播放', side: 'center' });
        if (seekRippleTimeoutRef.current) clearTimeout(seekRippleTimeoutRef.current);
        seekRippleTimeoutRef.current = setTimeout(() => setSeekRipple(null), 700);
      }
      handleMouseMove();
      lastTapTimeRef.current = 0;
    } else {
      // Single tap: wait 260ms to verify it's not the first tap of a double tap
      lastTapTimeRef.current = now;
      const wasVisible = touchStartedControlsVisibleRef.current;

      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = setTimeout(() => {
        if (!wasVisible) {
          // Controls were HIDDEN when tapped -> SHOW THEM and start full 10s (play) / 30s (pause) timer!
          resetControlsTimeout();
        } else {
          // Controls were ALREADY VISIBLE and user tapped the empty video background -> HIDE controls immediately
          setShowControls(false);
          if (controlsTimeoutRef.current) {
            clearTimeout(controlsTimeoutRef.current);
            controlsTimeoutRef.current = null;
          }
        }
        singleTapTimerRef.current = null;
      }, 260);
    }
  };


  // Interactive Scrubber & Thumbnail Preview handlers
  const seekPreviewVideo = (targetTime) => {
    const pv = previewVideoRef.current;
    if (!pv || !isFinite(targetTime) || duration <= 0) return;

    if (pv.seeking) {
      pendingPreviewSeekRef.current = targetTime;
      return;
    }

    try {
      setIsPreviewLoading(true);
      if (typeof pv.fastSeek === 'function') {
        pv.fastSeek(targetTime);
      } else {
        pv.currentTime = targetTime;
      }
    } catch {
      setIsPreviewLoading(false);
    }
  };

  const handlePreviewSeeked = () => {
    setPreviewReady(true);
    setIsPreviewLoading(false);
    if (pendingPreviewSeekRef.current !== null) {
      const nextTime = pendingPreviewSeekRef.current;
      pendingPreviewSeekRef.current = null;
      seekPreviewVideo(nextTime);
    }
  };

  const updateScrubberHover = (clientX) => {
    if (!seekbarRef.current || !duration) return;
    const rect = seekbarRef.current.getBoundingClientRect();
    const seekbarWidth = rect.width || 300;
    const clampedX = Math.max(0, Math.min(clientX - rect.left, seekbarWidth));
    const percent = (clampedX / seekbarWidth) * 100;
    const targetTime = (clampedX / seekbarWidth) * duration;

    // Update preview bubble position & labels directly via DOM refs for 0ms cursor tracking
    // without re-rendering the entire VideoPlayer component on every mousemove pixel.
    const bubbleHalfWidth = screenInfo.isMobile ? 64 : 88;
    const clampedBubbleX = Math.max(bubbleHalfWidth, Math.min(clampedX, seekbarWidth - bubbleHalfWidth));
    const arrowOffset = Math.max(-bubbleHalfWidth + 14, Math.min(clampedX - clampedBubbleX, bubbleHalfWidth - 14));
    if (previewBubbleRef.current) {
      previewBubbleRef.current.style.transform = `translate3d(${clampedBubbleX}px, 0, 0) translateX(-50%)`;
    }
    if (previewArrowRef.current) {
      previewArrowRef.current.style.transform = `translateX(${arrowOffset}px) rotate(45deg)`;
    }
    if (previewTimeLabelRef.current) {
      previewTimeLabelRef.current.textContent = formatTime(targetTime);
    }
    if (previewPercentLabelRef.current) {
      previewPercentLabelRef.current.textContent = `${Math.round(percent)}%`;
    }

    // Only trigger a React state transition when first showing the bubble (avoid 60-120Hz re-renders).
    if (hoverTime === null) {
      setHoverPercent(percent);
      setHoverPixelX(clampedX);
      setHoverTime(targetTime);
    }

    // Throttle preview thumbnail seeking to ~75ms to avoid decoding thrash
    const now = Date.now();
    if (now - lastScrubPreviewTimeRef.current > 75) {
      lastScrubPreviewTimeRef.current = now;
      seekPreviewVideo(targetTime);
    } else {
      if (scrubThrottleTimerRef.current) clearTimeout(scrubThrottleTimerRef.current);
      scrubThrottleTimerRef.current = setTimeout(() => {
        seekPreviewVideo(targetTime);
      }, 75);
    }
  };

  const applyScrubTime = (clientX, isFinal = false) => {
    if (!seekbarRef.current || !duration) return;
    const rect = seekbarRef.current.getBoundingClientRect();
    const clampedX = Math.max(0, Math.min(clientX - rect.left, rect.width));
    const targetTime = (clampedX / rect.width) * duration;

    // Immediately update UI seekbar position & hover tooltip for instant 60fps knob follow
    setCurrentTime(targetTime);
    updateScrubberHover(clientX);

    const video = videoRef.current;
    if (!video) return;

    if (isFinal) {
      // Seek main video stream ONLY upon release to prevent mobile decoder thrash and stutter
      try {
        video.currentTime = targetTime;
      } catch {}
    }
  };

  const handleSeekbarMouseMove = (e) => {
    setIsHoveringSeekbar(true);
    updateScrubberHover(e.clientX);
  };

  const handleSeekbarMouseLeave = () => {
    if (!isScrubbing) {
      setIsHoveringSeekbar(false);
      setHoverTime(null);
    }
  };

  const handleSeekbarMouseDown = (e) => {
    setIsScrubbing(true);
    setIsHoveringSeekbar(true);
    applyScrubTime(e.clientX, false);
  };

  const handleSeekbarTouchStart = (e) => {
    e.stopPropagation();
    setIsScrubbing(true);
    setIsHoveringSeekbar(true);
    if (e.touches && e.touches[0]) {
      applyScrubTime(e.touches[0].clientX, false);
    }
  };

  const handleSeekbarTouchMove = (e) => {
    e.stopPropagation();
    if (e.touches && e.touches[0]) {
      applyScrubTime(e.touches[0].clientX, false);
    }
  };

  const handleSeekbarTouchEnd = (e) => {
    e.stopPropagation();
    if (e.changedTouches && e.changedTouches[0]) {
      applyScrubTime(e.changedTouches[0].clientX, true);
    }
    setIsScrubbing(false);
    setIsHoveringSeekbar(false);
    setHoverTime(null);
  };

  // Global window listeners for drag scrubbing (mouse and touch)
  useEffect(() => {
    if (!isScrubbing) return;

    const onPointerMove = (e) => {
      const clientX = e.touches ? e.touches[0]?.clientX : e.clientX;
      if (clientX !== undefined) {
        applyScrubTime(clientX, false);
      }
    };

    const onPointerUp = (e) => {
      const clientX = e.changedTouches ? e.changedTouches[0]?.clientX : e.clientX;
      if (clientX !== undefined) {
        applyScrubTime(clientX, true);
      }
      setIsScrubbing(false);
      setIsHoveringSeekbar(false);
      setHoverTime(null);
    };

    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    window.addEventListener('touchmove', onPointerMove, { passive: true });
    window.addEventListener('touchend', onPointerUp, { passive: true });
    window.addEventListener('touchcancel', onPointerUp, { passive: true });

    return () => {
      window.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
      window.removeEventListener('touchmove', onPointerMove);
      window.removeEventListener('touchend', onPointerUp);
      window.removeEventListener('touchcancel', onPointerUp);
    };
  }, [isScrubbing, duration]);

  // ─── mouseWheelAction: 'volume' | 'seek' | 'none' ──────────────────────────
  // Attached natively (passive: false) because React's synthetic wheel listener is
  // passive and cannot preventDefault the page scroll.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let wheelLockUntil = 0;

    const onWheel = (event) => {
      const action = String(appSettingsRef.current?.mouseWheelAction || 'volume');
      if (action === 'none') return;
      const target = event.target;
      if (target && target.closest && target.closest('input, textarea, select, [role="slider"]')) return;
      const direction = Math.sign(event.deltaY);
      if (!direction) return;
      event.preventDefault();
      const now = Date.now();
      if (now < wheelLockUntil) return;
      wheelLockUntil = now + 90;
      if (action === 'seek') {
        const step = readSettingNumber(appSettingsRef.current?.arrowKeySeekSeconds, 5, 1, 60);
        seekRelative(direction < 0 ? step : -step);
      } else {
        adjustVolume(direction < 0 ? 0.05 : -0.05);
      }
    };

    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [adjustVolume]);

  // ─── longPressFastForwardSpeed: hold the video surface to scrub forward fast ──
  // Touch long-press keeps opening the context menu, so this is a pointer/mouse hold.
  useEffect(() => {
    const video = videoRef.current;
    const container = containerRef.current;
    if (!video || !container) return;
    let holdTimer = null;
    let previousRate = null;

    const beginHold = (event) => {
      if (event.button !== 0 || event.pointerType === 'touch') return;
      const target = event.target;
      if (target && target.closest && target.closest('button, input, a, [role="button"], [role="slider"]')) return;
      if (seekbarRef.current && target && seekbarRef.current.contains(target)) return;
      const speed = Number(appSettingsRef.current?.longPressFastForwardSpeed || 2);
      if (!Number.isFinite(speed) || speed <= 1) return;
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (!video.paused) {
          previousRate = video.playbackRate;
          try { video.playbackRate = speed; } catch {}
        }
      }, 500);
    };

    const endHold = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (previousRate !== null) {
        try { video.playbackRate = previousRate; } catch {}
        previousRate = null;
      }
    };

    container.addEventListener('pointerdown', beginHold);
    window.addEventListener('pointerup', endHold);
    window.addEventListener('pointercancel', endHold);
    return () => {
      endHold();
      container.removeEventListener('pointerdown', beginHold);
      window.removeEventListener('pointerup', endHold);
      window.removeEventListener('pointercancel', endHold);
    };
  }, [streamUrl]);

  // ─── volumeBoostPercent + normalizeAudioLoudness (Web Audio) ───────────────
  // A GainNode > 1.0 provides the boost; a DynamicsCompressorNode evens out loud
  // dialogue vs. quiet effects. Anything unavailable degrades to plain element volume.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const boostPercent = readSettingNumber(settings.volumeBoostPercent, 100, 100, 200);
    const normalize = readSettingBoolean(settings.normalizeAudioLoudness, false);
    if (boostPercent <= 100 && !normalize) {
      // Turning boost/normalisation back off must actually restore unity gain, otherwise
      // the previously connected GainNode keeps amplifying the output.
      const graph = audioGraphRef.current;
      if (graph) {
        try {
          graph.source.disconnect();
          graph.gain.gain.value = 1;
          graph.source.connect(graph.gain);
          graph.gain.connect(graph.ctx.destination);
        } catch {}
      }
      return;
    }

    const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AudioCtx) return;

    try {
      let graph = audioGraphRef.current;
      // The <video> element is re-created when leaving embed mode: the old media
      // element source is bound to the old element, so rebuild the graph.
      if (graph && graph.element !== video) {
        try { graph.ctx.close(); } catch {}
        graph = null;
        audioGraphRef.current = null;
      }
      if (!graph) {
        const ctx = new AudioCtx();
        const source = ctx.createMediaElementSource(video);
        graph = { element: video, ctx, source, gain: null, compressor: null };
        audioGraphRef.current = graph;
      }
      if (!graph.gain) graph.gain = graph.ctx.createGain();
      if (!graph.compressor) graph.compressor = graph.ctx.createDynamicsCompressor();

      const { ctx, source, gain, compressor } = graph;
      try { source.disconnect(); } catch {}
      try { gain.disconnect(); } catch {}
      try { compressor.disconnect(); } catch {}

      gain.gain.value = Math.max(1, boostPercent / 100);

      if (normalize) {
        compressor.threshold.value = -24;
        compressor.knee.value = 30;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;
        source.connect(compressor);
        compressor.connect(gain);
      } else {
        source.connect(gain);
      }
      gain.connect(ctx.destination);

      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (err) {
      // CORS-tainted media or a missing Web Audio API: keep normal playback.
      console.warn('[Audio] Web Audio graph unavailable, using element volume:', err?.message || err);
      const graph = audioGraphRef.current;
      try { graph?.source?.connect?.(graph.ctx.destination); } catch {}
    }
  }, [settings.volumeBoostPercent, settings.normalizeAudioLoudness, streamUrl]);

  // ─── pauseAudioOnMinimizeToTray (Electron window visibility bridge) ────────
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.aniflixDesktop : null;
    const desktop = bridge?.desktop || null;
    const onWindowHidden = bridge?.onWindowHidden || desktop?.onWindowHidden;
    const onWindowShown = bridge?.onWindowShown || desktop?.onWindowShown;
    if (typeof onWindowHidden !== 'function') return;
    let wasPlayingBeforeHide = false;

    const offHidden = onWindowHidden(() => {
      if (!readSettingBoolean(appSettingsRef.current?.pauseAudioOnMinimizeToTray, true)) return;
      const video = videoRef.current;
      if (!video) return;
      wasPlayingBeforeHide = !video.paused;
      if (wasPlayingBeforeHide) {
        try { video.pause(); } catch {}
      }
    });

    const offShown = typeof onWindowShown === 'function'
      ? onWindowShown(() => {
          if (!wasPlayingBeforeHide) return;
          wasPlayingBeforeHide = false;
          if (!readSettingBoolean(appSettingsRef.current?.pauseAudioOnMinimizeToTray, true)) return;
          try { videoRef.current?.play?.(); } catch {}
        })
      : null;

    return () => {
      try { offHidden?.(); } catch {}
      try { offShown?.(); } catch {}
    };
  }, []);

  // ─── muteOnFocusLost ──────────────────────────────────────────────────────
  useEffect(() => {
    let mutedByFocusLoss = false;
    const onBlur = () => {
      if (!readSettingBoolean(appSettingsRef.current?.muteOnFocusLost, false)) return;
      const video = videoRef.current;
      if (!video || video.muted) return;
      mutedByFocusLoss = true;
      video.muted = true;
      setIsMuted(true);
    };
    const onFocus = () => {
      if (!mutedByFocusLoss) return;
      mutedByFocusLoss = false;
      const video = videoRef.current;
      if (!video) return;
      video.muted = false;
      setIsMuted(false);
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // ─── Native tray "play / pause" action (desktop:tray-action) ───────────────
  useEffect(() => {
    const handleTrayAction = (payload) => {
      const action = typeof payload === 'string' ? payload : payload?.action || payload?.type || payload?.id || '';
      if (!action) return;
      if (/^(play-?pause|toggle-?play|media-?play-?pause|playpause)$/i.test(String(action))) {
        togglePlay();
      }
    };
    const onDomEvent = (event) => handleTrayAction(event?.detail);
    window.addEventListener('desktop:tray-action', onDomEvent);
    const bridge = typeof window !== 'undefined' ? window.aniflixDesktop : null;
    const onTrayAction = bridge?.onTrayAction || bridge?.desktop?.onTrayAction;
    const offTray = typeof onTrayAction === 'function' ? onTrayAction(handleTrayAction) : null;
    return () => {
      window.removeEventListener('desktop:tray-action', onDomEvent);
      try { offTray?.(); } catch {}
    };
  }, []);

  // ─── showPerformanceHud: FPS + JS heap + /api/system/info (2s poll) ────────
  useEffect(() => {
    if (!showPerformanceHud) {
      setPerfHudStats(null);
      return;
    }
    let cancelled = false;
    let frames = 0;
    let lastSample = performance.now();
    let rafId = null;

    const tick = () => {
      if (cancelled) return;
      frames += 1;
      const now = performance.now();
      if (now - lastSample >= 1000) {
        const fps = Math.round((frames * 1000) / (now - lastSample));
        frames = 0;
        lastSample = now;
        const memory = typeof performance !== 'undefined' ? performance.memory : null;
        setPerfHudStats(prev => ({
          ...(prev || {}),
          fps,
          heapMB: memory ? Math.round((memory.usedJSHeapSize || 0) / (1024 * 1024)) : null,
          heapLimitMB: memory ? Math.round((memory.jsHeapSizeLimit || 0) / (1024 * 1024)) : null
        }));
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    const pollSystemInfo = async () => {
      try {
        const res = await fetch('/api/system/info');
        const data = await res.json();
        if (cancelled || !data?.success) return;
        const cpuValue = Number(data.cpuUsage ?? data.cpu?.usage ?? data.cpuLoad);
        const rssBytes = Number(data.memory?.rss || 0);
        setPerfHudStats(prev => ({
          ...(prev || {}),
          cpuPercent: Number.isFinite(cpuValue) ? Math.round(cpuValue) : null,
          ramMB: rssBytes > 0 ? Math.round(rssBytes / (1024 * 1024)) : null,
          osName: data.osName || data.platform || ''
        }));
      } catch {}
    };
    pollSystemInfo();
    const interval = setInterval(pollSystemInfo, 2000);

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      clearInterval(interval);
    };
  }, [showPerformanceHud]);

  // ─── FSR upscaling lifecycle ───────────────────────────────────────────────
  // Created per stream/settings change, disposed on episode change and unmount.
  useEffect(() => {
    const video = videoRef.current;
    const canvas = fsrCanvasRef.current;
    if (!video || !canvas || isEmbedSource) {
      setIsFsrActive(false);
      setFsrBackend('');
      return;
    }

    let upscaler = null;
    let disposed = false;
    let frameTimer = null;

    const teardown = (reason = '') => {
      if (frameTimer) {
        clearTimeout(frameTimer);
        frameTimer = null;
      }
      if (upscaler) {
        try { upscaler.dispose(); } catch {}
        upscaler = null;
      }
      fsrUpscalerRef.current = null;
      setIsFsrActive(false);
      setFsrBackend('');
      if (!reason) setFsrNotice('');
    };

    // Do not hide the native video until the upscaler has actually produced a frame. This
    // prevents an iOS WebGL2 context failure from turning into a black screen.
    const activateAfterFirstFrame = (created, attempt = 0) => {
      if (disposed || upscaler !== created) return;
      if (created.hasFrame) {
        setIsFsrActive(true);
        setFsrBackend(created.backend || 'webgl2');
        if (created.backend === 'canvas2d') {
          setFsrNotice('FSR Lite（Canvas 2D 高品質升頻；此裝置 WebGL2 不可用）');
        } else {
          setFsrNotice('');
        }
        return;
      }
      if (attempt >= 24) {
        teardown('no-frame');
        setFsrBackend('none');
        setFsrNotice('此裝置無法建立升頻畫面，已保持原生播放。');
        return;
      }
      frameTimer = setTimeout(() => activateAfterFirstFrame(created, attempt + 1), 100);
    };

    const evaluate = () => {
      if (disposed) return;
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const visibleHeight = canvas.clientHeight || video.clientHeight || 0;
      const sourceHeight = video.videoHeight || 0;
      const sourceWidth = video.videoWidth || 0;
      if (sourceHeight < 2 || sourceWidth < 2 || visibleHeight < 2) {
        if (upscaler) teardown();
        return;
      }

      // Hardware VSR (Intel VSR / NVIDIA RTX VSR) executes on Chromium's DirectComposition
      // video overlay plane: covering <video> with a WebGL2 <canvas> would bypass VSR.
      const hardwareVsrActive = gpuSettings?.upscaleEngine === 'intel-vsr' || gpuSettings?.upscaleEngine === 'nvidia-vsr';
      // fsrAutoEnableBelow1080p: automatically upscale sub-1080p sources, except when user chose
      // iGPU power-saving mode or hardware VSR without explicitly turning FSR on.
      const isIgpuPowerSave = ['igpu', 'intel-igpu'].includes(gpuSettings?.gpuProfile || 'igpu');
      const autoEnable = fsrAutoEnableSetting && !isIgpuPowerSave && !hardwareVsrActive && sourceHeight < 1080;
      const requested = !hardwareVsrActive && !fsrManualOffRef.current && (fsrSettingEnabled || autoEnable);
      // Never upscale something that already resolves at the display's device pixel height.
      const belowVisibleResolution = sourceHeight < visibleHeight * dpr * 0.95;
      const shouldRun = requested && belowVisibleResolution && video.readyState >= 2;

      if (shouldRun && !upscaler) {
        const created = createFsrUpscaler({
          canvas,
          video,
          sharpness: fsrSharpnessValue,
          gpuProfile: gpuSettings?.gpuProfile || 'igpu',
          onUnsupported: () => {
            if (disposed || upscaler !== created) return;
            teardown('unsupported');
            setFsrBackend('none');
            setFsrNotice('此裝置不支援 WebGL2/Canvas 升頻，已保持原生播放。');
          }
        });
        if (!created || !created.isSupported) {
          try { created?.dispose?.(); } catch {}
          setFsrBackend('none');
          setFsrNotice('此裝置不支援 WebGL2/Canvas 升頻，已保持原生播放。');
          return;
        }
        upscaler = created;
        fsrUpscalerRef.current = created;
        created.start();
        activateAfterFirstFrame(created);
        return;
      }
      if (!shouldRun && upscaler) {
        teardown();
        return;
      }
      if (upscaler) {
        upscaler.setSharpness(fsrSharpnessValue);
        if (!upscaler.isSupported) teardown();
      }
    };

    evaluate();
    const onReady = () => evaluate();
    const onResize = () => evaluate();
    video.addEventListener('loadedmetadata', onReady);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('playing', onReady);
    window.addEventListener('resize', onResize);
    // ABR switches change video.videoHeight without firing a load event.
    const poll = setInterval(evaluate, 2500);

    return () => {
      disposed = true;
      video.removeEventListener('loadedmetadata', onReady);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('playing', onReady);
      window.removeEventListener('resize', onResize);
      clearInterval(poll);
      teardown('unmount');
    };
  }, [streamUrl, isEmbedSource, fsrSettingEnabled, fsrSharpnessValue, fsrAutoEnableSetting, fsrRevision]);

  const hasTrailer = Boolean(anime?.trailer?.id && (anime.trailer?.site === 'youtube' || !anime.trailer?.site));
  const hasYouTubeSeries = Boolean(availableSources && availableSources.some(s => s.id === 'youtube'));
  const activeNextAiring = getActiveNextAiring(anime);
  const isUnreleased = Boolean(
    anime?.status === 'NOT_YET_RELEASED' || 
    anime?.episodes === 0 || 
    (activeNextAiring?.episode && Number(episode) >= activeNextAiring.episode) ||
    errorMessage?.toLowerCase().includes('not officially aired') ||
    errorMessage?.includes('尚未正式開播')
  );

  // Floating mode geometry: default to the bottom-right corner, then follow the user's drag.
  const miniStyle = isMini && Number.isFinite(miniPos?.x) && Number.isFinite(miniPos?.y)
    ? { left: miniPos.x, top: miniPos.y, right: 'auto', bottom: 'auto' }
    : undefined;

  return (
    <div 
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        setContextMenuPos(getClampedMenuPos(e.clientX, e.clientY));
        setShowContextMenu(true);
      }}
      style={miniStyle}
      className={
        (isMini
          ? 'fixed right-4 bottom-4 z-[60] w-[min(26rem,92vw)] aspect-video bg-black rounded-2xl overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.75)] ring-1 ring-white/25 select-none touch-manipulation'
          : 'fixed inset-0 z-50 bg-black flex items-center justify-center select-none overflow-hidden touch-manipulation w-full h-[100dvh]')
        + (subtitleRenderMode === 'overlay' ? ' aniflix-cues-hidden' : '')
      }
    >
      {/* Native ::cue hiding while SubtitleOverlay paints the styled cue text. The
          !important is required because browsers style ::cue with a UA !important-ish
          rule; this only takes effect when the overlay owns subtitle rendering. */}
      <style>{`
        .aniflix-cues-hidden video::-webkit-media-text-track-container { display: none !important; }
        .aniflix-cues-hidden video::cue { opacity: 0 !important; visibility: hidden !important; }
      `}</style>
      {/* ─── Official Trailer (PV) Playback Mode ─── */}
      {isPlayingTrailer && hasTrailer && (
        <div className="absolute inset-0 z-50 flex flex-col bg-black">
          <div className="absolute top-4 left-4 right-4 z-50 flex items-center justify-between bg-black/80 backdrop-blur-md px-4 py-2.5 rounded-2xl border border-white/10 shadow-2xl">
            <div className="flex items-center gap-2.5 text-xs font-bold text-white">
              <span className="flex h-2.5 w-2.5 relative">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500"></span>
              </span>
              <span>官方宣傳預告片 (Official Trailer PV) • {displayTitle}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPlayingTrailer(false)}
                className="px-3 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold border border-zinc-700 cursor-pointer"
              >
                返回播放器
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <iframe
            src={`https://www.youtube.com/embed/${anime.trailer.id}?autoplay=1&rel=0`}
            title={`${displayTitle} Official Trailer`}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        </div>
      )}

      {/* Video Element or Embed Iframe */}
      {isEmbedSource && (rawStreamUrl || streamUrl) ? (
        <div className="absolute inset-0 z-20 flex flex-col bg-black">
          {/* Floating Exit & Source Switcher Bar for Embed mode */}
          <div className="absolute top-3 left-3 right-3 z-30 flex items-center justify-between pointer-events-auto bg-black/75 backdrop-blur-md px-3.5 py-2.5 rounded-2xl border border-white/10 shadow-2xl">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-xl bg-zinc-800/90 hover:bg-zinc-700 text-white transition-colors cursor-pointer"
                title="關閉播放器"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-bold text-white truncate max-w-[180px] sm:max-w-xs">
                  {displayTitle} · 第 {episode} 集
                </span>
                <span className="text-[10px] text-amber-300 font-medium flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                  {resolvedSource === 'gogoanime' ? 'Gogoanime' : resolvedSource === 'framextv' ? 'FramexTV' : resolvedSource === 'youtube' ? 'YouTube' : (resolvedSource || '獨立內嵌')} 播放模式
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {(embedMeta?.watchUrl || (resolvedSource === 'youtube' && rawStreamUrl)) && (
                <a
                  href={embedMeta?.watchUrl || `https://www.youtube.com/watch?v=${rawStreamUrl.match(/embed\/([^/?]+)/)?.[1] || ''}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hidden sm:flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 hover:text-red-300 rounded-xl border border-red-500/30 cursor-pointer transition-colors"
                  title="在 YouTube 官方頁面開啟"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>在 YouTube 開啟</span>
                </a>
              )}
            </div>
          </div>
          <iframe
            src={rawStreamUrl || streamUrl}
            title={`${displayTitle} Ep ${episode}`}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        </div>
      ) : (
        <>
          <video
            ref={videoRef}
            crossOrigin="anonymous"
            playsInline
            webkit-playsinline=""
            x5-playsinline="true"
            preload="auto"
            disableRemotePlayback
            className={`relative z-0 w-full h-full ${videoFit === 'cover' ? 'object-cover' : videoFit === 'fill' ? 'object-fill' : 'object-contain'} cursor-pointer [transform:translateZ(0)] transition-opacity duration-150 ${isFsrActive ? 'opacity-[0.002]' : 'opacity-100'}`}
            onClick={handleVideoClick}
            onDoubleClick={handleVideoDoubleClick}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onEnded={handleVideoEnded}
            onWaiting={() => {
              setIsBuffering(true);
              updateBufferProgress();
            }}
            onSeeking={() => {
              if (videoRef.current && videoRef.current.readyState < 3) {
                setIsBuffering(true);
              }
              updateBufferProgress();
            }}
            onProgress={updateBufferProgress}
            onPlaying={() => {
              updateBufferProgress();
              targetBufferPercentRef.current = 100;
              setDisplayBufferPercent(100);
              setIsBuffering(false);
              setIsPlaying(true);
              setNeedsUserGesture(false);
              resetControlsTimeout(10000);
            }}
            onPause={() => {
              setIsPlaying(false);
              setIsBuffering(false);
              resetControlsTimeout(30000);
            }}
            onCanPlay={() => {
              updateBufferProgress();
              if (videoRef.current && videoRef.current.readyState >= 3) {
                targetBufferPercentRef.current = 100;
                setDisplayBufferPercent(100);
                setIsBuffering(false);
              }
            }}
            onCanPlayThrough={() => {
              updateBufferProgress();
              targetBufferPercentRef.current = 100;
              setDisplayBufferPercent(100);
              setIsBuffering(false);
            }}
            onSeeked={() => {
              updateBufferProgress();
              if (videoRef.current && videoRef.current.readyState >= 3) {
                setIsBuffering(false);
              }
            }}
            onLoadedData={() => {
              updateBufferProgress();
              if (videoRef.current && videoRef.current.readyState >= 3) {
                setIsBuffering(false);
              }
            }}
          >
            {playableSubtitles.map((sub, idx) => {
              const trackLabel = String(sub?.lang || `字幕 ${idx + 1}`);
              return (
                <track
                  key={`${idx}_${sub.url}`}
                  ref={(el) => {
                    if (el) trackElementRefs.current.set(sub, el);
                    else trackElementRefs.current.delete(sub);
                  }}
                  kind="subtitles"
                  label={trackLabel}
                  src={withSubtitleScriptConversion(sub.url, autoConvertSubtitleMode)}
                  srcLang={
                    trackLabel.includes('繁體') || trackLabel.includes('TW') || trackLabel.includes('繁中')
                      ? 'zh-TW'
                      : trackLabel.includes('简') || trackLabel.includes('简中')
                      ? 'zh-CN'
                      : trackLabel.includes('日本') || /\bja\b/i.test(trackLabel)
                      ? 'ja'
                      : 'en'
                  }
                  default={sub === subtitles[selectedSubIndex]}
                  onError={() => handleSubtitleTrackError(sub.url)}
                />
              );
            })}
          </video>

          {/* FSR output surface: sits above the near-transparent video, strictly below SubtitleOverlay (z-20). */}
          <canvas
            ref={fsrCanvasRef}
            aria-hidden="true"
            className={`absolute inset-0 z-[1] w-full h-full ${videoFit === 'cover' ? 'object-cover' : videoFit === 'fill' ? 'object-fill' : 'object-contain'} pointer-events-none bg-black transition-opacity duration-150 ${isFsrActive ? 'opacity-100' : 'opacity-0'}`}
          />

          {/* Styled cue text (also used while FSR hides the native video element). */}
          <SubtitleOverlay
            videoRef={videoRef}
            active={subtitleRenderMode === 'overlay' && selectedSubIndex >= 0}
            textColor={subtitleTextColor}
            fontSize={effectiveSubtitleFontSize}
            bgOpacity={subtitleBgOpacityValue}
            syncOffsetMs={effectiveSubtitleSyncMs}
            selectedTrackLabel={selectedSubtitle?.lang || selectedSubtitle?.label || ''}
            selectedSubtitleUrl={
              selectedSubtitle?.url && !selectedSubtitle?.isEmbedded
                ? withSubtitleScriptConversion(selectedSubtitle.url, autoConvertSubtitleMode)
                : ''
            }
            selectedIsEmbedded={Boolean(selectedSubtitle?.isEmbedded)}
            bottomClassName={isFsrActive ? 'bottom-24' : 'bottom-20'}
          />

          {needsUserGesture && !isEmbedSource && (
            <button
              type="button"
              onClick={() => {
                const video = videoRef.current;
                setNeedsUserGesture(false);
                if (!video) return;
                try { audioGraphRef.current?.ctx?.resume?.(); } catch {}
                video.play().then(() => setIsPlaying(true)).catch(() => setNeedsUserGesture(true));
              }}
              className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/55 text-white cursor-pointer"
              aria-label="點擊播放"
            >
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#E50914] shadow-2xl shadow-red-900/50">
                <Play className="w-7 h-7 fill-white ml-1" />
              </span>
              <span className="text-sm font-bold">點擊播放 / Tap to play</span>
              <span className="text-[11px] text-zinc-300">iOS 需要一次點擊才能開始播放</span>
            </button>
          )}
        </>
      )}

      {/* ─── Floating (mini) player chrome ─────────────────────── */}
      {isMini && (
        <div
          onPointerDown={handleMiniPointerDown}
          className="absolute inset-x-0 top-0 z-40 flex items-center gap-1 px-2 py-1.5 bg-gradient-to-b from-black/90 via-black/60 to-transparent cursor-move"
        >
          <span className="flex-1 min-w-0 truncate text-[10px] sm:text-[11px] font-bold text-white/90 select-none">
            {displayTitle} · EP {episode}
          </span>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={togglePlay}
            className="p-1 rounded-lg bg-white/10 hover:bg-white/25 text-white transition-colors"
            title={isPlaying ? '暫停' : '播放'}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 fill-white" /> : <Play className="w-3.5 h-3.5 fill-white" />}
          </button>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={togglePictureInPicture}
            className="p-1 rounded-lg bg-white/10 hover:bg-white/25 text-white transition-colors"
            title="子母畫面 (Picture-in-Picture)"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={toggleMiniPlayer}
            className="p-1 rounded-lg bg-white/10 hover:bg-white/25 text-white transition-colors"
            title="放大播放器 (Restore)"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onClose}
            className="p-1 rounded-lg bg-[#E50914]/90 hover:bg-[#E50914] text-white transition-colors"
            title="關閉 (Close)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Touch Double-Tap Seek Ripple Overlay */}
      {seekRipple && (
        <div className={`absolute z-40 pointer-events-none flex items-center justify-center animate-in fade-in zoom-in-75 duration-200 ${
          seekRipple.side === 'left' 
            ? 'left-10 top-1/2 -translate-y-1/2' 
            : seekRipple.side === 'right' 
            ? 'right-10 top-1/2 -translate-y-1/2' 
            : 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2'
        }`}>
          <div className="bg-black/85 border border-white/20 px-6 py-4 rounded-3xl backdrop-blur-xl flex flex-col items-center gap-1 shadow-2xl">
            <span className="text-3xl font-black text-white">
              {seekRipple.type === 'rewind' ? '⏪' : seekRipple.type === 'forward' ? '⏩' : seekRipple.type === 'pause' ? '⏸' : '▶️'}
            </span>
            <span className="text-xs font-mono font-bold text-red-400 tracking-wider">
              {seekRipple.text}
            </span>
          </div>
        </div>
      )}

      {/* ─── Right-Click Context Menu ─────────────────────────── */}
      {showContextMenu && (
        <div
          style={{ left: contextMenuPos.x, top: contextMenuPos.y }}
          className="fixed z-[99] bg-[#1a1a1e]/98 border border-zinc-700 rounded-2xl shadow-2xl p-1.5 min-w-[210px] backdrop-blur-xl animate-in fade-in zoom-in-95"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500 border-b border-zinc-800 mb-1">
            AniFlix Player
          </div>
          <button
            onClick={() => { setShowDebugPanel(v => !v); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span className="text-emerald-400">🔬</span>
            {showDebugPanel ? '關閉除錯資訊' : '顯示除錯資訊 (Debug)'}
          </button>
          <button
            onClick={() => { setShowHiddenOptions(v => !v); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span className="text-purple-400">⚙️</span>
            進階隱藏選項
          </button>
          <div className="border-t border-zinc-800 my-1" />
          <button
            onClick={() => { togglePlay(); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span>{isPlaying ? '⏸' : '▶️'}</span>
            {isPlaying ? '暫停' : '播放'}
          </button>
          <button
            onClick={() => { toggleMute(); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span>{isMuted ? '🔇' : '🔊'}</span>
            {isMuted ? '取消靜音' : '靜音'}
          </button>
          <button
            onClick={() => { handleCopyLink(); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span>📋</span>
            複製串流連結
          </button>
          <button
            onClick={() => { setShowLinkModal(true); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span>🔗</span>
            檢查 M3U8 連結
          </button>
          <div className="border-t border-zinc-800 my-1" />
          <button
            onClick={() => { toggleFullscreen(); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white flex items-center gap-2 transition-colors"
          >
            <span>{isFullscreen ? '⛶' : '⛶'}</span>
            {isFullscreen ? '離開全螢幕' : '全螢幕'}
          </button>
          <button
            onClick={() => { onClose(); setShowContextMenu(false); }}
            className="w-full text-left px-3 py-2 rounded-xl text-xs text-red-400 hover:bg-red-600/10 hover:text-red-300 flex items-center gap-2 transition-colors"
          >
            <span>✕</span>
            關閉播放器
          </button>
        </div>
      )}

      {/* ─── Debug Info Panel (top-left corner) ──────────────── */}
      {showDebugPanel && (
        <div className="absolute top-20 left-4 z-[90] bg-black/90 text-green-400 font-mono text-[11px] p-3 rounded-xl border border-green-500/40 backdrop-blur-md max-w-sm w-80 shadow-2xl pointer-events-none ring-1 ring-white/10">
          <div className="text-green-300 font-bold text-xs mb-2 border-b border-green-500/30 pb-1 flex items-center gap-1.5">
            🔬 AniFlix Debug (Stats for nerds)
            <span className="ml-auto text-[10px] text-green-600 font-normal">右鍵關閉</span>
          </div>
          <div className="space-y-0.5 text-[10px]">
            {Object.entries({
              '⏱ 時間': `${debugStats.currentTime}s / ${debugStats.duration}s`,
              '📦 緩衝': debugStats.buffered,
              '🎬 就緒': debugStats.readyState,
              '🌐 網路': debugStats.networkState,
              '🎞 原生解析度': debugStats.streamRes,
              '🖥 渲染解析度': debugStats.renderRes,
              '🪟 視窗解析度': debugStats.windowRes,
              '📉 掉幀品質': debugStats.frameStats,
              '🎵 音訊採樣': debugStats.audioTrackInfo,
              '🎥 視訊編碼': debugStats.videoCodec,
              '🔊 音量': debugStats.volume,
              '⏩ 速率': `×${debugStats.playbackRate}`,
              '📡 HLS層': debugStats.hlsLevel || '—',
              '📶 頻寬': debugStats.hlsBandwidth,
              '⏳ 延遲': debugStats.hlsLatency,
              '💬 字幕': `${debugStats.subtitles} tracks | ${debugStats.selectedSub}`,
              '🎮 GPU': `${debugStats.gpuProfile} · 硬解:${debugStats.hwDecode} · FSR:${debugStats.upscale}`,
              '📺 集數': `Ep ${debugStats.episode}`,
              '🔗 串流': debugStats.streamUrl,
            }).map(([k, v]) => (
              <div key={k} className="flex gap-1.5 items-baseline">
                <span className="text-green-600 shrink-0 w-22">{k}</span>
                <span className="text-green-300 break-all">{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── Performance HUD (showPerformanceHud): FPS / heap / CPU / RAM ─── */}
      {showPerformanceHud && (
        <div className="hidden sm:block absolute top-4 right-4 z-[95] bg-black/85 text-emerald-300 font-mono text-[10px] p-2.5 rounded-xl border border-emerald-500/30 backdrop-blur-md shadow-2xl pointer-events-none select-none">
          <div className="flex items-center gap-1.5 text-emerald-200 font-bold mb-1 tracking-wider">
            <Zap className="w-3 h-3" /> PERF
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
            <span className="text-emerald-600">FPS</span>
            <span>{perfHudStats?.fps ?? '—'}</span>
            <span className="text-emerald-600">JS Heap</span>
            <span>
              {perfHudStats?.heapMB != null
                ? `${perfHudStats.heapMB}${perfHudStats?.heapLimitMB ? ` / ${perfHudStats.heapLimitMB}` : ''} MB`
                : '—'}
            </span>
            <span className="text-emerald-600">CPU</span>
            <span>{perfHudStats?.cpuPercent != null ? `${perfHudStats.cpuPercent}%` : '—'}</span>
            <span className="text-emerald-600">RAM</span>
            <span>{perfHudStats?.ramMB != null ? `${perfHudStats.ramMB} MB` : '—'}</span>
            <span className="text-emerald-600">Source</span>
            <span>{videoRef.current?.videoWidth || 0}×{videoRef.current?.videoHeight || 0}</span>
            <span className="text-emerald-600">FSR</span>
            <span>{isFsrActive ? 'ON' : 'OFF'}</span>
          </div>
        </div>
      )}

      {/* ─── Hidden Options Panel ─────────────────────────────── */}
      {showHiddenOptions && (
        <div
          className="absolute top-20 right-4 z-[90] bg-[#111115]/95 border border-zinc-700 rounded-2xl shadow-2xl p-4 w-72 backdrop-blur-xl animate-in fade-in slide-in-from-right-2"
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center justify-between mb-3 border-b border-zinc-800 pb-2">
            <span className="text-xs font-bold text-white">⚙️ 進階隱藏選項</span>
            <button onClick={() => setShowHiddenOptions(false)} className="text-zinc-500 hover:text-white p-1 rounded-lg hover:bg-zinc-800">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Playback rate */}
          <div className="mb-3">
            <span className="text-[11px] font-bold text-zinc-400 mb-1 block">播放速率 Playback Rate</span>
            <div className="flex flex-wrap gap-1.5">
              {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(rate => (
                <button
                  key={rate}
                  onClick={() => { if (videoRef.current) videoRef.current.playbackRate = rate; }}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors bg-zinc-800 text-zinc-300 hover:bg-red-600/30 hover:text-white border-zinc-700 hover:border-red-500/50"
                >
                  ×{rate}
                </button>
              ))}
            </div>
          </div>

          {/* Seek precision */}
          <div className="mb-3">
            <span className="text-[11px] font-bold text-zinc-400 mb-1 block">精準跳轉 Precision Seek</span>
            <div className="flex gap-2">
              {[-30, -10, -5, 5, 10, 30].map(sec => (
                <button
                  key={sec}
                  onClick={() => seekRelative(sec)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-bold border transition-colors ${sec < 0 ? 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:bg-blue-600/20 hover:border-blue-500/50' : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:bg-amber-600/20 hover:border-amber-500/50'}`}
                >
                  {sec > 0 ? `+${sec}s` : `${sec}s`}
                </button>
              ))}
            </div>
          </div>

          {/* Volume fine control */}
          <div className="mb-3">
            <label htmlFor="player-volume-fine-input" className="text-[11px] font-bold text-zinc-400 mb-1.5 block">音量 Volume (精準)</label>
            <div className="flex items-center gap-2">
              <input
                id="player-volume-fine-input"
                name="volumeFine"
                aria-label="音量 Volume (精準)"
                type="range" min={0} max={1} step={0.01}
                defaultValue={volume}
                onChange={e => {
                  const v = parseFloat(e.target.value);
                  setVolume(v);
                  if (videoRef.current) videoRef.current.volume = v;
                }}
                className="flex-1 h-1.5 accent-red-500"
              />
              <span className="text-xs font-mono text-zinc-300 w-9 text-right">{Math.round(volume * 100)}%</span>
            </div>
          </div>

          {/* Loop toggle */}
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[11px] font-bold text-zinc-400">單集循環 Loop</span>
            <button
              onClick={() => { if (videoRef.current) videoRef.current.loop = !videoRef.current.loop; }}
              className="px-3 py-1 rounded-lg text-xs font-bold border border-zinc-700 bg-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-700 transition-colors"
            >
              {videoRef.current?.loop ? '✅ 開啟' : '⬜ 關閉'}
            </button>
          </div>

          {/* AI Upscale / Auto-Scale toggle */}
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[11px] font-bold text-zinc-400">AI 升頻 (Auto-Scale)</span>
            <button
              onClick={() => onUpdateGpuSettings?.({ enableUpscale: !gpuSettings?.enableUpscale })}
              className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors flex items-center gap-1.5 ${
                gpuSettings?.enableUpscale 
                  ? 'border-amber-500/50 bg-amber-600/30 text-amber-300' 
                  : 'border-zinc-700 bg-zinc-800 text-zinc-300 hover:text-white'
              }`}
            >
              {gpuSettings?.enableUpscale ? <Sparkles className="w-3.5 h-3.5 text-amber-400" /> : <Zap className="w-3.5 h-3.5 text-emerald-400" />}
              <span>{gpuSettings?.enableUpscale ? '✨ AI 升頻已啟用' : '⚡ 自動 / iGPU 省電'}</span>
            </button>
          </div>

          {/* Video Fit / Aspect Ratio toggle */}
          <div className="mb-3">
            <span className="text-[11px] font-bold text-zinc-400 mb-1.5 block">畫面比例 Aspect Ratio</span>
            <div className="grid grid-cols-3 gap-1">
              {[
                { id: 'contain', label: '原比例 Fit' },
                { id: 'cover', label: '填滿 Cover' },
                { id: 'fill', label: '延展 Stretch' },
              ].map(mode => (
                <button
                  key={mode.id}
                  onClick={() => setVideoFit(mode.id)}
                  className={`py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                    videoFit === mode.id
                      ? 'bg-[#E50914] text-white border-red-500 shadow-md'
                      : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:text-white hover:bg-zinc-700'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          {/* Screenshot */}
          <div>
            <button
              onClick={() => {
                const video = videoRef.current;
                if (!video) return;
                const canvas = document.createElement('canvas');
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                canvas.getContext('2d').drawImage(video, 0, 0);
                const a = document.createElement('a');
                a.download = `aniflix-ep${episode}-${Math.floor(video.currentTime)}s.png`;
                a.href = canvas.toDataURL('image/png');
                a.click();
              }}
              className="w-full py-1.5 rounded-xl text-xs font-bold bg-zinc-800 border border-zinc-700 text-zinc-300 hover:bg-zinc-700 hover:text-white transition-colors"
            >
              📸 截圖 Screenshot
            </button>
          </div>
        </div>
      )}


      {/* Resume Playback Toast */}
      {showResumeNotice && (
        <div className={`absolute top-20 left-1/2 -translate-x-1/2 z-40 bg-zinc-900/95 border border-zinc-700/80 rounded-xl px-4 py-2.5 shadow-2xl ${
          gpuSettings?.enableBackdropBlur ? 'backdrop-blur-md' : ''
        } flex items-center gap-3 animate-in fade-in slide-in-from-top-2`}>
          <span className="text-xs text-zinc-200">
            {t('resumedFrom')} <span className="font-mono font-bold text-[#E50914]">{formatTime(resumedTime)}</span>
          </span>
          <button
            onClick={handleRestartFromBeginning}
            className="text-xs text-zinc-400 hover:text-white underline font-semibold transition-colors"
          >
            {t('startFromBeginning')}
          </button>
          <button
            onClick={() => setShowResumeNotice(false)}
            className="text-zinc-500 hover:text-zinc-300 ml-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Auto-Play Next Episode Countdown Banner */}
      {autoPlayCountdown !== null && (
        <div className={`absolute inset-0 z-50 flex items-center justify-center ${
          gpuSettings?.enableBackdropBlur ? 'bg-black/80 backdrop-blur-sm' : 'bg-black/90'
        } animate-in fade-in duration-200`}>
          <div className="bg-[#18181c] border border-zinc-700 rounded-2xl p-6 max-w-sm w-full mx-4 text-center shadow-2xl">
            <div className="w-14 h-14 mx-auto rounded-full bg-[#E50914]/20 text-[#E50914] flex items-center justify-center mb-3">
              <Play className="w-7 h-7 fill-[#E50914] ml-0.5" />
            </div>
            <h3 className="text-base font-bold text-white mb-1">
              {t('nextEpSoon')}
            </h3>
            <p className="text-xs text-zinc-400 mb-4">
              {t('episodeLabel', 'Episode {ep}').replace('{ep}', episode + 1)} - <span className="text-red-500 font-bold text-sm font-mono">{autoPlayCountdown}</span>s
            </p>
            <div className="flex items-center justify-center gap-3">
              <button
                onClick={() => {
                  cancelAutoPlay();
                  if (onNextEpisode) onNextEpisode();
                }}
                className="bg-[#E50914] hover:bg-red-700 text-white font-bold px-5 py-2 rounded-lg text-xs transition-colors shadow-lg shadow-red-600/30"
              >
                {t('playNow')}
              </button>
              <button
                onClick={cancelAutoPlay}
                className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold px-4 py-2 rounded-lg text-xs transition-colors border border-zinc-700"
              >
                {t('cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-Player Episode Selector Drawer */}
      {showEpisodeDrawer && (
        <div 
          className="absolute top-0 right-0 bottom-0 w-80 sm:w-96 bg-[#141418]/95 backdrop-blur-xl border-l border-zinc-800 z-50 flex flex-col shadow-2xl animate-in slide-in-from-right duration-200"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Drawer Header */}
          <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Tv className="w-4 h-4 text-[#E50914]" />
              <h3 className="text-sm font-bold text-white">{t('episodesTab') || 'Episodes'}</h3>
              <span className="text-[11px] bg-zinc-800 text-zinc-400 px-1.5 py-0.5 rounded font-mono">
                {maxEp}
              </span>
            </div>
            <button
              onClick={() => setShowEpisodeDrawer(false)}
              className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Range Tabs if long anime */}
          {totalEpChunks > 1 && (
            <div className="p-2 border-b border-zinc-800/80 flex items-center gap-1.5 overflow-x-auto custom-scrollbar">
              {Array.from({ length: totalEpChunks }, (_, idx) => {
                const fromEp = idx * EP_CHUNK_SIZE + 1;
                const toEp = Math.min((idx + 1) * EP_CHUNK_SIZE, maxEp);
                return (
                  <button
                    key={idx}
                    onClick={() => setEpisodeDrawerChunk(idx)}
                    className={`px-2.5 py-1 rounded text-xs font-bold whitespace-nowrap transition-colors ${
                      episodeDrawerChunk === idx 
                        ? 'bg-[#E50914] text-white shadow' 
                        : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {fromEp}-{toEp}
                  </button>
                );
              })}
            </div>
          )}

          {/* Episode Grid */}
          <div className="flex-1 p-3 overflow-y-auto custom-scrollbar grid grid-cols-4 gap-2 content-start">
            {(totalEpChunks > 1
              ? allEpisodes.slice(episodeDrawerChunk * EP_CHUNK_SIZE, (episodeDrawerChunk + 1) * EP_CHUNK_SIZE)
              : allEpisodes
            ).map((ep) => {
              const isCurrent = ep === episode;
              const isUploaded = uploadedEpisodes.length === 0 || uploadedEpisodes.includes(ep);
              return (
                <button
                  key={ep}
                  onClick={() => {
                    if (onSelectEpisode) {
                      onSelectEpisode(ep);
                    }
                    setShowEpisodeDrawer(false);
                  }}
                  className={`py-2 px-1 rounded-lg text-xs font-bold flex flex-col items-center justify-center transition-all ${
                    isCurrent
                      ? 'bg-[#E50914] text-white shadow-lg ring-2 ring-red-400/50 scale-105'
                      : isUploaded
                        ? 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200 hover:scale-102'
                        : 'bg-zinc-900/60 text-zinc-500 hover:bg-zinc-800/60'
                  }`}
                >
                  <span>{currentLang === 'en' ? `Ep ${ep}` : currentLang === 'ja' ? `第 ${ep} 話` : `第 ${ep} 集`}</span>
                  {isCurrent && (
                    <span className="text-[9px] uppercase tracking-wider text-white/90 font-medium">{t('playingNow') || 'Playing'}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* YouTube Country / Geo-Restriction Notice Overlay */}
      {(ytGeoBlocked || (activeSource === 'youtube' && errorMessage && (errorMessage.includes('country') || errorMessage.includes('unavailable') || errorMessage.includes('Video unavailable')))) ? (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center p-6 bg-black/95 text-center pointer-events-auto backdrop-blur-md animate-in fade-in">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/20 text-amber-400 flex items-center justify-center mb-4 border border-amber-500/30 shadow-xl shadow-amber-500/10">
            <Globe className="w-8 h-8" />
          </div>
          <h3 className="text-xl sm:text-2xl font-black text-white mb-2 tracking-tight">
            Video unavailable
          </h3>
          <p className="text-sm sm:text-base text-zinc-200 font-medium max-w-lg mb-2 leading-relaxed">
            The uploader has not made this video available in your country
          </p>
          <p className="text-xs text-zinc-400 mb-6 max-w-md">
            (影片無法播放：上傳者並未在您的國家/地區提供這部正版影片)
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 w-full max-w-md mb-5">
            <button
              type="button"
              onClick={() => {
                setYtGeoBlocked(false);
                setErrorMessage('');
      setErrorDetails(null);
      setCopiedDebug(false);
                setActiveSource('auto');
              }}
              className="w-full sm:w-auto flex items-center justify-center gap-2 bg-[#E50914] hover:bg-red-700 text-white font-bold px-5 py-2.5 rounded-xl text-xs sm:text-sm transition-all shadow-lg shadow-red-600/30 cursor-pointer active:scale-95"
            >
              <Radio className="w-4 h-4" />
              <span>切換至自動線路 (Auto Failover)</span>
            </button>

            {(embedMeta?.watchUrl || (resolvedSource === 'youtube' && rawStreamUrl)) && (
              <a
                href={embedMeta?.watchUrl || `https://www.youtube.com/watch?v=${rawStreamUrl.match(/embed\/([^/?]+)/)?.[1] || ''}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto flex items-center justify-center gap-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white font-semibold px-4 py-2.5 rounded-xl text-xs sm:text-sm border border-zinc-700 transition-all cursor-pointer"
              >
                <ExternalLink className="w-4 h-4 text-red-500" />
                <span>在 YouTube 上開啟</span>
              </a>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 max-w-lg pt-3 border-t border-zinc-800/80">
            <span className="text-[11px] text-zinc-500 w-full mb-1">或選擇其他可用線路：</span>
            {[
              { id: 'anime1', name: 'Anime1.me (繁中)' },
              { id: 'gogoanime', name: 'Gogoanime (雙語)' },
              { id: 'framextv', name: 'FramexTV' },
              { id: 'hianime', name: 'HiAnime' }
            ].map(s => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setYtGeoBlocked(false);
                  setErrorMessage('');
      setErrorDetails(null);
      setCopiedDebug(false);
                  setActiveSource(s.id);
                }}
                className="px-3 py-1.5 rounded-lg text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700 transition-all cursor-pointer"
              >
                {s.name}
              </button>
            ))}
          </div>
        </div>
      ) : errorMessage && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center p-4 sm:p-6 bg-black/95 text-center pointer-events-auto overflow-y-auto">
          <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-red-600/20 text-[#E50914] flex items-center justify-center mb-3 border border-red-600/30 shadow-lg shadow-red-600/10 shrink-0">
            {isUnreleased ? <Sparkles className="w-6 h-6 sm:w-7 sm:h-7 text-amber-400" /> : <AlertTriangle className="w-6 h-6 sm:w-7 sm:h-7" />}
          </div>
          <h3 className="text-lg sm:text-xl font-black text-white mb-2">
            {isUnreleased ? '🎬 本季尚未正式開播 (Coming Soon)' : '⚠️ 串流資源連線提示 (Playback Notice)'}
          </h3>
          <div className="text-sm text-zinc-200 max-w-xl w-full mb-3 leading-relaxed bg-zinc-900/90 p-3.5 rounded-xl border border-zinc-800 space-y-2.5 text-left">
            <p className="text-center font-medium">{errorMessage}</p>

            {/* Structured Per-Source / Playback Diagnostic Breakdown */}
            {!isUnreleased && (errorDetails?.attempts?.length > 0 || errorDetails?.playbackError) && (
              <div className="pt-2.5 border-t border-zinc-800/90 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                  <span className="font-bold uppercase tracking-wider">失敗原因診斷 (Failure Diagnostics)</span>
                  <button
                    type="button"
                    onClick={() => {
                      const debugPayload = {
                        anime: displayTitleRef.current || rawTitle,
                        episode,
                        activeSource,
                        resolvedSource,
                        errorMessage,
                        ...errorDetails
                      };
                      navigator.clipboard?.writeText(JSON.stringify(debugPayload, null, 2)).then(() => {
                        setCopiedDebug(true);
                        setTimeout(() => setCopiedDebug(false), 2000);
                      }).catch(() => {});
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700 transition-colors cursor-pointer"
                  >
                    {copiedDebug ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedDebug ? '已複製' : '複製除錯資訊'}</span>
                  </button>
                </div>

                {errorDetails.playbackError && (
                  <div className="flex items-center justify-between gap-2 text-xs bg-red-950/40 border border-red-900/50 rounded-lg px-2.5 py-1.5">
                    <span className="font-semibold text-red-300 shrink-0">播放器錯誤</span>
                    <span className="text-zinc-300 font-mono text-[11px] truncate">{errorDetails.playbackError}</span>
                  </div>
                )}

                {errorDetails.attempts?.length > 0 && (
                  <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                    {errorDetails.attempts.map((a, idx) => {
                      const badgeStyle =
                        a.reasonCode === 'CLOUDFLARE_403' || a.statusCode === 403 || a.reasonCode === 'IP_BLOCKED_1018'
                          ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                          : a.reasonCode === 'GEO_BLOCKED' || a.reasonCode === 'VIP_REQUIRED' || a.reasonCode === 'LOGIN_REQUIRED_18'
                          ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                          : a.reasonCode === 'TIMEOUT'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-zinc-800 text-zinc-400 border-zinc-700';
                      const badgeLabel =
                        a.reasonCode === 'IP_BLOCKED_1018'
                          ? 'IP 冷卻保護'
                          : a.reasonCode === 'LOGIN_REQUIRED_18'
                          ? '18+ 需登入'
                          : a.reasonCode === 'CLOUDFLARE_403'
                          ? '403 Cloudflare'
                          : a.reasonCode === 'GEO_BLOCKED'
                          ? '地區限制'
                          : a.reasonCode === 'VIP_REQUIRED'
                          ? '需登入/VIP'
                          : a.reasonCode === 'TIMEOUT'
                          ? '連線逾時'
                          : a.reasonCode === 'NOT_FOUND' || a.reasonCode === 'EPISODE_NOT_FOUND'
                          ? '查無片源'
                          : a.statusCode
                          ? `HTTP ${a.statusCode}`
                          : '失敗';
                      return (
                        <div key={`${a.source}-${idx}`} className="flex items-start justify-between gap-2 text-[11px] bg-zinc-950/70 border border-zinc-800/80 rounded-lg px-2.5 py-1.5">
                          <div className="min-w-0 flex-1">
                            <span className="font-bold text-zinc-200 mr-1.5">{a.name || a.source}</span>
                            <span className="text-zinc-400 break-words">{a.reason}</span>
                          </div>
                          <span className={`shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded border ${badgeStyle}`}>
                            {badgeLabel}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {errorDetails.externalSearchUrl && (
                  <div className="pt-1 flex justify-end">
                    <a
                      href={errorDetails.externalSearchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>在原站瀏覽器開啟搜尋</span>
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Quick Line / Source Switcher Pills */}
          {!isUnreleased && (
            <div className="flex flex-col items-center justify-center gap-2 mb-6 w-full max-w-lg bg-zinc-900/60 p-3.5 rounded-2xl border border-zinc-800/80">
              <span className="text-[11px] font-medium text-zinc-400">當前線路查無此集數？建議點擊立即嘗試備用播放線路：</span>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {[
                  { id: 'auto', name: '自動線路 (推薦)' },
                  { id: 'anime1', name: 'Anime1 (繁中 MP4 / HLS)' },
                  { id: '5dm', name: '5dm.dev (五彈幕 / 繁簡中)' },
                  { id: 'bahamut', name: '巴哈姆特動畫瘋 (繁中)' },
                  { id: 'hianime', name: 'HiAnime (國際多語)' },
                  { id: 'allanime', name: 'Miruro (ani-cli 引擎)' },
                  { id: 'gogoanime', name: 'Gogoanime (HD 雙語 / 極速)' },
                  { id: 'framextv', name: 'FramexTV (HD 多伺服器)' },
                  { id: 'webembed', name: '備用網頁內嵌播放器 (Web Embed)' },
                  ...(hasYouTubeSeries ? [{ id: 'youtube', name: 'YouTube (正版系列影集)' }] : [])
                ].filter(s => (s.id !== 'youtube' || hasYouTubeSeries) && s.id !== activeSource).map(s => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setErrorMessage('');
      setErrorDetails(null);
      setCopiedDebug(false);
                      setActiveSource(s.id);
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500/15 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 transition-all cursor-pointer shadow-sm motion-safe:active:scale-[0.97]"
                  >
                    <Radio className="w-3.5 h-3.5 text-amber-400" />
                    <span>切換至 {s.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3">
            {/* Backup Web Embed Player button */}
            {!isUnreleased && activeSource !== 'webembed' && (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage('');
                  setErrorDetails(null);
                  setActiveSource('webembed');
                }}
                className="flex items-center gap-2 bg-cyan-600 hover:bg-cyan-500 text-white font-bold px-4 py-2.5 rounded-xl text-xs transition-all shadow-lg shadow-cyan-600/25 cursor-pointer"
              >
                <Globe className="w-4 h-4" />
                <span>使用備用網頁播放器 (Web Embed)</span>
              </button>
            )}

            {/* If trailer is available, prominent button to watch trailer */}
            {hasTrailer && (
              <button
                type="button"
                onClick={() => { setErrorMessage(''); setIsPlayingTrailer(true); }}
                className="flex items-center gap-2 bg-[#E50914] hover:bg-red-700 text-white font-bold px-5 py-2.5 rounded-xl text-xs transition-all shadow-xl shadow-red-600/30 motion-safe:active:scale-[0.96] cursor-pointer"
              >
                <Play className="w-4 h-4 fill-white" />
                <span>搶先欣賞官方宣傳 PV (Watch Trailer)</span>
              </button>
            )}

            {/* External MPV */}
            <button
              type="button"
              onClick={() => onLaunchMpv(anime, episode, audioMode, rawStreamUrl || streamUrl)}
              className="flex items-center gap-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold px-4 py-2.5 rounded-xl text-xs transition-colors border border-zinc-700 cursor-pointer"
            >
              <MonitorPlay className="w-4 h-4 text-purple-400" />
              <span>外部 MPV 播放</span>
            </button>

            {/* Inspect / Custom M3U8 Link */}
            <button
              type="button"
              onClick={() => setShowLinkModal(true)}
              className="flex items-center gap-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold px-4 py-2.5 rounded-xl text-xs transition-colors border border-zinc-700 cursor-pointer"
            >
              <Link2 className="w-4 h-4 text-sky-400" />
              <span>自訂 / 檢查 M3U8 連結</span>
            </button>

            {/* Close / Return */}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold rounded-xl text-xs transition-colors cursor-pointer"
            >
              關閉播放器 (返回首頁)
            </button>
          </div>
        </div>
      )}

      {/* Keyboard / Gesture Volume HUD Overlay */}
      {volumeHud && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 pointer-events-none transition-all duration-200 animate-in fade-in zoom-in-95">
          <div className="flex items-center gap-3.5 bg-black/85 backdrop-blur-md border border-white/15 px-5 py-3 rounded-2xl shadow-2xl text-white">
            {volumeHud.isMuted || volumeHud.level === 0 ? (
              <VolumeX className="w-6 h-6 text-red-500 animate-pulse shrink-0" />
            ) : volumeHud.level < 50 ? (
              <Volume1 className="w-6 h-6 text-white shrink-0" />
            ) : (
              <Volume2 className="w-6 h-6 text-white shrink-0" />
            )}
            <div className="flex flex-col gap-1 w-28">
              <div className="flex justify-between items-center text-xs font-bold">
                <span>{volumeHud.isMuted ? (currentLang.startsWith('zh') ? '已靜音' : 'Muted') : (currentLang.startsWith('zh') ? '音量' : 'Volume')}</span>
                <span className="font-mono">{volumeHud.isMuted ? '0%' : `${volumeHud.level}%`}</span>
              </div>
              <div className="w-full bg-zinc-700/60 rounded-full h-1.5 overflow-hidden">
                <div 
                  className={`h-full transition-all duration-150 ${volumeHud.isMuted ? 'bg-red-500' : 'bg-[#E50914]'}`}
                  style={{ width: `${volumeHud.isMuted ? 0 : volumeHud.level}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Center Buffering Spinner & Real-Time Circular Progress Meter */}
      {isBuffering && !errorMessage && (isPlaying || !videoRef.current || (videoRef.current && videoRef.current.readyState < 2 && currentTime === 0)) && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-30 animate-in fade-in duration-150">
          <div className={`flex flex-col items-center gap-3.5 ${
            gpuSettings?.enableBackdropBlur ? 'bg-black/60 backdrop-blur-md' : 'bg-zinc-950/95'
          } px-7 py-5 rounded-3xl ring-1 ring-white/15 shadow-2xl min-w-[170px]`}>
            {/* Animated Circular Buffer Progress Meter with Spinning Loader & Counter */}
            <div className="relative w-16 h-16 flex items-center justify-center">
              {/* Circular SVG Track & Animated Meter */}
              <svg className="w-full h-full -rotate-90 transform drop-shadow-md" viewBox="0 0 64 64">
                {/* Background Ring */}
                <circle
                  cx="32"
                  cy="32"
                  r="26"
                  stroke="currentColor"
                  strokeWidth="3.5"
                  className="text-white/10"
                  fill="transparent"
                />
                {/* Animated Buffer Progress Fill Ring (0 to 100%) */}
                <circle
                  cx="32"
                  cy="32"
                  r="26"
                  stroke="url(#playerBufferGradient)"
                  strokeWidth="3.5"
                  strokeDasharray={163.36}
                  strokeDashoffset={163.36 - (displayBufferPercent / 100) * 163.36}
                  strokeLinecap="round"
                  className="transition-[stroke-dashoffset] duration-150 ease-out"
                  fill="transparent"
                />
                <defs>
                  <linearGradient id="playerBufferGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#E50914" />
                    <stop offset="100%" stopColor="#FF4D4D" />
                  </linearGradient>
                </defs>
              </svg>

              {/* Center Spinning Accent & Real-Time Percentage */}
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <Loader2 className="w-8 h-8 text-[#E50914]/75 animate-spin absolute" />
                <span className="text-[13px] font-black font-mono text-white tracking-tighter drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] relative z-10">
                  {displayBufferPercent}%
                </span>
              </div>
            </div>

            {/* Buffering Label & Animated Mini Progress Bar */}
            <div className="flex flex-col items-center gap-1.5 w-full">
              <span className="text-[11px] font-bold text-zinc-300 tracking-wider uppercase flex items-center gap-1.5">
                {currentTime > 0 || (videoRef.current && videoRef.current.readyState >= 2)
                  ? `${currentLang.startsWith('zh') ? '緩衝中' : 'Buffering'} ${displayBufferPercent}%`
                  : (currentLang.startsWith('zh')
                      ? `HLS 串流載入中 ${displayBufferPercent}%`
                      : `Loading Stream ${displayBufferPercent}%`)}
              </span>
              <div className="w-24 bg-white/10 h-1 rounded-full overflow-hidden">
                <div
                  className="bg-gradient-to-r from-[#E50914] to-red-500 h-full transition-[width] duration-150 ease-out rounded-full"
                  style={{ width: `${displayBufferPercent}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* End-of-Movie / End-of-Season Recommendation Overlay */}
      {showEndScreen && (
        <div className="absolute inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center animate-in fade-in duration-300">
          <div className="max-w-2xl w-full flex flex-col items-center">
            <h2 className="text-xl sm:text-2xl font-black text-white mb-2 flex items-center gap-2">
              <Sparkles className="w-6 h-6 text-rose-500" />
              {currentLang.startsWith("zh") ? "播放完畢 · 為您推薦下一部精彩作品" : "Finished · Recommended for you"}
            </h2>
            <p className="text-xs text-zinc-400 mb-6">
              {endScreenCountdown > 0 
                ? (currentLang.startsWith("zh") ? (endScreenCountdown + " 秒後將自動播放推薦作品...") : ("Auto-playing next recommended title in " + endScreenCountdown + "s..."))
                : ""}
            </p>

            {/* Recommendations Grid */}
            {endScreenRecommendations.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full mb-6">
                {endScreenRecommendations.map((item) => {
                  const itTitle = pickAnimeTitle(item, currentLang) || item.title?.romaji || item.title?.english || "Anime";
                  const itCover = getAnimeCoverUrl(item);
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        setShowEndScreen(false);
                        if (onSelectEpisode) onSelectEpisode(item, 1);
                      }}
                      className="group/end cursor-pointer bg-zinc-900 rounded-xl overflow-hidden border border-zinc-800 hover:border-rose-500 transition-all hover:scale-105 shadow-xl flex flex-col"
                    >
                      <div className="aspect-[2/3] relative overflow-hidden bg-zinc-950">
                        {itCover && (
                          <ThumbnailImage
                            src={item}
                            alt={itTitle}
                            className="w-full h-full"
                            imgClassName="w-full h-full object-cover group-hover/end:scale-110 transition-transform duration-300"
                          />
                        )}
                      </div>
                      <div className="p-2 text-left">
                        <p className="text-xs font-semibold text-white line-clamp-1 group-hover/end:text-rose-400">
                          {itTitle}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setShowEndScreen(false);
                  if (videoRef.current) {
                    videoRef.current.currentTime = 0;
                    videoRef.current.play();
                  }
                }}
                className="px-5 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white font-bold text-xs border border-zinc-700 transition-all"
              >
                {currentLang.startsWith("zh") ? "重播本片" : "Replay"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowEndScreen(false);
                  if (onClose) onClose();
                }}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-lg shadow-rose-600/30 transition-all"
              >
                {currentLang.startsWith("zh") ? "回到目錄 / 首頁" : "Back to Catalog"}
              </button>
              <button
                type="button"
                onClick={() => setShowEndScreen(false)}
                className="px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white text-xs border border-zinc-800 transition-all"
              >
                {currentLang.startsWith("zh") ? "取消" : "Cancel"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Skip OP / Skip ED Button */}
      {activeSkipType && (
        <button
          type="button"
          onClick={handleSkipOpOrEd}
          className="absolute bottom-24 right-6 z-40 bg-white/95 hover:bg-white text-black font-extrabold px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 transition-[transform,background-color] duration-200 hover:scale-105 motion-safe:active:scale-[0.96] border border-white/20 animate-in fade-in slide-in-from-bottom-3"
          aria-label={activeSkipType === "op" ? "跳過片頭" : "跳過片尾"}
        >
          <FastForward className="w-4 h-4 fill-black" />
          <span className="text-xs tracking-wider">
            {activeSkipType === "op" ? (currentLang.startsWith("zh") ? "跳過片頭 (Skip OP)" : "Skip Intro") : (currentLang.startsWith("zh") ? "跳過片尾 (Skip ED)" : "Skip Outro")}
          </span>
          <span className="text-[10px] bg-black/10 px-1.5 py-0.5 rounded font-mono font-bold text-zinc-700">S</span>
        </button>
      )}

      {/* Custom M3U8 Link Modal */}
      {showLinkModal && (
        <div className={`absolute inset-0 z-50 flex items-center justify-center p-4 ${
          gpuSettings?.enableBackdropBlur ? 'bg-black/80 backdrop-blur-sm' : 'bg-black/90'
        }`}>
          <div className="bg-[#1f1f1f] border border-zinc-700 rounded-2xl p-6 max-w-lg w-full shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Link2 className="w-5 h-5 text-[#E50914]" />
                <h3 className="text-base font-bold text-white">Direct Stream Link (.m3u8)</h3>
              </div>
              <button 
                onClick={() => setShowLinkModal(false)}
                className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-zinc-400 mb-4 leading-relaxed">
              This is the decrypted master HLS (<span className="text-emerald-400 font-mono">.m3u8</span>) playlist link extracted for this episode. You can copy it or paste an alternative stream link below.
            </p>

            <form onSubmit={handleApplyCustomLink} className="space-y-4">
              <div>
                <label htmlFor="player-custom-stream-url" className="text-xs font-semibold text-zinc-300 block mb-1.5">
                  Stream URL (.m3u8)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="player-custom-stream-url"
                    name="customStreamUrl"
                    aria-label="Stream URL (.m3u8)"
                    type="text"
                    autoComplete="off"
                    value={customInputUrl}
                    onChange={(e) => setCustomInputUrl(e.target.value)}
                    placeholder="https://.../master.m3u8"
                    className="flex-1 bg-black/60 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono text-zinc-200 focus:outline-none focus:border-[#E50914]"
                  />
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-white transition-colors border border-zinc-700"
                    title="Copy stream link"
                  >
                    {copiedLink ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedLink ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLinkModal(false)}
                  className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-zinc-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-[#E50914] hover:bg-red-700 text-xs font-bold text-white transition-colors"
                >
                  Play Stream
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Netflix Controls Overlay (hidden while floating — a compact bar takes over) */}
      <div className={`${
        isMini ? 'hidden' : 'absolute inset-0 z-30 flex flex-col justify-between transition-opacity duration-300 pb-[env(safe-area-inset-bottom)]'
      } ${
        isEmbedSource
          ? 'opacity-100 pointer-events-none'
          : showControls
          ? 'opacity-100'
          : 'opacity-0 pointer-events-none'
      }`}>
        {/* Top Header Bar */}
        {!isEmbedSource && (
        <div 
          style={{
            paddingTop: 'max(0.75rem, env(safe-area-inset-top, 12px))',
            paddingLeft: 'max(0.75rem, env(safe-area-inset-left, 12px))',
            paddingRight: 'max(0.75rem, env(safe-area-inset-right, 12px))'
          }}
          className="p-2 sm:p-6 bg-gradient-to-b from-black/90 via-black/40 to-transparent flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <button
              onClick={onClose}
              aria-label="關閉播放器"
              className="p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-white transition-colors shrink-0"
              title={`${t('close')} (Esc)`}
            >
              <X className="w-5 h-5 sm:w-6 sm:h-6" />
            </button>

            {/* PiP = leave the full-screen player, return to the catalogue and keep playing
                in the in-app floating player (native OS PiP lives in the floating bar). */}
            <button
              onClick={toggleMiniPlayer}
              aria-label="子母畫面：回到目錄並浮動播放"
              className="flex p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-white transition-colors shrink-0"
              title="子母畫面：回到目錄並繼續在浮動播放器播放"
            >
              <PictureInPicture2 className="w-5 h-5 sm:w-5 sm:h-5" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base md:text-lg font-bold text-white drop-shadow truncate">
                  {displayTitle}
                </h2>
                {subTitle && subTitle !== displayTitle && (
                  <span className="hidden md:inline text-xs text-zinc-400 font-normal truncate max-w-xs">
                    ({subTitle})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-zinc-300">
                <span className="font-semibold text-zinc-200">
                  {t('episodeLabel', 'Episode {ep}').replace('{ep}', episode)}
                </span>
                <span>•</span>
                <button
                  type="button"
                  onClick={() => {
                    const modes = ['sub', 'dub', 'cantonese'];
                    const nextIdx = (modes.indexOf(currentAudioMode) + 1) % modes.length;
                    setCurrentAudioMode(modes[nextIdx]);
                  }}
                  title="點擊切換音訊語言 (日語原聲 / 英語配音 / 粵語配音)"
                  className="bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white px-2 py-0.5 rounded text-[9px] sm:text-[10px] font-bold uppercase tracking-wider border border-zinc-700/80 transition-all flex items-center gap-1 cursor-pointer hover:border-zinc-500 shadow-sm"
                >
                  <span>
                    {currentAudioMode === 'cantonese'
                      ? '🇭🇰 粵配'
                      : currentAudioMode === 'dub' 
                        ? (t('audioDubLabel') || 'DUB') 
                        : (t('audioSubLabel') || 'SUB')}
                  </span>
                  <span className="text-[9px] text-zinc-400">⇄</span>
                </button>
                {rawStreamUrl && (
                  <>
                    <span>•</span>
                    <span className="text-emerald-400 font-mono text-[10px] sm:text-[11px] flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                      {isMp4 || mediaType === MEDIA_KINDS.MP4 ? 'MP4' : 'HLS'}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            {/* Copy M3U8 Link Button */}
            <button
              onClick={handleCopyLink}
              className={`flex items-center gap-1.5 p-1.5 sm:px-3 sm:py-1.5 rounded-full text-xs font-bold transition-all border shadow-lg shrink-0 ${
                copiedLink 
                  ? 'bg-emerald-600/30 text-emerald-400 border-emerald-500/50' 
                  : 'bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-white border-zinc-700'
              }`}
              title={t('copyM3u8')}
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{copiedLink ? (t('copiedM3u8') || 'Copied M3U8') : (t('copyM3u8') || 'Copy M3U8')}</span>
            </button>

            {/* Inspect / Change Stream Link */}
            <button
              onClick={() => setShowLinkModal(true)}
              className="hidden sm:flex p-1.5 sm:p-2 rounded-full bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700 transition-colors shrink-0"
              title={t('inspectStream')}
            >
              <Link2 className="w-4 h-4" />
            </button>

            {/* External Players Dropdown / Launch */}
            <div className="relative shrink-0" ref={externalMenuRef}>
              <button
                onClick={() => setShowExternalMenu(!showExternalMenu)}
                className="flex items-center gap-1.5 bg-zinc-800/90 hover:bg-zinc-700 text-sky-400 hover:text-sky-300 p-1.5 sm:px-3 sm:py-1.5 rounded-full border border-zinc-700 text-xs font-bold transition-all shadow-lg"
                title={platform.isMobile ? "Open in Mobile Player (VLC / Infuse)" : "External Players"}
              >
                {platform.isMobile ? <Smartphone className="w-3.5 h-3.5" /> : <ExternalLink className="w-3.5 h-3.5" />}
                <span className="hidden md:inline">{platform.isMobile ? (platform.isIOS || platform.isIPad ? 'Infuse / VLC' : 'VLC / App') : 'External Player'}</span>
              </button>

              {showExternalMenu && (
                <div className="absolute right-0 top-full mt-2 w-64 max-w-[calc(100vw-1rem)] bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl p-2 z-50 text-xs space-y-1">
                  <div className="px-3 py-1.5 border-b border-zinc-800 text-[11px] font-bold text-zinc-400 flex items-center justify-between">
                    <span>{platform.isMobile ? 'Mobile External Players' : 'External Media Players'}</span>
                    <span className="text-[10px] text-zinc-500 font-mono">
                      {platform.isIPad ? 'iPadOS' : platform.isIOS ? 'iOS' : platform.isAndroid ? 'Android' : 'Desktop'}
                    </span>
                  </div>
                  {getExternalPlayerLinks(getShareableStreamUrl(), displayTitle).map((p) => (
                    <a
                      key={p.id}
                      href={p.scheme}
                      target={p.isDirect ? '_blank' : '_self'}
                      rel="noopener noreferrer"
                      onClick={() => setShowExternalMenu(false)}
                      className="flex items-center justify-between px-3 py-2 rounded-xl hover:bg-zinc-800 text-zinc-200 hover:text-white transition-colors"
                    >
                      <div className="flex items-center gap-2">
                        <ExternalLink className="w-3.5 h-3.5 text-sky-400" />
                        <span className="font-semibold">{p.name}</span>
                      </div>
                      <span className="text-[10px] font-mono bg-zinc-800 px-1.5 py-0.5 rounded text-zinc-400 border border-zinc-700">
                        {p.badge}
                      </span>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Mobile / Touch Options Menu button */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setContextMenuPos(getClampedMenuPos(rect.right - 220, rect.bottom + 8));
                setShowContextMenu(prev => !prev);
              }}
              className="p-2 rounded-full bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700 transition-colors shadow-lg shrink-0"
              title="播放器選項 / Player Options"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {/* Open in MPV Button (Available on local desktop) */}
            {platform.supportsLocalMpv && (
              <button
                onClick={() => onLaunchMpv(anime, episode, audioMode, rawStreamUrl || streamUrl)}
                className="hidden sm:flex items-center gap-2 bg-zinc-800/90 hover:bg-zinc-700 text-emerald-400 hover:text-emerald-300 px-3.5 py-1.5 rounded-full border border-zinc-700 text-xs font-bold transition-all shadow-lg hover:scale-105 shrink-0"
                title={t('playInMpv')}
              >
                <MonitorPlay className="w-4 h-4" />
                <span className="hidden sm:inline">{t('playInMpv') || 'Play in MPV'}</span>
              </button>
            )}
          </div>
        </div>
        )}

        {/* Audio Mode Notice Banner */}
        {audioNotice && (
          <div className="mx-auto mt-2 max-w-xl w-11/12 z-40 pointer-events-auto animate-in fade-in slide-in-from-top-2">
            <div className="bg-amber-950/90 border border-amber-500/40 text-amber-200 px-4 py-2.5 rounded-xl text-xs flex items-center justify-between gap-3 shadow-2xl backdrop-blur-md">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="leading-relaxed">{audioNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setAudioNotice(null)}
                className="text-amber-400 hover:text-white p-1 rounded-md shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Center Clickable Trigger */}
        {!isEmbedSource ? (
          <button type="button" aria-label={isPlaying ? (t("pause") || "暫停") : (t("play") || "播放")} className="flex-1 w-full h-full flex items-center justify-center cursor-pointer bg-transparent border-0 p-0 focus:outline-none" onClick={togglePlay} />
        ) : (
          <div className="flex-1 pointer-events-none" />
        )}

        {/* Bottom Control Bar */}
        <div 
          style={{
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 12px))',
            paddingLeft: 'max(0.75rem, env(safe-area-inset-left, 12px))',
            paddingRight: 'max(0.75rem, env(safe-area-inset-right, 12px))'
          }}
          className={isEmbedSource
            ? 'p-2 sm:p-4 pointer-events-none'
            : 'p-2 sm:p-6 bg-gradient-to-t from-black/95 via-black/60 to-transparent'}
        >
          {/* Interactive Custom Seekbar with Buffer & Live Thumbnail Tooltip */}
          {!isEmbedSource && (
          <div className="relative mb-2 sm:mb-3 flex items-center gap-2 sm:gap-3 select-none">
            <span className="text-[11px] sm:text-xs text-zinc-300 font-mono w-10 sm:w-12 text-right shrink-0">
              {formatTime(currentTime)}
            </span>

            <div 
              ref={seekbarRef}
              onMouseMove={handleSeekbarMouseMove}
              onMouseLeave={handleSeekbarMouseLeave}
              onMouseDown={handleSeekbarMouseDown}
              onTouchStart={handleSeekbarTouchStart}
              onTouchMove={handleSeekbarTouchMove}
              onTouchEnd={handleSeekbarTouchEnd}
              className="relative flex-1 h-11 py-2 flex items-center cursor-pointer group/seek touch-none select-none"
            >
              {/* Floating Scrubber Preview Tooltip Bubble */}
              {(() => {
                const bubbleHalfWidth = screenInfo.isMobile ? 64 : 88;
                const seekbarWidth = seekbarRef.current?.clientWidth || 300;
                const clampedBubbleX = Math.max(bubbleHalfWidth, Math.min(hoverPixelX, seekbarWidth - bubbleHalfWidth));
                const arrowOffset = Math.max(-bubbleHalfWidth + 14, Math.min(hoverPixelX - clampedBubbleX, bubbleHalfWidth - 14));

                return (
                  <div
                    ref={previewBubbleRef}
                    style={{
                      left: 0,
                      transform: `translate3d(${clampedBubbleX}px, 0, 0) translateX(-50%)`
                    }}
                    className={`absolute bottom-14 sm:bottom-11 z-50 pointer-events-none flex flex-col items-center transition-opacity duration-100 will-change-transform ${
                      (isHoveringSeekbar || isScrubbing) && hoverTime !== null
                        ? 'opacity-100 visible'
                        : 'opacity-0 invisible'
                    }`}
                  >
                    <div className="bg-[#121216]/95 border border-zinc-700/80 rounded-2xl shadow-2xl p-1.5 backdrop-blur-xl flex flex-col items-center ring-1 ring-white/10">
                      {/* Thumbnail Preview Card with 16:9 Aspect Ratio */}
                      <div className="w-32 sm:w-44 aspect-video bg-zinc-950 rounded-xl overflow-hidden relative border border-zinc-800 flex items-center justify-center">
                        {/* Poster / Cover Image Fallback */}
                        {previewPosterUrl && (
                          <img
                            src={previewPosterUrl}
                            alt=""
                            decoding="async"
                            onError={(e) => { e.currentTarget.style.display = 'none'; }}
                            className="absolute inset-0 w-full h-full object-cover opacity-70 filter blur-[0.5px]"
                            loading="lazy"
                          />
                        )}
                        <video
                          ref={previewVideoRef}
                          muted
                          playsInline
                          preload="metadata"
                          className={`w-full h-full object-contain bg-black relative z-10 transition-opacity duration-150 ${
                            previewReady ? 'opacity-100' : 'opacity-0'
                          }`}
                          onCanPlay={() => setPreviewReady(true)}
                          onLoadedData={() => setPreviewReady(true)}
                          onSeeked={handlePreviewSeeked}
                          onTimeUpdate={() => setPreviewReady(true)}
                        />
                        {/* Subtle Loading Spinner when seeking thumbnail */}
                        {isPreviewLoading && (
                          <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px] flex items-center justify-center z-20">
                            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/20 pointer-events-none z-20" />
                        <span
                          ref={previewPercentLabelRef}
                          className="absolute bottom-1 right-1.5 text-[9px] font-mono font-bold bg-black/80 px-1.5 py-0.5 rounded text-zinc-200 z-30 shadow"
                        >
                          {Math.round(hoverPercent)}%
                        </span>
                      </div>

                      {/* Timestamp Tooltip */}
                      <div
                        ref={previewTimeLabelRef}
                        className="mt-1.5 px-2 py-0.5 rounded-md bg-zinc-800/90 text-white font-mono text-[11px] font-bold"
                      >
                        {formatTime(hoverTime || 0)}
                      </div>
                    </div>

                    {/* Downward Arrow pointing towards scrub pointer */}
                    <div
                      ref={previewArrowRef}
                      style={{
                        transform: `translateX(${arrowOffset}px) rotate(45deg)`
                      }}
                      className="w-2.5 h-2.5 bg-[#121216] border-r border-b border-zinc-700 -mt-1.5"
                    />
                  </div>
                );
              })()}

              {/* Track Background */}
              <div className="w-full h-1.5 group-hover/seek:h-2.5 bg-zinc-700/80 rounded-full overflow-hidden transition-all relative">
                {/* Buffered Range Bar */}
                <div 
                  style={{ width: `${duration ? (bufferedEnd / duration) * 100 : 0}%` }}
                  className="absolute top-0 bottom-0 left-0 bg-white/30 transition-all duration-200"
                />
                {/* Played Progress Bar (Instant 60fps tracking without lagging CSS transition during scrub) */}
                <div 
                  style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }}
                  className={`absolute top-0 bottom-0 left-0 bg-[#E50914] ${
                    isScrubbing ? 'transition-none' : 'transition-[width] duration-150'
                  }`}
                />
              </div>

              {/* Scrubber Knob Thumb */}
              <div 
                style={{ left: `${duration ? (currentTime / duration) * 100 : 0}%` }}
                className={`absolute -translate-x-1/2 w-3.5 h-3.5 group-hover/seek:w-4 group-hover/seek:h-4 bg-white rounded-full shadow-lg ring-2 ring-[#E50914] pointer-events-none ${
                  isScrubbing ? 'scale-125 transition-none' : 'transition-transform duration-150'
                }`}
              />
            </div>

            <span className="text-[11px] sm:text-xs text-zinc-300 font-mono shrink-0 text-right">
              {formatTime(duration)}
              {duration > 0 && (
                <span className="hidden sm:inline ms-2 text-zinc-400" title="Buffered" aria-label={`Buffered ${Math.min(100, Math.round((bufferedEnd / duration) * 100))} percent`}>
                  {Math.min(100, Math.round((bufferedEnd / duration) * 100))}%
                </span>
              )}
            </span>
          </div>
          )}

          {/* Action Row: on phones the right-side controls wrap instead of overflowing. */}
          <div className={isEmbedSource
            ? 'flex items-center justify-center'
            : 'flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-2'}>
            {/* Left Playback Controls */}
            {!isEmbedSource && (
            <div className="flex items-center gap-1 sm:gap-3">
              <button
                onClick={togglePlay}
                className="p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-white transition-colors"
                title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              >
                {isPlaying ? <Pause className="w-5 h-5 sm:w-6 sm:h-6 fill-white" /> : <Play className="w-5 h-5 sm:w-6 sm:h-6 fill-white ml-0.5" />}
              </button>

              <button
                onClick={() => seekRelative(-10)}
                className="p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-zinc-300 hover:text-white transition-colors"
                title="Rewind 10s (J / Left)"
              >
                <RotateCcw className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>

              <button
                onClick={() => seekRelative(10)}
                className="p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-zinc-300 hover:text-white transition-colors"
                title="Fast Forward 10s (L / Right)"
              >
                <RotateCw className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>

              {/* Volume Slider: Hidden on mobile phones to save precious space, shown on sm+ */}
              <div className="hidden sm:flex items-center gap-2 group/vol">
                <button
                  onClick={toggleMute}
                  className="p-2 rounded-full hover:bg-white/20 text-white transition-colors"
                  title="Mute (M)"
                >
                  {isMuted || volume === 0 ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
                </button>
                <input
                  id="player-volume-slider"
                  name="playerVolume"
                  aria-label="音量調整 Volume Slider"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    setVolume(val);
                    if (videoRef.current) videoRef.current.volume = val;
                    if (isMuted) setIsMuted(false);
                  }}
                  className="w-16 sm:w-24 h-1 bg-zinc-700 accent-[#E50914] rounded-lg cursor-pointer"
                />
              </div>
            </div>
            )}

            {/* Right Action Controls (compact centered pill in embed mode) */}
            <div className={isEmbedSource
              ? 'flex flex-wrap items-center justify-center gap-1.5 sm:gap-2.5 relative min-w-0 pointer-events-auto bg-black/75 backdrop-blur-md px-3 py-1.5 rounded-2xl border border-white/10 shadow-2xl'
              : 'flex flex-wrap items-center justify-end gap-1 sm:gap-2.5 relative min-w-0'}>
              {/* Stream Source Switcher (Auto, Anime1, FramexTV, HiAnime) */}
              <div className="relative" ref={sourceMenuRef}>
                <button
                  onClick={() => {
                    setShowSourceMenu(!showSourceMenu);
                    setShowQualityMenu(false);
                    setShowSubtitlesMenu(false);
                  }}
                  className={`flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-bold border transition-colors ${
                    activeSource !== 'auto'
                      ? 'bg-amber-600/30 text-amber-300 border-amber-500/50'
                      : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white border-zinc-700'
                  }`}
                  title="切換串流線路 / Stream Source"
                >
                  <Radio className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  <span className="hidden sm:inline">
                    {activeSource === 'anime1' ? 'Anime1' : activeSource === '5dm' ? '5dm.dev' : activeSource === 'bahamut' ? '動畫瘋' : activeSource === 'allanime' ? 'Miruro' : activeSource === 'gogoanime' ? 'GogoAnime' : activeSource === 'framextv' ? 'FramexTV' : activeSource === 'webembed' ? '網頁備用' : activeSource === 'hianime' ? 'HiAnime' : activeSource === 'youtube' ? 'YouTube' : '自動線路'}
                  </span>
                  <span className="sm:hidden">
                    {activeSource === 'anime1' ? 'A1' : activeSource === '5dm' ? '5dm' : activeSource === 'bahamut' ? '巴哈' : activeSource === 'allanime' ? 'MR' : activeSource === 'gogoanime' ? 'Gogo' : activeSource === 'framextv' ? 'FX' : activeSource === 'webembed' ? '網頁' : activeSource === 'hianime' ? 'HA' : activeSource === 'youtube' ? 'YT' : '線路'}
                  </span>
                </button>

                {showSourceMenu && (
                  <div className="absolute bottom-9 right-0 bg-[#1f1f1f] border border-zinc-700 rounded-xl py-1.5 shadow-2xl z-50 min-w-[190px] animate-in fade-in zoom-in-95 backdrop-blur-xl">
                    <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400 border-b border-zinc-800/80 flex items-center justify-between gap-2">
                      <span>播放線路來源</span>
                      <span className="text-[9px] text-zinc-500 font-mono truncate">
                        {resolvedSource ? `現在: ${resolvedSource}` : 'Source'}
                      </span>
                    </div>
                    {((availableSources.length > 0
                      ? availableSources.map(s => ({ id: s.id, label: s.name, badge: s.badge }))
                      : [
                          { id: 'auto', label: '自動線路 (Auto Failover)', badge: '推薦' },
                          { id: 'anime1', label: 'Anime1.me (1080p MP4)', badge: '繁中' },
                          { id: '5dm', label: '5dm.dev (五彈幕 / 繁簡中)', badge: '繁中' },
                          { id: 'bahamut', label: '巴哈姆特動畫瘋 (台灣 HLS)', badge: '動畫瘋' },
                          { id: 'hianime', label: 'HiAnime (HD HLS)', badge: '國際' },
                          { id: 'allanime', label: 'Miruro (ani-cli 引擎)', badge: 'ani-cli' },
                          { id: 'gogoanime', label: 'Gogoanime (HD 雙語 / HLS & Embed)', badge: '極速' },
                          { id: 'framextv', label: 'FramexTV (HD HLS)', badge: '備用' },
                          { id: 'webembed', label: '備用網頁內嵌播放器 (Web Embed)', badge: '網頁' },
                          ...(hasYouTubeSeries ? [{ id: 'youtube', label: 'YouTube (正版系列影集 / 雙語)', badge: 'YouTube' }] : [])
                        ]
                    ).filter(src => src.id !== 'youtube' || hasYouTubeSeries)).map((src) => (
                      <button
                        key={src.id}
                        onClick={() => {
                          setActiveSource(src.id);
                          setShowSourceMenu(false);
                        }}
                        className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center justify-between gap-2 ${
                          activeSource === src.id ? 'text-[#E50914] font-bold bg-zinc-800' : 'text-zinc-300 hover:bg-zinc-800/60'
                        }`}
                      >
                        <span className="truncate">{src.label}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
                            {src.badge}
                          </span>
                          {activeSource === src.id && <Check className="w-3.5 h-3.5 text-[#E50914]" />}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Quick Aspect Ratio Toggle (Fit / Cover / Stretch) */}
              {!isEmbedSource && (
              <button
                onClick={() => {
                  setVideoFit(prev => prev === 'contain' ? 'cover' : prev === 'cover' ? 'fill' : 'contain');
                }}
                className="hidden sm:flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-bold border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-colors"
                title={`畫面比例: ${videoFit === 'contain' ? '原比例 (Fit)' : videoFit === 'cover' ? '填滿螢幕 (Cover)' : '延展 (Stretch)'}`}
              >
                <Film className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-zinc-400" />
                <span className="text-[10px] sm:text-xs uppercase">
                  {videoFit === 'contain' ? 'Fit' : videoFit === 'cover' ? 'Fill' : '100%'}
                </span>
              </button>
              )}

              {/* FSR (FidelityFX Super Resolution) toggle + preset */}
              {!isEmbedSource && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => { setShowFsrMenu(v => !v); setShowQualityMenu(false); setShowSubtitlesMenu(false); }}
                  className={`flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-bold border transition-colors ${
                    isFsrActive
                      ? 'bg-emerald-600/30 text-emerald-300 border-emerald-500/50'
                      : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white border-zinc-700'
                  }`}
                  title={fsrBackend === 'canvas2d' ? 'FSR Lite（Canvas 2D 相容升頻）' : 'FSR 超解析度升頻 (AMD FidelityFX EASU + RCAS)'}
                >
                  <Sparkles className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  <span className="hidden sm:inline">
                    {gpuSettings?.upscaleEngine === 'nvidia-vsr'
                      ? 'RTX VSR'
                      : gpuSettings?.upscaleEngine === 'intel-vsr'
                        ? 'Intel VSR'
                        : isFsrActive
                          ? (fsrBackend === 'canvas2d' ? 'FSR Lite' : 'FSR ON')
                          : 'FSR'}
                  </span>
                </button>

                {showFsrMenu && (() => {
                  const activePresetId = !fsrSettingEnabled
                    ? (isFsrActive ? 'auto' : 'off')
                    : fsrSharpnessValue <= 0.35
                    ? 'low'
                    : fsrSharpnessValue >= 0.65
                    ? 'high'
                    : 'medium';
                  return (
                    <div className="absolute bottom-9 right-0 bg-[#1f1f1f] border border-zinc-700 rounded-xl py-1.5 shadow-2xl z-50 w-[220px] max-w-[calc(100vw-1rem)] animate-in fade-in zoom-in-95">
                      <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400 border-b border-zinc-800/80 flex items-center justify-between">
                        <span>FSR 升頻</span>
                        <span className="text-[9px] text-zinc-500">
                          {isFsrActive && fsrBackend === 'canvas2d' ? 'Canvas2D Lite' : 'EASU + RCAS'}
                        </span>
                      </div>
                      {FSR_PRESETS.map(preset => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => { applyFsrPreset(preset); setShowFsrMenu(false); }}
                          className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center justify-between ${
                            activePresetId === preset.id ? 'text-[#E50914] font-bold bg-zinc-800' : 'text-zinc-300 hover:bg-zinc-800/60'
                          }`}
                        >
                          <span>{preset.label}</span>
                          {activePresetId === preset.id && <Check className="w-3.5 h-3.5" />}
                        </button>
                      ))}
                      <div className="px-3 py-1 border-t border-zinc-800/80 text-[9px] leading-relaxed text-zinc-500">
                        {fsrNotice
                          ? fsrNotice
                          : isFsrActive
                          ? (fsrBackend === 'canvas2d'
                            ? 'FSR Lite（Canvas 2D 高品質升頻）'
                            : 'WebGL2 升頻中（EASU + RCAS）')
                          : fsrAutoEnableSetting
                          ? '低於 1080p 的片源會自動啟用；已達顯示解析度時自動略過'
                          : '僅在啟用時升頻；原始解析度已足夠時自動略過'}
                      </div>
                    </div>
                  );
                })()}
              </div>
              )}

              {/* Quality Selector */}
              {!isEmbedSource && availableQualities.length > 0 && (
                <div className="relative">
                  <button
                    onClick={() => { setShowQualityMenu(!showQualityMenu); setShowSubtitlesMenu(false); }}
                    className="flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-full bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white text-[11px] sm:text-xs font-bold border border-zinc-700 transition-colors"
                    title={t('streamQuality')}
                  >
                    <SlidersHorizontal className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                    <span>
                      {currentQualityIndex === -1 ? 'Auto' : `${availableQualities[currentQualityIndex]?.name || 'Auto'}`}
                    </span>
                  </button>

                  {showQualityMenu && (
                    <div className="absolute bottom-9 right-0 bg-[#1f1f1f] border border-zinc-700 rounded-xl py-1 shadow-2xl z-50 min-w-[110px] animate-in fade-in zoom-in-95">
                      <button
                        onClick={() => handleSelectQuality(-1)}
                        className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center justify-between ${
                          currentQualityIndex === -1 ? 'text-[#E50914] font-bold bg-zinc-800' : 'text-zinc-300 hover:bg-zinc-800/60'
                        }`}
                      >
                        <span>Auto</span>
                        {currentQualityIndex === -1 && <Check className="w-3.5 h-3.5" />}
                      </button>
                      {availableQualities.map((q) => (
                        <button
                          key={q.id}
                          onClick={() => handleSelectQuality(q.id)}
                          className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center justify-between ${
                            currentQualityIndex === q.id ? 'text-[#E50914] font-bold bg-zinc-800' : 'text-zinc-300 hover:bg-zinc-800/60'
                          }`}
                        >
                          <span>{q.name}</span>
                          {currentQualityIndex === q.id && <Check className="w-3.5 h-3.5" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Subtitles Track Selector */}
              {!isEmbedSource && (
              <div className="relative" ref={subMenuRef}>
                <button
                  onClick={() => { setShowSubtitlesMenu(!showSubtitlesMenu); setShowQualityMenu(false); }}
                  className={`flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-bold border transition-colors ${
                    selectedSubIndex !== -1
                      ? 'bg-red-600/30 text-white border-red-500/50'
                      : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white border-zinc-700'
                  }`}
                  title={
                    selectedSubtitle
                      ? `${t('selectSubtitleTrack')} — ${selectedSubtitle.lang || selectedSubtitle.label || ''}`
                      : t('selectSubtitleTrack')
                  }
                >
                  <Subtitles className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  <span className="hidden sm:inline">
                    {selectedSubIndex === -1 
                      ? (currentLang === 'en' ? 'Subs: Off' : currentLang === 'ja' ? '字幕: 關' : '字幕: 關') 
                      : (currentLang === 'en' ? 'Subs: On' : currentLang === 'ja' ? '字幕: 開' : '字幕: 開')}
                  </span>
                  <span className="sm:hidden">
                    {selectedSubIndex === -1 ? 'CC' : selectedEmbeddedSubtitle ? 'CC內' : 'CC✓'}
                  </span>
                </button>

                {showSubtitlesMenu && (() => {
                  const indexedTracks = subtitles.map((track, index) => ({ track, index }));
                  const embeddedTracks = indexedTracks.filter(({ track }) => track?.isEmbedded);
                  const localTracks = indexedTracks.filter(({ track }) => !track?.isEmbedded && isLocalSubtitleTrack(track));
                  const externalTracks = indexedTracks.filter(({ track }) => !track?.isEmbedded && !isLocalSubtitleTrack(track));

                  const renderTrackRow = ({ track, index }) => {
                    const label = String(track?.lang || '');
                    const isTw = isTradZh(label);
                    const isCn = isSimpZh(label);
                    const isJa = isJapanese(label);
                    const isEn = /(eng|english|\ben\b)/i.test(label);
                    const isLocal = isLocalSubtitleTrack(track);
                    const isEmbedded = isHlsEmbeddedSubtitle(track) || isNativeEmbeddedSubtitle(track);
                    const isAiTrack = Boolean(track?.isAi || track?.isAutoTranslated);
                    // Label-only tracks (no URL and no hls/native embedded track index) stay in the menu
                    // but are disabled WITH a reason instead of silently disappearing.
                    const disabled = !track?.url && !isEmbedded;

                    return (
                      <button
                        key={`${index}_${label}`}
                        type="button"
                        disabled={disabled}
                        title={
                          disabled
                            ? '此線路只有語言標籤，沒有可載入的字幕檔'
                            : isEmbedded
                            ? '內嵌於 HLS 串流的字幕軌'
                            : label
                        }
                        onClick={() => {
                          if (disabled) return;
                          setSelectedSubIndex(index);
                          setShowSubtitlesMenu(false);
                        }}
                        className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center justify-between gap-2 disabled:opacity-40 disabled:cursor-not-allowed ${
                          selectedSubIndex === index ? 'text-[#E50914] font-bold bg-zinc-800' : 'text-zinc-300 hover:bg-zinc-800/60'
                        }`}
                      >
                        <span className="truncate">
                          {label || `字幕 ${index + 1}`}
                          {isLocal && <span className="ml-1 text-[10px] text-amber-400 font-bold">[本機]</span>}
                          {isEmbedded && <span className="ml-1 text-[10px] text-sky-400 font-bold">[內嵌]</span>}
                          {track?.isEmbedded && !isEmbedded && <span className="ml-1 text-[10px] text-zinc-500">[內嵌標籤]</span>}
                          {isAiTrack && <span className="ml-1 text-[10px] text-purple-400 font-bold">[AI]</span>}
                          {isTw && !isLocal && !isAiTrack && !isEmbedded && <span className="ml-1 text-[10px] text-emerald-400 font-bold">[繁中]</span>}
                          {isCn && !isTw && !isLocal && !isAiTrack && !isEmbedded && <span className="ml-1 text-[10px] text-cyan-400 font-bold">[簡中]</span>}
                          {isJa && !isLocal && !isAiTrack && !isEmbedded && <span className="ml-1 text-[10px] text-indigo-400 font-bold">[JA]</span>}
                          {isEn && !isAiTrack && !isEmbedded && <span className="ml-1 text-[10px] text-zinc-500">[EN]</span>}
                          {disabled && <span className="ml-1 text-[10px] text-zinc-500">〔無字幕檔〕</span>}
                        </span>
                        {selectedSubIndex === index && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  };

                  const renderSection = (title, rows) => rows.length === 0 ? null : (
                    <div key={title} className="border-t border-zinc-800/60">
                      <div className="px-3 pt-1.5 pb-0.5 text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                        {title}
                      </div>
                      {rows.map(renderTrackRow)}
                    </div>
                  );

                  return (
                    <div className="absolute bottom-9 right-0 bg-[#1f1f1f] border border-zinc-700 rounded-xl py-1.5 shadow-2xl z-50 min-w-[240px] max-w-xs animate-in fade-in zoom-in-95">
                      <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400 border-b border-zinc-800/80 flex items-center justify-between">
                        <span>{t('subtitles')}</span>
                        <span className="text-[9px] text-zinc-500">{subtitles.length} tracks</span>
                      </div>

                      {/* 關閉 */}
                      <div>
                        <div className="px-3 pt-1.5 pb-0.5 text-[9px] font-bold uppercase tracking-widest text-zinc-500">關閉</div>
                        <button
                          type="button"
                          onClick={() => { setSelectedSubIndex(-1); setShowSubtitlesMenu(false); }}
                          className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center justify-between ${
                            selectedSubIndex === -1 ? 'text-[#E50914] font-bold bg-zinc-800' : 'text-zinc-300 hover:bg-zinc-800/60'
                          }`}
                        >
                          <span>{t('offSub') || 'Off (關閉字幕)'}</span>
                          {selectedSubIndex === -1 && <Check className="w-3.5 h-3.5" />}
                        </button>
                      </div>

                      {subtitles.length === 0 && (
                        <div className="px-3 py-2 text-[11px] leading-relaxed text-amber-300/90 border-y border-zinc-800/80">
                          此線路沒有可用的字幕軌道。<br />
                          請切換播放線路，或使用下方「匯入字幕」載入 .vtt / .srt / .ass 檔案。
                        </div>
                      )}

                      <div className="max-h-56 overflow-y-auto custom-scrollbar">
                        {renderSection('內嵌 (Embedded)', embeddedTracks)}
                        {renderSection('外部 (External)', externalTracks)}
                        {renderSection('本機 (Local)', localTracks)}
                      </div>

                      {/* Sync offset (persisted as subtitleSyncOffsetMs) */}
                      <div className="border-t border-zinc-800 mt-1 px-3 py-1.5 flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold text-zinc-400">字幕同步 Offset</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => changeSubtitleSync(-500)}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] font-bold border border-zinc-700 transition-colors"
                            title="字幕提前 0.5 秒"
                          >
                            −0.5s
                          </button>
                          <span className="font-mono text-[10px] text-zinc-300 w-12 text-center">
                            {(effectiveSubtitleSyncMs / 1000).toFixed(1)}s
                          </span>
                          <button
                            type="button"
                            onClick={() => changeSubtitleSync(500)}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] font-bold border border-zinc-700 transition-colors"
                            title="字幕延後 0.5 秒"
                          >
                            +0.5s
                          </button>
                        </div>
                      </div>

                      {/* Font size (persisted as subtitleFontSize) */}
                      <div className="px-3 py-1.5 flex items-center justify-between gap-2 border-t border-zinc-800/60">
                        <span className="text-[10px] font-bold text-zinc-400">字體大小 Font</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => changeSubtitleFontSize(-1)}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] font-bold border border-zinc-700 transition-colors"
                            title="縮小字幕"
                          >
                            A−
                          </button>
                          <span className="font-mono text-[10px] text-zinc-300 w-8 text-center">
                            {Math.round(effectiveSubtitleFontSize)}
                          </span>
                          <button
                            type="button"
                            onClick={() => changeSubtitleFontSize(1)}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] font-bold border border-zinc-700 transition-colors"
                            title="放大字幕"
                          >
                            A+
                          </button>
                        </div>
                      </div>

                      {/* Import Subtitle Option */}
                      <div className="border-t border-zinc-800 mt-1 pt-1">
                        <button
                          onClick={() => fileInputRef.current?.click()}
                          className="w-full text-left px-3 py-1.5 text-xs text-amber-400 hover:text-amber-300 hover:bg-zinc-800/60 flex items-center gap-1.5 font-semibold transition-colors"
                        >
                          <FileUp className="w-3.5 h-3.5" />
                          <span>{t('importSubtitle')}</span>
                        </button>
                        <input
                          id="player-subtitle-file-input"
                          name="subtitleFile"
                          aria-label="匯入字幕檔案"
                          ref={fileInputRef}
                          type="file"
                          accept=".vtt,.srt,.ass,.ssa"
                          onChange={handleImportSubtitle}
                          className="hidden"
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>
              )}

              {/* In-Player Episode Selector Button */}
              <button
                onClick={() => {
                  setShowEpisodeDrawer(!showEpisodeDrawer);
                  setShowQualityMenu(false);
                  setShowSubtitlesMenu(false);
                }}
                className={`flex items-center gap-1 px-2 py-1 sm:px-2.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-bold border transition-colors ${
                  showEpisodeDrawer
                    ? 'bg-[#E50914] text-white border-red-500 shadow-md'
                    : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white border-zinc-700'
                }`}
                title={t('episodesTab') || 'Episodes'}
              >
                <Tv className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                <span>Ep {episode}</span>
              </button>

              {/* Prev / Next Episode: hidden on very narrow screens (< 380px), visible on xs+ */}
              <button
                onClick={onPrevEpisode}
                disabled={episode <= 1}
                className="hidden sm:flex p-1.5 sm:p-2 rounded-full hover:bg-white/20 disabled:opacity-30 text-white transition-colors"
                title={t('prevEpisode') || 'Previous Episode'}
              >
                <SkipBack className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>

              <button
                onClick={onNextEpisode}
                className="hidden sm:flex p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-white transition-colors"
                title={t('nextEpisode') || 'Next Episode'}
              >
                <SkipForward className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>

              {/* Fullscreen Toggle */}
              <button
                onClick={toggleFullscreen}
                className="p-1.5 sm:p-2 rounded-full hover:bg-white/20 text-white transition-colors"
                title="Fullscreen (F)"
              >
                {isFullscreen ? <Minimize className="w-4 h-4 sm:w-5 sm:h-5" /> : <Maximize className="w-4 h-4 sm:w-5 sm:h-5" />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

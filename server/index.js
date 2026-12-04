// server/index.js - AniFlix Express backend server
// Must run before the DB / cache modules are evaluated (they open files at import time).
import './services/migrateData.js';
import './services/dnsFallback.js';
import express from 'express';
import cors from 'cors';
import {
  VALID_GPU_PROFILES,
  VALID_UPSCALE_ENGINES,
  probeFfmpegGpuCapabilities
} from './services/gpuProfile.js';
import { 
  getTrending, 
  getPopular, 
  getTopRated, 
  getUpcoming,
  getByGenre, 
  searchAnime, 
  getSearchSuggestions,
  getAnimeDetails,
  getRecommendationsForAnime,
  getCatalog,
  getPopularNow,
  getAvailableCatalogYears,
  getCachedTitlesForIds,
  getAiringNotifications,
  getCurrentSeasonInfo,
  getAnimeMediaVideos,
  searchTorrents,
  getAnimeChineseInfo,
  getAiringSchedule,
  getAnimeRelations
} from './services/metadata.js';
import { getSkipTimes } from './services/aniskip.js';
import { listComments, addComment, deleteComment } from './services/commentsService.js';
import { resolveStream, getAvailableEpisodes } from './services/streamResolver.js';
import { launchMpv, openFolder, openMagnetLink } from './services/playerLauncher.js';
import { downloadManager, DEFAULT_DOWNLOAD_DIR } from './services/downloader.js';
import { applyRuntimeNetworkOptions } from './services/networkOptions.js';
import { handleProxyStream, handleProxyImage, handleSubtitleProxy, decodeSubtitleBuffer } from './services/proxy.js';
import { mediaCache } from './services/mediaCache.js';
import { handleSubtitleTranslate } from './services/subtitleTranslator.js';
import {
  getEnvironmentStatus,
  installAllPlugins,
  updateAllPlugins,
  removePlugins,
  checkAppUpdate,
  isContainerEnvironment,
  getEnvironmentCommand
} from './services/environment.js';
import sharedSettings from '../shared/settings.defaults.cjs';
import * as OpenCC from 'opencc-js';

const {
  DEFAULT_APP_SETTINGS,
  LEGACY_DEFAULTS,
  SETTING_KEYS,
  sanitizeAppSettings,
  mergeWithDefaults
} = sharedSettings;
import { computeRecommendations, getRecommendationEngineStatus } from './services/recommendation.js';
import { findLocalSubtitles, assToVtt, srtToVtt, convertSubtitleToVtt } from './services/localSubtitleService.js';
import fs from 'fs';
import path from 'path';
import os from 'os';
import http from 'node:http';
import zlib from 'node:zlib';
import { exec, execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { listUsers, getUser, saveUser, deleteUser } from './services/userService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Always store settings in a writable user directory (survives Electron packaged asar)
const USER_DATA_DIR = process.env.ANIFLIX_USER_DATA || 
  (process.env.APPDATA ? path.join(process.env.APPDATA, 'aniflix') : 
   (process.env.HOME ? path.join(process.env.HOME, '.aniflix') : 
    path.join(__dirname, 'data')));

const SETTINGS_FILE = path.join(USER_DATA_DIR, 'settings.json');

const DEFAULT_ENABLED_SOURCES = {
  anime1: true,
  '5dm': true,
  bahamut: false, // OFF by default to protect user IP from Bahamut code=1018
  hianime: true,
  allanime: true,
  gogoanime: true,
  framextv: true,
  webembed: true
};

// One merged settings object: the 63 shared app settings (single source of truth) plus the
// legacy keys that older features still read (GPU profile, sources, Bahamut cookie, ...).
const LEGACY_SETTING_KEYS = [
  'gpuProfile',
  'upscaleEngine',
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

const DEFAULT_SETTINGS = {
  ...LEGACY_DEFAULTS,
  ...DEFAULT_APP_SETTINGS,
  enabledSources: { ...DEFAULT_ENABLED_SOURCES, ...(LEGACY_DEFAULTS.enabledSources || {}) }
};

let inMemorySettings = { ...DEFAULT_SETTINGS };

function coerceLegacySettings(patch = {}) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;

  if (patch.gpuProfile !== undefined && VALID_GPU_PROFILES.includes(patch.gpuProfile)) {
    clean.gpuProfile = patch.gpuProfile;
  }
  if (patch.upscaleEngine !== undefined && VALID_UPSCALE_ENGINES.includes(patch.upscaleEngine)) {
    clean.upscaleEngine = patch.upscaleEngine;
  }
  if (patch.enableUpscale !== undefined) clean.enableUpscale = Boolean(patch.enableUpscale);
  if (patch.enableBackdropBlur !== undefined) clean.enableBackdropBlur = Boolean(patch.enableBackdropBlur);
  if (patch.mpvProfile !== undefined && ['igpu', 'high-quality'].includes(patch.mpvProfile)) {
    clean.mpvProfile = patch.mpvProfile;
  }
  if (patch.uiScale !== undefined && Number.isFinite(Number(patch.uiScale))) {
    clean.uiScale = Math.max(0.6, Math.min(2.0, Number(patch.uiScale)));
  }
  if (patch.bahamutCookie !== undefined) clean.bahamutCookie = String(patch.bahamutCookie || '').trim();
  if (patch.enabledSources && typeof patch.enabledSources === 'object') {
    clean.enabledSources = { ...patch.enabledSources };
  }
  if (patch.enableWebEmbedFallback !== undefined) {
    clean.enableWebEmbedFallback = Boolean(patch.enableWebEmbedFallback);
  }
  if (patch.customEmbedTemplate !== undefined) {
    clean.customEmbedTemplate = String(patch.customEmbedTemplate || '').trim();
  }
  if (patch.theme !== undefined && ['dark', 'light', 'system'].includes(patch.theme)) {
    clean.theme = patch.theme;
  }
  return clean;
}

function getAppSettings() {
  let parsed = {};
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
      parsed = JSON.parse(raw) || {};
    }
  } catch (err) {
    console.warn('Failed to read settings.json:', err.message);
  }

  // Validate only the shared 63 keys; legacy keys are merged verbatim on top.
  const validatedApp = mergeWithDefaults(parsed);
  const parsedEnabledSources = parsed.enabledSources && typeof parsed.enabledSources === 'object'
    ? parsed.enabledSources
    : {};

  inMemorySettings = {
    ...DEFAULT_SETTINGS,
    ...inMemorySettings,
    ...parsed,
    ...validatedApp,
    enabledSources: {
      ...DEFAULT_ENABLED_SOURCES,
      ...(LEGACY_DEFAULTS.enabledSources || {}),
      ...(inMemorySettings.enabledSources || {}),
      ...parsedEnabledSources
    },
    // The persisted value wins; an empty value means "use the platform default folder",
    // which we report as the live DownloadManager directory so the UI always shows a path.
    downloadDir: parsed.downloadDir || inMemorySettings.downloadDir || downloadManager.downloadDir || DEFAULT_DOWNLOAD_DIR,
    maxConcurrent: downloadManager.maxConcurrent
  };

  return inMemorySettings;
}

function saveAppSettings(newSettings) {
  const patch = newSettings && typeof newSettings === 'object' ? newSettings : {};

  // Merge into the raw on-disk object so legacy / unknown keys survive a save, and avoid
  // pinning a *derived* default downloadDir into the file when the caller did not set one.
  let raw = {};
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) || {};
    }
  } catch (err) {
    console.warn('Failed to read settings.json before save:', err.message);
  }

  const toWrite = { ...raw, ...patch };
  if (!Object.prototype.hasOwnProperty.call(patch, 'downloadDir') && !raw.downloadDir) {
    delete toWrite.downloadDir;
  }

  inMemorySettings = {
    ...getAppSettings(),
    ...patch,
    ...(Object.prototype.hasOwnProperty.call(patch, 'downloadDir') ? { downloadDir: patch.downloadDir } : {})
  };

  try {
    const dataDir = path.dirname(SETTINGS_FILE);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(toWrite, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Failed to save settings.json to disk (falling back to memory):', err.message);
  }
  return inMemorySettings;
}

/** Mirror the downloader-related settings onto the live DownloadManager instance. */
function applyDownloaderSettings(settings) {
  if (!settings) return null;
  return downloadManager.applySettings({
    downloadDir: settings.downloadDir,
    maxConcurrent: settings.maxConcurrentDownloads,
    speedLimitMBps: settings.downloadSpeedLimitMBps,
    autoEmbedSubtitles: settings.autoEmbedSubtitlesInDownload,
    gpuProfile: settings.gpuProfile
  });
}

// Ensure saved settings (download dir / concurrency / speed limit) are applied at startup.
try {
  const initialSettings = getAppSettings();
  applyDownloaderSettings(initialSettings);
} catch (err) {
  console.warn('Failed to apply initial downloader settings:', err.message);
}

// Apply the user's proxy choice before any resolver/download request goes out.
// (Electron main mirrors proxyMode=custom into ANIFLIX_PROXY_URL before spawning the worker.)
try {
  await applyRuntimeNetworkOptions();
} catch (err) {
  console.warn('Failed to apply runtime network options:', err.message);
}

const app = express();
const PORT = process.env.PORT || 3001;

// Trust reverse proxies (Synology DSM Nginx, Cloudflare, Traefik, Caddy)
app.set('trust proxy', true);

const corsMiddleware = cors();
const CUSTOM_OPTIONS_PATHS = new Set([
  '/api/proxy',
  '/api/proxy/image',
  '/api/subtitles/proxy',
  '/api/subtitles/translate',
  '/api/subtitles/local/file',
  '/api/downloads/stream'
]);
app.use((req, res, next) => {
  if (req.method === 'OPTIONS' && CUSTOM_OPTIONS_PATHS.has(req.path)) {
    return next();
  }
  return corsMiddleware(req, res, next);
});
// Body limits: a synced profile (favorites + watch history for hundreds of titles) easily
// exceeds Express' 100 kB default and used to fail with an HTML 413 page, which the client
// then reported as "Unexpected token '<' ... is not valid JSON". Keep generous, explicit caps.
app.use(express.json({ limit: '64mb' }));
app.use(express.urlencoded({ extended: true, limit: '64mb' }));

// Lightweight gzip for JSON API responses (no extra dependency). Catalogue payloads are
// 30-60 kB of highly compressible JSON; on a NAS behind a home connection this is the
// single biggest win for first-contentful-paint and catalogue switching.
app.use((req, res, next) => {
  if (!/\bgzip\b/i.test(req.headers['accept-encoding'] || '')) return next();
  if (!req.path.startsWith('/api')) return next();
  if (req.path === '/api/downloads/events' || req.path.startsWith('/api/proxy')) return next();

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const json = JSON.stringify(body);
      // Small payloads are not worth the gzip header overhead.
      if (json.length < 1024) return originalJson(body);
      const compressed = zlib.gzipSync(json, { level: 6 });
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', compressed.length);
      return res.end(compressed);
    } catch {
      return originalJson(body);
    }
  };
  next();
});

// --- Metadata Routes ---

app.get('/api/trending', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const perPage = Math.min(parseInt(req.query.perPage) || 50, 50);
    const list = await getTrending(page, perPage);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/popular', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const perPage = Math.min(parseInt(req.query.perPage) || 50, 50);
    const list = await getPopular(page, perPage);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// "Most popular" shelf: all-time popularity (the UI's 現正熱播), not the airing buzz.
app.get('/api/popular-now', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const perPage = Math.min(parseInt(req.query.perPage) || 50, 50);
    const list = await getPopularNow(page, perPage);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/top-rated', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const perPage = Math.min(parseInt(req.query.perPage) || 50, 50);
    const list = await getTopRated(page, perPage);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/upcoming', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const perPage = Math.min(parseInt(req.query.perPage) || 50, 50);
    const list = await getUpcoming(page, perPage);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Weekly airing schedule (unix seconds, range capped at 8 days)
app.get('/api/schedule', async (req, res) => {
  try {
    const start = parseInt(req.query.start, 10);
    const end = parseInt(req.query.end, 10);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start || end - start > 8 * 86400) {
      return res.status(400).json({ success: false, error: 'Invalid start/end range' });
    }
    const list = await getAiringSchedule(start, end);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Local per-server comments
app.get('/api/anime/:id/comments', (req, res) => {
  try {
    res.json({ success: true, data: listComments(req.params.id) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/anime/:id/comments', (req, res) => {
  try {
    const comment = addComment(req.params.id, { author: req.body?.author, text: req.body?.text });
    res.json({ success: true, data: comment });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.delete('/api/anime/:id/comments/:cid', (req, res) => {
  const ok = deleteComment(req.params.id, req.params.cid, String(req.query.author || ''));
  res.status(ok ? 200 : 403).json({ success: ok });
});

// Seasonal & Year Catalog Routes
app.get('/api/catalog', async (req, res) => {
  try {
    const { year, yearFrom, yearTo, season, sort, page = 1, perPage = 24, isAdult, studio } = req.query;
    const catalogData = await getCatalog({
      year: year || new Date().getFullYear(),
      yearFrom: yearFrom ? parseInt(yearFrom, 10) : null,
      yearTo: yearTo ? parseInt(yearTo, 10) : null,
      season: season || null,
      sort: sort || 'POPULARITY_DESC',
      page: parseInt(page),
      perPage: parseInt(perPage),
      isAdult: isAdult === 'true' ? true : isAdult === 'false' ? false : (isAdult === 'all' ? 'all' : false),
      studio: studio || null
    });
    res.json({ success: true, ...catalogData });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, media: [] });
  }
});

// Which future years actually have releases (hides empty pills such as 2029)
app.get('/api/catalog/years', async (req, res) => {
  try {
    const info = await getAvailableCatalogYears();
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(200).json({ success: false, error: err.message, currentYear: new Date().getFullYear(), future: [] });
  }
});

app.get('/api/catalog/current-season', (req, res) => {
  try {
    const info = getCurrentSeasonInfo();
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/genre/:genre', async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const perPage = Math.min(parseInt(req.query.perPage) || 50, 50);
    const list = await getByGenre(req.params.genre, page, perPage);
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const q = req.query.q || '';
    if (!q.trim()) {
      return res.json({ success: true, data: [] });
    }
    const results = await searchAnime(q);
    res.json({ success: true, data: results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Lightweight search suggestions / typeahead (Google-style hints, aliases, short names)
app.get('/api/search/suggest', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 8, 1), 20);
    if (!q) {
      const trending = await getTrending(1, limit).catch(() => []);
      return res.json({ success: true, data: (trending || []).slice(0, limit), fallback: true });
    }
    const data = await getSearchSuggestions(q, limit);
    res.json({ success: true, data });
  } catch (err) {
    res.status(200).json({ success: false, error: err.message, data: [] });
  }
});

// BitTorrent / Magnet Search (DMHY + Nyaa) - Must be registered BEFORE /api/anime/:id
app.get('/api/torrents', async (req, res) => {
  try {
    const { q = '', lang = 'all', hideR18 } = req.query;
    const results = await searchTorrents(q, lang, hideR18 !== 'false');
    res.json(results);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, count: 0, items: [] });
  }
});

// Alias for backwards compatibility
app.get('/api/anime/torrents', async (req, res) => {
  try {
    const { q = '', lang = 'all', hideR18 } = req.query;
    const results = await searchTorrents(q, lang, hideR18 !== 'false');
    res.json(results);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, count: 0, items: [] });
  }
});

// Cached Chinese titles for already-loaded list items (no outbound requests).
app.get('/api/anime/titles', (req, res) => {
  try {
    const ids = String(req.query.ids || '')
      .split(',')
      .map(s => parseInt(s, 10))
      .filter(n => Number.isFinite(n) && n > 0);
    res.json({ success: true, data: getCachedTitlesForIds(ids) });
  } catch (err) {
    res.status(200).json({ success: false, error: err.message, data: {} });
  }
});

// Franchise relations (prequels / sequels / other seasons / side stories)
app.get('/api/anime/:id/relations', async (req, res) => {
  try {
    const relations = await getAnimeRelations(req.params.id);
    res.json({ success: true, relations });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, relations: [] });
  }
});

// AniSkip intro/outro timestamps (needs the AniList -> MAL mapping)
app.get('/api/anime/:id/skip-times', async (req, res) => {
  try {
    const episode = parseInt(req.query.episode, 10) || 1;
    const length = parseFloat(req.query.length) || 0;
    const result = await getSkipTimes(req.params.id, episode, length);
    res.json({ success: true, ...result });
  } catch (err) {
    res.json({ success: false, found: false, intervals: [], error: err.message });
  }
});

app.get('/api/anime/:id', async (req, res) => {
  try {
    const anime = await getAnimeDetails(req.params.id);
    if (!anime) return res.status(404).json({ success: false, error: 'Anime not found' });
    res.json({ success: true, data: anime });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Released episodes live sync with multi-candidate query and aired cap
app.get('/api/anime/:titleOrId/episodes', async (req, res) => {
  try {
    const title = decodeURIComponent(req.params.titleOrId);
    const forceRefresh = req.query.refresh === 'true';
    let candidates = [];
    if (req.query.candidates) {
      try {
        const parsed = JSON.parse(req.query.candidates);
        if (Array.isArray(parsed)) candidates = parsed;
        else candidates = [String(parsed)];
      } catch {
        candidates = req.query.candidates.split(/\|\||\|/);
      }
    }
    const maxAiredCap = req.query.maxAiredCap ? parseInt(req.query.maxAiredCap, 10) : null;
    const queryList = [title, ...candidates].filter(Boolean);
    const epData = await getAvailableEpisodes(queryList, forceRefresh, maxAiredCap);
    res.json(epData);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, uploadedEpisodes: [] });
  }
});

// Media Videos (PV Trailers, OP & ED Themes)
app.get('/api/anime/:id/media-videos', async (req, res) => {
  try {
    const { romaji = '', english = '', native = '' } = req.query;
    const mediaVideos = await getAnimeMediaVideos(req.params.id, romaji, english, native);
    res.json({ success: true, ...mediaVideos });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, trailers: [], themes: { op: [], ed: [] } });
  }
});

// Chinese Metadata & Summary
app.get('/api/anime/:id/chinese-info', async (req, res) => {
  try {
    const { romaji = '', native = '', english = '', description = '', lang = 'zh-TW', refresh } = req.query;
    const isRefresh = refresh === '1' || refresh === 'true' || Number(refresh) > 0;
    const info = await getAnimeChineseInfo(
      req.params.id,
      { romaji, native, english, description, refresh: isRefresh },
      lang
    );
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Open Magnet Link in Default Client
app.post('/api/torrents/open', (req, res) => {
  const { magnetUrl } = req.body;
  if (!magnetUrl) {
    return res.status(400).json({ success: false, error: 'Magnet URL is required' });
  }
  const result = openMagnetLink(magnetUrl);
  res.json(result);
});

// Personalized recommendations
app.post('/api/recommendations', async (req, res) => {
  try {
    const body = req.body || {};
    const favoriteIds = Array.isArray(body.favoriteIds) ? body.favoriteIds : [];
    const favorites = Array.isArray(body.favorites) ? body.favorites : [];
    let watchHistory = Array.isArray(body.watchHistory) ? body.watchHistory : [];
    const limit = Math.min(Math.max(parseInt(body.limit, 10) || 60, 1), 120);

    // Defensive cap: a corrupted localStorage payload must degrade, not kill the request.
    const MAX_ITEMS = 2000;
    const cappedFavorites = favorites.slice(0, MAX_ITEMS);
    watchHistory = watchHistory.slice(0, MAX_ITEMS);

    const recommendations = await computeRecommendations({
      favoriteIds: favoriteIds.slice(0, MAX_ITEMS),
      favorites: cappedFavorites,
      watchHistory,
      limit
    });
    res.json({ success: true, data: recommendations });
  } catch (err) {
    console.error('[Recommendations] Failed:', err.message);
    res.status(200).json({ success: false, error: err.message, data: [] });
  }
});

// Which ranking engine is actually serving requests (LightFM + Annoy service reachability).
app.get('/api/recommendations/engine', async (req, res) => {
  try {
    const status = await getRecommendationEngineStatus();
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Stream & Player Routes ---

app.options('/api/proxy', handleProxyStream);
app.get('/api/proxy', handleProxyStream);
app.options('/api/proxy/image', handleProxyImage);
app.get('/api/proxy/image', handleProxyImage);

// Media & Image Cache Management
app.get('/api/cache/stats', (req, res) => {
  try {
    const stats = mediaCache.getStats();
    res.json({ success: true, stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/cache/clear', (req, res) => {
  try {
    const { type = 'all' } = req.body || {};
    const stats = mediaCache.clear(type);
    res.json({ success: true, message: 'Cache cleared successfully', stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.options('/api/subtitles/translate', handleSubtitleTranslate);
app.get('/api/subtitles/translate', handleSubtitleTranslate);

// Remote subtitle proxy (CORS-free fetching of third-party .vtt / .ass files).
app.options('/api/subtitles/proxy', handleSubtitleProxy);
app.get('/api/subtitles/proxy', handleSubtitleProxy);

// Traditional <-> Simplified conversion for local subtitle files (query `convert`).
const toTraditionalSubs = typeof OpenCC.Converter === 'function'
  ? OpenCC.Converter({ from: 'cn', to: 'tw' })
  : null;
const toSimplifiedSubs = typeof OpenCC.Converter === 'function'
  ? OpenCC.Converter({ from: 'tw', to: 'cn' })
  : null;

// Auto-discover matching local subtitle files (.vtt, .srt, .ass, .ssa)
app.get('/api/subtitles/local', async (req, res) => {
  try {
    const { animeTitle = '', episode = 1 } = req.query;
    const baseDir = downloadManager.downloadDir;
    const subs = await findLocalSubtitles({ animeTitle, episode, baseDir });
    res.json({ success: true, subtitles: subs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, subtitles: [] });
  }
});

// Stream local subtitle file converted to WebVTT on the fly.
// `?convert=trad|simp` additionally converts the cue text (OpenCC) without a round trip.
function handleLocalSubtitleFile(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    const filePath = req.query.path;
    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).send('Subtitle file not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const rawBuffer = fs.readFileSync(filePath);
    const decoded = decodeSubtitleBuffer(rawBuffer);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');

    const formatHint = ext.replace(/^\./, '');
    let payload = convertSubtitleToVtt(decoded, formatHint === 'webvtt' ? 'vtt' : formatHint);

    const convertRaw = String(req.query.convert || '').toLowerCase();
    const convert = convertRaw === 'to-trad' ? 'trad'
      : convertRaw === 'to-simp' ? 'simp'
        : convertRaw;
    try {
      if (convert === 'trad' && toTraditionalSubs) payload = toTraditionalSubs(payload);
      else if (convert === 'simp' && toSimplifiedSubs) payload = toSimplifiedSubs(payload);
    } catch (convErr) {
      console.warn('[Subtitles] Script conversion failed:', convErr.message);
    }

    res.setHeader('Content-Length', Buffer.byteLength(payload, 'utf8'));
    if (req.method === 'HEAD') {
      return res.status(200).end();
    }
    res.send(payload);
  } catch (err) {
    res.status(500).send(`Error reading subtitle: ${err.message}`);
  }
}
app.options('/api/subtitles/local/file', handleLocalSubtitleFile);
app.get('/api/subtitles/local/file', handleLocalSubtitleFile);

app.post('/api/stream', async (req, res) => {
  try {
    const { 
      animeTitle, 
      candidates, 
      episode = 1, 
      mode = 'sub', 
      quality,
      maxAiredCap, 
      source = 'auto', 
      tmdbId, 
      anilistId, 
      season = 1, 
      synonyms = [],
      trailer = null,
      lang = 'zh-TW'
    } = req.body;
    const appSettings = getAppSettings();

    // Every resolver decision that is user-tunable comes from the 63-key app settings.
    // `options` is forwarded as a single object so the resolver can consume new settings
    // without growing its argument list; the legacy named arguments are kept for
    // backwards compatibility with older resolver builds.
    const options = {
      quality: quality || appSettings.defaultQuality || 'best',
      mode,
      lang,
      autoSourceFallback: appSettings.autoSourceFallback !== false,
      sourcePriorityOrder: Array.isArray(appSettings.sourcePriorityOrder) ? appSettings.sourcePriorityOrder : null,
      resolverTimeoutMs: appSettings.resolverTimeoutMs,
      circuitBreakerCooldownMinutes: appSettings.circuitBreakerCooldownMinutes,
      maxStreamRetryCount: appSettings.maxStreamRetryCount,
      primary5dmDomain: appSettings.primary5dmDomain,
      autoConvertSearchTradToSimp: appSettings.autoConvertSearchTradToSimp !== false,
      proxyMode: appSettings.proxyMode,
      customProxyUrl: appSettings.customProxyUrl || '',
      customUserAgent: appSettings.customUserAgent || '',
      enableDohDns: appSettings.enableDohDns !== false,
      shareSessionCookiesWithResolver: appSettings.shareSessionCookiesWithResolver !== false,
      enableWebEmbedFallback: appSettings.enableWebEmbedFallback !== false,
      customEmbedTemplate: appSettings.customEmbedTemplate || '',
      bahamutCookie: appSettings.bahamutCookie || '',
      enabledSources: appSettings.enabledSources || DEFAULT_ENABLED_SOURCES,
      defaultSubtitleLang: appSettings.defaultSubtitleLang,
      autoConvertSubtitlesTradSimp: appSettings.autoConvertSubtitlesTradSimp,
      baseUrl: `${req.protocol}://${req.get('host')}`
    };

    const streamData = await resolveStream({ 
      animeTitle, 
      candidates, 
      episode, 
      mode, 
      quality: options.quality,
      maxAiredCap, 
      source, 
      tmdbId, 
      anilistId, 
      season, 
      synonyms,
      trailer,
      lang,
      options,
      bahamutCookie: options.bahamutCookie,
      enabledSources: options.enabledSources,
      enableWebEmbedFallback: options.enableWebEmbedFallback,
      customEmbedTemplate: options.customEmbedTemplate
    });
    if (!streamData || streamData.success === false) {
      return res.status(200).json({
        success: false,
        error: streamData?.error || 'Unable to resolve anime stream for this episode',
        data: streamData || null
      });
    }
    // Provide an absolute playback URL so copy-link / external players work even when the
    // relative /api/proxy path is not resolved by the caller.
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const candidate = streamData.proxiedStreamUrl || streamData.streamUrl;
      if (candidate) {
        streamData.playbackUrl = new URL(candidate, origin).href;
      }
    } catch {
      // keep the relative URL if the candidate cannot be resolved
    }
    res.json({ success: true, data: streamData });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/play/mpv', (req, res) => {
  const { streamUrl, title, subtitleUrl, referer, profile, enableUpscale, gpuProfile, upscaleEngine } = req.body;
  if (!streamUrl) {
    return res.status(400).json({ success: false, error: 'streamUrl is required' });
  }

  const appSettings = getAppSettings();
  const effectiveProfile = profile || appSettings.mpvProfile || 'igpu';
  const effectiveUpscale = enableUpscale !== undefined ? enableUpscale : (appSettings.enableUpscale || false);
  const effectiveGpuProfile = gpuProfile || appSettings.gpuProfile || 'auto';
  const effectiveUpscaleEngine = upscaleEngine || appSettings.upscaleEngine || 'off';

  const result = launchMpv({
    streamUrl,
    title,
    subtitleUrl,
    referer,
    profile: effectiveProfile,
    enableUpscale: effectiveUpscale,
    gpuProfile: effectiveGpuProfile,
    upscaleEngine: effectiveUpscaleEngine
  });
  res.json(result);
});

// Detect local FFmpeg hardware decode/encode capabilities (NVIDIA NVENC, Intel QSV, AMD AMF).
app.get('/api/system/gpu', async (_req, res) => {
  try {
    const ffmpeg = await probeFfmpegGpuCapabilities();
    const s = getAppSettings();
    res.json({
      success: true,
      gpuProfile: s.gpuProfile || 'igpu',
      upscaleEngine: s.upscaleEngine || 'off',
      ffmpeg
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Recently aired episodes of the user's favorites (notification feed)
app.get('/api/notifications/airing', async (req, res) => {
  try {
    const ids = String(req.query.ids || '')
      .split(',')
      .map(s => parseInt(s, 10))
      .filter(n => Number.isFinite(n) && n > 0)
      .slice(0, 100);
    if (ids.length === 0) {
      return res.json({ success: true, data: [] });
    }
    const hours = parseInt(req.query.hours, 10) || 48;
    const data = await getAiringNotifications(ids, hours);
    res.json({ success: true, data });
  } catch (err) {
    res.status(200).json({ success: false, error: err.message, data: [] });
  }
});

// --- Downloader Routes ---

app.get('/api/downloads/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  // In HTTP/2 and HTTP/3, the 'Connection' hop-by-hop header is forbidden by RFC 7540
  // and triggers ERR_HTTP2_PROTOCOL_ERROR in modern browsers and reverse proxies (e.g. Synology DSM).
  // Only set Connection: keep-alive on HTTP/1.x connections.
  if (!req.httpVersion?.startsWith('2') && !req.httpVersion?.startsWith('3')) {
    res.setHeader('Connection', 'keep-alive');
  }
  // Stop compression / buffering layers (Synology DSM nginx, Cloudflare, Caddy) from sitting
  // on the stream until they reset the HTTP/2 connection (ERR_HTTP2_PROTOCOL_ERROR).
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('Content-Encoding', 'identity');
  res.flushHeaders();
  try { res.socket?.setNoDelay?.(true); } catch {}

  // Immediate comment so intermediaries commit the stream right away.
  try { res.write(': connected\n\n'); } catch {}

  downloadManager.addSubscriber(res);

  // Keep-alive heartbeat comment every 10 seconds to prevent HTTP/2 stream resets.
  const heartbeat = setInterval(() => {
    try {
      if (res.writableEnded) throw new Error('ended');
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 10000);

  const cleanup = () => {
    clearInterval(heartbeat);
    try { downloadManager.removeSubscriber(res); } catch {}
  };
  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('error', cleanup);
});

app.get('/api/downloads', (req, res) => {
  res.json({
    success: true,
    tasks: downloadManager.getAllTasks(),
    downloadDir: downloadManager.downloadDir
  });
});

app.post('/api/downloads/queue', (req, res) => {
  try {
    const { animeTitle, episodeNumbers, quality, audio, streamUrls } = req.body || {};
    if (!animeTitle || !Array.isArray(episodeNumbers) || episodeNumbers.length === 0) {
      return res.status(400).json({ success: false, error: 'animeTitle and episodeNumbers array are required' });
    }

    const tasks = downloadManager.queueDownloads({
      animeTitle,
      episodeNumbers,
      quality: quality || 'best',
      audio: audio || 'sub',
      streamUrls: streamUrls || {}
    });

    res.json({ success: true, queuedCount: tasks.length, tasks });
  } catch (err) {
    console.error('[Downloads] Error queueing download:', err);
    res.status(200).json({ success: false, error: err.message || 'Failed to queue downloads' });
  }
});

app.post('/api/downloads/cancel', (req, res) => {
  const { id } = req.body;
  const success = downloadManager.cancelTask(id);
  res.json({ success });
});

app.post('/api/downloads/clear', (req, res) => {
  downloadManager.clearCompleted();
  res.json({ success: true });
});

app.post('/api/downloads/open-folder', (req, res) => {
  let { folderPath } = req.body || {};
  if (typeof folderPath !== 'string' || !folderPath.trim()) {
    folderPath = downloadManager.downloadDir;
  }
  const result = openFolder(folderPath);
  res.json({
    ...result,
    folderPath,
    isContainer: isContainerEnvironment()
  });
});

// List all downloaded media files for In-App Mobile / Web Downloads Explorer
app.get('/api/downloads/files', (req, res) => {
  try {
    const baseDir = downloadManager.downloadDir;
    if (!fs.existsSync(baseDir)) {
      return res.json({ success: true, baseDir, files: [] });
    }

    const files = [];
    const scanDir = (dir, relPrefix = '') => {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      for (const item of items) {
        const fullPath = path.join(dir, item.name);
        const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name;

        if (item.isDirectory()) {
          scanDir(fullPath, relPath);
        } else if (item.isFile() && /\.(mp4|mkv|webm|avi|mov)$/i.test(item.name)) {
          const stats = fs.statSync(fullPath);
          const sizeMB = (stats.size / (1024 * 1024)).toFixed(1);
          const sizeGB = (stats.size / (1024 * 1024 * 1024)).toFixed(2);
          const sizeFormatted = stats.size > 1024 * 1024 * 1024 ? `${sizeGB} GB` : `${sizeMB} MB`;

          files.push({
            name: item.name,
            folder: relPrefix || 'Downloads',
            relativePath: relPath,
            sizeBytes: stats.size,
            sizeFormatted,
            modifiedAt: stats.mtimeMs,
            streamUrl: `/api/downloads/stream?path=${encodeURIComponent(relPath)}`,
            downloadUrl: `/api/downloads/file?path=${encodeURIComponent(relPath)}`
          });
        }
      }
    };

    scanDir(baseDir);
    // Sort newest modified first
    files.sort((a, b) => b.modifiedAt - a.modifiedAt);
    res.json({ success: true, baseDir, files, count: files.length });
  } catch (err) {
    console.error('Failed to list downloaded files:', err);
    res.status(500).json({ success: false, error: err.message, files: [] });
  }
});

// Stream downloaded video with HTTP 206 Range support (required for iOS Safari and mobile Chrome)
function setDownloadStreamCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function handleDownloadStream(req, res) {
  setDownloadStreamCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    const relPath = req.query.path;
    if (!relPath || typeof relPath !== 'string') {
      return res.status(400).send('Missing path parameter');
    }

    const safeRel = path.normalize(relPath).replace(/^(\.\.[\/\\])+/, '');
    const fullPath = path.join(downloadManager.downloadDir, safeRel);

    if (!fs.existsSync(fullPath)) {
      return res.status(404).send('Video file not found');
    }

    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) {
      return res.status(404).send('Video file not found');
    }

    const fileSize = stat.size;
    const range = req.headers.range;

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = ext === '.mp4' ? 'video/mp4' : ext === '.mkv' ? 'video/x-matroska' : ext === '.webm' ? 'video/webm' : 'video/mp4';

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', fileSize);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');
      return res.status(200).end();
    }

    if (range) {
      const m = String(range).trim().match(/^bytes=(\d*)-(\d*)$/i);
      if (!m || (!m[1] && !m[2])) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.status(416).end();
      }

      let start, end;
      if (m[1] === '') {
        const suffix = Number(m[2]);
        if (!Number.isFinite(suffix) || suffix <= 0 || fileSize === 0) {
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          return res.status(416).end();
        }
        start = Math.max(0, fileSize - suffix);
        end = fileSize - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? fileSize - 1 : Number(m[2]);
      }

      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.status(416).end();
      }

      end = Math.min(end, fileSize - 1);
      const chunkSize = (end - start) + 1;
      const fileStream = fs.createReadStream(fullPath, { start, end });

      req.on('close', () => fileStream.destroy());
      fileStream.on('error', (streamErr) => {
        console.error('Error reading download stream:', streamErr);
        if (!res.headersSent) res.status(500).send('Stream error');
        else res.end();
      });

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', chunkSize);
      res.setHeader('Content-Type', contentType);
      fileStream.pipe(res);
    } else {
      const fileStream = fs.createReadStream(fullPath);

      req.on('close', () => fileStream.destroy());
      fileStream.on('error', (streamErr) => {
        console.error('Error reading download stream:', streamErr);
        if (!res.headersSent) res.status(500).send('Stream error');
        else res.end();
      });

      res.status(200);
      res.setHeader('Content-Length', fileSize);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');
      fileStream.pipe(res);
    }
  } catch (err) {
    console.error('Error streaming download:', err);
    if (!res.headersSent) res.status(500).send('Stream error');
  }
}
app.options('/api/downloads/stream', handleDownloadStream);
app.get('/api/downloads/stream', handleDownloadStream);

// Direct file download or deletion
app.get('/api/downloads/file', (req, res) => {
  try {
    const relPath = req.query.path;
    if (!relPath) return res.status(400).send('Missing path parameter');
    const safeRel = path.normalize(relPath).replace(/^(\.\.[\/\\])+/, '');
    const fullPath = path.join(downloadManager.downloadDir, safeRel);
    if (!fs.existsSync(fullPath)) return res.status(404).send('File not found');
    res.download(fullPath);
  } catch (err) {
    res.status(500).send('Download error');
  }
});

app.delete('/api/downloads/file', (req, res) => {
  try {
    const relPath = req.query.path;
    if (!relPath) return res.status(400).json({ success: false, error: 'Missing path' });
    const safeRel = path.normalize(relPath).replace(/^(\.\.[\/\\])+/, '');
    const fullPath = path.join(downloadManager.downloadDir, safeRel);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
      res.json({ success: true });
    } else {
      res.status(404).json({ success: false, error: 'File not found' });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- User Profile & Multi-User Synchronization Routes ---

app.get('/api/users', (req, res) => {
  try {
    const users = listUsers();
    res.json({ success: true, users });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, users: [] });
  }
});

app.get('/api/users/:username', (req, res) => {
  try {
    const user = getUser(req.params.username);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/users/login', (req, res) => {
  try {
    const { username } = req.body || {};
    if (!username || typeof username !== 'string' || !username.trim()) {
      return res.status(400).json({ success: false, error: 'Username is required' });
    }
    const user = getUser(username.trim());
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/users/sync', (req, res) => {
  try {
    const { username, favorites, watchHistory, settings, avatar, displayName } = req.body || {};
    if (!username || typeof username !== 'string' || !username.trim()) {
      return res.status(400).json({ success: false, error: 'Username is required' });
    }
    const saved = saveUser(username.trim(), {
      favorites,
      watchHistory,
      settings,
      avatar,
      displayName
    });
    res.json({ success: Boolean(saved), user: saved });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/users/:username', (req, res) => {
  try {
    const success = deleteUser(req.params.username);
    res.json({ success });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// CPU load sampling. os.loadavg() returns zeros on Windows, so derive the load from the
// delta of os.cpus() times between two calls (the first call uses loadavg as a fallback).
function readCpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times || {};
    for (const value of Object.values(times)) total += Number(value) || 0;
    idle += Number(times.idle) || 0;
  }
  return { idle, total, cores: cpus.length };
}

let lastCpuSnapshot = readCpuTimes();

function getCpuLoadPercent() {
  const current = readCpuTimes();
  const previous = lastCpuSnapshot;
  lastCpuSnapshot = current;
  if (previous && current.total > previous.total) {
    const idleDelta = current.idle - previous.idle;
    const totalDelta = current.total - previous.total;
    if (totalDelta > 0) {
      const load = (1 - idleDelta / totalDelta) * 100;
      return Math.max(0, Math.min(100, Math.round(load * 10) / 10));
    }
  }
  const cores = current.cores || 1;
  const loadAvg = (typeof os.loadavg === 'function' ? os.loadavg()[0] : 0) || 0;
  return Math.max(0, Math.min(100, Math.round((loadAvg / cores) * 1000) / 10));
}

// Helper to format friendly OS Name
function getFriendlyOSName() {  const plat = process.platform;
  const rel = os.release() || '';
  if (plat === 'win32') {
    const build = parseInt(rel.split('.')[2] || '0', 10);
    if (build >= 22000) return `Windows 11 / Server 2022+ (Build ${build})`;
    if (rel.startsWith('10.0')) return `Windows 10 / Server (Build ${build})`;
    return `Windows (${rel})`;
  }
  if (isContainerEnvironment()) {
    if (fs.existsSync('/etc/alpine-release')) {
      const v = fs.readFileSync('/etc/alpine-release', 'utf8').trim();
      return `Alpine Linux ${v} (Docker Container)`;
    }
    return 'Linux Container (Docker)';
  }
  if (plat === 'darwin') {
    return `macOS (${rel})`;
  }
  if (plat === 'linux') {
    return `Linux (${rel})`;
  }
  return `${os.type()} ${rel}`;
}

// System Information Route
app.get('/api/system/info', (req, res) => {
  try {
    const isContainer = isContainerEnvironment();
    const isElectron = typeof global.__openDevTools === 'function' || typeof global.__selectFolder === 'function';
    const serverMode = isElectron ? 'electron-local' : (isContainer ? 'docker' : 'server-host');
    res.json({
      success: true,
      platform: process.platform,
      osType: os.type(),
      osRelease: os.release(),
      osName: getFriendlyOSName(),
      hostname: os.hostname(),
      arch: process.arch,
      nodeVersion: process.version,
      uptime: Math.floor(process.uptime()),
      memory: process.memoryUsage(),
      cpuLoad: getCpuLoadPercent(),
      cpuCores: (os.cpus() || []).length,
      loadAverage: typeof os.loadavg === 'function' ? os.loadavg() : [0, 0, 0],
      downloadDir: downloadManager.downloadDir,
      isContainer,
      containerType: isContainer ? (fs.existsSync('/etc/alpine-release') ? 'Linux Alpine' : 'Linux Container') : null,
      isElectron,
      serverMode,
      hasElectronDevTools: typeof global.__openDevTools === 'function',
      hasNativeFolderPicker: typeof global.__selectFolder === 'function' || process.platform === 'win32'
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Toggle Electron DevTools Console (Log Console)
app.post('/api/system/devtools', (req, res) => {
  try {
    if (typeof global.__openDevTools === 'function') {
      const opened = global.__openDevTools();
      return res.json({ success: true, opened });
    }
    res.json({ success: false, message: 'DevTools is available via F12 or Ctrl+Shift+I' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Native or OS Folder Picker Route
app.post('/api/system/select-folder', async (req, res) => {
  try {
    const currentDir = req.body?.currentDir || downloadManager.downloadDir;

    // 1. If running in Electron, use native Electron dialog
    if (typeof global.__selectFolder === 'function') {
      const selected = await global.__selectFolder(currentDir);
      if (selected) {
        return res.json({ success: true, folder: selected });
      }
      return res.json({ success: false, cancelled: true });
    }

    // 2. If running on Windows host (Node server on Windows)
    if (process.platform === 'win32') {
      const scriptPath = path.join(__dirname, '..', 'scripts', 'select-folder.ps1');
      if (fs.existsSync(scriptPath)) {
        return execFile(
          'powershell.exe',
          ['-ExecutionPolicy', 'Bypass', '-NoProfile', '-File', scriptPath, currentDir || ''],
          { timeout: 30000, windowsHide: true },
          (err, stdout) => {
            if (err || !stdout || !stdout.trim()) {
              return res.json({ success: false, cancelled: true });
            }
            const folder = stdout.trim();
            res.json({ success: true, folder });
          }
        );
      }
    }

    // 3. Fallback for headless/Docker/other
    res.json({ 
      success: false, 
      message: 'Native folder dialog unavailable on this platform. Please select from quick presets or enter path manually.' 
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Resolve folder name selected via Web File System Access API (window.showDirectoryPicker)
app.post('/api/system/resolve-folder-name', (req, res) => {
  try {
    const { folderName, currentDir } = req.body || {};
    if (!folderName || typeof folderName !== 'string') {
      return res.status(400).json({ success: false, error: 'Missing folderName' });
    }

    const home = os.homedir();
    const cleanName = folderName.trim();
    let resolved = null;

    // Check if currentDir has a direct child with this name
    if (currentDir && fs.existsSync(currentDir)) {
      const directChild = path.join(currentDir, cleanName);
      if (fs.existsSync(directChild)) {
        resolved = directChild;
      }
    }

    // Check common standard directories
    if (!resolved) {
      const candidates = [
        path.join(home, 'Downloads', cleanName),
        path.join(home, 'Videos', cleanName),
        path.join(home, 'Desktop', cleanName),
        path.join(home, cleanName)
      ];

      for (const cand of candidates) {
        if (fs.existsSync(cand)) {
          resolved = cand;
          break;
        }
      }
    }

    // Special folder names (Downloads, Videos, Desktop)
    if (!resolved) {
      const lower = cleanName.toLowerCase();
      if (lower === 'downloads' || lower === '下載') {
        resolved = path.join(home, 'Downloads', 'Anime');
      } else if (lower === 'videos' || lower === '影片') {
        resolved = path.join(home, 'Videos', 'Anime');
      } else if (lower === 'desktop' || lower === '桌面') {
        resolved = path.join(home, 'Desktop', 'Anime');
      } else {
        // Default target directory inside user's Downloads
        resolved = path.join(home, 'Downloads', cleanName);
      }
    }

    try {
      if (!fs.existsSync(resolved)) {
        fs.mkdirSync(resolved, { recursive: true });
      }
    } catch {}

    res.json({ success: true, path: resolved, folderName: cleanName });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Folder Quick Presets Route
app.get('/api/system/folder-presets', (req, res) => {
  try {
    const home = os.homedir();
    const presets = [];

    if (isContainerEnvironment()) {
      presets.push(
        { id: 'docker-downloads', name: 'Docker 預設下載目錄', path: '/downloads', icon: 'docker' },
        { id: 'docker-media', name: 'Docker 影音掛載目錄', path: '/media', icon: 'folder' }
      );
    } else {
      presets.push(
        { id: 'downloads', name: '系統下載目錄 (Downloads)', path: path.join(home, 'Downloads', 'Anime'), icon: 'download' },
        { id: 'videos', name: '系統影片目錄 (Videos)', path: path.join(home, 'Videos', 'Anime'), icon: 'film' },
        { id: 'desktop', name: '桌面目錄 (Desktop)', path: path.join(home, 'Desktop', 'Anime'), icon: 'monitor' }
      );
    }

    res.json({
      success: true,
      current: downloadManager.downloadDir,
      presets
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/settings', (req, res) => {
  const current = getAppSettings();
  res.json({
    success: true,
    ...current,
    settings: current
  });
});

app.post('/api/settings', (req, res) => {
  try {
    const body = req.body || {};
    const current = getAppSettings();

    // Validate the 63 shared keys with the shared sanitizer, and the legacy keys separately.
    const cleanApp = sanitizeAppSettings(body);
    const legacyPatch = coerceLegacySettings(body);

    let mergedEnabledSources;
    if (legacyPatch.enabledSources) {
      mergedEnabledSources = {
        ...DEFAULT_ENABLED_SOURCES,
        ...(current.enabledSources || {}),
        ...legacyPatch.enabledSources
      };
      delete legacyPatch.enabledSources;
    }

    const patch = {
      ...cleanApp,
      ...(mergedEnabledSources ? { enabledSources: mergedEnabledSources } : {}),
      ...legacyPatch
    };

    const updated = saveAppSettings(patch);
    // Apply downloader-related settings immediately (no restart needed).
    const downloaderState = applyDownloaderSettings(updated);
    // Re-read so derived values (e.g. a cleared downloadDir) match what GET returns.
    const effective = getAppSettings();

    res.json({ success: true, ...effective, settings: effective, downloader: downloaderState });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Reset all settings, or only the listed keys, back to their defaults.
app.post('/api/settings/reset', (req, res) => {
  try {
    const body = req.body || {};
    const requested = Array.isArray(body.keys) && body.keys.length > 0
      ? Array.from(new Set(body.keys.map(String)))
      : null;

    const appKeys = requested ? requested.filter(key => SETTING_KEYS.includes(key)) : SETTING_KEYS.slice();
    const legacyKeys = requested
      ? requested.filter(key => LEGACY_SETTING_KEYS.includes(key))
      : LEGACY_SETTING_KEYS.slice();

    const patch = {};
    for (const key of appKeys) patch[key] = DEFAULT_APP_SETTINGS[key];
    for (const key of legacyKeys) {
      if (key === 'enabledSources') {
        patch.enabledSources = {
          ...DEFAULT_ENABLED_SOURCES,
          ...(LEGACY_DEFAULTS.enabledSources || {})
        };
      } else {
        patch[key] = LEGACY_DEFAULTS[key];
      }
    }

    const updated = saveAppSettings(patch);
    const downloaderState = applyDownloaderSettings(updated);
    // Re-read so derived values (e.g. a cleared downloadDir) match what GET returns.
    const effective = getAppSettings();

    res.json({
      success: true,
      ...effective,
      settings: effective,
      resetKeys: [...appKeys, ...legacyKeys],
      downloader: downloaderState
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Environment & Plugins Routes ---

app.get('/api/environment/status', (req, res) => {
  try {
    const status = getEnvironmentStatus();
    res.json({ success: true, ...status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// SSE endpoint for running installAllPlugins with live streaming terminal logs
app.get('/api/environment/install/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const command = getEnvironmentCommand('install');
  const sendLog = (text) => {
    res.write(`data: ${JSON.stringify({ text })}\n\n`);
  };

  // First event: the exact script that will be executed (for 複製指令 in the console).
  try { res.write(`data: ${JSON.stringify({ command, action: 'install' })}\n\n`); } catch {}

  try {
    const result = await installAllPlugins(sendLog);
    res.write(`data: ${JSON.stringify({ done: true, success: Boolean(result?.success), command, dryRun: Boolean(result?.dryRun) })}\n\n`);
  } catch (err) {
    res.write(`data: ${JSON.stringify({ done: true, error: err.message, command })}\n\n`);
  }
  res.end();
});

// SSE endpoint for updating plugins with live streaming terminal logs
app.get('/api/environment/update/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const command = getEnvironmentCommand('update');
  const sendLog = (text) => {
    res.write(`data: ${JSON.stringify({ text })}\n\n`);
  };

  try { res.write(`data: ${JSON.stringify({ command, action: 'update' })}\n\n`); } catch {}

  try {
    const result = await updateAllPlugins(sendLog);
    res.write(`data: ${JSON.stringify({ done: true, success: Boolean(result?.success), command, dryRun: Boolean(result?.dryRun) })}\n\n`);
  } catch (err) {
    res.write(`data: ${JSON.stringify({ done: true, error: err.message, command })}\n\n`);
  }
  res.end();
});

// SSE endpoint for removing optional plugins with live streaming terminal logs
app.get('/api/environment/remove/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const command = getEnvironmentCommand('remove');
  const sendLog = (text) => {
    res.write(`data: ${JSON.stringify({ text })}\n\n`);
  };

  try { res.write(`data: ${JSON.stringify({ command, action: 'remove' })}\n\n`); } catch {}

  try {
    const result = await removePlugins(sendLog);
    res.write(`data: ${JSON.stringify({ done: true, success: Boolean(result?.success), command, dryRun: Boolean(result?.dryRun) })}\n\n`);
  } catch (err) {
    res.write(`data: ${JSON.stringify({ done: true, error: err.message, command })}\n\n`);
  }
  res.end();
});

app.get('/api/app/check-update', async (req, res) => {
  try {
    const updateInfo = await checkAppUpdate();
    res.json({ success: true, ...updateInfo });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const distPath = path.join(__dirname, '..', 'dist');
const resolvedDistPath = path.resolve(distPath);

const STATIC_MIME_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};
const compressedStaticCache = new Map();
const MAX_COMPRESSED_STATIC_CACHE = 64;

function pickStaticEncoding(acceptEncoding = '') {
  if (/\bbr\b/i.test(acceptEncoding)) return 'br';
  if (/\bgzip\b/i.test(acceptEncoding)) return 'gzip';
  return null;
}

function getCompressedStaticBuffer(filePath, stat, encoding) {
  const cacheKey = `${filePath}:${stat.mtimeMs}:${stat.size}:${encoding}`;
  const cached = compressedStaticCache.get(cacheKey);
  if (cached) {
    // Refresh insertion order for simple LRU eviction.
    compressedStaticCache.delete(cacheKey);
    compressedStaticCache.set(cacheKey, cached);
    return cached;
  }

  const raw = fs.readFileSync(filePath);
  const compressed = encoding === 'br'
    ? zlib.brotliCompressSync(raw, {
        params: {
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
          [zlib.constants.BROTLI_PARAM_QUALITY]: 6
        }
      })
    : zlib.gzipSync(raw, { level: 6 });

  if (compressedStaticCache.size >= MAX_COMPRESSED_STATIC_CACHE) {
    const oldestKey = compressedStaticCache.keys().next().value;
    if (oldestKey !== undefined) compressedStaticCache.delete(oldestKey);
  }
  compressedStaticCache.set(cacheKey, compressed);
  return compressed;
}

function trySendCompressedStatic(req, res, filePath, { isAsset = false } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.headers.range) return false;

  const encoding = pickStaticEncoding(req.headers['accept-encoding']);
  if (!encoding) return false;

  const ext = path.extname(filePath).toLowerCase();
  const mimeType = STATIC_MIME_TYPES[ext];
  if (!mimeType) return false;

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size < 512) return false;

  const compressed = getCompressedStaticBuffer(filePath, stat, encoding);
  const baseName = path.basename(filePath);
  const isNoStoreShell = baseName === 'index.html' || baseName === 'sw.js';
  const cacheControl = isAsset
    ? 'public, max-age=31536000, immutable'
    : isNoStoreShell
      ? 'no-cache, no-store, must-revalidate'
      : ext === '.svg'
        ? 'public, max-age=604800'
        : 'public, max-age=0';

  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${encoding}"`;
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('ETag', etag);

  if (!isNoStoreShell && req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return true;
  }

  res.setHeader('Content-Encoding', encoding);
  res.setHeader('Content-Length', compressed.length);
  if (req.method === 'HEAD') {
    res.status(200).end();
  } else {
    res.status(200).end(compressed);
  }
  return true;
}

// Serve pre-compressed (Brotli / Gzip) static bundles & SPA shell so cold loads do not
// transfer raw 500+ kB JS/CSS payloads even when accessed directly or behind a plain proxy.
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(req.path);
  } catch {
    return next();
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const candidate = path.resolve(resolvedDistPath, relativePath);
  if (candidate !== resolvedDistPath && !candidate.startsWith(resolvedDistPath + path.sep)) {
    return next();
  }

  if (trySendCompressedStatic(req, res, candidate, { isAsset: req.path.startsWith('/assets/') })) {
    return;
  }
  next();
});

// Serve the built SPA. Vite emits content-hashed filenames under /assets, so they are
// immutable and can be cached for a year (repeat visits skip the network entirely and the
// HTML shell is the only thing revalidated). The shell itself must never be cached or
// users keep booting an old bundle after an update.
app.use('/assets', express.static(path.join(distPath, 'assets'), {
  immutable: true,
  maxAge: '365d',
  fallthrough: true
}));
app.use(express.static(distPath, {
  maxAge: 0,
  setHeaders(res, filePath) {
    if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (/\.(png|ico|svg|webp|jpg|jpeg|woff2?)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
  }
}));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  const indexPath = path.join(distPath, 'index.html');
  if (trySendCompressedStatic(req, res, indexPath)) return;
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(indexPath);
});

// --- Central error handler -------------------------------------------------
// Never leak Express' HTML error page to /api callers: every JSON consumer would blow up
// on "Unexpected token '<'". Always answer with the same envelope the routes use.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err?.status || err?.statusCode || 500);
  const isApi = req.path?.startsWith('/api');
  if (status >= 500) {
    console.error('[API Error]', req.method, req.path, '-', err?.message || err);
  }
  if (!isApi) return next(err);
  const code = err?.code || err?.type || (status === 413 ? 'PAYLOAD_TOO_LARGE' : 'SERVER_ERROR');
  res.status(status === 413 ? 413 : status).json({
    success: false,
    error: status === 413
      ? 'Request body too large. The payload was rejected by the server body limit.'
      : (err?.message || 'Internal server error'),
    code
  });
});

// Start standard Express HTTP server. Electron sets ANIFLIX_BIND_HOST=127.0.0.1 so the
// embedded backend is loopback-only; web/Docker keep the historical 0.0.0.0 behaviour.
const BIND_HOST = process.env.ANIFLIX_BIND_HOST || '0.0.0.0';
const httpServer = http.createServer(app);
const serverReady = new Promise((resolve, reject) => {
  httpServer.once('listening', () => {
    console.log(`🎬 AniFlix server running on http://${BIND_HOST}:${PORT}`);
    resolve({ host: BIND_HOST, port: PORT });
  });
  httpServer.once('error', (err) => {
    console.error(`AniFlix server failed to listen on ${BIND_HOST}:${PORT}:`, err.message);
    reject(err);
  });
  httpServer.listen(PORT, BIND_HOST);
});
// The web entrypoint does not await this; keep a rejected port bind from becoming an
// unhandled rejection. The Electron worker awaits it and reports a fatal error instead.
serverReady.catch(() => {});

export { httpServer, serverReady };


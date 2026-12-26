// electron/main.cjs - Electron Main Process for AniFlix Desktop
//
// Startup order is deliberate:
//   1. v8-compile-cache, so every CJS module below reuses cached bytecode on a cold start.
//   2. app.setName() / setAppUserModelId(), BEFORE any userData lookup, so settings.json and
//      the code cache resolve to the same folder Electron itself uses.
//   3. settings.json (userData, merged with shared/settings.defaults.cjs - the single source
//      of truth shared with the Express backend).
//   4. Chromium command-line switches (GPU / heap / disk cache) - before app.whenReady().
//   5. Backend utility process + window.
//
// The Express backend is NOT imported here anymore. It runs in
// electron/workers/backendWorker.cjs via utilityProcess.fork(), so heavy SQLite / proxy /
// download work never blocks the UI thread.
try {
  // Optional dependency: when node_modules is pruned the app must still boot.
  require('v8-compile-cache');
} catch {
  // v8-compile-cache unavailable - normal V8 compilation still works.
}

const {
  app,
  BrowserWindow,
  shell,
  session,
  Menu,
  MenuItem,
  Notification,
  ipcMain,
  Tray,
  nativeImage,
  dialog,
  utilityProcess
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');

const APP_ID = 'com.aniflix.desktop';
const PORT = 3001;
// The embedded backend is private to this app. Binding loopback (not 0.0.0.0) keeps it off
// the LAN and makes "self-running" explicit; 127.0.0.1 also avoids localhost/IPv6 ambiguity.
const BACKEND_HOST = '127.0.0.1';
const BACKEND_START_TIMEOUT_MS = 15000;
const BACKEND_LOG_MAX_BYTES = 1024 * 1024;
const RESPAWN_WINDOW_MS = 60000;
const RESPAWN_MAX_ATTEMPTS = 5;
const DISK_CACHE_SIZE_BYTES = 524288000; // 500 MB HTTP/disk cache for artwork + segments
const WORKER_SERVICE_NAME = 'AniflixBackend';

// --- App identity (must run before any userData lookup) ---------------------------
// Windows uses the AppUserModelID for taskbar grouping and toast attribution. Without it
// the window groups under "Electron" and toasts may be silently dropped.
app.setName('AniFlix');
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

// --- Single instance ---------------------------------------------------------------
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

// --- Shared settings defaults ------------------------------------------------------
let sharedSettings = null;
try {
  sharedSettings = require('../shared/settings.defaults.cjs');
} catch (err) {
  console.warn('Could not load shared/settings.defaults.cjs (using built-in fallbacks):', err.message);
}

// Minimal mirror of shared/settings.defaults.cjs so a missing shared/ module cannot brick
// startup. The real file always wins when present.
const FALLBACK_DEFAULT_SETTINGS = {
  autoLaunchAtLogin: false,
  startMinimizedToTray: false,
  fastStartupPreload: true,
  closeButtonAction: 'tray',
  hardwareVideoDecode: true,
  gpuRasterization: true,
  maxV8HeapMB: '512',
  workerThreadPoolSize: 'auto',
  enableFsrUpscaling: false,
  posterCacheLimitMB: 500,
  metadataCacheTtlHours: 6,
  clearCacheOnExit: false,
  customCacheDirectory: '',
  proxyMode: 'system',
  customProxyUrl: '',
  customUserAgent: '',
  enableDohDns: true
};

const DEFAULT_APP_SETTINGS = (sharedSettings && sharedSettings.DEFAULT_APP_SETTINGS)
  ? sharedSettings.DEFAULT_APP_SETTINGS
  : FALLBACK_DEFAULT_SETTINGS;
const RESTART_REQUIRED_KEYS = (sharedSettings && sharedSettings.RESTART_REQUIRED_KEYS) || [];
const LEGACY_DEFAULTS = (sharedSettings && sharedSettings.LEGACY_DEFAULTS) || {
  gpuProfile: 'igpu',
  enableUpscale: false,
  uiScale: 1.0
};
const sanitizeAppSettings = (sharedSettings && sharedSettings.sanitizeAppSettings) || (patch => ({ ...(patch || {}) }));
const mergeWithDefaults = (sharedSettings && sharedSettings.mergeWithDefaults)
  || (saved => ({ ...DEFAULT_APP_SETTINGS, ...(saved || {}) }));

// --- Settings paths -----------------------------------------------------------------
let cachedUserDataDir = null;

function getUserDataDir() {
  if (cachedUserDataDir) return cachedUserDataDir;
  try {
    cachedUserDataDir = app.getPath('userData');
  } catch (err) {
    console.warn('Could not resolve Electron userData path:', err.message);
    cachedUserDataDir = path.join(os.homedir(), '.aniflix');
  }
  return cachedUserDataDir;
}

// All server-side persistence (SQLite DB, profiles, media/subtitle cache) must live in the
// writable userData folder. Without this the packaged app resolved paths against the install
// directory / read-only asar, so user sync failed and every replay missed the cache.
process.env.ANIFLIX_USER_DATA = getUserDataDir();
if (!process.env.ANIFLIX_DATA_DIR) {
  process.env.ANIFLIX_DATA_DIR = getUserDataDir();
}

function getSettingsPath() {
  return path.join(getUserDataDir(), 'settings.json');
}

function getBackendLogPath() {
  return path.join(getUserDataDir(), 'backend.log');
}

let backendLogQueue = [];
let backendLogFlushTimer = null;
let backendLogFlushing = false;
let backendLogDirEnsured = false;
let backendLogWritesSinceRotateCheck = 0;

async function flushBackendLogQueue() {
  if (backendLogFlushing || backendLogQueue.length === 0) return;
  backendLogFlushing = true;
  const logPath = getBackendLogPath();
  const batch = backendLogQueue.splice(0, backendLogQueue.length).join('');
  try {
    if (!backendLogDirEnsured) {
      await fs.promises.mkdir(path.dirname(logPath), { recursive: true });
      backendLogDirEnsured = true;
    }
    backendLogWritesSinceRotateCheck += 1;
    if (backendLogWritesSinceRotateCheck >= 25) {
      backendLogWritesSinceRotateCheck = 0;
      try {
        const stat = await fs.promises.stat(logPath);
        if (stat.size > BACKEND_LOG_MAX_BYTES) {
          const rotated = `${logPath}.old`;
          try { await fs.promises.rm(rotated, { force: true }); } catch {}
          await fs.promises.rename(logPath, rotated);
        }
      } catch {
        // log file does not exist yet
      }
    }
    await fs.promises.appendFile(logPath, batch, 'utf8');
  } catch {
    // diagnostics must never break startup
  } finally {
    backendLogFlushing = false;
    if (backendLogQueue.length > 0 && !backendLogFlushTimer) {
      backendLogFlushTimer = setTimeout(() => {
        backendLogFlushTimer = null;
        flushBackendLogQueue();
      }, 100);
      if (backendLogFlushTimer.unref) backendLogFlushTimer.unref();
    }
  }
}

/** Persist worker output asynchronously so log bursts never block the Electron UI thread. */
function appendBackendLog(channel, text) {
  const line = String(text || '').replace(/\s+$/, '');
  if (!line) return;
  backendLogQueue.push(`[${new Date().toISOString()}] [${channel}] ${line}\n`);
  if (backendLogQueue.length > 400) {
    backendLogQueue.splice(0, backendLogQueue.length - 400);
  }
  if (!backendLogFlushTimer) {
    backendLogFlushTimer = setTimeout(() => {
      backendLogFlushTimer = null;
      flushBackendLogQueue();
    }, 120);
    if (backendLogFlushTimer.unref) backendLogFlushTimer.unref();
  }
}

function readSettingsFile() {
  try {
    const settingsPath = getSettingsPath();
    if (!fs.existsSync(settingsPath)) return {};
    const raw = fs.readFileSync(settingsPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return {};
  } catch (err) {
    console.warn('Could not read settings.json in main process:', err.message);
    return {};
  }
}

function writeSettingsFile(data) {
  const settingsPath = getSettingsPath();
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    // Write-then-rename keeps settings.json intact if the process dies mid-write.
    const tmpPath = `${settingsPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, settingsPath);
    return true;
  } catch (err) {
    console.warn('Could not write settings.json in main process:', err.message);
    return false;
  }
}

// electron-store is preferred (atomic writes + change events) but it is CJS-only until v8,
// so v7 is pinned. Everything is guarded: a missing/incompatible module degrades to the
// plain JSON helpers above instead of crashing the app.
let settingsStore = null;
try {
  const ElectronStore = require('electron-store');
  settingsStore = new ElectronStore({
    name: 'settings',
    cwd: getUserDataDir(),
    clearInvalidConfig: true
  });
} catch (err) {
  console.warn('electron-store unavailable, using JSON settings fallback:', err.message);
  settingsStore = null;
}

function readRawSettings() {
  // Always read the file first: the backend worker shares this same settings.json and writes
  // legacy keys (gpuProfile / uiScale / downloadDir ...) that electron-store's in-memory
  // snapshot would not see.
  const fromDisk = readSettingsFile();
  if (Object.keys(fromDisk).length > 0) return fromDisk;
  if (settingsStore) {
    try {
      const fromStore = settingsStore.store;
      if (fromStore && typeof fromStore === 'object') return fromStore;
    } catch {
      // fall through to the empty object
    }
  }
  return fromDisk;
}

function writeRawSettings(next) {
  if (settingsStore) {
    try {
      settingsStore.store = next;
      // Verify the write landed: assigning `.store` is a no-op when the getter has no
      // setter (older/newer electron-store builds), which must not look like success.
      // Comparing keys AND values also catches removals (settings:reset).
      const written = readSettingsFile();
      const writtenKeys = Object.keys(written);
      const nextKeys = Object.keys(next);
      const complete = writtenKeys.length === nextKeys.length
        && nextKeys.every(key => JSON.stringify(written[key]) === JSON.stringify(next[key]));
      if (complete) return true;
    } catch (err) {
      console.warn('electron-store write failed, falling back to JSON:', err.message);
    }
  }
  return writeSettingsFile(next);
}

let rawSettings = readSettingsFile();
let appSettings = mergeWithDefaults(rawSettings);
// Legacy (pre-refactor) keys still live in settings.json: gpuProfile / uiScale / enableUpscale
// are still consumed by the backend and by zoom persistence, so keep them readable.
let legacySettings = { ...LEGACY_DEFAULTS, ...rawSettings };

// --- Chromium switches (must be applied before app.whenReady()) --------------------
const VALID_GPU_PROFILES = ['auto', 'igpu', 'intel-igpu', 'intel-arc', 'nvidia', 'amd', 'standard', 'software'];
const VALID_UPSCALE_ENGINES = ['off', 'auto', 'intel-vsr', 'nvidia-vsr', 'fsr'];

function configureCommandLine() {
  const legacyGpuProfile = String(legacySettings.gpuProfile || 'igpu').toLowerCase();
  const upscaleEngine = String(legacySettings.upscaleEngine || 'off').toLowerCase();
  const hwDecodeEnabled = appSettings.hardwareVideoDecode !== false;

  // Trim idle Chromium background subsystems to cut RAM & background wakeups.
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-domain-reliability');

  if (legacyGpuProfile === 'software') {
    // Pure CPU compatibility mode.
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.commandLine.appendSwitch('disable-accelerated-video-decode');
  } else {
    // Vendor-specific GPU adapter preference:
    // - Intel iGPU ('igpu' / 'intel-igpu') -> low-power iGPU (QuickSync)
    // - NVIDIA / Intel Arc / AMD / standard -> high-performance discrete GPU
    // - 'auto' -> let OS/Chromium pick default hardware adapter
    if (legacyGpuProfile === 'igpu' || legacyGpuProfile === 'intel-igpu') {
      app.commandLine.appendSwitch('force_low_power_gpu');
    } else if (['nvidia', 'intel-arc', 'amd', 'standard'].includes(legacyGpuProfile)) {
      app.commandLine.appendSwitch('force_high_performance_gpu');
    }

    // Critical on Windows (including Intel iGPU!): force ANGLE D3D11 so Chromium never falls
    // back to SwiftShader/WARP and always activates D3D11VideoDecoder for H.264/HEVC/VP9/AV1.
    if (process.platform === 'win32') {
      app.commandLine.appendSwitch('use-angle', 'd3d11');
    }

    if (appSettings.gpuRasterization) {
      app.commandLine.appendSwitch('enable-gpu-rasterization');
    } else {
      app.commandLine.appendSwitch('disable-gpu-rasterization');
    }
    app.commandLine.appendSwitch('ignore-gpu-blocklist');

    const enabledFeatures = [];
    const disabledFeatures = [];

    if (hwDecodeEnabled) {
      app.commandLine.appendSwitch('enable-accelerated-video-decode');
      app.commandLine.appendSwitch('enable-zero-copy');
      // DirectComposition overlays pass decoded video frames straight to DWM overlay planes
      // without 3D shaders (required for zero-copy iGPU decode AND Intel/NVIDIA VSR).
      if (process.platform === 'win32') {
        app.commandLine.appendSwitch('enable-direct-composition-video-overlays');
        enabledFeatures.push(
          'D3D11VideoDecoder',
          'MediaFoundationVideoDecoder',
          'PlatformHEVCDecoderSupport',
          'DirectCompositionUseNV12DecodeSwapChain'
        );
      } else if (process.platform === 'linux') {
        enabledFeatures.push('VaapiVideoDecoder');
      } else if (process.platform === 'darwin') {
        enabledFeatures.push('PlatformHEVCDecoderSupport');
      }
    } else {
      app.commandLine.appendSwitch('disable-accelerated-video-decode');
    }

    // Hardware VSR (Intel VSR / NVIDIA RTX VSR) vs WebGL2 FSR control:
    // - intel-vsr: enable Intel VpSuperResolution on DirectComposition overlay
    // - nvidia-vsr: enable NVIDIA RTX VpSuperResolution on DirectComposition overlay
    // - auto + enableUpscale: allow driver VSR for whichever GPU is present
    // - fsr / off: explicitly disable driver VSR to prevent double-upscaling or 3D spikes
    const enableIntelVsr = upscaleEngine === 'intel-vsr'
      || (upscaleEngine === 'auto' && Boolean(legacySettings.enableUpscale) && ['igpu', 'intel-igpu', 'intel-arc', 'auto'].includes(legacyGpuProfile));
    const enableNvidiaVsr = upscaleEngine === 'nvidia-vsr'
      || (upscaleEngine === 'auto' && Boolean(legacySettings.enableUpscale) && ['nvidia', 'standard', 'auto'].includes(legacyGpuProfile));

    if (enableIntelVsr) {
      enabledFeatures.push('IntelVpSuperResolution', 'IntelVideoSuperResolution', 'VpSuperResolution');
    } else {
      disabledFeatures.push('IntelVpSuperResolution', 'IntelVideoSuperResolution');
    }

    if (enableNvidiaVsr) {
      enabledFeatures.push('NvidiaVpSuperResolution', 'VpSuperResolution');
    } else {
      disabledFeatures.push('NvidiaVpSuperResolution');
    }

    if (!enableIntelVsr && !enableNvidiaVsr) {
      disabledFeatures.push('VpSuperResolution');
    }

    if (enabledFeatures.length > 0) {
      app.commandLine.appendSwitch('enable-features', Array.from(new Set(enabledFeatures)).join(','));
    }
    if (disabledFeatures.length > 0) {
      app.commandLine.appendSwitch('disable-features', Array.from(new Set(disabledFeatures)).join(','));
    }
  }

  const heapMb = Number(appSettings.maxV8HeapMB);
  if (Number.isFinite(heapMb) && heapMb > 0) {
    app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${Math.round(heapMb)}`);
  }

  app.commandLine.appendSwitch('disk-cache-size', String(DISK_CACHE_SIZE_BYTES));
}

configureCommandLine();

// Ensure Scoop shims are in PATH dynamically so yt-dlp, aria2c, and mpv work seamlessly.
const scoopShims = path.join(os.homedir(), 'scoop', 'shims');
if (fs.existsSync(scoopShims)) {
  process.env.PATH = `${scoopShims};${process.env.PATH}`;
}

// --- Process state ------------------------------------------------------------------
let mainWindow = null;
let tray = null;
let isQuitting = false;
let quitCacheCleared = false;
let backendProcess = null;
// True only when this Electron app spawned the utilityProcess backend itself. Reusing an
// external server on :3001 or ANIFLIX_SERVER_URL means the backend is remote from the
// settings-persistence point of view (desktop-host settings must stay hidden).
let backendOwned = false;
let respawnTimer = null;
let respawnTimes = [];
let backendStatus = {
  state: 'idle',
  message: '',
  attempt: 0,
  pid: null,
  updatedAt: Date.now()
};
let backendStartPromise = null;
let windowShownOnce = false;
let pendingWindowShow = false;

// Worker RPC bookkeeping (main -> worker calls).
let nextWorkerRpcId = 1;
const pendingWorkerRpc = new Map();

// Owned-worker readiness. Waiting for the worker's `ready` IPC (not just any HTTP listener
// on port 3001) prevents a packaged app from silently attaching to an unrelated server.
let ownedBackendReady = null;
let backendReusedExternal = false;
let backendErrorPageShown = false;
let targetLoadStarted = false;
let pendingTargetLoad = false;
let lastAppUrl = null;
let rendererCrashTimes = [];
const RENDERER_RECOVERY_WINDOW_MS = 60000;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 3;

function resetOwnedBackendReady() {
  let resolveReady;
  let rejectReady;
  const promise = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A late rejection after startBackend stopped waiting must not surface as unhandled.
  promise.catch(() => {});
  ownedBackendReady = { promise, resolve: resolveReady, reject: rejectReady, settled: false };
  return ownedBackendReady;
}

function resolveOwnedBackendReady(info = {}) {
  if (!ownedBackendReady || ownedBackendReady.settled) return;
  ownedBackendReady.settled = true;
  ownedBackendReady.resolve(info);
}

function rejectOwnedBackendReady(error) {
  if (!ownedBackendReady || ownedBackendReady.settled) return;
  ownedBackendReady.settled = true;
  ownedBackendReady.reject(error instanceof Error ? error : new Error(String(error)));
}

function waitForOwnedBackend(timeoutMs) {
  if (!ownedBackendReady) resetOwnedBackendReady();
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    if (timer.unref) timer.unref();
  });
  return Promise.race([ownedBackendReady.promise, timeout])
    .catch(() => null)
    .finally(() => { if (timer) clearTimeout(timer); });
}

// execArgv: never forward a debugger port to the backend utility process, and ensure
// the streaming proxy worker has enough V8 heap headroom (at least 1024 MB) even when
// the renderer uses the compact 512 MB default.
function resolveWorkerExecArgv() {
  const filtered = process.execArgv.filter(
    arg => !/^--(inspect|inspect-brk|remote-debugging-port|max-old-space-size)/.test(arg)
  );
  const configuredMb = Number(appSettings.maxV8HeapMB);
  const workerHeapMb = Number.isFinite(configuredMb) && configuredMb > 1024
    ? Math.round(configuredMb)
    : 1024;
  filtered.push(`--max-old-space-size=${workerHeapMb}`);
  return filtered;
}

// --- Small shared helpers -----------------------------------------------------------
function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try {
    mainWindow.webContents.send(channel, payload);
    return true;
  } catch (err) {
    console.warn(`Could not send ${channel} to renderer:`, err.message);
    return false;
  }
}

function findIcon(relativeCandidates) {
  for (const relativeParts of relativeCandidates) {
    const rawCandidate = path.join(__dirname, '..', ...relativeParts);
    // Prefer unpacked real filesystem path so Windows LoadImageW / BrowserWindow / Tray can load ICO/PNG.
    const unpackedCandidate = rawCandidate.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
    const pathsToTry = unpackedCandidate !== rawCandidate
      ? [unpackedCandidate, rawCandidate]
      : [rawCandidate];
    for (const candidate of pathsToTry) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

function loadNativeIcon(iconPath) {
  if (!iconPath) return null;
  try {
    const img = nativeImage.createFromPath(iconPath);
    if (img && !img.isEmpty()) return img;
  } catch {
    // fall through
  }
  return null;
}

function resolveWindowIcon() {
  if (process.platform === 'win32') {
    return findIcon([['build', 'icon.ico'], ['build', 'icon.png'], ['dist', 'icon.png'], ['public', 'favicon.ico']]);
  }
  return findIcon([['build', 'icon.png'], ['dist', 'icon.png'], ['public', 'icon.png']]);
}

function resolveNotificationIcon() {
  return findIcon([['build', 'icon.png'], ['dist', 'icon.png'], ['public', 'icon.png'], ['public', 'favicon.ico']]);
}

function resolveTrayIcon() {
  // Required order: built SPA assets -> public -> legacy build folder.
  return findIcon([['dist', 'icon.png'], ['public', 'icon.png'], ['build', 'icon.png']]);
}

function getTargetUrl() {
  return process.env.ANIFLIX_SERVER_URL || `http://${BACKEND_HOST}:${PORT}`;
}

function isAppOriginUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const candidate = new URL(rawUrl);
    const target = new URL(getTargetUrl());
    return candidate.origin === target.origin;
  } catch {
    return false;
  }
}

// Check if the local backend is answering HTTP requests.
function checkServerRunning(port) {
  return new Promise((resolve) => {
    const req = http.get({ hostname: BACKEND_HOST, port, path: '/api/settings', timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function waitForPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = async () => {
      if (isQuitting) return resolve(false);
      if (await checkServerRunning(port)) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(tick, 250);
    };
    tick();
  });
}

function requestCacheClear(timeoutMs = 1500) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(getTargetUrl());
    } catch {
      return resolve(false);
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return resolve(false);

    const body = JSON.stringify({ type: 'all' });
    const transport = target.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const req = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: '/api/cache/clear',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        },
        timeout: timeoutMs
      },
      (res) => {
        res.resume();
        res.on('end', () => finish(true));
        res.on('error', () => finish(false));
      }
    );
    req.on('error', () => finish(false));
    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.end(body);
  });
}

// --- Backend worker (utility process) ------------------------------------------------
function resolveWorkerPath() {
  const rawPath = path.join(__dirname, 'workers', 'backendWorker.cjs');
  // Packaged builds keep server/ + electron/workers/ outside the asar archive so child
  // processes can actually load them.
  const unpackedPath = rawPath.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  if (unpackedPath !== rawPath && fs.existsSync(unpackedPath)) return unpackedPath;
  return rawPath;
}

function resolveThreadPoolSize() {
  const configured = String(appSettings.workerThreadPoolSize || 'auto');
  if (configured === 'auto') {
    return Math.max(1, Math.min(4, (os.cpus() || []).length - 1));
  }
  const numeric = Math.floor(Number(configured));
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
}

function buildWorkerEnv() {
  const env = { ...process.env };
  const userDataDir = getUserDataDir();

  env.ANIFLIX_USER_DATA = userDataDir;
  env.ANIFLIX_DATA_DIR = userDataDir;
  env.PORT = String(PORT);
  env.ANIFLIX_BIND_HOST = BACKEND_HOST;
  env.UV_THREADPOOL_SIZE = String(resolveThreadPoolSize());

  const imageCacheBytes = Math.round(Number(appSettings.posterCacheLimitMB || 500) * 1024 * 1024);
  if (Number.isFinite(imageCacheBytes) && imageCacheBytes > 0) {
    env.ANIFLIX_IMAGE_CACHE_BYTES = String(imageCacheBytes);
  }

  if (appSettings.customCacheDirectory) {
    env.ANIFLIX_CACHE_DIR = appSettings.customCacheDirectory;
  } else {
    delete env.ANIFLIX_CACHE_DIR;
  }

  const ttlHours = Number(appSettings.metadataCacheTtlHours);
  env.ANIFLIX_METADATA_TTL_HOURS = String(Number.isFinite(ttlHours) ? ttlHours : 6);
  env.ANIFLIX_ENABLE_DOH = appSettings.enableDohDns === false ? 'false' : 'true';

  if (appSettings.proxyMode === 'custom' && appSettings.customProxyUrl) {
    env.ANIFLIX_PROXY_URL = appSettings.customProxyUrl;
  } else {
    delete env.ANIFLIX_PROXY_URL;
  }

  if (appSettings.customUserAgent) {
    env.ANIFLIX_USER_AGENT = appSettings.customUserAgent;
  } else {
    delete env.ANIFLIX_USER_AGENT;
  }

  return env;
}

function setBackendStatus(state, message = '', extra = {}) {
  backendStatus = {
    state,
    message: String(message || ''),
    attempt: extra.attempt !== undefined ? extra.attempt : backendStatus.attempt,
    pid: extra.pid !== undefined ? extra.pid : backendStatus.pid,
    updatedAt: Date.now()
  };
  if (state === 'error') {
    console.error(`[backend] ${state}${message ? `: ${message}` : ''}`);
  } else {
    console.log(`[backend] ${state}${message ? `: ${message}` : ''}`);
  }
  appendBackendLog('status', `${state}${message ? `: ${message}` : ''}`);
  sendToRenderer('backend:status', backendStatus);

  if (state === 'ready') {
    if (pendingWindowShow) {
      pendingWindowShow = false;
      revealMainWindow();
    }
    if (pendingTargetLoad) loadBackendTarget(mainWindow);
  }
}

function getBackendStatus() {
  return { ...backendStatus };
}

function postToWorker(message) {
  const child = backendProcess;
  if (!child) return false;
  try {
    child.postMessage(message);
    return true;
  } catch (err) {
    console.warn('Could not post message to backend worker:', err.message);
    return false;
  }
}

function callWorker(method, params, timeoutMs = 8000) {
  const child = backendProcess;
  if (!child) return Promise.reject(new Error('Backend worker is not running'));

  const id = nextWorkerRpcId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingWorkerRpc.delete(id);
      reject(new Error(`Worker RPC '${method}' timed out`));
    }, timeoutMs);

    pendingWorkerRpc.set(id, { resolve, reject, timer });

    try {
      child.postMessage({ type: 'rpc:request', id, method, params: params || {} });
    } catch (err) {
      clearTimeout(timer);
      pendingWorkerRpc.delete(id);
      reject(err);
    }
  });
}

function resolveWorkerRpcResponse(message) {
  const pending = pendingWorkerRpc.get(message.id);
  if (!pending) return;
  pendingWorkerRpc.delete(message.id);
  clearTimeout(pending.timer);
  if (message.error) {
    pending.reject(new Error(String(message.error)));
  } else {
    pending.resolve(message.result);
  }
}

async function handleWorkerRpcRequest(message) {
  const id = message.id;
  const params = message.params || {};
  try {
    let result = null;
    if (message.method === 'selectFolder') {
      result = await selectFolder(params.defaultPath);
    } else if (message.method === 'openDevTools') {
      result = openDevTools();
    } else {
      throw new Error(`Unknown RPC method: ${message.method}`);
    }
    postToWorker({ type: 'rpc:response', id, result });
  } catch (err) {
    postToWorker({ type: 'rpc:response', id, error: err && err.message ? err.message : String(err) });
  }
}

function handleWorkerMessage(child, message) {
  if (!message || typeof message !== 'object') return;

  switch (message.type) {
    case 'ready':
      resolveOwnedBackendReady({ pid: message.pid || child.pid || null, port: message.port || PORT });
      setBackendStatus('ready', 'Backend worker is ready', {
        pid: message.pid || child.pid || backendStatus.pid,
        attempt: 0
      });
      // Recovery is driven by the owned worker, never by whatever happens to listen on the
      // port. The error page itself does not auto-navigate to 127.0.0.1.
      recoverFromBackendError();
      break;
    case 'fatal':
      appendBackendLog('fatal', String(message.error || 'Backend worker crashed'));
      setBackendStatus('error', String(message.error || 'Backend worker crashed'));
      break;
    case 'log':
      console.log(`[backend] ${message.message}`);
      break;
    case 'rpc:request':
      void handleWorkerRpcRequest(message);
      break;
    case 'rpc:response':
      resolveWorkerRpcResponse(message);
      break;
    default:
      break;
  }
}

function scheduleRespawn(reason) {
  if (isQuitting) return;

  const now = Date.now();
  respawnTimes = respawnTimes.filter(timestamp => now - timestamp < RESPAWN_WINDOW_MS);

  if (respawnTimes.length >= RESPAWN_MAX_ATTEMPTS) {
    const message = `Backend exited repeatedly (${reason}); giving up after ${RESPAWN_MAX_ATTEMPTS} restarts in ${RESPAWN_WINDOW_MS / 1000}s.`;
    setBackendStatus('error', message);
    rejectOwnedBackendReady(new Error(message));
    showBackendErrorPage(message);
    return;
  }

  respawnTimes.push(now);
  const attempt = respawnTimes.length;
  const delay = Math.min(5000, 1000 * attempt);

  setBackendStatus(
    'restarting',
    `Backend exited (${reason}); restarting in ${delay}ms (attempt ${attempt}/${RESPAWN_MAX_ATTEMPTS}).`,
    { attempt }
  );

  if (respawnTimer) clearTimeout(respawnTimer);
  respawnTimer = setTimeout(() => {
    respawnTimer = null;
    spawnBackendWorker();
  }, delay);
}

function handleWorkerExit(child, code) {
  if (backendProcess === child) backendProcess = null;

  pendingWorkerRpc.forEach((pending) => {
    clearTimeout(pending.timer);
    pending.reject(new Error('Backend worker exited'));
  });
  pendingWorkerRpc.clear();

  if (isQuitting) return;

  const reason = `exit code ${code}`;
  setBackendStatus('error', `Backend worker stopped unexpectedly (${reason}).`, { pid: null });
  scheduleRespawn(reason);
}

function spawnBackendWorker() {
  if (isQuitting || backendProcess) return backendProcess;

  const workerPath = resolveWorkerPath();
  if (!fs.existsSync(workerPath)) {
    const message = `Backend worker not found at ${workerPath}`;
    setBackendStatus('error', message);
    rejectOwnedBackendReady(new Error(message));
    showBackendErrorPage(message);
    return null;
  }

  backendReusedExternal = false;
  setBackendStatus('starting', 'Starting backend worker...');

  let child;
  try {
    child = utilityProcess.fork(workerPath, [], {
      env: buildWorkerEnv(),
      execArgv: resolveWorkerExecArgv(),
      stdio: 'pipe',
      serviceName: WORKER_SERVICE_NAME
    });
  } catch (err) {
    setBackendStatus('error', `Could not fork backend worker: ${err.message}`);
    scheduleRespawn('fork failed');
    return null;
  }

  backendProcess = child;
  backendOwned = true;
  setBackendStatus('starting', 'Backend worker spawned.', { pid: child.pid || null });

  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      process.stdout.write(`[backend] ${chunk}`);
      appendBackendLog('stdout', chunk);
    });
  }
  if (child.stderr) {
    child.stderr.on('data', (chunk) => {
      process.stderr.write(`[backend] ${chunk}`);
      appendBackendLog('stderr', chunk);
    });
  }

  child.on('message', (message) => handleWorkerMessage(child, message));
  child.on('exit', (code) => handleWorkerExit(child, code));

  return child;
}

function killBackendWorker() {
  if (respawnTimer) {
    clearTimeout(respawnTimer);
    respawnTimer = null;
  }

  const child = backendProcess;
  backendProcess = null;

  pendingWorkerRpc.forEach((pending) => {
    clearTimeout(pending.timer);
    pending.reject(new Error('Backend worker is shutting down'));
  });
  pendingWorkerRpc.clear();

  if (!child) return;

  // Ask nicely first, then kill whatever is still alive.
  try {
    child.postMessage({ type: 'rpc:request', id: 0, method: 'shutdown', params: {} });
  } catch {
    // worker already gone
  }
  setTimeout(() => {
    try {
      child.kill();
    } catch {
      // already dead
    }
  }, 300);
}

async function startBackend() {
  if (backendStartPromise) return backendStartPromise;

  backendStartPromise = (async () => {
    if (process.env.ANIFLIX_SERVER_URL) {
      setBackendStatus('ready', `Using remote backend: ${process.env.ANIFLIX_SERVER_URL}`);
      return true;
    }

    // Packaged builds must be genuinely self-running: never attach to whatever happens to
    // listen on 3001. Development keeps the reuse shortcut so `npm run dev:server` plus
    // `desktop:start` still works, unless explicitly forced to own the backend.
    const allowExternalReuse = !app.isPackaged && process.env.ANIFLIX_FORCE_OWN_BACKEND !== '1';
    if (allowExternalReuse && await checkServerRunning(PORT)) {
      backendReusedExternal = true;
      setBackendStatus('ready', `Reusing external dev backend already listening on ${BACKEND_HOST}:${PORT}.`);
      return true;
    }

    resetOwnedBackendReady();
    const child = spawnBackendWorker();
    if (!child) {
      // spawnBackendWorker already reported the specific missing-file/fork error.
      if (!isQuitting) showBackendErrorPage(backendStatus.message);
      return false;
    }

    // Wait for THIS worker's ready IPC, not merely an HTTP listener on the port.
    const workerReady = await waitForOwnedBackend(BACKEND_START_TIMEOUT_MS);
    if (workerReady) {
      const httpReady = await waitForPort(PORT, 5000);
      if (httpReady) {
        setBackendStatus('ready', `Embedded backend ready on ${BACKEND_HOST}:${PORT}.`, {
          pid: backendProcess ? backendProcess.pid : null
        });
        // Best-effort health probe: a wedged worker still serving HTTP is surfaced in logs.
        callWorker('ping', {}, 2000).catch(() => {});
        return true;
      }
    }

    if (!isQuitting) {
      const message = `Embedded backend did not answer on ${BACKEND_HOST}:${PORT} within ${BACKEND_START_TIMEOUT_MS / 1000}s.`;
      setBackendStatus('error', message);
      rejectOwnedBackendReady(new Error(message));
      showBackendErrorPage(message);
    }
    return false;
  })();

  return backendStartPromise;
}

// --- Window helpers -----------------------------------------------------------------
function openDevTools() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  mainWindow.webContents.toggleDevTools();
  return true;
}

async function selectFolder(defaultPath) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const options = {
    title: '選擇下載目的地目錄 (Select Download Directory)',
    defaultPath: defaultPath || app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory']
  };
  try {
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (!result.canceled && result.filePaths && result.filePaths.length > 0) {
      return result.filePaths[0];
    }
  } catch (err) {
    console.warn('Native folder picker failed:', err.message);
  }
  return null;
}

// Backend code (running in the worker) asks the main process for GUI work through RPC, but
// these globals also stay available for tooling that inspects the main process directly.
global.__openDevTools = () => openDevTools();
global.__selectFolder = (defaultPath) => selectFolder(defaultPath);

function showMainWindow() {
  if (!app.isReady()) return;

  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ startHidden: false });
    return;
  }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  windowShownOnce = true;
  sendToRenderer('desktop:window-shown');
}

function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed() || windowShownOnce) return;
  windowShownOnce = true;
  mainWindow.show();
  mainWindow.focus();
  sendToRenderer('desktop:window-shown');
}

function showBackendErrorPage(message = '') {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (backendErrorPageShown) return false;
  backendErrorPageShown = true;
  const errorPage = path.join(__dirname, 'backend-error.html');
  const reason = String(message || backendStatus.message || 'Backend startup failed.');
  console.error(`[backend] Showing startup error page: ${reason}`);
  mainWindow.loadFile(errorPage, {
    query: {
      reason,
      log: getBackendLogPath()
    }
  }).catch((err) => {
    console.error('Could not load backend error page:', err.message);
  });
  return true;
}

function loadBackendTarget(win = mainWindow, overrideUrl = null) {
  if (!win || win.isDestroyed()) return false;
  const destination = (overrideUrl && isAppOriginUrl(overrideUrl)) ? overrideUrl : getTargetUrl();
  pendingTargetLoad = false;
  if (!targetLoadStarted) {
    targetLoadStarted = true;
    attachLoadRetry(win, destination);
    return true;
  }
  win.loadURL(destination).catch((err) => {
    console.error('Could not load AniFlix target:', err.message);
  });
  return true;
}

function recoverFromBackendError() {
  if (!backendErrorPageShown || !mainWindow || mainWindow.isDestroyed()) return;
  backendErrorPageShown = false;
  const restoreUrl = (lastAppUrl && isAppOriginUrl(lastAppUrl)) ? lastAppUrl : getTargetUrl();
  console.log(`[backend] Owned backend recovered; loading ${restoreUrl}`);
  loadBackendTarget(mainWindow, restoreUrl);
}

function applyUiScale(win) {
  const scale = Number(legacySettings.uiScale);
  if (!Number.isFinite(scale) || scale <= 0) return;
  try {
    win.webContents.setZoomFactor(scale);
  } catch {
    // window not ready yet
  }
}

function attachLoadRetry(win, targetUrl, maxAttempts = 120) {
  let attempts = 0;
  let retryTimer = null;
  let initialLoadComplete = false;

  const load = () => {
    if (!win || win.isDestroyed() || initialLoadComplete) return;
    // Failures are handled by did-fail-load, which schedules the next attempt.
    win.loadURL(targetUrl).catch(() => {});
  };

  const onFailLoad = (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || initialLoadComplete) return;
    if (errorCode === -3) return; // ERR_ABORTED: the navigation was superseded, not broken.
    if (isQuitting || win.isDestroyed()) return;

    if (attempts >= maxAttempts) {
      console.error(`[window] Giving up loading ${targetUrl} after ${attempts} attempts: ${errorDescription}`);
      showBackendErrorPage(`Could not load ${targetUrl}: ${errorDescription || `error ${errorCode}`}`);
      return;
    }
    attempts += 1;

    if (retryTimer) return;
    // The worker takes a moment to bind port 3001 on a cold start; poll it before reloading.
    retryTimer = setTimeout(() => {
      retryTimer = null;
      load();
    }, 500);
  };

  const onFinishLoad = () => {
    if (win.isDestroyed()) return;
    const loadedUrl = win.webContents.getURL();
    if (!isAppOriginUrl(loadedUrl)) return;
    initialLoadComplete = true;
    attempts = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    // Disarm startup retry once the app has loaded so later transient errors cannot
    // force-navigate the user back to '/'.
    win.webContents.removeListener('did-fail-load', onFailLoad);
    win.webContents.removeListener('did-finish-load', onFinishLoad);
  };

  win.webContents.on('did-fail-load', onFailLoad);
  win.webContents.on('did-finish-load', onFinishLoad);

  load();
}

// --- Tray + auto launch -------------------------------------------------------------
function applyAutoLaunch(enabled) {
  if (!(app.isPackaged && process.platform === 'win32')) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: app.getPath('exe'),
      args: ['--autostart']
    });
  } catch (err) {
    console.warn('Failed to update auto-launch login item:', err.message);
  }
}

function settingsResponse(settings, options = {}) {
  return {
    success: true,
    persisted: options.persisted !== false,
    settings,
    // Flat mirror of the same keys: renderers can read either `res.settings.x` or `res.x`.
    ...settings,
    changed: options.changed || [],
    restartRequired: options.restartRequired || [],
    restartRequiredKeys: RESTART_REQUIRED_KEYS
  };
}

function getSettingsSnapshot() {
  return mergeWithDefaults(readRawSettings());
}

function broadcastSettingsChanged(options = {}) {
  const payload = settingsResponse(getSettingsSnapshot(), options);
  sendToRenderer('settings:changed', payload);
  return payload;
}

// Legacy keys that still live in settings.json (GPU profile, MPV profile, zoom, source
// cookies, ...). The renderer's scoped save sends these to the local store in desktop modes;
// main must persist them even though they are outside the 63 managed keys.
function sanitizeLegacyPatch(patch = {}) {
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
  if (patch.theme !== undefined) clean.theme = String(patch.theme);
  return clean;
}

const LEGACY_MANAGED_KEYS = [
  'gpuProfile', 'upscaleEngine', 'enableUpscale', 'enableBackdropBlur', 'mpvProfile', 'uiScale',
  'bahamutCookie', 'enabledSources', 'enableWebEmbedFallback', 'customEmbedTemplate', 'theme'
];

function applySettingsPatch(patch) {
  const cleanApp = sanitizeAppSettings(patch || {});
  const cleanLegacy = sanitizeLegacyPatch(patch || {});
  const clean = { ...cleanApp, ...cleanLegacy };
  const changed = Object.keys(clean);

  if (changed.length === 0) {
    return {
      settings: getSettingsSnapshot(),
      changed: [],
      restartRequired: [],
      persisted: true
    };
  }

  // Merge into the on-disk object (not just the managed keys) so legacy values written by
  // the backend worker survive.
  const currentRaw = readRawSettings();
  const nextRaw = { ...currentRaw, ...clean };
  const persisted = writeRawSettings(nextRaw);

  appSettings = mergeWithDefaults({ ...appSettings, ...clean });
  legacySettings = { ...legacySettings, ...clean };

  if (changed.includes('autoLaunchAtLogin')) {
    applyAutoLaunch(appSettings.autoLaunchAtLogin);
  }
  if (changed.some(k => k === 'proxyMode' || k === 'customProxyUrl' || k === 'enableDohDns')) {
    applyChromiumNetworkSettings();
  }
  if (tray) updateTrayMenu();

  const restartKeys = changed.filter(
    key => RESTART_REQUIRED_KEYS.includes(key) || key === 'gpuProfile' || key === 'upscaleEngine'
  );

  return {
    settings: getSettingsSnapshot(),
    changed,
    restartRequired: restartKeys,
    persisted
  };
}

function resetSettings(keys) {
  const currentRaw = readRawSettings();
  const requested = typeof keys === 'string' ? [keys] : keys;
  const allManagedKeys = [...Object.keys(DEFAULT_APP_SETTINGS), ...LEGACY_MANAGED_KEYS];
  const managedReset = Array.isArray(requested) && requested.length > 0
    ? requested.filter(key => allManagedKeys.includes(key))
    : allManagedKeys;

  for (const key of managedReset) {
    delete currentRaw[key];
  }

  const persisted = writeRawSettings(currentRaw);
  appSettings = mergeWithDefaults(currentRaw);
  legacySettings = { ...LEGACY_DEFAULTS, ...currentRaw };

  applyAutoLaunch(appSettings.autoLaunchAtLogin);
  applyChromiumNetworkSettings();
  if (tray) updateTrayMenu();

  return {
    settings: getSettingsSnapshot(),
    changed: managedReset,
    restartRequired: managedReset.filter(
      key => RESTART_REQUIRED_KEYS.includes(key) || key === 'gpuProfile' || key === 'upscaleEngine'
    ),
    persisted
  };
}

function setAutoLaunch(enabled, options = {}) {
  const value = Boolean(enabled);

  applyAutoLaunch(value);
  appSettings.autoLaunchAtLogin = value;

  if (options.persist) {
    const currentRaw = readRawSettings();
    writeRawSettings({ ...currentRaw, autoLaunchAtLogin: value });
  }
  if (tray) updateTrayMenu();

  if (options.broadcast) {
    broadcastSettingsChanged({ changed: ['autoLaunchAtLogin'] });
  }

  return value;
}

function updateTrayMenu() {
  if (!tray) return;

  const menu = Menu.buildFromTemplate([
    {
      label: '顯示主視窗 (Show AniFlix)',
      click: () => showMainWindow()
    },
    { type: 'separator' },
    {
      label: '播放 / 暫停 (Play / Pause)',
      click: () => sendToRenderer('desktop:tray-action', 'play-pause')
    },
    {
      label: '下載管理 (Downloads)',
      click: () => {
        showMainWindow();
        sendToRenderer('desktop:tray-action', 'downloads');
      }
    },
    { type: 'separator' },
    {
      label: '開機時自動啟動 (Launch at login)',
      type: 'checkbox',
      checked: Boolean(appSettings.autoLaunchAtLogin),
      click: (item) => setAutoLaunch(item.checked, { persist: true, broadcast: true })
    },
    {
      label: '背景執行中 (Running in background)',
      enabled: false
    },
    { type: 'separator' },
    {
      label: '結束 AniFlix (Quit)',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  if (tray) return tray;

  const iconPath = resolveTrayIcon();
  let image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();

  if (image.isEmpty() && process.platform === 'win32') {
    // Packaged builds expose the app icon on the executable itself; keep the tray reachable
    // even when no dist/public/build icon shipped.
    try {
      image = nativeImage.createFromPath(process.execPath);
    } catch {
      // keep the empty image
    }
  }
  if (!image.isEmpty() && process.platform === 'win32') {
    image = image.resize({ width: 16, height: 16 });
  }

  try {
    tray = new Tray(image);
  } catch (err) {
    console.warn('Could not create tray icon:', err.message);
    tray = null;
    return null;
  }

  tray.setToolTip('AniFlix');
  updateTrayMenu();
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());

  return tray;
}

function saveZoomSetting(scale) {
  try {
    legacySettings.uiScale = scale;
    const currentRaw = readRawSettings();
    currentRaw.uiScale = scale;
    if (!writeRawSettings(currentRaw)) {
      throw new Error('settings.json write returned false');
    }
  } catch (err) {
    console.warn('Failed to persist uiScale in settings.json:', err.message);
  }
}

// --- IPC: notifications & zoom (unchanged behaviour) --------------------------------
ipcMain.handle('desktop:notifications-supported', () => Notification.isSupported());

ipcMain.handle('desktop:get-zoom-factor', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow.webContents.getZoomFactor();
  }
  return Number(legacySettings.uiScale) || 1.0;
});

ipcMain.handle('desktop:set-zoom-factor', (_event, factor) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const f = Math.max(0.6, Math.min(2.0, Math.round((Number(factor) || 1.0) * 100) / 100));
    mainWindow.webContents.setZoomFactor(f);
    saveZoomSetting(f);
    mainWindow.webContents.send('desktop:zoom-changed', f);
    return f;
  }
  return 1.0;
});

ipcMain.handle('desktop:notify', (_event, payload = {}) => {
  try {
    if (!Notification.isSupported()) return false;

    const notificationOptions = {
      title: String(payload.title || 'AniFlix'),
      body: String(payload.body || ''),
      silent: false
    };
    const iconPath = payload.icon || resolveNotificationIcon();
    if (iconPath) notificationOptions.icon = iconPath;

    const notification = new Notification(notificationOptions);

    notification.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        sendToRenderer('desktop:window-shown');
        mainWindow.webContents.send('desktop:notification-clicked', {
          animeId: payload.animeId || null,
          episode: payload.episode || null
        });
      }
    });

    notification.show();
    return true;
  } catch (err) {
    console.warn('Failed to show native notification:', err.message);
    return false;
  }
});

// --- IPC: settings ------------------------------------------------------------------
ipcMain.handle('settings:get', () => settingsResponse(getSettingsSnapshot()));

ipcMain.handle('settings:set', (_event, patch) => {
  const result = applySettingsPatch(patch);
  const payload = settingsResponse(result.settings, {
    changed: result.changed,
    restartRequired: result.restartRequired,
    persisted: result.persisted
  });
  sendToRenderer('settings:changed', payload);
  return payload;
});

ipcMain.handle('settings:reset', (_event, keys) => {
  const result = resetSettings(keys);
  const payload = settingsResponse(result.settings, {
    changed: result.changed,
    restartRequired: result.restartRequired,
    persisted: result.persisted
  });
  sendToRenderer('settings:changed', payload);
  return payload;
});

// --- IPC: desktop integration -------------------------------------------------------
ipcMain.handle('desktop:select-folder', (_event, defaultPath) => selectFolder(defaultPath));

ipcMain.handle('desktop:relaunch', () => {
  isQuitting = true;
  killBackendWorker();
  app.relaunch();
  app.exit(0);
  return true;
});

ipcMain.handle('desktop:set-auto-launch', (_event, enabled) => {
  const value = setAutoLaunch(enabled, { persist: true, broadcast: true });
  return { success: true, enabled: value };
});

ipcMain.handle('desktop:get-auto-launch', () => ({
  success: true,
  enabled: Boolean(appSettings.autoLaunchAtLogin)
}));

ipcMain.handle('desktop:get-gpu-status', async () => {
  try {
    const features = typeof app.getGPUFeatureStatus === 'function' ? app.getGPUFeatureStatus() : {};
    let gpuInfo = null;
    try {
      gpuInfo = typeof app.getGPUInfo === 'function' ? await app.getGPUInfo('complete') : null;
    } catch {
      try {
        gpuInfo = typeof app.getGPUInfo === 'function' ? await app.getGPUInfo('basic') : null;
      } catch {}
    }

    const devices = Array.isArray(gpuInfo?.gpuDevice) ? gpuInfo.gpuDevice : [];
    const activeDev = devices.find(d => d && d.active) || devices[0] || null;
    const aux = gpuInfo?.auxAttributes || {};
    const glRenderer = String(aux.glRenderer || '');
    const vendorId = Number(activeDev?.vendorId || 0);
    const deviceString = String(activeDev?.deviceString || glRenderer || '');

    let detectedVendor = 'unknown';
    if (vendorId === 0x10de || /nvidia|geforce|rtx|gtx/i.test(deviceString)) {
      detectedVendor = 'nvidia';
    } else if (vendorId === 0x8086 || /intel/i.test(deviceString)) {
      detectedVendor = /\barc\b|a3[0-9]{2}|a5[0-9]{2}|a7[0-9]{2}|b5[0-9]{2}/i.test(deviceString)
        ? 'intel-arc'
        : 'intel-igpu';
    } else if (vendorId === 0x1002 || /\bamd\b|radeon/i.test(deviceString)) {
      detectedVendor = 'amd';
    }

    const supportedVsr = [];
    if (detectedVendor === 'nvidia' && /rtx/i.test(deviceString)) supportedVsr.push('nvidia-vsr');
    if (detectedVendor === 'intel-igpu' || detectedVendor === 'intel-arc') supportedVsr.push('intel-vsr');

    const profiles = Array.isArray(aux.videoDecodeAcceleratorSupportedProfiles)
      ? aux.videoDecodeAcceleratorSupportedProfiles
      : [];
    const codecSet = new Set();
    for (const p of profiles) {
      const name = String(p?.profile || p || '');
      if (/h264|avc/i.test(name)) codecSet.add('H.264');
      if (/hevc|h265/i.test(name)) codecSet.add('HEVC');
      if (/vp9/i.test(name)) codecSet.add('VP9');
      if (/av1/i.test(name)) codecSet.add('AV1');
    }

    const decodeRaw = String(features.video_decode || 'unknown');
    const compositingRaw = String(features.gpu_compositing || 'unknown');
    const webgl2Raw = String(features.webgl2 || 'unknown');
    const isSwiftShader = /swiftshader|microsoft basic render/i.test(glRenderer);
    const hwDecodeActive = !isSwiftShader && /enabled/i.test(decodeRaw) && !/disabled|unavailable/i.test(decodeRaw);

    return {
      success: true,
      gpuProfile: String(legacySettings.gpuProfile || 'igpu'),
      upscaleEngine: String(legacySettings.upscaleEngine || 'off'),
      hardwareVideoDecodeSetting: appSettings.hardwareVideoDecode !== false,
      gpuRasterizationSetting: appSettings.gpuRasterization !== false,
      detectedVendor,
      detectedGpuName: deviceString || (detectedVendor !== 'unknown' ? detectedVendor.toUpperCase() : 'Unknown GPU'),
      glRenderer,
      isSwiftShader,
      hwDecodeActive,
      hwDecodeCodecs: Array.from(codecSet),
      supportedVsr,
      features: {
        video_decode: decodeRaw,
        gpu_compositing: compositingRaw,
        webgl2: webgl2Raw,
        rasterization: String(features.rasterization || 'unknown')
      }
    };
  } catch (err) {
    return {
      success: false,
      gpuProfile: String(legacySettings.gpuProfile || 'igpu'),
      upscaleEngine: String(legacySettings.upscaleEngine || 'off'),
      hwDecodeActive: false,
      hwDecodeCodecs: [],
      error: err?.message || String(err)
    };
  }
});

/** Apply proxyMode / customProxyUrl & enableDohDns to Chromium's live network stack. */
function applyChromiumNetworkSettings() {
  try {
    if (app.isReady() && session?.defaultSession?.setProxy) {
      const mode = String(appSettings.proxyMode || 'system');
      const customUrl = String(appSettings.customProxyUrl || '').trim();
      let proxyConfig = { mode: 'system' };
      if (mode === 'direct') {
        proxyConfig = { mode: 'direct' };
      } else if (mode === 'custom' && customUrl) {
        proxyConfig = {
          mode: 'fixed_servers',
          proxyRules: customUrl,
          proxyBypassRules: '127.0.0.1,localhost,<local>'
        };
      }
      session.defaultSession.setProxy(proxyConfig).catch((err) => {
        console.warn('Could not apply Chromium session proxy:', err?.message || err);
      });
    }
  } catch (err) {
    console.warn('Could not configure Chromium proxy:', err?.message || err);
  }
  try {
    if (app.isReady() && typeof app.configureHostResolver === 'function') {
      app.configureHostResolver({
        secureDnsMode: appSettings.enableDohDns === false ? 'off' : 'automatic'
      });
    }
  } catch (err) {
    console.warn('Could not configure Chromium DoH resolver:', err?.message || err);
  }
}

function getRuntimeInfo() {
  const usingRemote = Boolean(process.env.ANIFLIX_SERVER_URL);
  const backendMode = usingRemote
    ? 'remote'
    : (backendOwned ? 'local' : (backendReusedExternal ? 'external' : 'starting'));
  return {
    isDesktop: true,
    backendMode,
    serverUrl: getTargetUrl(),
    isLocalBackend: backendOwned && !usingRemote
  };
}

ipcMain.handle('backend:status', () => getBackendStatus());
ipcMain.handle('desktop:get-runtime-info', () => getRuntimeInfo());

// Direct renderer -> utilityProcess channel (the UI normally talks to the worker's HTTP
// server, but diagnostics/control calls can use the message port without a network hop).
const BACKEND_RPC_METHODS = new Set(['ping']);
ipcMain.handle('backend:rpc', async (_event, method, params) => {
  const name = String(method || '');
  if (!BACKEND_RPC_METHODS.has(name)) {
    return { success: false, error: `Unknown backend RPC method: ${name}` };
  }
  try {
    const result = await callWorker(name, params || {});
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err && err.message ? err.message : String(err) };
  }
});

// Generic desktop RPC used by the renderer for capability discovery. Allowlisted so the
// preload bridge can never trigger arbitrary main-process work.
const DESKTOP_RPC_METHODS = {
  ping: () => ({ ok: true, timestamp: Date.now(), platform: process.platform }),
  getBackendStatus: () => getBackendStatus(),
  getSettings: () => getSettingsSnapshot(),
  setSettings: (params) => applySettingsPatch((params && params.patch) || params || {}).settings,
  openDevTools: () => openDevTools(),
  selectFolder: (params) => selectFolder(params ? params.defaultPath : undefined),
  getAutoLaunch: () => ({ enabled: Boolean(appSettings.autoLaunchAtLogin) }),
  getRuntimeInfo: () => getRuntimeInfo()
};

ipcMain.handle('desktop:rpc', async (_event, method, params) => {
  const handler = DESKTOP_RPC_METHODS[String(method || '')];
  if (!handler) {
    return { success: false, error: `Unknown desktop RPC method: ${method}` };
  }
  try {
    const result = await handler(params || {});
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err && err.message ? err.message : String(err) };
  }
});

// --- Window ---------------------------------------------------------------------------
function createWindow(options = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;

  const startHidden = Boolean(options.startHidden);
  const windowIconPath = resolveWindowIcon();
  const windowIcon = loadNativeIcon(windowIconPath) || loadNativeIcon(resolveTrayIcon()) || windowIconPath || undefined;

  mainWindow = new BrowserWindow({
    width: 1366,
    height: 850,
    minWidth: 1024,
    minHeight: 650,
    title: 'AniFlix',
    icon: windowIcon,
    backgroundColor: '#141414',
    show: false, // Show once ready-to-show to prevent white flash
    // Integrated title bar: web content extends into the title bar area, native window
    // buttons (and Windows 11 Snap Layouts) stay available as an overlay.
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#12111a',
            symbolColor: '#cbd5e1',
            height: 34
          }
        }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
        : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
      v8CacheOptions: 'bypassHeatCheck',
      backgroundThrottling: appSettings.compactRamMode !== false,
      webSecurity: false // allow streaming m3u8 playlists without CORS issues
    }
  });

  const win = mainWindow;
  win.setMenuBarVisibility(false);
  if (windowIcon && typeof win.setIcon === 'function') {
    try { win.setIcon(windowIcon); } catch {}
  }

  const targetUrl = getTargetUrl();
  console.log(`Loading AniFlix interface from: ${targetUrl}`);

  targetLoadStarted = false;
  pendingTargetLoad = true;
  if (backendStatus.state === 'ready') {
    pendingTargetLoad = false;
    targetLoadStarted = true;
    attachLoadRetry(win, targetUrl);
  } else {
    // Show a local splash instead of pointing Chromium at port 3001 before our own worker
    // owns it. This prevents a packaged app from displaying an unrelated external server.
    win.loadFile(path.join(__dirname, 'loading.html')).catch((err) => {
      console.error('Could not load startup splash:', err.message);
    });
  }

  win.once('ready-to-show', () => {
    applyUiScale(win);
    if (startHidden) {
      // Launched by --autostart / startMinimizedToTray: stay in the tray.
      return;
    }
    if (backendStatus.state === 'ready') {
      revealMainWindow();
      if (pendingTargetLoad) loadBackendTarget(win);
    } else if (backendStatus.state === 'error') {
      // Do not leave the user with Chromium's blank network error page.
      showBackendErrorPage(backendStatus.message);
      revealMainWindow();
    } else {
      // fastStartupPreload: show the local splash while our worker binds loopback. The real
      // UI is loaded only after the owned worker reports ready.
      revealMainWindow();
    }
  });

  win.webContents.on('did-finish-load', () => {
    applyUiScale(win);
    sendToRenderer('backend:status', getBackendStatus());
    // ready-to-show fires right after this on a visible launch; only report the hidden state
    // up front so a normal start does not emit a spurious "window hidden" event.
    if (startHidden) {
      sendToRenderer('desktop:window-hidden');
    } else if (win.isVisible()) {
      sendToRenderer('desktop:window-shown');
    }
  });

  win.on('minimize', () => {
    sendToRenderer('desktop:window-hidden');
  });

  win.on('restore', () => {
    sendToRenderer('desktop:window-shown');
  });

  win.on('show', () => {
    sendToRenderer('desktop:window-shown');
  });

  win.on('close', (event) => {
    if (isQuitting) return;
    if (appSettings.closeButtonAction === 'tray') {
      event.preventDefault();
      win.hide();
      sendToRenderer('desktop:window-hidden');
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  // Never leave the user staring at nothing if the backend refuses to come up.
  if (!startHidden) {
    const safetyTimer = setTimeout(() => {
      if (windowShownOnce || win.isDestroyed()) return;
      pendingWindowShow = false;
      windowShownOnce = true;
      try {
        win.show();
        win.focus();
      } catch {
        // window was destroyed meanwhile
      }
    }, 12000);
    if (safetyTimer.unref) safetyTimer.unref();
  }

  // Track the current in-app URL so recovery restores the active anime/episode route.
  const rememberAppUrl = (_event, url) => {
    if (isAppOriginUrl(url)) {
      lastAppUrl = url;
    }
  };
  win.webContents.on('did-navigate', rememberAppUrl);
  win.webContents.on('did-navigate-in-page', rememberAppUrl);

  // Prevent third-party/embed frame-busting scripts from hijacking the main window.
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppOriginUrl(url) || String(url || '').startsWith('file:')) return;
    console.warn(`[window] Blocked external main-frame navigation to: ${url}`);
    appendBackendLog('window', `Blocked external main-frame navigation to: ${url}`);
    event.preventDefault();
  });

  // Log renderer crashes and recover safely (bounded to avoid infinite reload loops).
  win.webContents.on('render-process-gone', (_event, details) => {
    const reason = details?.reason || 'unknown';
    const exitCode = details?.exitCode;
    const msg = `Renderer process gone (reason=${reason}, exitCode=${exitCode})`;
    console.error(`[window] ${msg}`);
    appendBackendLog('renderer', msg);
    if (isQuitting || win.isDestroyed() || reason === 'clean-exit') return;

    const now = Date.now();
    rendererCrashTimes = rendererCrashTimes.filter(ts => now - ts < RENDERER_RECOVERY_WINDOW_MS);
    if (rendererCrashTimes.length >= RENDERER_RECOVERY_MAX_ATTEMPTS) {
      showBackendErrorPage(`介面程序連續異常中止 (${reason})，已停止自動重新載入。`);
      return;
    }
    rendererCrashTimes.push(now);
    const restoreUrl = (lastAppUrl && isAppOriginUrl(lastAppUrl)) ? lastAppUrl : getTargetUrl();
    setTimeout(() => {
      if (!isQuitting && !win.isDestroyed()) {
        win.loadURL(restoreUrl).catch(() => {});
      }
    }, 800);
  });

  // Open external links (like github) in default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      if (!url.includes('localhost:') && !url.includes('127.0.0.1:')) {
        shell.openExternal(url);
        return { action: 'deny' };
      }
    }
    return { action: 'allow' };
  });

  // Handle F12 and Ctrl+Shift+I to toggle the DevTools Log Console.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (win.isDestroyed()) return;

    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      win.webContents.toggleDevTools();
      event.preventDefault();
      return;
    }

    // UI scale: Ctrl +/-/0 (the menu bar is hidden, so the shortcuts are wired manually).
    if ((input.control || input.meta) && !input.alt) {
      const wc = win.webContents;
      const current = wc.getZoomFactor();
      let next = null;
      if (input.key === '+' || input.key === '=') next = Math.min(2, current + 0.1);
      else if (input.key === '-' || input.key === '_') next = Math.max(0.6, current - 0.1);
      else if (input.key === '0') next = 1;
      if (next !== null) {
        const factor = Math.round(next * 100) / 100;
        wc.setZoomFactor(factor);
        saveZoomSetting(factor);
        wc.send('desktop:zoom-changed', factor);
        event.preventDefault();
      }
    }
  });

  // Native right-click context menu (Cut, Copy, Paste, DevTools).
  win.webContents.on('context-menu', (_event, params) => {
    const menu = new Menu();
    if (params.isEditable) {
      menu.append(new MenuItem({ label: 'Undo', role: 'undo' }));
      menu.append(new MenuItem({ label: 'Redo', role: 'redo' }));
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({ label: 'Cut', role: 'cut' }));
      menu.append(new MenuItem({ label: 'Copy', role: 'copy' }));
      menu.append(new MenuItem({ label: 'Paste', role: 'paste' }));
      menu.append(new MenuItem({ label: 'Select All', role: 'selectAll' }));
      menu.append(new MenuItem({ type: 'separator' }));
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      menu.append(new MenuItem({ label: 'Copy', role: 'copy' }));
      menu.append(new MenuItem({ label: 'Select All', role: 'selectAll' }));
      menu.append(new MenuItem({ type: 'separator' }));
    }

    menu.append(new MenuItem({
      label: '開啟開發人員主控台 (Inspect / DevTools)',
      accelerator: 'F12',
      click: () => win.webContents.toggleDevTools()
    }));

    menu.popup({ window: win });
  });

  return win;
}

// --- App lifecycle -------------------------------------------------------------------
if (hasSingleInstanceLock) {
  app.on('second-instance', () => {
    // A second launch (shortcut click, installer relaunch) focuses the running app.
    showMainWindow();
  });
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;

  try {
    // Keep Chromium's V8 compile cache inside userData so warm starts skip recompilation.
    try {
      session.defaultSession.setCodeCachePath(path.join(getUserDataDir(), 'Code Cache'));
    } catch (err) {
      console.warn('Could not set the session code cache path:', err.message);
    }

    // Intercept media headers to guarantee the correct Referer on protected anime CDN domains.
    session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const url = details.url.toLowerCase();
      if (url.includes('dramahot.top') || url.includes('drama1.cfd') || url.includes('zokoanime')) {
        details.requestHeaders['Referer'] = 'https://zokoanime.video/';
        details.requestHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
      }
      callback({ cancel: false, requestHeaders: details.requestHeaders });
    });

    applyAutoLaunch(appSettings.autoLaunchAtLogin);
    applyChromiumNetworkSettings();
    createTray();

    const startHidden = process.argv.includes('--autostart') || appSettings.startMinimizedToTray === true;
    const fastStartup = appSettings.fastStartupPreload !== false;

    const backendReady = startBackend();

    if (fastStartup) {
      // Load the window immediately; attachLoadRetry keeps retrying until port 3001 answers.
      createWindow({ startHidden });
      backendReady.catch((err) => console.error('Backend startup failed:', err));
    } else {
      await backendReady;
      createWindow({ startHidden });
    }
  } catch (err) {
    console.error('Application failed to initialize:', err);
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow({ startHidden: false });
  } else {
    showMainWindow();
  }
});

app.on('before-quit', (event) => {
  isQuitting = true;

  if (appSettings.clearCacheOnExit && !quitCacheCleared) {
    quitCacheCleared = true;
    event.preventDefault();
    requestCacheClear(1500)
      .catch(() => {})
      .finally(() => {
        killBackendWorker();
        app.quit();
      });
    return;
  }

  killBackendWorker();
});

app.on('child-process-gone', (_event, details) => {
  if (!details) return;
  const msg = `Child process gone (type=${details.type}, reason=${details.reason}, exitCode=${details.exitCode}, name=${details.serviceName || details.name || ''})`;
  console.warn(`[electron] ${msg}`);
  appendBackendLog('child-process', msg);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

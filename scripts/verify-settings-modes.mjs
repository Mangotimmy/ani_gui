// scripts/verify-settings-modes.mjs - Mode separation / media-type regression checks.
//
// Run with: npm run verify:settings
// No browser or server required: the renderer settings module is imported with mocked
// window/localStorage/fetch/desktop-bridge so the local/server persistence split can be
// asserted without touching the real settings.json.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const shared = require('../shared/settings.defaults.cjs');

const results = [];
const check = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, pass: true, detail: typeof detail === 'string' ? detail : '' });
    console.log(`PASS  ${name}${detail ? `  — ${detail}` : ''}`);
  } catch (err) {
    results.push({ name, pass: false, detail: err.message });
    console.log(`FAIL  ${name}  — ${err.message}`);
  }
};

// --- minimal browser shims -------------------------------------------------
const storage = new Map();
const bridgeCalls = [];
const fetchCalls = [];
let bridgeSettings = {};
let remoteSettings = {};

globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key)
};

globalThis.window = {
  localStorage: globalThis.localStorage,
  location: { origin: 'http://localhost:3001', hostname: 'localhost' },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
  aniflixDesktop: {
    isDesktop: true,
    settings: {
      get: async () => ({ success: true, settings: bridgeSettings }),
      set: async (patch) => {
        bridgeCalls.push(patch);
        bridgeSettings = { ...bridgeSettings, ...patch };
        return { success: true, settings: bridgeSettings };
      },
      reset: async (keys) => {
        bridgeCalls.push({ reset: keys });
        return { success: true, settings: bridgeSettings };
      },
      onChanged: () => () => {}
    }
  }
};

globalThis.fetch = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : null;
  fetchCalls.push({ url, body });
  const payload = url.includes('/reset') ? remoteSettings : remoteSettings;
  return new Response(JSON.stringify({ success: true, settings: payload }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
};

const appSettings = await import('../src/utils/appSettings.js');
const mediaType = await import('../src/utils/mediaType.js');
const fsrModule = await import('../src/utils/fsrUpscaler.js');

const mockGl = {
  createTexture: () => ({}),
  bindTexture: () => {},
  pixelStorei: () => {},
  texImage2D: () => {},
  deleteTexture: () => {}
};
let canvasContextMode = 'webgl2';
globalThis.document = {
  createElement: () => ({
    width: 1,
    height: 1,
    getContext(type) {
      if (canvasContextMode === 'none') return null;
      if (type === 'webgl2') return canvasContextMode === 'webgl2' ? mockGl : null;
      if (type === '2d') return canvasContextMode === 'canvas2d' ? {} : null;
      return null;
    }
  })
};

// --- scope / visibility ----------------------------------------------------
const EXPECTED_VISIBLE = {
  'web-server': 46,
  'desktop-remote': 55,
  'desktop-local': 63
};

await check('shared SETTING_SCOPE covers all 63 keys', () => {
  assert.equal(shared.SETTING_KEYS.length, 63);
  assert.equal(Object.keys(shared.SETTING_SCOPE).length, 63);
  for (const key of shared.SETTING_KEYS) assert.ok(shared.SETTING_SCOPE[key], `missing scope: ${key}`);
  return '63/63';
});

await check('renderer SETTING_SCOPE matches shared', () => {
  assert.deepEqual(appSettings.SETTING_SCOPE, shared.SETTING_SCOPE);
  assert.deepEqual(appSettings.LEGACY_SETTING_SCOPE, shared.LEGACY_SETTING_SCOPE);
  return 'same key -> scope map';
});

for (const [mode, expected] of Object.entries(EXPECTED_VISIBLE)) {
  check(`${mode} visible settings = ${expected}`, () => {
    const count = appSettings.getVisibleSettingKeys(mode).size;
    assert.equal(count, expected);
    return `${count} visible / ${63 - count} hidden`;
  });
}

await check('web-server hides the 17 desktop/desktop-host settings', () => {
  const visible = appSettings.getVisibleSettingKeys('web-server');
  const expectedHidden = [
    'autoLaunchAtLogin', 'startMinimizedToTray', 'fastStartupPreload', 'closeButtonAction',
    'showTrayNotifications', 'pauseAudioOnMinimizeToTray',
    'hardwareVideoDecode', 'gpuRasterization', 'maxV8HeapMB',
    'workerThreadPoolSize', 'posterCacheLimitMB', 'metadataCacheTtlHours',
    'clearCacheOnExit', 'customCacheDirectory', 'proxyMode', 'customProxyUrl', 'enableDohDns'
  ];
  for (const key of expectedHidden) assert.ok(!visible.has(key), `${key} should be hidden`);
  assert.equal(expectedHidden.length, 17);
  return expectedHidden.length;
});

await check('desktop-remote hides only desktop-host settings', () => {
  const visible = appSettings.getVisibleSettingKeys('desktop-remote');
  for (const key of ['workerThreadPoolSize', 'posterCacheLimitMB', 'metadataCacheTtlHours', 'customCacheDirectory', 'proxyMode', 'enableDohDns']) {
    assert.ok(!visible.has(key), `${key} should be hidden`);
  }
  for (const key of ['autoLaunchAtLogin', 'hardwareVideoDecode', 'gpuRasterization', 'maxV8HeapMB']) {
    assert.ok(visible.has(key), `${key} should stay visible`);
  }
  return '8 hidden';
});

await check('category counts by mode', () => {
  const expected = {
    'web-server': { startup: 1, performance: 5, storage: 2, network: 3, audio: 5 },
    'desktop-remote': { startup: 6, performance: 8, storage: 2, network: 3, audio: 6 },
    'desktop-local': { startup: 6, performance: 9, storage: 6, network: 6, audio: 6 }
  };
  for (const [mode, counts] of Object.entries(expected)) {
    for (const [category, count] of Object.entries(counts)) {
      assert.equal(appSettings.getCategoryKeys(category, mode).length, count, `${mode}/${category}`);
    }
  }
  return '13 categories';
});

// --- media type ------------------------------------------------------------
await check('resolveMediaKind uses source type before URL sniffing', () => {
  assert.equal(mediaType.resolveMediaKind({ type: 'mp4', rawUrl: 'https://x/stream/abc', proxiedUrl: '/api/proxy?url=x' }), 'mp4');
  assert.equal(mediaType.resolveMediaKind({ type: 'hls', rawUrl: 'https://x/video_src.php', proxiedUrl: '/api/proxy?url=x' }), 'hls');
  assert.equal(mediaType.resolveMediaKind({ isMp4: true, rawUrl: 'https://x/a' }), 'mp4');
  assert.equal(mediaType.resolveMediaKind({ rawUrl: 'https://x/a.m3u8' }), 'hls');
  assert.equal(mediaType.resolveMediaKind({ rawUrl: 'https://x/a.mp4' }), 'mp4');
  assert.equal(mediaType.resolveMediaKind({ isEmbed: true }), 'embed');
  return 'type > isMp4 > extension';
});

await check('resolvePlaybackEngine picks native for type=mp4 even via /api/proxy', () => {
  assert.equal(mediaType.resolvePlaybackEngine({ kind: 'mp4', proxied: true, hlsSupported: true }), 'native');
  assert.equal(mediaType.resolvePlaybackEngine({ kind: 'hls', hlsSupported: true }), 'hls');
  assert.equal(mediaType.resolvePlaybackEngine({ kind: 'hls', hlsSupported: false, nativeHls: true }), 'native-hls');
  return 'native MP4 fix';
});

const deployment = await import('../src/utils/deployment.js');

check('runtime mode resolution (client shell vs backend host)', () => {
  assert.equal(deployment.resolveRuntimeMode({ desktopShell: false, serverInfo: { loaded: true, isElectron: true } }), 'web-server');
  assert.equal(deployment.resolveRuntimeMode({ desktopShell: true, desktopRuntime: { isLocalBackend: true } }), 'desktop-local');
  assert.equal(deployment.resolveRuntimeMode({ desktopShell: true, desktopRuntime: { backendMode: 'remote' } }), 'desktop-remote');
  assert.equal(deployment.resolveRuntimeMode({ desktopShell: true, serverInfo: { loaded: true, isElectron: true } }), 'desktop-local');
  assert.equal(deployment.resolveRuntimeMode({ desktopShell: true, desktopRuntime: null, serverInfo: { loaded: false } }), 'detecting');
  assert.equal(deployment.resolveRuntimeMode({
    desktopShell: true,
    desktopRuntime: { backendMode: 'starting' },
    serverInfo: { loaded: true, isElectron: false }
  }), 'detecting');
  return 'web/local/remote/detecting';
});

check('FSR backend detection tiers', () => {
  canvasContextMode = 'webgl2';
  assert.equal(fsrModule.detectFsrBackend({ video: null }), 'webgl2');
  canvasContextMode = 'canvas2d';
  assert.equal(fsrModule.detectFsrBackend({ video: null }), 'canvas2d');
  canvasContextMode = 'none';
  assert.equal(fsrModule.detectFsrBackend({ video: null }), 'none');
  return 'webgl2 > canvas2d > none';
});

// --- persistence split -----------------------------------------------------
const flushBridge = () => { bridgeCalls.length = 0; };
const flushFetch = () => { fetchCalls.length = 0; };

await check('desktop-remote load: remote server keys + local client keys', async () => {
  bridgeSettings = { subtitleFontSize: 24, resolverTimeoutMs: 1000, downloadDir: 'C:/local' };
  remoteSettings = { subtitleFontSize: 18, resolverTimeoutMs: 9000, downloadDir: '/remote' };
  const loaded = await appSettings.loadAppSettings({ mode: 'desktop-remote' });
  assert.equal(loaded.subtitleFontSize, 24, 'client key must stay local');
  assert.equal(loaded.resolverTimeoutMs, 9000, 'server key must come from remote');
  assert.equal(loaded.downloadDir, '/remote', 'downloadDir is a server key');
  return 'local client + remote server';
});

await check('desktop-remote save: local/store split', async () => {
  flushBridge(); flushFetch();
  bridgeSettings = { subtitleFontSize: 24, resolverTimeoutMs: 1000, downloadDir: 'C:/local' };
  remoteSettings = { subtitleFontSize: 18, resolverTimeoutMs: 9000, downloadDir: '/remote' };
  await appSettings.saveAppSettings(
    { subtitleFontSize: 26, resolverTimeoutMs: 8000, downloadDir: '/new', autoLaunchAtLogin: true },
    { mode: 'desktop-remote' }
  );
  const bridgeBody = bridgeCalls.at(-1) || {};
  const fetchBody = fetchCalls.find(call => call.url === '/api/settings')?.body || {};
  assert.deepEqual(Object.keys(bridgeBody).sort(), ['autoLaunchAtLogin', 'subtitleFontSize']);
  assert.deepEqual(Object.keys(fetchBody).sort(), ['downloadDir', 'resolverTimeoutMs']);
  return 'bridge=client/desktop, REST=server';
});

await check('web-server save: REST only', async () => {
  flushBridge(); flushFetch();
  remoteSettings = { downloadDir: '/srv' };
  await appSettings.saveAppSettings({ subtitleFontSize: 22, resolverTimeoutMs: 7000 }, { mode: 'web-server' });
  assert.equal(bridgeCalls.length, 0);
  const fetchBody = fetchCalls.find(call => call.url === '/api/settings')?.body || {};
  assert.deepEqual(Object.keys(fetchBody).sort(), ['resolverTimeoutMs', 'subtitleFontSize']);
  return 'no bridge writes';
});

const failed = results.filter(result => !result.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) process.exitCode = 1;


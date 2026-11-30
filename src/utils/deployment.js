// src/utils/deployment.js - Runtime deployment-mode detection.
//
// ANIFLIX ships one renderer bundle but runs in three very different modes:
//   web-server      browser client (Docker / NAS / `npm start`), even when the host backend is Electron
//   desktop-local   Electron shell + an Electron-owned local utilityProcess backend
//   desktop-remote  Electron shell + a remote/external server (ANIFLIX_SERVER_URL or reused port)
//
// Settings visibility and persistence depend on this mode. Only the *client shell* decides
// whether desktop-only UI may appear; the *backend type* decides whether local-host settings
// (cache dir, Chromium worker flags, proxy env) apply.

export const RUNTIME_MODES = {
  DETECTING: 'detecting',
  DESKTOP_LOCAL: 'desktop-local',
  DESKTOP_REMOTE: 'desktop-remote',
  WEB_SERVER: 'web-server'
};

export function hasDesktopShell() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.aniflixDesktop?.isDesktop);
}

/**
 * Resolve the runtime mode from the desktop bridge and the backend probe.
 *
 * @param {object} input
 * @param {boolean} input.desktopShell - window.aniflixDesktop?.isDesktop
 * @param {{ backendMode?: string, isLocalBackend?: boolean }|null} input.desktopRuntime
 * @param {{ loaded?: boolean, isElectron?: boolean }|null} input.serverInfo
 * @returns {'detecting'|'desktop-local'|'desktop-remote'|'web-server'}
 */
export function resolveRuntimeMode({ desktopShell = false, desktopRuntime = null, serverInfo = null } = {}) {
  if (!desktopShell) return RUNTIME_MODES.WEB_SERVER;

  if (desktopRuntime && typeof desktopRuntime === 'object') {
    if (desktopRuntime.isLocalBackend === true) return RUNTIME_MODES.DESKTOP_LOCAL;
    if (desktopRuntime.backendMode === 'remote' || desktopRuntime.backendMode === 'external') {
      return RUNTIME_MODES.DESKTOP_REMOTE;
    }
    if (desktopRuntime.backendMode === 'local') return RUNTIME_MODES.DESKTOP_LOCAL;
    // The owned utilityProcess has been forked but has not reported ready yet. Do not let a
    // failed /api/system/info probe classify this as a remote desktop.
    if (desktopRuntime.backendMode === 'starting') return RUNTIME_MODES.DETECTING;
  }

  if (serverInfo?.loaded) {
    return serverInfo.isElectron ? RUNTIME_MODES.DESKTOP_LOCAL : RUNTIME_MODES.DESKTOP_REMOTE;
  }

  return RUNTIME_MODES.DETECTING;
}

const MODE_META = {
  [RUNTIME_MODES.DESKTOP_LOCAL]: {
    label: '桌面版 · 本機後端',
    labelEn: 'Desktop · Local Backend',
    short: 'DESKTOP',
    tone: 'emerald',
    description: 'Electron 桌面客戶端，後端由本機 utilityProcess 執行；全部設定可用。'
  },
  [RUNTIME_MODES.DESKTOP_REMOTE]: {
    label: '桌面版 · 遠端伺服器',
    labelEn: 'Desktop · Remote Server',
    short: 'REMOTE',
    tone: 'purple',
    description: 'Electron 桌面客戶端連線遠端伺服器；GPU/Tray 屬本機，快取/代理由伺服器主機管理。'
  },
  [RUNTIME_MODES.WEB_SERVER]: {
    label: 'Web 伺服器模式',
    labelEn: 'Web Server Mode',
    short: 'WEB',
    tone: 'sky',
    description: '瀏覽器客戶端；桌面版專用設定已隱藏，伺服器主機設定由環境變數管理。'
  },
  [RUNTIME_MODES.DETECTING]: {
    label: '偵測環境中…',
    labelEn: 'Detecting…',
    short: '…',
    tone: 'zinc',
    description: '正在偵測桌面客戶端與後端類型。'
  }
};

export function getRuntimeModeMeta(mode, lang = 'zh-TW') {
  const meta = MODE_META[mode] || MODE_META[RUNTIME_MODES.DETECTING];
  const useEn = String(lang || '').toLowerCase().startsWith('en');
  return {
    ...meta,
    displayLabel: useEn ? meta.labelEn : meta.label
  };
}

export function isDesktopMode(mode) {
  return mode === RUNTIME_MODES.DESKTOP_LOCAL || mode === RUNTIME_MODES.DESKTOP_REMOTE;
}

export function isWebServerMode(mode) {
  return mode === RUNTIME_MODES.WEB_SERVER;
}

export const RUNTIME_MODE_ORDER = [
  RUNTIME_MODES.WEB_SERVER,
  RUNTIME_MODES.DESKTOP_REMOTE,
  RUNTIME_MODES.DESKTOP_LOCAL
];

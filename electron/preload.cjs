// electron/preload.cjs - Minimal, context-isolated bridge between the renderer and
// native desktop capabilities (settings, tray actions, toasts, zoom + a small desktop RPC).
//
// Kept intentionally small: the renderer never gets Node access. Window
// minimize/maximize/close are handled natively by the titleBarOverlay on Windows, so no
// IPC is needed for them. Every subscription returns an unsubscribe function.
const { contextBridge, ipcRenderer } = require('electron');

/** Subscribe to a main -> renderer channel. Returns an unsubscribe function. */
function subscribe(channel, callback) {
  const handler = (_event, ...args) => {
    try {
      callback(...args);
    } catch (err) {
      console.error(`[aniflixDesktop] Listener for "${channel}" failed:`, err);
    }
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('aniflixDesktop', {
  isDesktop: true,
  platform: process.platform,
  titleBarHeight: process.platform === 'darwin' ? 28 : 34,

  // --- Native notifications --------------------------------------------------------
  /** Show a native OS notification. Resolves to true when it was dispatched. */
  notify: (payload) => ipcRenderer.invoke('desktop:notify', payload),

  notificationsSupported: () => ipcRenderer.invoke('desktop:notifications-supported'),

  /** Fired when the user clicks a native notification. Returns an unsubscribe fn. */
  onNotificationClick: (callback) => subscribe('desktop:notification-clicked', callback),

  // --- UI zoom & scale -------------------------------------------------------------
  getZoomFactor: () => ipcRenderer.invoke('desktop:get-zoom-factor'),
  setZoomFactor: (factor) => ipcRenderer.invoke('desktop:set-zoom-factor', factor),
  onZoomChange: (callback) => subscribe('desktop:zoom-changed', callback),

  // --- Application settings (keys from shared/settings.defaults.cjs) ---------------
  settings: {
    /** Resolves to { success, persisted, settings, changed, restartRequired, ...keys }. */
    get: () => ipcRenderer.invoke('settings:get'),
    /** Persist a validated patch; resolves to the updated settings payload. */
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    /** Reset all managed keys, or just the given keys, back to their defaults. */
    reset: (keys) => ipcRenderer.invoke('settings:reset', keys),
    /** Fired after any settings write, including tray toggles. Returns an unsubscribe fn. */
    onChanged: (callback) => subscribe('settings:changed', callback)
  },

  // --- Desktop integration ---------------------------------------------------------
  desktop: {
    /**
     * Where this shell's backend lives: { isDesktop, backendMode: 'local'|'remote'|'external',
     * serverUrl, isLocalBackend }. Used by the settings UI to separate local client settings
     * from remote server settings.
     */
    getRuntimeInfo: () => ipcRenderer.invoke('desktop:get-runtime-info'),
    /** Native directory picker. Resolves to the chosen folder path or null. */
    selectFolder: (defaultPath) => ipcRenderer.invoke('desktop:select-folder', defaultPath),
    relaunch: () => ipcRenderer.invoke('desktop:relaunch'),
    setAutoLaunch: (enabled) => ipcRenderer.invoke('desktop:set-auto-launch', enabled),
    getAutoLaunch: () => ipcRenderer.invoke('desktop:get-auto-launch'),
    /** Live Chromium GPU feature status & active decode profile. */
    getGpuStatus: () => ipcRenderer.invoke('desktop:get-gpu-status'),
    /** Tray menu actions: 'play-pause' | 'downloads'. Returns an unsubscribe fn. */
    onTrayAction: (callback) => subscribe('desktop:tray-action', callback),
    onWindowHidden: (callback) => subscribe('desktop:window-hidden', callback),
    onWindowShown: (callback) => subscribe('desktop:window-shown', callback),
    /** Backend worker lifecycle: { state, message, attempt, pid, updatedAt }. */
    onBackendStatus: (callback) => subscribe('backend:status', callback),
    /** Allowlisted main-process RPC: ping | getBackendStatus | getSettings | setSettings |
     *  openDevTools | selectFolder | getAutoLaunch. */
    rpc: (method, params) => ipcRenderer.invoke('desktop:rpc', method, params)
  },

  // Direct renderer <-> utilityProcess message channel (ping / diagnostics).
  backend: {
    rpc: (method, params) => ipcRenderer.invoke('backend:rpc', method, params),
    status: () => ipcRenderer.invoke('backend:status')
  }
});

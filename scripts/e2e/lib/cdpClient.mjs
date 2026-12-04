// scripts/e2e/lib/cdpClient.mjs
// Zero-install Chromium CDP driver for Node v26.13.1 (native WebSocket + DevToolsActivePort).
// Supports per-test isolated BrowserContexts, Fetch.enable route interception,
// Desktop-shell bridge emulation, iOS mobile emulation, and guaranteed process-tree cleanup.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { killProcessTree, removeDirWithRetries } from './ephemeralServer.mjs';

export function resolveBrowserExecutable() {
  const override = process.env.E2E_BROWSER_PATH;
  if (override && fs.existsSync(override)) return override;

  const prefer = String(process.env.E2E_BROWSER || '').toLowerCase();
  const edgePaths = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  const chromePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  const linuxPaths = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge'
  ];

  const ordered = prefer === 'chrome'
    ? [...chromePaths, ...edgePaths, ...linuxPaths]
    : [...edgePaths, ...chromePaths, ...linuxPaths];

  for (const p of ordered) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not locate msedge.exe or chrome.exe. Set E2E_BROWSER_PATH.');
}

async function waitForDevToolsActivePort(userDataDir, childState, timeoutMs = 25000) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childState.exited) {
      throw new Error(
        `Browser exited before DevToolsActivePort appeared (code=${childState.exitCode}): ${childState.logs.join('')}`
      );
    }
    try {
      if (fs.existsSync(portFile)) {
        const raw = fs.readFileSync(portFile, 'utf8').trim();
        const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (lines.length >= 2 && Number(lines[0]) > 0) {
          return { port: Number(lines[0]), wsPath: lines[1] };
        }
      }
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting ${timeoutMs}ms for ${portFile}`);
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
    this.closed = false;

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      } catch {
        return;
      }
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result || {});
        }
      } else if (msg.method) {
        const key = `${msg.sessionId || ''}:${msg.method}`;
        const set = this.eventListeners.get(key);
        if (set) {
          for (const cb of [...set]) {
            try { cb(msg.params || {}, msg); } catch {}
          }
        }
      }
    });

    ws.addEventListener('close', () => {
      this.closed = true;
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP WebSocket closed while waiting for ${entry.method}`));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    if (this.closed) return Promise.reject(new Error(`CDP closed before ${method}`));
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, cb, sessionId = undefined) {
    const key = `${sessionId || ''}:${method}`;
    let set = this.eventListeners.get(key);
    if (!set) {
      set = new Set();
      this.eventListeners.set(key, set);
    }
    set.add(cb);
    return () => set.delete(cb);
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

export class CdpPage {
  constructor(conn, sessionId, targetId, browserContextId) {
    this.conn = conn;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.browserContextId = browserContextId;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.networkFailures = [];
    this._unsubs = [];
    this._fetchHandler = null;
    this._closed = false;
  }

  async init() {
    this._unsubs.push(
      this.conn.on('Runtime.exceptionThrown', (params) => {
        const desc = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Unknown exception';
        this.pageErrors.push(desc);
      }, this.sessionId),
      this.conn.on('Runtime.consoleAPICalled', (params) => {
        if (params.type === 'error') {
          const text = (params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
          this.consoleErrors.push(text);
        }
      }, this.sessionId),
      this.conn.on('Fetch.requestPaused', async (params) => {
        const { requestId, request } = params;
        if (!this._fetchHandler) {
          try { await this.send('Fetch.continueRequest', { requestId }); } catch {}
          return;
        }
        try {
          const handled = await this._fetchHandler({
            url: request.url,
            method: request.method,
            headers: request.headers || {},
            postData: request.postData || ''
          });
          if (handled && typeof handled === 'object') {
            const rawBody = handled.body ?? '';
            const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
            const responseHeaders = Object.entries(handled.headers || {}).map(([name, value]) => ({
              name,
              value: String(value)
            }));
            await this.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: handled.status || 200,
              responseHeaders,
              body: buf.toString('base64')
            });
          } else {
            await this.send('Fetch.continueRequest', { requestId });
          }
        } catch {
          try { await this.send('Fetch.continueRequest', { requestId }); } catch {}
        }
      }, this.sessionId)
    );

    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('DOM.enable');
    await this.send('Performance.enable');
    await this.send('Network.setBypassServiceWorker', { bypass: true });
  }

  send(method, params = {}, timeoutMs = 15000) {
    return this.conn.send(method, params, this.sessionId, timeoutMs);
  }

  async addInitScript(source) {
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source });
  }

  async setRequestHandler(handler) {
    this._fetchHandler = handler;
    if (handler) {
      await this.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', requestStage: 'Request' }]
      });
    } else {
      await this.send('Fetch.disable').catch(() => {});
    }
  }

  async setViewport(width, height, { mobile = false, deviceScaleFactor = 1 } = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile
    });
  }

  async emulateIOS({ width = 390, height = 844 } = {}) {
    const iosUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    await this.send('Emulation.setUserAgentOverride', {
      userAgent: iosUa,
      platform: 'iPhone',
      acceptLanguage: 'zh-TW,zh;q=0.9,en;q=0.8'
    });
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 3,
      mobile: true
    });
    await this.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 5
    });
  }

  async emulateReducedMotion(enabled = true) {
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: enabled ? 'reduce' : 'no-preference' }]
    });
  }

  async emulateDesktopShell(platform = 'win32', initialSettings = {}) {
    const titleBarHeight = platform === 'darwin' ? 28 : 34;
    await this.addInitScript(`
      (() => {
        let store = ${JSON.stringify(initialSettings)};
        const listeners = new Set();
        const hiddenListeners = new Set();
        const shownListeners = new Set();
        window.__e2eDesktopCalls = [];
        window.__e2eDesktopEmitHidden = (isHidden) => {
          const set = isHidden ? hiddenListeners : shownListeners;
          for (const cb of set) { try { cb(); } catch {} }
        };
        window.aniflixDesktop = {
          isDesktop: true,
          platform: ${JSON.stringify(platform)},
          titleBarHeight: ${titleBarHeight},
          notify: async () => true,
          notificationsSupported: async () => true,
          onNotificationClick: () => () => {},
          getZoomFactor: async () => 1,
          setZoomFactor: async () => 1,
          onZoomChange: () => () => {},
          settings: {
            get: async () => ({ success: true, persisted: true, settings: { ...store } }),
            set: async (patch) => {
              window.__e2eDesktopCalls.push(patch);
              store = { ...store, ...(patch || {}) };
              for (const cb of listeners) { try { cb({ ...store }, 'ipc'); } catch {} }
              return { success: true, persisted: true, settings: { ...store } };
            },
            reset: async (keys) => {
              if (Array.isArray(keys)) { for (const k of keys) delete store[k]; }
              else store = {};
              return { success: true, persisted: true, settings: { ...store } };
            },
            onChanged: (cb) => { listeners.add(cb); return () => listeners.delete(cb); }
          },
          desktop: {
            getRuntimeInfo: async () => ({
              isDesktop: true,
              backendMode: 'local',
              serverUrl: location.origin,
              isLocalBackend: true
            }),
            selectFolder: async () => null,
            relaunch: async () => true,
            setAutoLaunch: async () => true,
            getAutoLaunch: async () => false,
            onTrayAction: () => () => {},
            onWindowHidden: (cb) => { hiddenListeners.add(cb); return () => hiddenListeners.delete(cb); },
            onWindowShown: (cb) => { shownListeners.add(cb); return () => shownListeners.delete(cb); },
            onBackendStatus: () => () => {},
            rpc: async () => ({ ok: true })
          },
          backend: {
            rpc: async () => ({ ok: true }),
            status: async () => ({ state: 'ready' })
          }
        };
      })();
    `);
  }

  async injectWebGlAndRvfcSpies({ disableRvfc = false, disableWebGl2 = false } = {}) {
    await this.addInitScript(`
      (() => {
        window.__e2eShaders = [];
        window.__e2eRvfcCount = 0;
        window.__e2eRafCount = 0;
        window.__e2eTexImageErrors = [];

        const origRaf = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = function(cb) {
          window.__e2eRafCount += 1;
          return origRaf(cb);
        };

        if (${disableRvfc ? 'true' : 'false'}) {
          try { delete HTMLVideoElement.prototype.requestVideoFrameCallback; } catch {}
          try { HTMLVideoElement.prototype.requestVideoFrameCallback = undefined; } catch {}
        } else if (typeof HTMLVideoElement !== 'undefined' && HTMLVideoElement.prototype.requestVideoFrameCallback) {
          const origRvfc = HTMLVideoElement.prototype.requestVideoFrameCallback;
          HTMLVideoElement.prototype.requestVideoFrameCallback = function(cb) {
            window.__e2eRvfcCount += 1;
            return origRvfc.call(this, cb);
          };
        }

        const origGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, attrs) {
          if (${disableWebGl2 ? 'true' : 'false'} && (type === 'webgl2' || type === 'webgl')) {
            return null;
          }
          const ctx = origGetContext.call(this, type, attrs);
          if (ctx && type === 'webgl2' && !ctx.__e2eWrapped) {
            ctx.__e2eWrapped = true;
            const origShaderSource = ctx.shaderSource.bind(ctx);
            ctx.shaderSource = function(shader, source) {
              window.__e2eShaders.push(String(source || ''));
              return origShaderSource(shader, source);
            };
            const origTexSubImage2D = ctx.texSubImage2D?.bind(ctx);
            if (origTexSubImage2D) {
              ctx.texSubImage2D = function(...args) {
                try {
                  return origTexSubImage2D(...args);
                } catch (err) {
                  window.__e2eTexImageErrors.push(err?.message || String(err));
                  throw err;
                }
              };
            }
          }
          return ctx;
        };
      })();
    `);
  }

  async seedStorage({ local = {}, session = {} } = {}) {
    await this.addInitScript(`
      (() => {
        const localData = ${JSON.stringify(local)};
        const sessionData = ${JSON.stringify(session)};
        for (const [k, v] of Object.entries(localData)) {
          try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {}
        }
        for (const [k, v] of Object.entries(sessionData)) {
          try { sessionStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {}
        }
      })();
    `);
  }

  async goto(url, { waitUntil = 'load', timeoutMs = 15000 } = {}) {
    const loadPromise = new Promise((resolve) => {
      const off = this.conn.on('Page.loadEventFired', () => {
        off();
        resolve();
      }, this.sessionId);
      setTimeout(() => { off(); resolve(); }, timeoutMs);
    });
    await this.send('Page.navigate', { url }, timeoutMs);
    if (waitUntil !== 'none') {
      await loadPromise;
    }
  }

  async reload({ timeoutMs = 15000 } = {}) {
    const loadPromise = new Promise((resolve) => {
      const off = this.conn.on('Page.loadEventFired', () => {
        off();
        resolve();
      }, this.sessionId);
      setTimeout(() => { off(); resolve(); }, timeoutMs);
    });
    await this.send('Page.reload', { ignoreCache: true }, timeoutMs);
    await loadPromise;
  }

  async evaluate(fnOrExpr, ...args) {
    const expression = typeof fnOrExpr === 'function'
      ? `(${fnOrExpr.toString()})(${args.map(a => JSON.stringify(a)).join(',')})`
      : String(fnOrExpr);
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate error';
      throw new Error(`Page evaluate failed: ${msg}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async waitForFunction(fn, { timeoutMs = 10000, pollMs = 100, args = [], label = 'condition' } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = '';
    while (Date.now() < deadline) {
      try {
        const val = await this.evaluate(fn, ...args);
        if (val) return val;
      } catch (err) {
        lastErr = err?.message || String(err);
      }
      await new Promise(r => setTimeout(r, pollMs));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? ` (lastErr=${lastErr})` : ''}`);
  }

  async waitForSelector(selector, { timeoutMs = 10000 } = {}) {
    return this.waitForFunction(
      (sel) => Boolean(document.querySelector(sel)),
      { timeoutMs, args: [selector], label: `selector "${selector}"` }
    );
  }

  async clickByText(textOrRegex, { selector = 'button, a, [role="button"]', exact = false, timeoutMs = 8000 } = {}) {
    const pattern = textOrRegex instanceof RegExp ? textOrRegex.source : null;
    const flags = textOrRegex instanceof RegExp ? textOrRegex.flags : '';
    const literal = textOrRegex instanceof RegExp ? null : String(textOrRegex);

    const clicked = await this.waitForFunction((sel, pat, flg, lit, isExact) => {
      const re = pat ? new RegExp(pat, flg) : null;
      const els = [...document.querySelectorAll(sel)];
      for (const el of els) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const txt = (el.innerText || el.textContent || el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();
        const match = re ? re.test(txt) : (isExact ? txt === lit : txt.includes(lit));
        if (match && !el.disabled) {
          el.click();
          return txt;
        }
      }
      return false;
    }, { timeoutMs, args: [selector, pattern, flags, literal, exact], label: `clickable "${textOrRegex}"` });
    return clicked;
  }

  async clickSelector(selector, { timeoutMs = 8000 } = {}) {
    return this.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      if (!el || el.disabled) return false;
      el.click();
      return true;
    }, { timeoutMs, args: [selector], label: `click "${selector}"` });
  }

  async setFileInputFiles(selector, files) {
    const { root } = await this.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await this.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector
    });
    if (!nodeId) {
      throw new Error(`setFileInputFiles: selector not found "${selector}"`);
    }
    await this.send('DOM.setFileInputFiles', {
      nodeId,
      files: Array.isArray(files) ? files : [files]
    });
  }

  async dispatchRightClick(selector) {
    const pt = await this.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, selector);
    if (!pt) throw new Error(`dispatchRightClick: element not found "${selector}"`);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pt.x,
      y: pt.y,
      button: 'right',
      clickCount: 1
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pt.x,
      y: pt.y,
      button: 'right',
      clickCount: 1
    });
  }

  async setDocumentHidden(hidden) {
    await this.evaluate((isHidden) => {
      try {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => isHidden });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (isHidden ? 'hidden' : 'visible') });
      } catch {}
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  }

  async getMetrics() {
    const res = await this.send('Performance.getMetrics');
    const out = {};
    for (const m of (res.metrics || [])) out[m.name] = m.value;
    return out;
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    for (const unsub of this._unsubs) {
      try { unsub(); } catch {}
    }
    this._unsubs = [];
    try { await this.conn.send('Target.closeTarget', { targetId: this.targetId }); } catch {}
    if (this.browserContextId) {
      try { await this.conn.send('Target.disposeBrowserContext', { browserContextId: this.browserContextId }); } catch {}
    }
  }
}

export async function launchBrowser({ timeoutMs = 25000 } = {}) {
  const exePath = resolveBrowserExecutable();
  const id = `${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const userDataDir = path.join(os.tmpdir(), `aniflix-cdp-${id}`);
  fs.mkdirSync(userDataDir, { recursive: true });

  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-gpu-sandbox',
    '--mute-audio',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank'
  ];

  const child = spawn(exePath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  });

  const childState = { exited: false, exitCode: null, logs: [] };
  const pushLog = (chunk) => {
    childState.logs.push(chunk.toString('utf8'));
    if (childState.logs.length > 40) childState.logs.shift();
  };
  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);
  child.on('exit', (code) => {
    childState.exited = true;
    childState.exitCode = code;
  });

  let conn = null;
  try {
    const { port, wsPath } = await waitForDevToolsActivePort(userDataDir, childState, timeoutMs);
    const wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`WebSocket connect timeout: ${wsUrl}`)), 10000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      ws.addEventListener('error', (err) => { clearTimeout(timer); reject(new Error(`WebSocket error: ${err?.message || wsUrl}`)); });
    });
    conn = new CdpConnection(ws);
  } catch (err) {
    await killProcessTree(child.pid);
    await removeDirWithRetries(userDataDir).catch(() => {});
    throw err;
  }

  let closed = false;
  return {
    exePath,
    pid: child.pid,
    userDataDir,
    async newPage({ viewport = { width: 1280, height: 800, mobile: false, deviceScaleFactor: 1 } } = {}) {
      const { browserContextId } = await conn.send('Target.createBrowserContext', {
        disposeOnDetach: false
      });
      const { targetId } = await conn.send('Target.createTarget', {
        url: 'about:blank',
        browserContextId
      });
      const { sessionId } = await conn.send('Target.attachToTarget', {
        targetId,
        flatten: true
      });
      const page = new CdpPage(conn, sessionId, targetId, browserContextId);
      await page.init();
      if (viewport) {
        await page.setViewport(viewport.width, viewport.height, {
          mobile: Boolean(viewport.mobile),
          deviceScaleFactor: viewport.deviceScaleFactor || 1
        });
      }
      return page;
    },
    async close() {
      if (closed) return;
      closed = true;
      try { conn.close(); } catch {}
      await killProcessTree(child.pid);
      await removeDirWithRetries(userDataDir);
    }
  };
}

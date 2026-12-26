// electron/workers/backendWorker.cjs - Utility-process host for the AniFlix Express backend.
//
// The Electron main process forks this file with utilityProcess.fork(). The ESM server
// (server/index.js) is imported here instead of in the main process, so SQLite, HLS proxying,
// downloads and thumbnail work never block the UI thread.
//
// IPC contract (process.parentPort on both sides):
//   main -> worker: { type: 'rpc:request', id, method, params }   // ping | shutdown
//   worker -> main: { type: 'rpc:request', id, method, params }   // selectFolder | openDevTools
//   both:           { type: 'rpc:response', id, result | error }
//   worker -> main: { type: 'ready', pid, port } after the server module is loaded
//   worker -> main: { type: 'fatal', error } right before exiting with code 1
'use strict';

const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const parentPort = process.parentPort || null;

// worker -> main RPC bookkeeping.
let nextRequestId = 1;
const pendingRequests = new Map();
let shuttingDown = false;

function post(message) {
  if (!parentPort) return false;
  try {
    parentPort.postMessage(message);
    return true;
  } catch (err) {
    console.error('[backendWorker] Could not post message to main process:', err && err.message);
    return false;
  }
}

function callMain(method, params, timeoutMs = 10000) {
  if (!parentPort) {
    return Promise.reject(new Error('No parent port available (backend worker started standalone)'));
  }

  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error(`Main process RPC '${method}' timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (timer.unref) timer.unref();

    pendingRequests.set(id, { resolve, reject, timer });

    try {
      parentPort.postMessage({ type: 'rpc:request', id, method, params: params || {} });
    } catch (err) {
      clearTimeout(timer);
      pendingRequests.delete(id);
      reject(err);
    }
  });
}

function settleRequest(message) {
  const pending = pendingRequests.get(message.id);
  if (!pending) return;
  pendingRequests.delete(message.id);
  clearTimeout(pending.timer);
  if (message.error) {
    pending.reject(new Error(String(message.error)));
  } else {
    pending.resolve(message.result);
  }
}

function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[backendWorker] Shutting down (${reason}).`);
  // Give pending IPC a tick to flush, then terminate. Express' listening socket closes with
  // the process, which is all the shutdown this worker needs.
  setTimeout(() => process.exit(0), 100);
}

async function handleMainRequest(message) {
  const id = message.id;
  try {
    let result = null;

    if (message.method === 'ping') {
      result = {
        ok: true,
        pid: process.pid,
        uptimeSeconds: Math.round(process.uptime()),
        shuttingDown
      };
    } else if (message.method === 'shutdown') {
      post({ type: 'rpc:response', id, result: { ok: true } });
      shutdown('main process requested shutdown');
      return;
    } else {
      throw new Error(`Unknown RPC method: ${message.method}`);
    }

    post({ type: 'rpc:response', id, result });
  } catch (err) {
    post({ type: 'rpc:response', id, error: err && err.message ? err.message : String(err) });
  }
}

function handleMessage(rawMessage) {
  // utilityProcess delivers `{ data }`; tolerate a bare payload too.
  const message = rawMessage && rawMessage.data !== undefined ? rawMessage.data : rawMessage;
  if (!message || typeof message !== 'object') return;

  if (message.type === 'rpc:response') {
    settleRequest(message);
    return;
  }
  if (message.type === 'rpc:request') {
    // The backend routes call global.__openDevTools / global.__selectFolder. Those stubs call
    // back into the main process, which owns DevTools and native dialogs.
    void handleMainRequest(message);
    return;
  }
  if (message.type === 'shutdown') {
    shutdown('main process sent shutdown');
  }
}

if (parentPort) {
  parentPort.on('message', handleMessage);
}

// The Express route handlers expect these globals before they are invoked. Install the RPC
// stubs before importing the server so /api/system/info reports Electron capabilities
// correctly on its very first call.
global.__openDevTools = () => {
  // The route expects a synchronous boolean; the actual toggle happens in the main process.
  callMain('openDevTools').catch((err) => {
    console.error('[backendWorker] openDevTools RPC failed:', err && err.message);
  });
  return true;
};

global.__selectFolder = async (defaultPath) => {
  try {
    const selected = await callMain('selectFolder', { defaultPath: defaultPath || '' }, 120000);
    return selected || null;
  } catch (err) {
    console.error('[backendWorker] selectFolder RPC failed:', err && err.message);
    return null;
  }
};

function resolveServerEntry() {
  const direct = path.join(__dirname, '..', '..', 'server', 'index.js');
  // Prefer the copy INSIDE app.asar. The server is ESM and keeps its dependencies in
  // app.asar/node_modules; running it from app.asar.unpacked makes Node treat .js as CJS
  // (no package.json in scope) and cannot resolve express/opencc-js.
  const asarDirect = __dirname.replace(/([\\/])app\.asar\.unpacked([\\/])/, '$1app.asar$2');
  const asarPath = path.join(asarDirect, '..', '..', 'server', 'index.js');
  const unpacked = direct.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  for (const candidate of [asarPath, direct, unpacked]) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // keep looking
    }
  }
  return direct;
}

async function boot() {
  const serverEntry = resolveServerEntry();
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Backend entry not found: ${serverEntry}`);
  }

  const serverModule = await import(pathToFileURL(serverEntry).href);
  // Do not report ready until the HTTP socket is actually listening. Reporting after the
  // module import alone makes EADDRINUSE look successful and can attach the UI to whoever
  // already owns port 3001.
  if (serverModule && serverModule.serverReady) {
    await serverModule.serverReady;
  }

  post({ type: 'ready', pid: process.pid, port: Number(process.env.PORT || 3001) });
  console.log(`[backendWorker] Backend server loaded from ${serverEntry}`);
}

const RECOVERABLE_STREAM_ERROR_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ERR_STREAM_DESTROYED',
  'ECONNABORTED',
  'ECANCELED'
]);

function formatMemoryUsage() {
  try {
    const m = process.memoryUsage();
    const mb = (n) => `${Math.round((n || 0) / (1024 * 1024))}MB`;
    return `rss=${mb(m.rss)} heap=${mb(m.heapUsed)}/${mb(m.heapTotal)} ext=${mb(m.external)}`;
  } catch {
    return 'mem=unknown';
  }
}

process.on('unhandledRejection', (reason) => {
  // The server has always tolerated stray rejections; keep the worker alive and log instead
  // of letting the utility process die and trigger a main-process respawn storm.
  console.error(
    `[backendWorker] Unhandled rejection (${formatMemoryUsage()}):`,
    reason && reason.stack ? reason.stack : reason
  );
});

process.on('uncaughtException', (err) => {
  const code = err && err.code ? String(err.code) : '';
  const message = err && err.message ? err.message : String(err);
  const stack = err && err.stack ? err.stack : message;
  console.error(`[backendWorker] Uncaught exception [${code || 'NO_CODE'}] (${formatMemoryUsage()}):`, stack);

  // Transient broken-pipe / aborted-stream errors from client disconnects must not kill
  // the entire embedded backend and interrupt active playback.
  if (RECOVERABLE_STREAM_ERROR_CODES.has(code)) {
    return;
  }

  post({ type: 'fatal', error: `Uncaught exception: ${message}` });
  setTimeout(() => process.exit(1), 100);
});

boot().catch((err) => {
  const message = err && err.message ? err.message : String(err);
  console.error('[backendWorker] Fatal startup error:', err && err.stack ? err.stack : message);
  post({ type: 'fatal', error: message });
  // Let the fatal message reach the main process before the process disappears.
  setTimeout(() => process.exit(1), 100);
});

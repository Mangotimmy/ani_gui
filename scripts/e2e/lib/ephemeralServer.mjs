// scripts/e2e/lib/ephemeralServer.mjs
// Isolated Express backend spawner for opaque-box E2E tests.
// Pre-allocates a free TCP port on 127.0.0.1 (never passes PORT=0 because
// subtitleTranslator.js interpolates process.env.PORT) and isolates all data paths.

import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSyntheticMp4 } from '../fixtures/mediaFixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export function allocateFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((closeErr) => {
        if (closeErr) return reject(closeErr);
        if (!port) return reject(new Error('Failed to allocate free ephemeral port'));
        resolve(port);
      });
    });
  });
}

export async function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } catch {}
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

export async function removeDirWithRetries(dirPath, { retries = 10, delayMs = 150 } = {}) {
  if (!dirPath) return;
  for (let i = 0; i < retries; i += 1) {
    try {
      if (!fs.existsSync(dirPath)) return;
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

async function waitForServerReady(baseUrl, childState, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (childState.exited) {
      throw new Error(
        `Ephemeral server exited early (code=${childState.exitCode}, signal=${childState.exitSignal}):\n${childState.logs.join('')}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/system/info`, {
        signal: AbortSignal.timeout(2000)
      });
      if (res.ok) {
        const json = await res.json();
        if (json && json.success) {
          return json;
        }
      }
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err?.message || String(err);
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(
    `Timed out waiting ${timeoutMs}ms for ephemeral server at ${baseUrl}/api/system/info (lastErr=${lastErr}).\nLogs:\n${childState.logs.join('')}`
  );
}

export async function startEphemeralServer({ timeoutMs = 45000 } = {}) {
  const externalBase = process.env.E2E_BASE_URL ? process.env.E2E_BASE_URL.replace(/\/+$/, '') : '';
  const id = `${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const tempRoot = path.join(os.tmpdir(), `aniflix-e2e-${id}`);
  const userDataDir = path.join(tempRoot, 'user-data');
  const dataDir = path.join(tempRoot, 'data');
  const cacheDir = path.join(tempRoot, 'cache');
  const downloadsDir = path.join(tempRoot, 'downloads');

  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });

  // Place a valid synthetic sample.mp4 inside isolated downloadsDir for T4-06 and /api/downloads/stream tests.
  const sampleMp4Path = path.join(downloadsDir, 'sample.mp4');
  fs.writeFileSync(sampleMp4Path, buildSyntheticMp4({ width: 32, height: 32, fps: 15, frames: 60 }));

  if (externalBase) {
    const childState = { exited: false, exitCode: null, exitSignal: null, logs: [] };
    const sysInfo = await waitForServerReady(externalBase, childState, timeoutMs);
    return {
      baseUrl: externalBase,
      port: Number(new URL(externalBase).port) || 80,
      external: true,
      tempRoot,
      userDataDir,
      dataDir,
      cacheDir,
      downloadsDir,
      sampleMp4Path,
      sysInfo,
      pid: null,
      getLogs: () => '',
      stop: async () => {
        await removeDirWithRetries(tempRoot);
      }
    };
  }

  const port = await allocateFreePort('127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;

  const childEnv = {
    ...process.env,
    PORT: String(port),
    ANIFLIX_BIND_HOST: '127.0.0.1',
    ANIFLIX_USER_DATA: userDataDir,
    ANIFLIX_DATA_DIR: dataDir,
    ANIFLIX_CACHE_DIR: cacheDir,
    ANIFLIX_DOWNLOADS_DIR: downloadsDir,
    ANIFLIX_ENV_DRY_RUN: '1',
    ANIFLIX_ENABLE_DOH: '0',
    ANIFLIX_PREFETCH_SEGMENTS: '2'
  };

  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  });

  const childState = {
    exited: false,
    exitCode: null,
    exitSignal: null,
    logs: []
  };

  const pushLog = (chunk) => {
    childState.logs.push(chunk.toString('utf8'));
    if (childState.logs.length > 120) childState.logs.shift();
  };

  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);
  child.on('exit', (code, signal) => {
    childState.exited = true;
    childState.exitCode = code;
    childState.exitSignal = signal;
  });

  let sysInfo;
  try {
    sysInfo = await waitForServerReady(baseUrl, childState, timeoutMs);
  } catch (err) {
    await killProcessTree(child.pid);
    await removeDirWithRetries(tempRoot).catch(() => {});
    throw err;
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await killProcessTree(child.pid);
    await removeDirWithRetries(tempRoot);
  };

  return {
    baseUrl,
    port,
    external: false,
    tempRoot,
    userDataDir,
    dataDir,
    cacheDir,
    downloadsDir,
    sampleMp4Path,
    sysInfo,
    pid: child.pid,
    getLogs: () => childState.logs.join(''),
    stop
  };
}

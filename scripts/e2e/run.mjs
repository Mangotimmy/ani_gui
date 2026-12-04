// scripts/e2e/run.mjs
// Zero-install opaque-box E2E test runner for AniFlix (v2.13.1, R1–R8).
// Usage:
//   node scripts/e2e/run.mjs --self-test
//   node scripts/e2e/run.mjs --tier=1|2|3|4|all [--req=R1..R8] [--with-repo-checks] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEphemeralServer, REPO_ROOT } from './lib/ephemeralServer.mjs';
import { launchBrowser } from './lib/cdpClient.mjs';
import { startMockUpstreamServer } from './fixtures/mockUpstreamServer.mjs';
import {
  RequirementFailure,
  assertCorsHeaders,
  assertNoInfiniteLoading,
  assertMarqueeBelowHeader,
  assertNoBackdropBlurWhenDisabled,
  assertNoDuplicateEmbedSourceDropdown,
  assertShaderPrecisionMediumpAndHighpUv
} from './lib/assertions.mjs';
import { getTier1Tests } from './tiers/tier1.mjs';
import { getTier2Tests } from './tiers/tier2.mjs';
import { getTier3Tests } from './tiers/tier3.mjs';
import { getTier4Tests } from './tiers/tier4.mjs';

function parseArgs(argv) {
  const opts = {
    tier: 'all',
    req: null,
    selfTest: false,
    withRepoChecks: false,
    json: false
  };
  for (const arg of argv) {
    if (arg === '--self-test') opts.selfTest = true;
    else if (arg === '--with-repo-checks') opts.withRepoChecks = true;
    else if (arg === '--json') opts.json = true;
    else if (arg.startsWith('--tier=')) opts.tier = arg.slice('--tier='.length).toLowerCase();
    else if (arg.startsWith('--req=')) opts.req = arg.slice('--req='.length).toUpperCase();
  }
  return opts;
}

async function runWithTimeout(fn, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Test timeout (${timeoutMs}ms): ${label}`)), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function expectNegativeCanary(name, fn) {
  const t0 = Date.now();
  let threw = false;
  try {
    await fn();
  } catch (err) {
    threw = err instanceof RequirementFailure;
    if (!threw) {
      throw new Error(`Canary "${name}" threw unexpected error type (${err.name}): ${err.message}`);
    }
  }
  const elapsed = Date.now() - t0;
  if (!threw) {
    throw new Error(`Canary "${name}" FALSE-PASSED on synthetic broken state!`);
  }
  if (elapsed > 5000) {
    throw new Error(`Canary "${name}" took too long (${elapsed}ms > 5000ms)`);
  }
  return { name, elapsedMs: elapsed };
}

async function runSelfTest({ json = false } = {}) {
  const results = [];
  const log = (...args) => { if (!json) console.log(...args); };
  const record = async (name, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const elapsedMs = Date.now() - t0;
      results.push({ name, pass: true, elapsedMs, detail: detail || '' });
      log(`PASS  [self-test] ${name} (${elapsedMs}ms)${detail ? ` — ${detail}` : ''}`);
    } catch (err) {
      const elapsedMs = Date.now() - t0;
      results.push({ name, pass: false, elapsedMs, error: err?.message || String(err) });
      log(`FAIL  [self-test] ${name} (${elapsedMs}ms) — ${err?.message || err}`);
    }
  };

  let server = null;
  let fixture = null;
  let browser = null;
  let trackedTempDirs = [];

  try {
    await record('1. Ephemeral server & mock upstream fixture isolation + health', async () => {
      fixture = await startMockUpstreamServer();
      server = await startEphemeralServer({ timeoutMs: 45000 });
      trackedTempDirs = [server.tempRoot];

      if (!server.sysInfo?.success) throw new Error('Missing /api/system/info success');
      const dlDir = server.sysInfo.downloadDir || '';
      if (!dlDir.includes('aniflix-e2e-')) {
        throw new Error(`Expected isolated downloadDir, got ${dlDir}`);
      }

      const sub403 = await fetch(`${server.baseUrl}/api/subtitles/proxy?url=${encodeURIComponent(`${fixture.baseUrl}/subs/en.vtt`)}`);
      if (sub403.status !== 403) throw new Error(`Expected SSRF guard 403, got ${sub403.status}`);

      const dl206 = await fetch(`${server.baseUrl}/api/downloads/stream?path=sample.mp4`, {
        headers: { Range: 'bytes=0-63' }
      });
      if (dl206.status !== 206) throw new Error(`Expected 206 Range from /api/downloads/stream, got ${dl206.status}`);

      const proxyM3u8 = await fetch(`${server.baseUrl}/api/proxy?url=${encodeURIComponent(`${fixture.baseUrl}/media/hls/master.m3u8`)}`);
      if (proxyM3u8.status !== 200) throw new Error(`Expected 200 from /api/proxy .m3u8, got ${proxyM3u8.status}`);

      return `server=${server.baseUrl}, fixture=${fixture.baseUrl}`;
    });

    await record('2. CDP browser boot + pure-JS MP4 decode + WebGL2 texImage2D', async () => {
      browser = await launchBrowser({ timeoutMs: 25000 });
      trackedTempDirs.push(browser.userDataDir);

      const page = await browser.newPage();
      try {
        await page.goto(`${server.baseUrl}/`);
        const probe = await page.evaluate(async (mp4Url) => {
          const video = document.createElement('video');
          video.muted = true;
          video.playsInline = true;
          video.crossOrigin = 'anonymous';
          video.src = mp4Url;
          document.body.appendChild(video);

          await new Promise((resolve, reject) => {
            video.onloadeddata = resolve;
            video.onerror = () => reject(new Error(`Video error: ${video.error?.message || video.error?.code}`));
            setTimeout(() => reject(new Error('MP4 load timeout')), 6000);
          });
          await video.play().catch(() => {});
          await new Promise(r => setTimeout(r, 250));

          const canvas = document.createElement('canvas');
          canvas.width = 64;
          canvas.height = 64;
          const gl = canvas.getContext('webgl2');
          if (!gl) throw new Error('WebGL2 unavailable');
          const tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
          const glErr = gl.getError();
          return {
            readyState: video.readyState,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
            duration: video.duration,
            glErr
          };
        }, `${fixture.baseUrl}/media/sample.mp4`);

        if (probe.readyState < 2 || probe.videoWidth < 16 || probe.glErr !== 0) {
          throw new Error(`Unexpected MP4/WebGL2 probe result: ${JSON.stringify(probe)}`);
        }
        return `MP4 ${probe.videoWidth}x${probe.videoHeight}, dur=${probe.duration}s, glErr=${probe.glErr}`;
      } finally {
        await page.close();
      }
    });

    await record('3. fMP4 HLS multi-variant playback in hls.js (levels>=2, FRAG_LOADED, readyState>=2)', async () => {
      const page = await browser.newPage();
      try {
        // Load hls.js from local node_modules bundle via CDP Fetch interception
        const hlsDistPath = path.join(REPO_ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js');
        const hlsCode = fs.readFileSync(hlsDistPath, 'utf8');
        await page.setRequestHandler(async ({ url }) => {
          if (url.endsWith('/__self_test_hls.js')) {
            return { status: 200, headers: { 'Content-Type': 'application/javascript' }, body: hlsCode };
          }
          return null;
        });

        await page.goto(`${server.baseUrl}/`);
        const hlsProbe = await page.evaluate(async (m3u8ProxiedUrl) => {
          await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = '/__self_test_hls.js';
            s.onload = resolve;
            s.onerror = () => reject(new Error('Failed to load hls.min.js'));
            document.head.appendChild(s);
          });
          const video = document.createElement('video');
          video.muted = true;
          video.playsInline = true;
          video.crossOrigin = 'anonymous';
          document.body.appendChild(video);

          const hls = new window.Hls({ enableWorker: true });
          let fragLoaded = 0;
          let manifestLevels = 0;
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`HLS timeout (fragLoaded=${fragLoaded}, rs=${video.readyState})`)), 8000);
            hls.on(window.Hls.Events.MANIFEST_PARSED, (_e, data) => {
              manifestLevels = data.levels?.length || 0;
            });
            hls.on(window.Hls.Events.FRAG_LOADED, () => {
              fragLoaded += 1;
            });
            hls.on(window.Hls.Events.ERROR, (_e, data) => {
              if (data?.fatal) {
                clearTimeout(timer);
                reject(new Error(`HLS fatal: ${data.type}/${data.details}`));
              }
            });
            video.addEventListener('canplay', () => {
              if (fragLoaded >= 1) {
                clearTimeout(timer);
                resolve();
              }
            }, { once: true });
            hls.loadSource(m3u8ProxiedUrl);
            hls.attachMedia(video);
          });

          await video.play().catch(() => {});
          await new Promise(r => setTimeout(r, 200));
          const result = {
            levels: manifestLevels,
            fragLoaded,
            readyState: video.readyState,
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
            bandwidthEstimate: hls.bandwidthEstimate
          };
          hls.destroy();
          return result;
        }, `${server.baseUrl}/api/proxy?url=${encodeURIComponent(`${fixture.baseUrl}/media/hls/master.m3u8`)}`);

        if (hlsProbe.levels < 2 || hlsProbe.fragLoaded < 1 || hlsProbe.readyState < 2) {
          throw new Error(`fMP4 HLS check failed: ${JSON.stringify(hlsProbe)}`);
        }
        return `levels=${hlsProbe.levels}, frags=${hlsProbe.fragLoaded}, rs=${hlsProbe.readyState}`;
      } finally {
        await page.close();
      }
    });

    await record('4. Negative sensitivity canaries fail deterministically (<5s)', async () => {
      const page = await browser.newPage();
      try {
        await page.setRequestHandler(async ({ url }) => {
          if (new URL(url).pathname === '/__canary.html') {
            return {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
              body: `<!doctype html><html><body style="margin:0">
                <header class="app-header" style="position:fixed;top:0;left:0;right:0;height:64px;backdrop-filter:blur(8px)"></header>
                <div role="region" style="position:relative;margin-top:20px;height:36px">
                  <div class="ticker-track">∞ 無限載入</div>
                </div>
                <button>切換線路</button>
              </body></html>`
            };
          }
          return null;
        });
        await page.goto(`${server.baseUrl}/__canary.html`);

        const canaries = [];
        canaries.push(await expectNegativeCanary('infinite-loading', () => assertNoInfiniteLoading(page, 'R3')));
        canaries.push(await expectNegativeCanary('marquee-overlap', () => assertMarqueeBelowHeader(page, 'R7')));
        canaries.push(await expectNegativeCanary('backdrop-blur', () => assertNoBackdropBlurWhenDisabled(page, 'R6')));
        canaries.push(await expectNegativeCanary('duplicate-embed', () => assertNoDuplicateEmbedSourceDropdown(page, 'R4')));
        canaries.push(await expectNegativeCanary('highp-shader', () => {
          assertShaderPrecisionMediumpAndHighpUv([
            '#version 300 es\nprecision highp float;\nin highp vec2 vUV;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(1.0);}',
            '#version 300 es\nprecision highp float;\nin highp vec2 vUV;\nout vec4 fragColor;\nvoid main(){fragColor=vec4(1.0);}'
          ], 'R8');
        }));
        canaries.push(await expectNegativeCanary('missing-cors', () => {
          assertCorsHeaders('R8', new Headers({ 'content-type': 'text/plain' }), 'canary');
        }));

        return `${canaries.length}/6 negative canaries rejected broken fixtures`;
      } finally {
        await page.close();
      }
    });
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.stop().catch(() => {});
    if (fixture) await fixture.stop().catch(() => {});
  }

  await record('5. Clean teardown verification (temp dirs removed)', async () => {
    const lingering = trackedTempDirs.filter(d => fs.existsSync(d));
    if (lingering.length > 0) {
      throw new Error(`Lingering temp dirs after teardown: ${lingering.join(', ')}`);
    }
    return 'zero lingering temp directories';
  });

  const failed = results.filter(r => !r.pass);
  if (json) {
    console.log(JSON.stringify({ mode: 'self-test', total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  } else {
    console.log(`\nSelf-test: ${results.length - failed.length}/${results.length} passed`);
  }
  return failed.length === 0 ? 0 : 1;
}

function runRepoChecks(ephemeralBaseUrl, { json = false } = {}) {
  const checks = [];
  const log = (...args) => { if (!json) console.log(...args); };

  log('\nRunning repo check: scripts/verify-settings-modes.mjs ...');
  const rSettings = spawnSync(process.execPath, ['scripts/verify-settings-modes.mjs'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30000
  });
  checks.push({
    name: 'verify:settings',
    pass: rSettings.status === 0,
    exitCode: rSettings.status,
    output: (rSettings.stdout || '') + (rSettings.stderr || '')
  });
  if (!json) process.stdout.write(rSettings.stdout || '');

  log(`\nRunning repo check: VERIFY_BASE=${ephemeralBaseUrl} scripts/verify-fixes.mjs ...`);
  const rServer = spawnSync(process.execPath, ['scripts/verify-fixes.mjs'], {
    cwd: REPO_ROOT,
    env: { ...process.env, VERIFY_BASE: ephemeralBaseUrl },
    encoding: 'utf8',
    timeout: 60000
  });
  checks.push({
    name: 'verify:server',
    pass: rServer.status === 0,
    exitCode: rServer.status,
    output: (rServer.stdout || '') + (rServer.stderr || '')
  });
  if (!json) process.stdout.write(rServer.stdout || '');

  return checks;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selfTest) {
    process.exitCode = await runSelfTest({ json: opts.json });
    return;
  }

  const allTests = [
    ...getTier1Tests(),
    ...getTier2Tests(),
    ...getTier3Tests(),
    ...getTier4Tests()
  ];

  let selected = allTests.filter((t) => {
    if (opts.tier !== 'all' && String(t.tier) !== opts.tier) return false;
    if (opts.req && !String(t.req).split(',').includes(opts.req)) return false;
    return true;
  });

  if (selected.length === 0) {
    console.error(`No tests matched filters: tier=${opts.tier}, req=${opts.req}`);
    process.exitCode = 1;
    return;
  }

  const perTestTimeoutMs = Number(process.env.E2E_TEST_TIMEOUT_MS || 30000);
  const log = (...args) => { if (!opts.json) console.log(...args); };

  let server = null;
  let fixture = null;
  let browser = null;
  const results = [];
  let repoChecks = [];

  try {
    log('Starting isolated ephemeral server, fixture server, and headless browser...');
    fixture = await startMockUpstreamServer();
    server = await startEphemeralServer({ timeoutMs: 45000 });
    browser = await launchBrowser({ timeoutMs: 25000 });
    log(`Ready: server=${server.baseUrl}, fixture=${fixture.baseUrl}, browser=${path.basename(browser.exePath)}`);

    const ctx = { server, fixture, browser };

    for (const test of selected) {
      const t0 = Date.now();
      try {
        await runWithTimeout(() => test.run(ctx), perTestTimeoutMs, test.id);
        const elapsedMs = Date.now() - t0;
        results.push({ id: test.id, tier: test.tier, req: test.req, name: test.name, pass: true, elapsedMs });
        log(`PASS  [${test.id}] (${test.req}, ${elapsedMs}ms) ${test.name}`);
      } catch (err) {
        const elapsedMs = Date.now() - t0;
        const msg = err?.message || String(err);
        results.push({ id: test.id, tier: test.tier, req: test.req, name: test.name, pass: false, elapsedMs, error: msg });
        log(`FAIL  [${test.id}] (${test.req}, ${elapsedMs}ms) ${test.name}\n      -> ${msg}`);
      }
    }

    if (opts.withRepoChecks) {
      repoChecks = runRepoChecks(server.baseUrl, { json: opts.json });
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.stop().catch(() => {});
    if (fixture) await fixture.stop().catch(() => {});
  }

  const byTier = {};
  const byReq = {};
  for (const r of results) {
    const tk = `Tier ${r.tier}`;
    byTier[tk] = byTier[tk] || { total: 0, passed: 0, failed: 0 };
    byTier[tk].total += 1;
    if (r.pass) byTier[tk].passed += 1;
    else byTier[tk].failed += 1;

    for (const rq of String(r.req).split(',')) {
      byReq[rq] = byReq[rq] || { total: 0, passed: 0, failed: 0 };
      byReq[rq].total += 1;
      if (r.pass) byReq[rq].passed += 1;
      else byReq[rq].failed += 1;
    }
  }

  const failedTests = results.filter(r => !r.pass);
  const failedRepoChecks = repoChecks.filter(c => !c.pass);

  if (opts.json) {
    console.log(JSON.stringify({
      total: results.length,
      passed: results.length - failedTests.length,
      failed: failedTests.length,
      byTier,
      byReq,
      repoChecks,
      results
    }, null, 2));
  } else {
    console.log('\n=== E2E Summary ===');
    console.log(`Total: ${results.length - failedTests.length}/${results.length} passed (${failedTests.length} failed)`);
    console.log('By Tier:', JSON.stringify(byTier));
    console.log('By Req :', JSON.stringify(byReq));
    if (repoChecks.length > 0) {
      console.log('Repo Checks:', repoChecks.map(c => `${c.name}=${c.pass ? 'PASS' : 'FAIL'}`).join(', '));
    }
  }

  process.exitCode = (failedTests.length === 0 && failedRepoChecks.length === 0) ? 0 : 1;
}

main().catch((err) => {
  console.error('Fatal E2E runner error:', err);
  process.exitCode = 1;
});

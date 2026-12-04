// scripts/e2e/tiers/tier4.mjs
// Tier 4: Real-World Application Scenarios (6 multi-step end-to-end user journeys)

import fs from 'node:fs';
import path from 'node:path';
import {
  failReq,
  assertCorsHeaders,
  assertNoInfiniteLoading,
  assertMarqueeBelowHeader,
  assertNoBackdropBlurWhenDisabled,
  assertMarqueePlayState,
  waitForAppBoot,
  openPlayerFromHero,
  waitForVideoReady,
  enableFsrPreset,
  openSubtitleMenu,
  selectSubtitleTrackByLabel,
  assertSubtitleCueVisibleAboveCanvas,
  assertNoDuplicateEmbedSourceDropdown,
  openDebugPanel,
  readDebugPanelStats,
  switchSourceFromBottomBar,
  assertShaderPrecisionMediumpAndHighpUv
} from '../lib/assertions.mjs';
import { createCdpApiRouter } from '../fixtures/mockUpstreamServer.mjs';
import { SUBTITLE_FIXTURES } from '../fixtures/mediaFixtures.mjs';

async function withPage(ctx, opts, fn) {
  const page = await ctx.browser.newPage({ viewport: opts?.viewport || { width: 1280, height: 800 } });
  try {
    if (opts?.desktopShell) {
      await page.emulateDesktopShell(opts.desktopShell, opts.desktopSettings || {});
    }
    if (opts?.ios) {
      await page.emulateIOS();
    }
    if (opts?.spies) {
      await page.injectWebGlAndRvfcSpies(opts.spies === true ? {} : opts.spies);
    }
    const localSeed = { aniflix_lang: 'zh-TW', ...(opts?.local || {}) };
    await page.seedStorage({ local: localSeed, session: opts?.session || {} });
    await page.setRequestHandler(
      createCdpApiRouter({
        fixtureBaseUrl: ctx.fixture.baseUrl,
        onStreamRequest: opts?.onStreamRequest || null,
        onRouteStatusOverride: opts?.onRouteStatusOverride || null
      })
    );
    return await fn(page);
  } finally {
    await page.close();
  }
}

export function getTier4Tests() {
  return [
    {
      id: 'T4-01',
      tier: 4,
      req: 'R1,R2,R3,R6,R7',
      name: 'Web Browsing -> Search -> DetailModal -> Playback + FSR (高) + Multi-Source Subtitles + Timeline Scrub',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoInfiniteLoading(page, 'R3');
        await assertNoBackdropBlurWhenDisabled(page, 'R6');
        await assertMarqueeBelowHeader(page, 'R7');

        // Search via navbar search button/input
        await page.evaluate(() => {
          const icon = document.querySelector('header.app-header svg');
          const searchContainer = document.querySelector('header.app-header div.cursor-pointer');
          searchContainer?.querySelector('svg')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        await page.waitForSelector('#navbar-search-input');
        await page.evaluate(() => {
          const inp = document.querySelector('#navbar-search-input');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(inp, 'Frieren');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.waitForFunction(() => (document.body.innerText || '').includes('Frieren'), { timeoutMs: 6000 });

        // Open DetailModal from search card, then play Ep 1
        await page.clickByText(/Frieren/, { selector: 'button, h3' });
        await page.clickByText(/立即觀看|第 1 集|Play Ep 1/, { timeoutMs: 8000 });
        await waitForVideoReady(page);

        await enableFsrPreset(page, '高');
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');

        // Switch to Traditional Chinese track and scrub to t=2.3s
        await selectSubtitleTrackByLabel(page, /繁體中文/);
        await page.evaluate(() => {
          const v = document.querySelector('video');
          if (v) { v.pause(); v.currentTime = 2.3; v.dispatchEvent(new Event('seeked')); }
        });
        await assertSubtitleCueVisibleAboveCanvas(page, /繁體中文第二段字幕內容/, 'R2');

        if (page.pageErrors.length > 0) {
          failReq('R1', 'Uncaught page errors during T4-01 browsing-to-playback journey', { errors: page.pageErrors });
        }
      })
    },
    {
      id: 'T4-02',
      tier: 4,
      req: 'R6,R7',
      name: 'Desktop Shell (Electron) Layout, Marquee Click Pause, & Settings Persistence Across Reload',
      run: (ctx) => withPage(ctx, { desktopShell: 'win32' }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const geom = await assertMarqueeBelowHeader(page, 'R7');
        if (!geom.titlebarRect || Math.abs(geom.titlebarRect.height - 34) > 1) {
          failReq('R7', 'Missing 34px .desktop-titlebar in Desktop Shell', geom);
        }
        await assertMarqueePlayState(page, 'running', 'R6');

        // Click airing anime in marquee -> DetailModal opens -> marquee pauses
        await page.clickSelector('[role="region"] button');
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'paused', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'paused', 'R6');

        // Close modal -> marquee resumes
        await page.evaluate(() => {
          const modal = [...document.querySelectorAll('[role="dialog"], .fixed.inset-0')].pop();
          const closeBtn = modal && [...modal.querySelectorAll('button')].find(b => b.querySelector('svg'));
          closeBtn?.click();
        });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'running', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'running', 'R6');

        // Toggle desktop setting via preload bridge and verify persistence across reload
        await page.evaluate(async () => {
          await window.aniflixDesktop.settings.set({ enableFsrUpscaling: true, fsrSharpness: 0.8 });
        });
        await page.reload();
        await page.waitForSelector('header.app-header');
        const persisted = await page.evaluate(async () => {
          const res = await window.aniflixDesktop.settings.get();
          return res?.settings || {};
        });
        if (!persisted.enableFsrUpscaling) {
          failReq('R6', 'Desktop shell settings did not persist across reload', persisted);
        }
      })
    },
    {
      id: 'T4-03',
      tier: 4,
      req: 'R1,R2,R8',
      name: 'iOS Safari Emulation: .m3u8 CORS/CORP + playsInline + FSR mediump/rVFC + Frames Advance + Subtitles Visible',
      run: (ctx) => withPage(ctx, {
        ios: true,
        spies: true,
        local: { aniflix_lang: 'en' }
      }, async (page) => {
        const m3u8Proxy = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`);
        assertCorsHeaders('R8', m3u8Proxy.headers, 'iOS .m3u8 /api/proxy');

        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);

        const playsInline = await page.evaluate(() => Boolean(document.querySelector('video')?.playsInline));
        if (!playsInline) failReq('R8', 'iOS <video> must have playsInline=true');

        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);

        const shaders = await page.evaluate(() => window.__e2eShaders || []);
        assertShaderPrecisionMediumpAndHighpUv(shaders, 'R8');

        const playback = await page.evaluate(async () => {
          const v = document.querySelector('video');
          if (!v) return null;
          if (v.paused) await v.play().catch(() => {});
          const t0 = v.currentTime;
          const rvfc0 = window.__e2eRvfcCount || 0;
          await new Promise(r => setTimeout(r, 650));
          return {
            opacity: getComputedStyle(v).opacity,
            t0,
            t1: v.currentTime,
            rvfcDelta: (window.__e2eRvfcCount || 0) - rvfc0,
            texErrors: window.__e2eTexImageErrors || []
          };
        });
        if (!playback || parseFloat(playback.opacity) === 0 || playback.t1 <= playback.t0 || playback.rvfcDelta < 1 || playback.texErrors.length > 0) {
          failReq('R8', 'iOS FSR frame progression / WebGL texture upload failed', playback);
        }
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },
    {
      id: 'T4-04',
      tier: 4,
      req: 'R2,R4',
      name: 'Embed Mode Source Switching Recovery: Auto -> webembed (single bar) -> Miruro HLS + VTT Subtitles',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: (body) => {
          if (body.source === 'allanime') {
            return {
              success: true,
              data: {
                activeSource: 'allanime',
                type: 'hls',
                streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
                proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
                subtitles: [{ lang: 'English', url: `${ctx.fixture.baseUrl}/subs/en.vtt`, default: true }]
              }
            };
          }
          return {
            success: true,
            data: { activeSource: 'webembed', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
          };
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        await switchSourceFromBottomBar(page, /Miruro/);
        await waitForVideoReady(page);
        await page.waitForFunction(() => !document.querySelector('iframe'), { timeoutMs: 5000 });
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R2');
      })
    },
    {
      id: 'T4-05',
      tier: 4,
      req: 'R2,R5',
      name: 'Auto Failover MP4 (Ep 1) -> HLS Multi-Level (Ep 2) with Live AniFlix Debug Telemetry',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: (body) => {
          if (Number(body.episode) >= 2) {
            return {
              success: true,
              data: {
                activeSource: 'hianime',
                type: 'hls',
                streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
                proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
                subtitles: [{ lang: 'English HLS', url: `${ctx.fixture.baseUrl}/subs/en.vtt`, default: true }]
              }
            };
          }
          return {
            success: true,
            data: {
              activeSource: 'anime1',
              type: 'mp4',
              isMp4: true,
              streamUrl: `${ctx.fixture.baseUrl}/media/sample.mp4`,
              proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/sample.mp4`)}`,
              subtitles: [{ lang: '繁體中文 MP4', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt`, default: true }],
              proxiedSubtitles: []
            }
          };
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 700));
        const ep1Stats = await readDebugPanelStats(page);
        if (!ep1Stats || ep1Stats.hlsLevel === '—' || /^0 tracks/i.test(ep1Stats.subtitles || '')) {
          failReq('R5', 'Ep 1 MP4 Auto Failover missing telemetry or subtitles', ep1Stats);
        }

        // Switch to Ep 2 (HLS multi-level)
        await page.clickSelector('button[title*="Next Episode"], button[title*="下一集"]');
        await page.waitForFunction(() => (document.body.innerText || '').includes('Ep 2'), { timeoutMs: 8000 });
        await waitForVideoReady(page);
        await new Promise(r => setTimeout(r, 800));
        const ep2Stats = await readDebugPanelStats(page);
        if (!ep2Stats || ep2Stats.hlsLevel === '—' || ep2Stats.hlsBandwidth === '—' || !ep2Stats.subtitles || /^0 tracks/i.test(ep2Stats.subtitles)) {
          failReq('R5', 'Ep 2 HLS Auto Failover failed to update live Debug telemetry', ep2Stats);
        }
      })
    },
    {
      id: 'T4-06',
      tier: 4,
      req: 'R1,R2,R8',
      name: 'Local Downloaded File (/api/downloads/stream?path=sample.mp4) + Imported .ass Subtitle + FSR ON',
      run: (ctx) => withPage(ctx, { spies: true, local: { aniflix_lang: 'en' } }, async (page) => {
        const dlRes = await fetch(`${ctx.server.baseUrl}/api/downloads/stream?path=sample.mp4`, {
          headers: { Range: 'bytes=0-255' }
        });
        assertCorsHeaders('R8', dlRes.headers, '/api/downloads/stream');

        const tmpAss = path.join(ctx.server.tempRoot, 'local-e2e.ass');
        fs.writeFileSync(tmpAss, SUBTITLE_FIXTURES.sampleAss, 'utf8');

        await waitForAppBoot(page, ctx.server.baseUrl);
        // Open DownloadManager -> DownloadedFilesModal -> Play sample.mp4
        await page.clickSelector('button[title*="Download Manager"]');
        await page.clickSelector('button[title*="瀏覽已下載影片"], button[title*="Open Downloads Folder"]', { timeoutMs: 6000 });
        await page.waitForFunction(() => (document.body.innerText || '').includes('sample.mp4'), { timeoutMs: 6000 });
        await page.clickSelector('button[title*="Play Stream"], button[title*="在播放器中播放"]');

        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await openSubtitleMenu(page);
        await page.setFileInputFiles('#player-subtitle-file-input', tmpAss);
        await page.evaluate(() => {
          const v = document.querySelector('video');
          if (v) { v.pause(); v.currentTime = 1.0; v.dispatchEvent(new Event('seeked')); }
        });
        await assertSubtitleCueVisibleAboveCanvas(page, /ASS Clean Dialogue Line/, 'R1');

        const texErrs = await page.evaluate(() => window.__e2eTexImageErrors || []);
        if (texErrs.length > 0) {
          failReq('R8', 'WebGL2 texSubImage2D failed on local /api/downloads/stream', { texErrs });
        }
      })
    }
  ];
}

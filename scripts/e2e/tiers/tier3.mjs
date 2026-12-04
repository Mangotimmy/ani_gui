// scripts/e2e/tiers/tier3.mjs
// Tier 3: Cross-Feature Combinations (10 pairwise combinatorial tests)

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
  selectSubtitleTrackByLabel,
  assertSubtitleCueVisibleAboveCanvas,
  assertNoDuplicateEmbedSourceDropdown,
  openDebugPanel,
  readDebugPanelStats,
  switchSourceFromBottomBar,
  assertShaderPrecisionMediumpAndHighpUv
} from '../lib/assertions.mjs';
import { createCdpApiRouter } from '../fixtures/mockUpstreamServer.mjs';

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

export function getTier3Tests() {
  return [
    {
      id: 'T3-01',
      tier: 3,
      req: 'R1,R2',
      name: 'R1+R2: Miruro stream + external .ass subtitle + FSR (高) renders overlapping ASS cues above canvas',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [{ lang: 'English ASS', url: `${ctx.fixture.baseUrl}/subs/sample.ass`, format: 'ass', default: true }]
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '高');
        await selectSubtitleTrackByLabel(page, /English ASS/);
        await page.evaluate(() => {
          const v = document.querySelector('video');
          if (v) { v.pause(); v.currentTime = 1.0; v.dispatchEvent(new Event('seeked')); }
        });
        await assertSubtitleCueVisibleAboveCanvas(page, /ASS Clean Dialogue Line/, 'R1');
        await assertSubtitleCueVisibleAboveCanvas(page, /ASS Simultaneous Sign Text/, 'R1');
      })
    },
    {
      id: 'T3-02',
      tier: 3,
      req: 'R1,R8',
      name: 'R1+R8: iOS Safari UA + rVFC + mediump shaders + FSR ON + 字幕: 開 advances frames and keeps cues visible',
      run: (ctx) => withPage(ctx, {
        ios: true,
        spies: true,
        local: { aniflix_lang: 'en' }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);

        const shaders = await page.evaluate(() => window.__e2eShaders || []);
        assertShaderPrecisionMediumpAndHighpUv(shaders, 'R8');

        const prog = await page.evaluate(async () => {
          const v = document.querySelector('video');
          if (!v) return null;
          if (v.paused) await v.play().catch(() => {});
          const t0 = v.currentTime;
          const rvfc0 = window.__e2eRvfcCount || 0;
          await new Promise(r => setTimeout(r, 600));
          return {
            opacity: getComputedStyle(v).opacity,
            t0,
            t1: v.currentTime,
            rvfcDelta: (window.__e2eRvfcCount || 0) - rvfc0
          };
        });
        if (!prog || parseFloat(prog.opacity) === 0 || prog.t1 <= prog.t0 || prog.rvfcDelta < 1) {
          failReq('R8', 'iOS FSR frame pacing/visibility check failed', prog);
        }
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },
    {
      id: 'T3-03',
      tier: 3,
      req: 'R2,R5',
      name: 'R2+R5: Auto Failover resolving to Miruro with proxiedSubtitles: [] renders cues AND populates Debug',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [{ lang: 'English', url: `${ctx.fixture.baseUrl}/subs/en.vtt`, default: true }],
            proxiedSubtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R2');
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 600));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || /^0 tracks/i.test(stats.subtitles || '')) {
          failReq('R5', 'Debug panel failed to populate tracks/HLS telemetry', stats);
        }
      })
    },
    {
      id: 'T3-04',
      tier: 3,
      req: 'R3,R6,R7',
      name: 'R3+R6+R7: Main page Web Desktop (1280x800) zero infinite carousels, zero blur, marquee below header & pauses offscreen',
      run: (ctx) => withPage(ctx, { viewport: { width: 1280, height: 600 } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoInfiniteLoading(page, 'R3');
        await assertNoBackdropBlurWhenDisabled(page, 'R6');
        await assertMarqueeBelowHeader(page, 'R7');
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.evaluate(() => window.scrollTo(0, 700));
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'paused', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'paused', 'R6');
      })
    },
    {
      id: 'T3-05',
      tier: 3,
      req: 'R4,R5',
      name: 'R4+R5: Start in webembed (no duplicate 切換線路) -> switch to auto -> Debug populates live telemetry',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: (body) => {
          if (body.source === 'auto' && body.episode === 1 && !globalThis.__t305Switched) {
            // First load returns webembed fallback
            return {
              success: true,
              data: { activeSource: 'webembed', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
            };
          }
          return {
            success: true,
            data: {
              activeSource: 'hianime',
              type: 'hls',
              streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
              proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
              subtitles: [{ lang: '繁體中文', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt` }]
            }
          };
        }
      }, async (page) => {
        // Use per-test local closure instead of globalThis
        let callCount = 0;
        await page.setRequestHandler(createCdpApiRouter({
          fixtureBaseUrl: ctx.fixture.baseUrl,
          onStreamRequest: () => {
            callCount += 1;
            if (callCount === 1) {
              return {
                success: true,
                data: { activeSource: 'webembed', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
              };
            }
            return {
              success: true,
              data: {
                activeSource: 'hianime',
                type: 'hls',
                streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
                proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
                subtitles: [{ lang: '繁體中文', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt` }]
              }
            };
          }
        }));
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        await switchSourceFromBottomBar(page, /HiAnime/);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 700));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || stats.hlsBandwidth === '—' || /^0 tracks/i.test(stats.subtitles || '')) {
          failReq('R5', 'Debug telemetry not populated after switching from webembed to HLS', stats);
        }
      })
    },
    {
      id: 'T3-06',
      tier: 3,
      req: 'R6,R7',
      name: 'R6+R7: Desktop shell (34px titlebar) marquee sits below header, pauses when DetailModal opens, resumes on close',
      run: (ctx) => withPage(ctx, { desktopShell: 'win32' }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueeBelowHeader(page, 'R7');
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.clickByText(/詳細資訊|詳細情報|More Info/);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'paused', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'paused', 'R6');
        await page.evaluate(() => {
          const btns = [...document.querySelectorAll('button')];
          const closeBtn = btns.find(b => b.querySelector('svg') && b.closest('.fixed'));
          closeBtn?.click();
        });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'running', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'running', 'R6');
      })
    },
    {
      id: 'T3-07',
      tier: 3,
      req: 'R2,R8',
      name: 'R2+R8: Cross-origin .m3u8 + external .srt subtitle + WebGL2 FSR both emit CORS headers & render cleanly',
      run: (ctx) => withPage(ctx, {
        spies: true,
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [{ lang: 'English SRT', url: `${ctx.fixture.baseUrl}/subs/sample.srt`, format: 'srt' }]
          }
        })
      }, async (page) => {
        const m3u8Res = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`);
        assertCorsHeaders('R8', m3u8Res.headers, 'proxy .m3u8');
        const srtRes = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/subs/sample.srt`)}`);
        assertCorsHeaders('R8', srtRes.headers, 'proxy .srt');

        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English SRT/);
        await assertSubtitleCueVisibleAboveCanvas(page, /SRT Converted Cue/, 'R2');
        const texErrs = await page.evaluate(() => window.__e2eTexImageErrors || []);
        if (texErrs.length > 0) failReq('R8', 'WebGL2 texSubImage2D threw error', { texErrs });
      })
    },
    {
      id: 'T3-08',
      tier: 3,
      req: 'R1,R2',
      name: 'R1+R2+Settings Persistence: FSR (高), subtitleFontSize=26, zh-TW persist across reload and render above canvas',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await fetch(`${ctx.server.baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enableFsrUpscaling: true,
            fsrSharpness: 0.8,
            subtitleFontSize: 26,
            defaultSubtitleLang: 'zh-TW'
          })
        });
        try {
          await waitForAppBoot(page, ctx.server.baseUrl);
          await page.reload();
          await page.waitForSelector('h1');
          await openPlayerFromHero(page);
          await waitForVideoReady(page);
          await page.waitForFunction(() => {
            const btn = [...document.querySelectorAll('button')].find(b => /FSR ON|FSR Lite/.test(b.innerText || ''));
            return Boolean(btn);
          }, { timeoutMs: 8000, label: 'Persisted FSR ON active after reload' });
          const cueInfo = await assertSubtitleCueVisibleAboveCanvas(page, /繁體中文/, 'R1');
          if (cueInfo.fontSize !== '26px') {
            failReq('R2', 'Persisted subtitleFontSize=26px did not apply after reload', cueInfo);
          }
        } finally {
          await fetch(`${ctx.server.baseUrl}/api/settings/reset`, { method: 'POST' }).catch(() => {});
        }
      })
    },
    {
      id: 'T3-09',
      tier: 3,
      req: 'R3,R4,R6',
      name: 'R3+R4+R6: Home (no infinite) -> DetailModal (marquee pauses) -> webembed (single source bar) -> close (marquee resumes)',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: { activeSource: 'webembed', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoInfiniteLoading(page, 'R3');
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.clickByText(/詳細資訊|詳細情報|More Info/);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'paused', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'paused', 'R6');
        await page.clickByText(/立即觀看|第 1 集|Play Ep 1/, { timeoutMs: 6000 });
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        await assertMarqueePlayState(page, 'paused', 'R6');
        await page.clickSelector('button[title="關閉播放器"]');
        await page.waitForFunction(() => !document.querySelector('iframe'), { timeoutMs: 5000 });
        // Close DetailModal if still open
        await page.evaluate(() => {
          const dialogClose = document.querySelector('[role="dialog"] button');
          if (dialogClose) dialogClose.click();
        });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.ticker-track')).animationPlayState === 'running', { timeoutMs: 4000 }).catch(() => {});
        await assertMarqueePlayState(page, 'running', 'R6');
      })
    },
    {
      id: 'T3-10',
      tier: 3,
      req: 'R5,R7,R8',
      name: 'R5+R7+R8: Desktop shell + mobile width (390x844) -> marquee below header, playsInline=true, Debug populated, zero overflow',
      run: (ctx) => withPage(ctx, {
        desktopShell: 'win32',
        viewport: { width: 390, height: 844, mobile: true }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const m = await assertMarqueeBelowHeader(page, 'R7');
        if (m.scrollWidth > m.innerWidth) failReq('R7', 'Horizontal overflow on 390px desktop-shell', m);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        const playsInline = await page.evaluate(() => Boolean(document.querySelector('video')?.playsInline));
        if (!playsInline) failReq('R8', 'Expected playsInline=true on mobile player');
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 700));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || /^0 tracks/i.test(stats.subtitles || '')) {
          failReq('R5', 'Debug stats missing on 390x844 desktop-shell player', stats);
        }
      })
    }
  ];
}

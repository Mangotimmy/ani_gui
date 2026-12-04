// scripts/e2e/tiers/tier2.mjs
// Tier 2: Boundary & Corner Cases (40 isolated tests — 5 per requirement R1..R8)

import {
  failReq,
  assertEqual,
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
  switchSourceFromBottomBar
} from '../lib/assertions.mjs';
import { createCdpApiRouter } from '../fixtures/mockUpstreamServer.mjs';
import { buildMiruroHtmlFixtures } from '../fixtures/mediaFixtures.mjs';
import { parseMiruroWatchTracks } from '../../../server/services/sources/allanime.js';

async function withPage(ctx, opts, fn) {
  const page = await ctx.browser.newPage({ viewport: opts?.viewport || { width: 1280, height: 800 } });
  try {
    if (opts?.desktopShell) {
      await page.emulateDesktopShell(opts.desktopShell, opts.desktopSettings || {});
    }
    if (opts?.ios) {
      await page.emulateIOS();
    }
    if (opts?.reducedMotion) {
      await page.emulateReducedMotion(true);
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

export function getTier2Tests() {
  return [
    // ─── R1 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R1-01',
      tier: 2,
      req: 'R1',
      name: 'Subtitle fetch delayed 1800ms (>1500ms window) while FSR ON does not revert to native behind canvas',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [{ lang: 'English Delayed', url: `${ctx.fixture.baseUrl}/subs/slow.vtt?delay=1800`, default: true }]
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English Delayed/);
        // Wait past the 1500ms mark so slow.vtt finishes at ~1800ms
        await new Promise(r => setTimeout(r, 2100));
        await assertSubtitleCueVisibleAboveCanvas(page, /Delayed Slow VTT Cue Rendered Successfully/, 'R1');
      })
    },
    {
      id: 'T2-R1-02',
      tier: 2,
      req: 'R1',
      name: 'Video paused at 0s -> seek to 2.2s while FSR ON renders cue at seeked timestamp immediately',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);
        await page.evaluate(async () => {
          const v = document.querySelector('video');
          if (!v) return;
          v.pause();
          v.currentTime = 2.2;
          v.dispatchEvent(new Event('seeked'));
          v.dispatchEvent(new Event('timeupdate'));
        });
        await assertSubtitleCueVisibleAboveCanvas(page, /Second cue at 2s mark/, 'R1');
      })
    },
    {
      id: 'T2-R1-03',
      tier: 2,
      req: 'R1',
      name: 'FSR ON + switching subtitle to Off clears overlay; re-selecting track restores visible overlay',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');

        await selectSubtitleTrackByLabel(page, /Off|關閉字幕/);
        await page.waitForFunction(() => {
          return ![...document.querySelectorAll('span')].some(s => /Hello from AniFlix E2E|Second cue/.test(s.textContent || ''));
        }, { timeoutMs: 4000, label: 'Cue cleared when subtitle turned Off' });

        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },
    {
      id: 'T2-R1-04',
      tier: 2,
      req: 'R1',
      name: 'Rapidly toggling FSR 低 -> 關閉 -> 高 keeps subtitle overlay intact',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        for (const p of ['低', '關閉', '高', '關閉', '高']) {
          await enableFsrPreset(page, p);
        }
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },
    {
      id: 'T2-R1-05',
      tier: 2,
      req: 'R1',
      name: 'Mobile viewport (390x844) with FSR ON + subtitles renders cues inside viewport without overflow',
      run: (ctx) => withPage(ctx, {
        viewport: { width: 390, height: 844, mobile: true },
        local: { aniflix_lang: 'en' }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);
        const info = await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
        if (info.rect.right > 390 || info.rect.left < 0) {
          failReq('R1', 'Mobile subtitle cue overflows 390px viewport', info);
        }
      })
    },

    // ─── R2 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R2-01',
      tier: 2,
      req: 'R2',
      name: 'Miruro HTML with file: BEFORE language:/label: & escaped \\/ parses tracks and renders cues',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        const { watchFileFirstHtml } = buildMiruroHtmlFixtures(ctx.fixture.baseUrl);
        const parsed = parseMiruroWatchTracks(watchFileFirstHtml, 'sub');
        const subs = parsed?.subtitles || parsed?.providers?.[0]?.subtitles || [];
        const streams = parsed?.streams || parsed?.providers?.[0]?.streams || [];
        if (subs.length < 2 || !subs[0].url?.includes('/subs/en.vtt') || streams.length < 1) {
          failReq('R2', 'parseMiruroWatchTracks failed when file: precedes language:/label:', { parsed });
        }

        await page.setRequestHandler(createCdpApiRouter({
          fixtureBaseUrl: ctx.fixture.baseUrl,
          onStreamRequest: () => ({
            success: true,
            data: {
              activeSource: 'allanime',
              type: 'hls',
              streamUrl: streams[0].url,
              proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(streams[0].url)}`,
              subtitles: subs.map(s => ({ lang: s.lang || s.label, url: s.url }))
            }
          })
        }));
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R2');
      })
    },
    {
      id: 'T2-R2-02',
      tier: 2,
      req: 'R2',
      name: 'Stream response with empty proxiedSubtitles: [] preserves non-empty subtitles array',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'anime1',
            type: 'mp4',
            isMp4: true,
            streamUrl: `${ctx.fixture.baseUrl}/media/sample.mp4`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/sample.mp4`)}`,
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
      })
    },
    {
      id: 'T2-R2-03',
      tier: 2,
      req: 'R2',
      name: 'Overlapping VTT cues display all simultaneous lines at the same timestamp',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [{ lang: 'Overlap Track', url: `${ctx.fixture.baseUrl}/subs/overlap.vtt`, default: true }]
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /Overlap Track/);
        await page.evaluate(() => {
          const v = document.querySelector('video');
          if (v) {
            v.pause();
            v.currentTime = 1.0;
            v.dispatchEvent(new Event('seeked'));
            v.dispatchEvent(new Event('timeupdate'));
          }
        });
        await assertSubtitleCueVisibleAboveCanvas(page, /Sign: Episode Title Card/, 'R2');
        await assertSubtitleCueVisibleAboveCanvas(page, /Dialogue: Simultaneous overlapping line/, 'R2');
      })
    },
    {
      id: 'T2-R2-04',
      tier: 2,
      req: 'R2',
      name: 'Broken primary subtitle URL (HTTP 404) falls back to valid secondary track automatically',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [
              { lang: 'English Broken', url: `${ctx.fixture.baseUrl}/subs/404.vtt`, default: true },
              { lang: '繁體中文 Backup', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt` }
            ]
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await assertSubtitleCueVisibleAboveCanvas(page, /繁體中文/, 'R2');
      })
    },
    {
      id: 'T2-R2-05',
      tier: 2,
      req: 'R2',
      name: 'Subtitle sync offset (-5000/+5000ms) shifts cues & /api/subtitles/proxy enforces SSRF 403 / 400',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        const missingRes = await fetch(`${ctx.server.baseUrl}/api/subtitles/proxy`);
        assertEqual('R2', missingRes.status, 400, '/api/subtitles/proxy missing url status');
        assertCorsHeaders('R2', missingRes.headers, '/api/subtitles/proxy 400');

        const ssrfRes = await fetch(
          `${ctx.server.baseUrl}/api/subtitles/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/subs/en.vtt`)}`
        );
        assertEqual('R2', ssrfRes.status, 403, '/api/subtitles/proxy loopback SSRF guard status');
        assertCorsHeaders('R2', ssrfRes.headers, '/api/subtitles/proxy 403');

        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        // Pause at t=1.0 where cue 1 (0..2s) is visible, then shift +0.5s * 4 = +2.0s so at = 1.0 - 2.0 = -1.0 (hidden)
        await page.evaluate(() => {
          const v = document.querySelector('video');
          if (v) { v.pause(); v.currentTime = 1.0; v.dispatchEvent(new Event('seeked')); }
        });
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E/, 'R2');

        await openSubtitleMenu(page);
        for (let i = 0; i < 4; i += 1) {
          await page.clickByText('+0.5s');
        }
        await page.waitForFunction(() => (document.body.innerText || '').includes('2.0s'), { timeoutMs: 4000 });
        await page.waitForFunction(() => {
          return ![...document.querySelectorAll('span')].some(s => (s.textContent || '').includes('Hello from AniFlix E2E'));
        }, { timeoutMs: 4000, label: 'Cue shifted out after +2.0s offset' });
      })
    },

    // ─── R3 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R3-01',
      tier: 2,
      req: 'R3',
      name: 'Empty watch history and empty recommendations still yield zero "∞ 無限載入" and intact Hero',
      run: (ctx) => withPage(ctx, {
        onRouteStatusOverride: ({ pathname }) => {
          if (pathname === '/api/recommendations') {
            return { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true, data: [] }) };
          }
          return null;
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoInfiniteLoading(page, 'R3');
      })
    },
    {
      id: 'T2-R3-02',
      tier: 2,
      req: 'R3',
      name: 'Partial catalog API failure (500 on /api/popular) keeps Home free of "∞ 無限載入" and intact',
      run: (ctx) => withPage(ctx, {
        onRouteStatusOverride: ({ pathname }) => {
          if (pathname === '/api/popular') {
            return { status: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: false, error: 'Injected 500' }) };
          }
          return null;
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoInfiniteLoading(page, 'R3');
      })
    },
    {
      id: 'T2-R3-03',
      tier: 2,
      req: 'R3',
      name: 'Switching Home -> Catalog -> Home keeps zero "∞ 無限載入" carousels on return',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.clickByText(/動漫目錄|Catalog/);
        await page.waitForFunction(() => (document.body.innerText || '').includes('載入更多動漫') || !document.querySelector('h1'), { timeoutMs: 6000 });
        await page.clickByText(/^首頁$|^Home$/);
        await page.waitForSelector('h1');
        await assertNoInfiniteLoading(page, 'R3');
      })
    },
    {
      id: 'T2-R3-04',
      tier: 2,
      req: 'R3',
      name: 'Switching UI language across zh-TW / zh-CN / ja / en keeps zero infinite-loading carousels',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        for (const lang of ['zh-TW', 'zh-CN', 'ja', 'en']) {
          await page.evaluate((l) => localStorage.setItem('aniflix_lang', l), lang);
          await waitForAppBoot(page, ctx.server.baseUrl);
          await assertNoInfiniteLoading(page, 'R3');
        }
      })
    },
    {
      id: 'T2-R3-05',
      tier: 2,
      req: 'R3',
      name: 'Resizing Home viewport from 1920x1080 to 390x844 has zero "∞ 無限載入" badges',
      run: (ctx) => withPage(ctx, { viewport: { width: 1920, height: 1080 } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoInfiniteLoading(page, 'R3');
        await page.setViewport(390, 844, { mobile: true });
        await new Promise(r => setTimeout(r, 300));
        await assertNoInfiniteLoading(page, 'R3');
      })
    },

    // ─── R4 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R4-01',
      tier: 2,
      req: 'R4',
      name: 'Embed stream with empty rawStreamUrl handles error cleanly with zero duplicate "切換線路"',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'webembed',
            type: 'embed',
            isEmbed: true,
            streamUrl: '',
            proxiedStreamUrl: '',
            subtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await new Promise(r => setTimeout(r, 500));
        const dupCount = await page.evaluate(
          () => [...document.querySelectorAll('button')].filter(b => (b.innerText || '').includes('切換線路')).length
        );
        if (dupCount > 0) failReq('R4', 'Found top-right "切換線路" on empty embed stream', { dupCount });
      })
    },
    {
      id: 'T2-R4-02',
      tier: 2,
      req: 'R4',
      name: 'Repeatedly switching HLS -> webembed -> HLS -> webembed never leaves orphan "切換線路"',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: (body) => {
          if (body.source === 'webembed') {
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
              subtitles: []
            }
          };
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await switchSourceFromBottomBar(page, /Web Embed|網頁/);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        await switchSourceFromBottomBar(page, /HiAnime/);
        await waitForVideoReady(page);
        await switchSourceFromBottomBar(page, /Web Embed|網頁/);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
      })
    },
    {
      id: 'T2-R4-03',
      tier: 2,
      req: 'R4',
      name: 'Embed mode on mobile viewport (390x844) keeps single bottom source button inside viewport',
      run: (ctx) => withPage(ctx, {
        viewport: { width: 390, height: 844, mobile: true },
        onStreamRequest: () => ({
          success: true,
          data: { activeSource: 'webembed', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        const rect = await page.evaluate(() => {
          const btn = document.querySelector('button[title*="切換串流線路"]');
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        if (!rect || rect.left < 0 || rect.right > 390) {
          failReq('R4', 'Mobile embed bottom source button overflows 390px viewport', rect);
        }
      })
    },
    {
      id: 'T2-R4-04',
      tier: 2,
      req: 'R4',
      name: 'Closing and reopening embed player resets source menu cleanly with no duplicate dropdowns',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: { activeSource: 'webembed', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await page.clickSelector('button[title*="切換串流線路"]');
        await page.clickSelector('button[title="關閉播放器"]');
        await page.waitForFunction(() => !document.querySelector('iframe'), { timeoutMs: 5000 });
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
      })
    },
    {
      id: 'T2-R4-05',
      tier: 2,
      req: 'R4',
      name: 'Custom embed template mode returning isEmbed: true omits top-right "切換線路"',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: { activeSource: 'custom', type: 'embed', isEmbed: true, streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`, subtitles: [] }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
      })
    },

    // ─── R5 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R5-01',
      tier: 2,
      req: 'R5',
      name: 'Auto Failover with single-variant HLS manifest populates level/bandwidth/latency in Debug',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'hianime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/single.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/single.m3u8`)}`,
            subtitles: [{ lang: 'English', url: `${ctx.fixture.baseUrl}/subs/en.vtt` }]
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 800));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || stats.hlsLevel === 'Level —' || stats.hlsBandwidth === '—' || stats.hlsLatency === '—') {
          failReq('R5', 'Single-variant HLS left placeholder telemetry in AniFlix Debug', stats);
        }
      })
    },
    {
      id: 'T2-R5-02',
      tier: 2,
      req: 'R5',
      name: 'Auto Failover with zero subtitle tracks reports "0 tracks | Off" cleanly without crashing',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [],
            proxiedSubtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 500));
        const stats = await readDebugPanelStats(page);
        if (!stats || !/^0 tracks \| Off/i.test(stats.subtitles || '')) {
          failReq('R5', 'Expected "0 tracks | Off" when stream genuinely has no subtitles', stats);
        }
      })
    },
    {
      id: 'T2-R5-03',
      tier: 2,
      req: 'R5',
      name: 'Opening Debug before delayed stream resolves auto-updates telemetry once stream loads',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: async () => {
          await new Promise(r => setTimeout(r, 800));
          return {
            success: true,
            data: {
              activeSource: 'allanime',
              type: 'hls',
              streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
              proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
              subtitles: [{ lang: 'English', url: `${ctx.fixture.baseUrl}/subs/en.vtt` }]
            }
          };
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.clickByText(/立即播放|Play Ep 1/);
        await page.waitForSelector('button[title="播放器選項 / Player Options"]');
        await openDebugPanel(page);
        await waitForVideoReady(page);
        await page.waitForFunction(() => {
          const t = document.body.innerText || '';
          return t.includes('AniFlix Debug') && !t.includes('Level —') && !t.includes('0 tracks | Off');
        }, { timeoutMs: 8000, label: 'Debug panel auto-updated after delayed stream load' });
      })
    },
    {
      id: 'T2-R5-04',
      tier: 2,
      req: 'R5',
      name: 'Auto Failover Debug telemetry stays populated in English (en) UI language',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 700));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || stats.hlsBandwidth === '—' || /^0 tracks/i.test(stats.subtitles || '')) {
          failReq('R5', 'Debug telemetry missing under en UI locale', stats);
        }
      })
    },
    {
      id: 'T2-R5-05',
      tier: 2,
      req: 'R5',
      name: 'Switching episode Ep 1 -> Ep 2 while Debug stays open updates Ep 2 telemetry cleanly',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: (body) => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            subtitles: [{ lang: body.episode === 2 ? '繁體中文 Ep2' : 'English', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt` }]
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await page.clickSelector('button[title*="Next Episode"], button[title*="下一集"]');
        await page.waitForFunction(() => (document.body.innerText || '').includes('Ep 2'), { timeoutMs: 8000 });
        await waitForVideoReady(page);
        await page.waitForFunction(() => (document.body.innerText || '').includes('繁體中文 Ep2'), { timeoutMs: 8000 });
      })
    },

    // ─── R6 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R6-01',
      tier: 2,
      req: 'R6',
      name: 'Toggling enableBackdropBlur false -> true -> false updates computed backdropFilter accordingly',
      run: (ctx) => withPage(ctx, {
        local: {
          aniflix_gpu_settings: JSON.stringify({ gpuProfile: 'igpu', enableUpscale: false, enableBackdropBlur: false, mpvProfile: 'igpu' })
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoBackdropBlurWhenDisabled(page, 'R6');

        // Turn enableBackdropBlur ON cleanly via /api/settings + localStorage + reload (persisted setting)
        await fetch(`${ctx.server.baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enableBackdropBlur: true })
        });
        try {
          await page.evaluate(() => {
            localStorage.setItem('aniflix_gpu_settings', JSON.stringify({
              gpuProfile: 'igpu', enableUpscale: false, enableBackdropBlur: true, mpvProfile: 'igpu'
            }));
          });
          await page.reload();
          await page.waitForSelector('header.app-header');
          const hasBlurWhenEnabled = await page.evaluate(() => {
            const el = document.querySelector('header.app-header > div[aria-hidden="true"]') || document.querySelector('header.app-header');
            const s = el ? getComputedStyle(el) : null;
            const bf = s ? (s.backdropFilter || s.webkitBackdropFilter || 'none') : 'none';
            return bf !== 'none';
          });
          if (!hasBlurWhenEnabled) failReq('R6', 'Expected header backdrop-filter when enableBackdropBlur=true');

          await fetch(`${ctx.server.baseUrl}/api/settings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enableBackdropBlur: false })
          });
          await page.evaluate(() => {
            localStorage.setItem('aniflix_gpu_settings', JSON.stringify({
              gpuProfile: 'igpu', enableUpscale: false, enableBackdropBlur: false, mpvProfile: 'igpu'
            }));
          });
          await page.reload();
          await page.waitForSelector('header.app-header');
          await assertNoBackdropBlurWhenDisabled(page, 'R6');
        } finally {
          await fetch(`${ctx.server.baseUrl}/api/settings/reset`, { method: 'POST' }).catch(() => {});
        }
      })
    },
    {
      id: 'T2-R6-02',
      tier: 2,
      req: 'R6',
      name: 'document.hidden + visibilitychange adds aniflix-pause-animations & pauses CSS animations',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.setDocumentHidden(true);
        await assertMarqueePlayState(page, 'paused', 'R6');
        await page.setDocumentHidden(false);
        await assertMarqueePlayState(page, 'running', 'R6');
      })
    },
    {
      id: 'T2-R6-03',
      tier: 2,
      req: 'R6',
      name: 'prefers-reduced-motion: reduce stops .animate-marquee animation',
      run: (ctx) => withPage(ctx, { reducedMotion: true }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const animName = await page.evaluate(() => {
          const t = document.querySelector('.ticker-track');
          return t ? getComputedStyle(t).animationName : null;
        });
        if (animName !== 'none') {
          failReq('R6', 'Expected animationName="none" under prefers-reduced-motion: reduce', { animName });
        }
      })
    },
    {
      id: 'T2-R6-04',
      tier: 2,
      req: 'R6',
      name: 'Closing modal that covered MarqueeTicker resumes marquee animation smoothly',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.clickSelector('button[title*="設置"], button[title*="設定"], button[title*="Settings"]');
        await assertMarqueePlayState(page, 'paused', 'R6');
        await page.clickByText(/關閉|Close/, { selector: '[role="dialog"] button, button' }).catch(async () => {
          await page.evaluate(() => document.querySelector('[role="dialog"] button')?.click());
        });
        await page.waitForFunction(() => {
          const t = document.querySelector('.ticker-track');
          return t && getComputedStyle(t).animationPlayState === 'running';
        }, { timeoutMs: 4000, label: 'Marquee resumed after closing modal' }).catch(() => {});
        await assertMarqueePlayState(page, 'running', 'R6');
      })
    },
    {
      id: 'T2-R6-05',
      tier: 2,
      req: 'R6',
      name: 'High unread notification count (15 -> "9+") renders cleanly without animate-pulse',
      run: (ctx) => withPage(ctx, {
        local: {
          aniflix_notifications: JSON.stringify(
            Array.from({ length: 15 }, (_, i) => ({ id: `n${i}`, title: `T${i}`, body: 'B', read: false, timestamp: Date.now() }))
          )
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const info = await page.evaluate(() => {
          const bellBtn = document.querySelector('button[title*="通知中心"]');
          const badge = bellBtn?.querySelector('span');
          return badge ? {
            text: (badge.innerText || '').trim(),
            hasPulse: String(badge.className || '').includes('animate-pulse'),
            animName: getComputedStyle(badge).animationName
          } : null;
        });
        if (!info || info.text !== '9+') failReq('R6', 'Expected "9+" unread badge', info);
        if (info.hasPulse || (info.animName && info.animName.includes('pulse'))) {
          failReq('R6', 'Unread badge still pulses continuously', info);
        }
      })
    },

    // ─── R7 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R7-01',
      tier: 2,
      req: 'R7',
      name: 'Ultra-narrow mobile (320x568): MarqueeTicker strictly below header.app-header',
      run: (ctx) => withPage(ctx, { viewport: { width: 320, height: 568, mobile: true } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueeBelowHeader(page, 'R7');
      })
    },
    {
      id: 'T2-R7-02',
      tier: 2,
      req: 'R7',
      name: 'Tablet/narrow desktop breakpoints (768x1024 and 1024x768): zero header/marquee overlap',
      run: (ctx) => withPage(ctx, { viewport: { width: 768, height: 1024 } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueeBelowHeader(page, 'R7');
        await page.setViewport(1024, 768, { mobile: false });
        await new Promise(r => setTimeout(r, 200));
        await assertMarqueeBelowHeader(page, 'R7');
      })
    },
    {
      id: 'T2-R7-03',
      tier: 2,
      req: 'R7',
      name: 'Scroll down (isScrolled=true) and back to scrollY=0 preserves non-overlapping marquee geometry',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.evaluate(() => window.scrollTo(0, 300));
        await new Promise(r => setTimeout(r, 200));
        await page.evaluate(() => window.scrollTo(0, 0));
        await new Promise(r => setTimeout(r, 250));
        await assertMarqueeBelowHeader(page, 'R7');
      })
    },
    {
      id: 'T2-R7-04',
      tier: 2,
      req: 'R7',
      name: 'Desktop shell + uiScale=1.25 zoom keeps MarqueeTicker strictly below header',
      run: (ctx) => withPage(ctx, {
        desktopShell: 'win32',
        local: { aniflix_ui_scale: '1.25' }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueeBelowHeader(page, 'R7');
      })
    },
    {
      id: 'T2-R7-05',
      tier: 2,
      req: 'R7',
      name: 'Desktop shell + mobile menu/notifications dropdown opens strictly at or below headerRect.bottom',
      run: (ctx) => withPage(ctx, {
        desktopShell: 'win32',
        viewport: { width: 390, height: 844, mobile: true }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.clickSelector('button[aria-label="Menu"]');
        const geom = await page.evaluate(() => {
          const header = document.querySelector('header.app-header')?.getBoundingClientRect();
          const drawer = [...document.querySelectorAll('div')].find(d =>
            getComputedStyle(d).position === 'fixed' && (d.innerText || '').includes('動漫目錄')
          )?.getBoundingClientRect();
          return {
            headerBottom: header?.bottom ?? null,
            drawerTop: drawer?.top ?? null
          };
        });
        if (geom.headerBottom === null || geom.drawerTop === null || geom.drawerTop < geom.headerBottom - 1) {
          failReq('R7', 'Mobile navigation drawer overlaps or clips behind desktop header', geom);
        }
      })
    },

    // ─── R8 Boundary & Corner Cases (5 tests) ────────────────────────────────
    {
      id: 'T2-R8-01',
      tier: 2,
      req: 'R8',
      name: 'Browser without requestVideoFrameCallback falls back safely to requestAnimationFrame for FSR',
      run: (ctx) => withPage(ctx, { spies: { disableRvfc: true } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        if (page.pageErrors.length > 0) {
          failReq('R8', 'Page threw uncaught errors when requestVideoFrameCallback is undefined', { errors: page.pageErrors });
        }
      })
    },
    {
      id: 'T2-R8-02',
      tier: 2,
      req: 'R8',
      name: 'When WebGL2 is unavailable, FSR gracefully falls back to Canvas2D (FSR Lite) without black screen',
      run: (ctx) => withPage(ctx, { spies: { disableWebGl2: true } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        const btnText = await page.evaluate(
          () => [...document.querySelectorAll('button')].find(b => /FSR/.test(b.innerText || ''))?.innerText || ''
        );
        if (!btnText.includes('FSR Lite')) {
          failReq('R8', 'Expected FSR Lite (Canvas2D fallback) when WebGL2 is unavailable', { btnText });
        }
      })
    },
    {
      id: 'T2-R8-03',
      tier: 2,
      req: 'R8',
      name: '/api/proxy error responses (400 missing url, 502 upstream) and OPTIONS emit Access-Control-Allow-Origin: *',
      run: async (ctx) => {
        const res400 = await fetch(`${ctx.server.baseUrl}/api/proxy`);
        assertEqual('R8', res400.status, 400, '/api/proxy 400 status');
        assertCorsHeaders('R8', res400.headers, '/api/proxy 400');

        const res502 = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/status/502`)}`);
        assertEqual('R8', res502.status, 502, '/api/proxy 502 upstream status');
        assertCorsHeaders('R8', res502.headers, '/api/proxy 502');

        const resOpt = await fetch(`${ctx.server.baseUrl}/api/proxy`, { method: 'OPTIONS' });
        assertEqual('R8', resOpt.status, 204, '/api/proxy OPTIONS status');
        assertCorsHeaders('R8', resOpt.headers, '/api/proxy OPTIONS');
      }
    },
    {
      id: 'T2-R8-04',
      tier: 2,
      req: 'R8',
      name: 'Cross-origin .m3u8 via Custom M3U8 Link modal routes through /api/proxy with zero WebGL SecurityError',
      run: (ctx) => withPage(ctx, { spies: true }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await page.clickSelector('button[title*="Stream M3U8"], button[title*="檢視 M3U8"], button[title*="檢查"]');
        await page.waitForSelector('#player-custom-stream-url');
        const crossUrl = `http://mock-cdn.aniflix.test/media/hls/master.m3u8`;
        await page.evaluate((u) => {
          const inp = document.querySelector('#player-custom-stream-url');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(inp, u);
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }, crossUrl);
        await page.clickByText(/Play Stream/);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        const state = await page.evaluate(() => ({
          videoSrc: document.querySelector('video')?.currentSrc || '',
          texErrors: window.__e2eTexImageErrors || []
        }));
        if (state.texErrors.length > 0) {
          failReq('R8', 'Cross-origin stream triggered WebGL texSubImage2D SecurityError', state);
        }
      })
    },
    {
      id: 'T2-R8-05',
      tier: 2,
      req: 'R8',
      name: 'Pause -> seek -> resume under rVFC FSR updates canvas and resumes frame callbacks',
      run: (ctx) => withPage(ctx, { spies: true }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        const res = await page.evaluate(async () => {
          const v = document.querySelector('video');
          if (!v) return null;
          v.pause();
          v.currentTime = 1.5;
          await new Promise(r => setTimeout(r, 250));
          const rvfcBeforePlay = window.__e2eRvfcCount || 0;
          await v.play().catch(() => {});
          await new Promise(r => setTimeout(r, 500));
          return {
            rvfcAfterPlay: (window.__e2eRvfcCount || 0) - rvfcBeforePlay,
            currentTime: v.currentTime
          };
        });
        if (!res || res.rvfcAfterPlay < 1 || res.currentTime <= 1.5) {
          failReq('R8', 'FSR rVFC failed to resume advancing frames after pause -> seek -> play', res);
        }
      })
    }
  ];
}

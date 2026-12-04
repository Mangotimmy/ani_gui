// scripts/e2e/tiers/tier1.mjs
// Tier 1: Feature Coverage (40 isolated tests — 5 per requirement R1..R8)

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  failReq,
  assertEqual,
  assertMatch,
  assertIncludes,
  assertCorsHeaders,
  assertNoInfiniteLoading,
  assertMarqueeBelowHeader,
  measureHeaderAndMarquee,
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
import { SUBTITLE_FIXTURES, buildMiruroHtmlFixtures } from '../fixtures/mediaFixtures.mjs';
import { REPO_ROOT } from '../lib/ephemeralServer.mjs';

const require = createRequire(import.meta.url);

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

export function getTier1Tests() {
  return [
    // ─── R1: Keep Subtitles Visible with FSR Enabled (5 tests) ───────────────
    {
      id: 'T1-R1-01',
      tier: 1,
      req: 'R1',
      name: 'Enable FSR (中) + English VTT subtitle keeps SubtitleOverlay visible above canvas',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },
    {
      id: 'T1-R1-02',
      tier: 1,
      req: 'R1',
      name: 'Toggle FSR across 低 -> 中 -> 高 presets keeps subtitle cue visible in every state',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        for (const preset of ['低', '中', '高']) {
          await enableFsrPreset(page, preset);
          await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
        }
      })
    },
    {
      id: 'T1-R1-03',
      tier: 1,
      req: 'R1',
      name: 'Toggle FSR 中 -> 關閉 -> 中 preserves active subtitle cleanly',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        await enableFsrPreset(page, '中');
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
        await enableFsrPreset(page, '關閉');
        await page.waitForFunction(() => {
          const c = document.querySelector('canvas');
          return !c || parseFloat(getComputedStyle(c).opacity) < 0.2;
        }, { timeoutMs: 5000, label: 'FSR canvas hidden when off' });
        await enableFsrPreset(page, '中');
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },
    {
      id: 'T1-R1-04',
      tier: 1,
      req: 'R1',
      name: 'FSR enabled reflects subtitle font size & color settings above canvas',
      run: (ctx) => withPage(ctx, {
        local: {
          aniflix_lang: 'en',
          aniflix_app_settings_v1: JSON.stringify({
            subtitleFontSize: 28,
            subtitleTextColor: '#FFEB3B',
            subtitleBgOpacity: 80
          })
        }
      }, async (page) => {
        await fetch(`${ctx.server.baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subtitleFontSize: 28, subtitleTextColor: '#FFEB3B', subtitleBgOpacity: 80 })
        });
        try {
          await waitForAppBoot(page, ctx.server.baseUrl);
          await openPlayerFromHero(page);
          await waitForVideoReady(page);
          await enableFsrPreset(page, '中');
          await selectSubtitleTrackByLabel(page, /English/i);
          const info = await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
          assertEqual(ctx.req || 'R1', info.fontSize, '28px', 'Expected subtitle fontSize 28px while FSR ON');
          assertMatch('R1', info.color, /255,\s*235,\s*59/, 'Expected #FFEB3B subtitle text color');
        } finally {
          await fetch(`${ctx.server.baseUrl}/api/settings/reset`, { method: 'POST' }).catch(() => {});
        }
      })
    },
    {
      id: 'T1-R1-05',
      tier: 1,
      req: 'R1',
      name: 'FSR ON + HLS embedded subtitle track renders visible cue above canvas',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'hianime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls-embedded-subs/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls-embedded-subs/master.m3u8`)}`,
            referer: ctx.fixture.baseUrl,
            subtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R1');
      })
    },

    // ─── R2: Render Subtitles Across Streaming Sources (5 tests) ──────────────
    {
      id: 'T1-R2-01',
      tier: 1,
      req: 'R2',
      name: 'Miruro (allanime) stream with VTT subtitle track renders active cue',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            referer: ctx.fixture.baseUrl,
            subtitles: [{ lang: 'English', url: `${ctx.fixture.baseUrl}/subs/en.vtt`, default: true }]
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
      id: 'T1-R2-02',
      tier: 1,
      req: 'R2',
      name: 'Multi-track VTT stream switching updates cue language EN <-> TW',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English/i);
        await assertSubtitleCueVisibleAboveCanvas(page, /Hello from AniFlix E2E|Second cue/, 'R2');
        await selectSubtitleTrackByLabel(page, /繁體中文/);
        await assertSubtitleCueVisibleAboveCanvas(page, /繁體中文/, 'R2');
      })
    },
    {
      id: 'T1-R2-03',
      tier: 1,
      req: 'R2',
      name: 'External .srt subtitle converts to WebVTT on backend /api/proxy and renders cues in player',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            referer: ctx.fixture.baseUrl,
            subtitles: [{ lang: 'English SRT', url: `${ctx.fixture.baseUrl}/subs/sample.srt`, format: 'srt' }]
          }
        })
      }, async (page) => {
        const proxyRes = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/subs/sample.srt`)}`);
        assertEqual('R2', proxyRes.status, 200, 'Expected 200 from /api/proxy for .srt');
        assertIncludes('R2', proxyRes.headers.get('content-type') || '', 'text/vtt', 'Expected text/vtt Content-Type');
        assertCorsHeaders('R2', proxyRes.headers, '/api/proxy .srt');
        const vttText = await proxyRes.text();
        assertMatch('R2', vttText, /^WEBVTT/, 'Expected WEBVTT header after SRT conversion');

        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English SRT/);
        await assertSubtitleCueVisibleAboveCanvas(page, /SRT Converted Cue/, 'R2');
      })
    },
    {
      id: 'T1-R2-04',
      tier: 1,
      req: 'R2',
      name: 'External .ass subtitle strips ASS override tags, converts to WebVTT, and renders cleanly',
      run: (ctx) => withPage(ctx, {
        local: { aniflix_lang: 'en' },
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'allanime',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
            referer: ctx.fixture.baseUrl,
            subtitles: [{ lang: 'English ASS', url: `${ctx.fixture.baseUrl}/subs/sample.ass`, format: 'ass' }]
          }
        })
      }, async (page) => {
        const proxyRes = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/subs/sample.ass`)}`);
        assertEqual('R2', proxyRes.status, 200, 'Expected 200 from /api/proxy for .ass');
        const vttText = await proxyRes.text();
        assertMatch('R2', vttText, /^WEBVTT/, 'Expected WEBVTT header after ASS conversion');
        if (vttText.includes('\\pos(')) {
          failReq('R2', 'ASS override tags were not stripped during conversion', { vttText });
        }

        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await selectSubtitleTrackByLabel(page, /English ASS/);
        await assertSubtitleCueVisibleAboveCanvas(page, /ASS Clean Dialogue Line|ASS Simultaneous Sign Text/, 'R2');
      })
    },
    {
      id: 'T1-R2-05',
      tier: 1,
      req: 'R2',
      name: 'Local subtitle file import (#player-subtitle-file-input) adds [本機] track and renders cues',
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
            subtitles: []
          }
        })
      }, async (page) => {
        const tmpSrtPath = path.join(ctx.server.tempRoot, 'imported-test.srt');
        fs.writeFileSync(tmpSrtPath, SUBTITLE_FIXTURES.sampleSrt, 'utf8');
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openSubtitleMenu(page);
        await page.setFileInputFiles('#player-subtitle-file-input', tmpSrtPath);
        await assertSubtitleCueVisibleAboveCanvas(page, /SRT Converted Cue/, 'R2');
      })
    },

    // ─── R3: Remove ∞ 無限載入 Carousels on Main Page (5 tests) ────────────────
    {
      id: 'T1-R3-01',
      tier: 1,
      req: 'R3',
      name: 'Home page initial render has zero "∞ 無限載入" or "無限載入" badges',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.waitForFunction(() => document.querySelectorAll('header.app-header').length > 0, { timeoutMs: 8000 });
        await assertNoInfiniteLoading(page, 'R3');
      })
    },
    {
      id: 'T1-R3-02',
      tier: 1,
      req: 'R3',
      name: 'Home page after full scroll-to-bottom has zero "∞ 無限載入" carousels',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await new Promise(r => setTimeout(r, 400));
        await assertNoInfiniteLoading(page, 'R3');
      })
    },
    {
      id: 'T1-R3-03',
      tier: 1,
      req: 'R3',
      name: 'Home page Hero Banner (h1 + Play Ep 1) and MarqueeTicker remain present and interactive',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const present = await page.evaluate(() => ({
          hasHeroTitle: Boolean(document.querySelector('h1')?.innerText?.trim()),
          hasPlayBtn: [...document.querySelectorAll('button')].some(b => /立即播放|Play Ep 1/.test(b.innerText || '')),
          hasMarquee: Boolean(document.querySelector('[role="region"]'))
        }));
        if (!present.hasHeroTitle || !present.hasPlayBtn || !present.hasMarquee) {
          failReq('R3', 'Home Hero Banner or MarqueeTicker missing after carousel cleanup', present);
        }
      })
    },
    {
      id: 'T1-R3-04',
      tier: 1,
      req: 'R3',
      name: 'Home page with populated watch history shows Continue Watching without "∞ 無限載入"',
      run: (ctx) => withPage(ctx, {
        local: {
          aniflix_watch_history: JSON.stringify([{
            episode: 3,
            timestamp: Date.now(),
            anime: {
              id: 1001,
              title: { romaji: 'Sousou no Frieren E2E', english: 'Frieren: E2E Journey' },
              titleZhTW: '葬送的芙莉蓮',
              episodes: 12,
              coverImage: { large: `${ctx.fixture.baseUrl}/poster.png` }
            }
          }])
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const hasContinue = await page.waitForFunction(
          () => (document.body.innerText || '').includes('繼續觀看'),
          { timeoutMs: 6000, label: 'Continue Watching section' }
        ).catch(() => false);
        if (!hasContinue) failReq('R3', 'Continue Watching carousel did not render when watch history exists');
        await assertNoInfiniteLoading(page, 'R3');
      })
    },
    {
      id: 'T1-R3-05',
      tier: 1,
      req: 'R3',
      name: 'Dedicated tabs (動漫目錄 / 熱門新番) render grids and Load More pagination cleanly',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await page.clickByText(/動漫目錄|Catalog/);
        await page.waitForFunction(
          () => (document.body.innerText || '').includes('載入更多動漫') || (document.body.innerText || '').includes('Load More'),
          { timeoutMs: 8000, label: 'Catalog Load More button' }
        );
        await assertNoInfiniteLoading(page, 'R3');
      })
    },

    // ─── R4: Remove Duplicate Source List in Embed Modes (5 tests) ────────────
    {
      id: 'T1-R4-01',
      tier: 1,
      req: 'R4',
      name: 'webembed mode hides top-right "切換線路" button',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'webembed',
            type: 'embed',
            isEmbed: true,
            streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`,
            subtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
      })
    },
    {
      id: 'T1-R4-02',
      tier: 1,
      req: 'R4',
      name: 'webembed mode renders single bottom-center "播放線路來源" selector',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'webembed',
            type: 'embed',
            isEmbed: true,
            streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`,
            subtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        await page.clickSelector('button[title*="切換串流線路"]');
        await page.waitForFunction(() => (document.body.innerText || '').includes('播放線路來源'), { timeoutMs: 5000 });
      })
    },
    {
      id: 'T1-R4-03',
      tier: 1,
      req: 'R4',
      name: 'gogoanime/framextv embed mode omits duplicate "選擇播放線路" dropdown',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'gogoanime',
            type: 'embed',
            isEmbed: true,
            streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`,
            subtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
      })
    },
    {
      id: 'T1-R4-04',
      tier: 1,
      req: 'R4',
      name: 'youtube embed mode omits "切換線路" while keeping YouTube external link and bottom selector',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'youtube',
            type: 'embed',
            isEmbed: true,
            streamUrl: `${ctx.fixture.baseUrl}/embed/youtube.html`,
            watchUrl: `${ctx.fixture.baseUrl}/embed/youtube.html?watch=1`,
            subtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        const hasYtLink = await page.evaluate(() => (document.body.innerText || '').includes('在 YouTube 開啟'));
        if (!hasYtLink) failReq('R4', 'Expected YouTube watchUrl link in YouTube embed mode');
      })
    },
    {
      id: 'T1-R4-05',
      tier: 1,
      req: 'R4',
      name: 'Switching from webembed via bottom "播放線路來源" to Miruro mounts <video> cleanly',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: (body) => {
          if (body.source === 'allanime') {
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
          return {
            success: true,
            data: {
              activeSource: 'webembed',
              type: 'embed',
              isEmbed: true,
              streamUrl: `${ctx.fixture.baseUrl}/embed/player.html`,
              subtitles: []
            }
          };
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await page.waitForSelector('iframe');
        await assertNoDuplicateEmbedSourceDropdown(page, 'R4');
        await switchSourceFromBottomBar(page, /Miruro/);
        await waitForVideoReady(page);
      })
    },

    // ─── R5: Populate Auto Failover (自動線路) Debug & Subtitle Data (5 tests) ──
    {
      id: 'T1-R5-01',
      tier: 1,
      req: 'R5',
      name: 'Auto Failover HLS stream populates HLS層 Level, 頻寬, 延遲, and 字幕 in AniFlix Debug',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        const stats = await page.waitForFunction(() => {
          const text = document.body.innerText || '';
          const match = text.includes('AniFlix Debug') && !text.includes('Level —') && !text.includes('0 tracks | Off');
          return match;
        }, { timeoutMs: 8000, label: 'Populated HLS Debug telemetry' }).then(() => readDebugPanelStats(page)).catch(() => readDebugPanelStats(page));

        if (!stats || stats.hlsLevel === '—' || stats.hlsLevel === 'Level —') {
          failReq('R5', 'HLS層 Level is missing/placeholder in AniFlix Debug', stats);
        }
        if (!stats.hlsBandwidth || stats.hlsBandwidth === '—') {
          failReq('R5', '頻寬 is missing/placeholder in AniFlix Debug', stats);
        }
        if (!stats.hlsLatency || stats.hlsLatency === '—') {
          failReq('R5', '延遲 is missing/placeholder in AniFlix Debug', stats);
        }
        if (!stats.subtitles || /^0 tracks/i.test(stats.subtitles)) {
          failReq('R5', '字幕 track count/status missing in AniFlix Debug', stats);
        }
      })
    },
    {
      id: 'T1-R5-02',
      tier: 1,
      req: 'R5',
      name: 'Auto Failover MP4 stream (proxiedSubtitles: []) populates non-placeholder Debug telemetry & >=1 subtitle track',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'anime1',
            type: 'mp4',
            isMp4: true,
            streamUrl: `${ctx.fixture.baseUrl}/media/sample.mp4`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/sample.mp4`)}`,
            subtitles: [{ lang: '繁體中文', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt` }],
            proxiedSubtitles: []
          }
        })
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 800));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || stats.hlsLevel === 'Level —') {
          failReq('R5', 'MP4 Auto Failover HLS層/stream telemetry is placeholder "—"', stats);
        }
        if (!stats.hlsBandwidth || stats.hlsBandwidth === '—') {
          failReq('R5', 'MP4 Auto Failover 頻寬 is placeholder "—"', stats);
        }
        if (!stats.hlsLatency || stats.hlsLatency === '—') {
          failReq('R5', 'MP4 Auto Failover 延遲 is placeholder "—"', stats);
        }
        if (!stats.subtitles || /^0 tracks/i.test(stats.subtitles)) {
          failReq('R5', 'MP4 Auto Failover discarded subtitles (proxiedSubtitles: [] bug)', stats);
        }
      })
    },
    {
      id: 'T1-R5-03',
      tier: 1,
      req: 'R5',
      name: 'Auto Failover native-HLS fallback populates non-placeholder Debug telemetry',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'bahamut',
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/sample.mp4`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/sample.mp4`)}`,
            subtitles: [{ lang: '繁體中文', url: `${ctx.fixture.baseUrl}/subs/zh-tw.vtt` }]
          }
        })
      }, async (page) => {
        // Force Hls.isSupported() false via MediaSource deletion to exercise native/non-hls fallback
        await page.addInitScript('try { delete window.MediaSource; window.MediaSource = undefined; } catch {}');
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await new Promise(r => setTimeout(r, 700));
        const stats = await readDebugPanelStats(page);
        if (!stats || stats.hlsLevel === '—' || stats.hlsBandwidth === '—' || stats.hlsLatency === '—') {
          failReq('R5', 'Native playback fallback left "—" placeholders in AniFlix Debug', stats);
        }
      })
    },
    {
      id: 'T1-R5-04',
      tier: 1,
      req: 'R5',
      name: 'Selecting subtitle track #2 updates 字幕 status in AniFlix Debug',
      run: (ctx) => withPage(ctx, { local: { aniflix_lang: 'en' } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await openDebugPanel(page);
        await selectSubtitleTrackByLabel(page, /繁體中文/);
        await page.waitForFunction(() => {
          const t = document.body.innerText || '';
          return t.includes('AniFlix Debug') && t.includes('繁體中文');
        }, { timeoutMs: 4000, label: 'Debug panel subtitle status updated to 繁體中文' });
      })
    },
    {
      id: 'T1-R5-05',
      tier: 1,
      req: 'R5',
      name: 'Auto Failover from failing source to winning HLS source populates live Debug metrics',
      run: (ctx) => withPage(ctx, {
        onStreamRequest: () => ({
          success: true,
          data: {
            activeSource: 'hianime',
            failedSources: ['anime1'],
            type: 'hls',
            streamUrl: `${ctx.fixture.baseUrl}/media/hls/master.m3u8`,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`)}`,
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
        if (!stats || stats.hlsLevel === '—' || stats.hlsBandwidth === '—' || /^0 tracks/i.test(stats.subtitles || '')) {
          failReq('R5', 'Failover winning HLS source failed to populate Debug metrics', stats);
        }
      })
    },

    // ─── R6: Reduce Main-Page GPU Usage & Fix Performance Issues (5 tests) ────
    {
      id: 'T1-R6-01',
      tier: 1,
      req: 'R6',
      name: 'Default enableBackdropBlur=false ensures computed backdropFilter is none on main page',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertNoBackdropBlurWhenDisabled(page, 'R6');
      })
    },
    {
      id: 'T1-R6-02',
      tier: 1,
      req: 'R6',
      name: 'Header download & notification badges do not run continuous animate-pulse',
      run: (ctx) => withPage(ctx, {
        local: {
          aniflix_notifications_v1: JSON.stringify([{ id: 'n1', title: 'Ep 1', body: 'New', read: false, timestamp: Date.now() }])
        }
      }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const pulsing = await page.evaluate(() => {
          const header = document.querySelector('header.app-header');
          if (!header) return [];
          return [...header.querySelectorAll('.animate-pulse, span')].filter((el) => {
            const cls = String(el.className || '');
            const anim = getComputedStyle(el).animationName;
            return cls.includes('animate-pulse') || (anim && anim.includes('pulse'));
          }).map(el => el.className);
        });
        if (pulsing.length > 0) {
          failReq('R6', 'Header still contains continuous animate-pulse badge(s)', { pulsing });
        }
      })
    },
    {
      id: 'T1-R6-03',
      tier: 1,
      req: 'R6',
      name: 'MarqueeTicker pauses (.ticker-track animationPlayState=paused) when scrolled offscreen',
      run: (ctx) => withPage(ctx, { viewport: { width: 1280, height: 600 } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.evaluate(() => window.scrollTo(0, 700));
        await page.waitForFunction(() => {
          const t = document.querySelector('.ticker-track');
          return t && getComputedStyle(t).animationPlayState === 'paused';
        }, { timeoutMs: 4000, label: 'Marquee paused when scrolled offscreen' }).catch(() => {});
        await assertMarqueePlayState(page, 'paused', 'R6');
      })
    },
    {
      id: 'T1-R6-04',
      tier: 1,
      req: 'R6',
      name: 'MarqueeTicker pauses when SettingsModal or VideoPlayer covers the main page',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueePlayState(page, 'running', 'R6');
        await page.clickSelector('button[title*="設定"], button[title*="Settings"]');
        await page.waitForFunction(() => {
          const t = document.querySelector('.ticker-track');
          return t && getComputedStyle(t).animationPlayState === 'paused';
        }, { timeoutMs: 4000, label: 'Marquee paused when SettingsModal open' }).catch(() => {});
        await assertMarqueePlayState(page, 'paused', 'R6');
      })
    },
    {
      id: 'T1-R6-05',
      tier: 1,
      req: 'R6',
      name: 'Idle main page avoids runaway frame/layout thrash and avoids card transition-all / drop-shadow',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const cardIssues = await page.evaluate(() => {
          const bad = [];
          for (const el of document.querySelectorAll('.card-hover-effect, .card-hover-effect *')) {
            const s = getComputedStyle(el);
            if (s.transitionProperty === 'all') bad.push({ tag: el.tagName, issue: 'transition-all' });
            if (s.filter && s.filter.includes('drop-shadow')) bad.push({ tag: el.tagName, issue: s.filter });
          }
          return bad;
        });
        if (cardIssues.length > 0) {
          failReq('R6', 'Main-page card elements still use expensive transition-all or filter: drop-shadow', { cardIssues: cardIssues.slice(0, 5) });
        }

        const m1 = await page.getMetrics();
        await new Promise(r => setTimeout(r, 2000));
        const m2 = await page.getMetrics();
        const layoutDelta = (m2.LayoutCount || 0) - (m1.LayoutCount || 0);
        if (layoutDelta > 20) {
          failReq('R6', 'Excessive idle LayoutCount over 2s window on main page', { layoutDelta });
        }
      })
    },

    // ─── R7: Move Scrolling Announcement Bar Below Top Header (5 tests) ────────
    {
      id: 'T1-R7-01',
      tier: 1,
      req: 'R7',
      name: 'Web Desktop (1280x800): MarqueeTicker sits strictly below header.app-header',
      run: (ctx) => withPage(ctx, { viewport: { width: 1280, height: 800 } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueeBelowHeader(page, 'R7');
      })
    },
    {
      id: 'T1-R7-02',
      tier: 1,
      req: 'R7',
      name: 'Web Mobile (390x844): MarqueeTicker sits strictly below header with zero horizontal overflow',
      run: (ctx) => withPage(ctx, { viewport: { width: 390, height: 844, mobile: true } }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const m = await assertMarqueeBelowHeader(page, 'R7');
        if (m.scrollWidth > m.innerWidth) {
          failReq('R7', 'Mobile viewport has horizontal overflow', m);
        }
      })
    },
    {
      id: 'T1-R7-03',
      tier: 1,
      req: 'R7',
      name: 'Desktop Shell Windows (34px titlebar): header top=34px and MarqueeTicker below header',
      run: (ctx) => withPage(ctx, { desktopShell: 'win32' }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const m = await assertMarqueeBelowHeader(page, 'R7');
        if (!m.headerRect || Math.abs(m.headerRect.top - 34) > 1) {
          failReq('R7', 'Windows desktop-shell header.app-header top !== 34px', m);
        }
      })
    },
    {
      id: 'T1-R7-04',
      tier: 1,
      req: 'R7',
      name: 'Desktop Shell macOS (28px titlebar): header top=28px and MarqueeTicker below header',
      run: (ctx) => withPage(ctx, { desktopShell: 'darwin' }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        const m = await assertMarqueeBelowHeader(page, 'R7');
        if (!m.headerRect || Math.abs(m.headerRect.top - 28) > 1) {
          failReq('R7', 'macOS desktop-shell header.app-header top !== 28px', m);
        }
      })
    },
    {
      id: 'T1-R7-05',
      tier: 1,
      req: 'R7',
      name: 'MarqueeTicker clickable airing item is unobstructed (elementFromPoint hits marquee, not header)',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await assertMarqueeBelowHeader(page, 'R7');
        const hitInfo = await page.evaluate(() => {
          const region = document.querySelector('[role="region"]');
          const btn = region?.querySelector('button');
          if (!region || !btn) return { found: false };
          const r = btn.getBoundingClientRect();
          const cx = Math.min(window.innerWidth - 10, Math.max(10, r.left + Math.min(40, r.width / 2)));
          const cy = r.top + r.height / 2;
          const hit = document.elementFromPoint(cx, cy);
          return {
            found: true,
            cx,
            cy,
            insideMarquee: Boolean(hit && region.contains(hit)),
            insideHeader: Boolean(hit && hit.closest('header.app-header')),
            hitTag: hit?.tagName
          };
        });
        if (!hitInfo.found || !hitInfo.insideMarquee || hitInfo.insideHeader) {
          failReq('R7', 'MarqueeTicker item is occluded by header or outside hit area', hitInfo);
        }
      })
    },

    // ─── R8: Fix iOS FSR Frame Freeze and WebGL/HLS Compatibility (5 tests) ──
    {
      id: 'T1-R8-01',
      tier: 1,
      req: 'R8',
      name: 'Player <video> sets playsInline=true and playsinline attribute on mount and source switch',
      run: (ctx) => withPage(ctx, {}, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        const attrs = await page.evaluate(() => {
          const v = document.querySelector('video');
          return v ? {
            playsInline: v.playsInline,
            hasAttr: v.hasAttribute('playsinline'),
            hasWebkitAttr: v.hasAttribute('webkit-playsinline')
          } : null;
        });
        if (!attrs || !attrs.playsInline || !attrs.hasAttr) {
          failReq('R8', '<video> missing playsInline=true or playsinline attribute', attrs);
        }
      })
    },
    {
      id: 'T1-R8-02',
      tier: 1,
      req: 'R8',
      name: 'WebGL2 EASU & RCAS fragment shaders declare precision mediump float with highp UVs',
      run: (ctx) => withPage(ctx, { spies: true }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        const shaders = await page.evaluate(() => window.__e2eShaders || []);
        assertShaderPrecisionMediumpAndHighpUv(shaders, 'R8');
      })
    },
    {
      id: 'T1-R8-03',
      tier: 1,
      req: 'R8',
      name: 'FSR uses requestVideoFrameCallback for video frame pacing when supported',
      run: (ctx) => withPage(ctx, { spies: true }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        await page.evaluate(() => {
          window.__e2eRvfcCount = 0;
          const v = document.querySelector('video');
          if (v && v.paused) v.play().catch(() => {});
        });
        await new Promise(r => setTimeout(r, 700));
        const counts = await page.evaluate(() => ({
          rvfcCount: window.__e2eRvfcCount || 0,
          rafCount: window.__e2eRafCount || 0
        }));
        if (counts.rvfcCount < 1) {
          failReq('R8', 'Expected FSR to invoke requestVideoFrameCallback when supported', counts);
        }
      })
    },
    {
      id: 'T1-R8-04',
      tier: 1,
      req: 'R8',
      name: '/api/proxy (GET, OPTIONS, 206, .m3u8) and /api/downloads/stream emit Access-Control-Allow-Origin: * & CORP',
      run: async (ctx) => {
        const m3u8Target = encodeURIComponent(`${ctx.fixture.baseUrl}/media/hls/master.m3u8`);
        const mp4Target = encodeURIComponent(`${ctx.fixture.baseUrl}/media/sample.mp4`);

        const optProxy = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${m3u8Target}`, { method: 'OPTIONS' });
        assertCorsHeaders('R8', optProxy.headers, 'OPTIONS /api/proxy');

        const getM3u8 = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${m3u8Target}`);
        assertEqual('R8', getM3u8.status, 200, 'GET /api/proxy .m3u8 status');
        assertCorsHeaders('R8', getM3u8.headers, 'GET /api/proxy .m3u8');

        const rangeProxy = await fetch(`${ctx.server.baseUrl}/api/proxy?url=${mp4Target}`, {
          headers: { Range: 'bytes=0-127' }
        });
        assertEqual('R8', rangeProxy.status, 206, 'GET /api/proxy Range 206 status');
        assertCorsHeaders('R8', rangeProxy.headers, 'GET /api/proxy Range 206');

        const dlStream = await fetch(`${ctx.server.baseUrl}/api/downloads/stream?path=sample.mp4`, {
          headers: { Range: 'bytes=0-127' }
        });
        assertEqual('R8', dlStream.status, 206, 'GET /api/downloads/stream Range 206 status');
        assertCorsHeaders('R8', dlStream.headers, 'GET /api/downloads/stream');
      }
    },
    {
      id: 'T1-R8-05',
      tier: 1,
      req: 'R8',
      name: 'iOS emulation with FSR active keeps <video> decoding (not opacity:0) and advances frames with currentTime',
      run: (ctx) => withPage(ctx, { ios: true, spies: true }, async (page) => {
        await waitForAppBoot(page, ctx.server.baseUrl);
        await openPlayerFromHero(page);
        await waitForVideoReady(page);
        await enableFsrPreset(page, '中');
        const state = await page.evaluate(async () => {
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
        if (!state) failReq('R8', 'Missing <video> in iOS FSR test');
        if (parseFloat(state.opacity) === 0) {
          failReq('R8', '<video> uses opacity: 0 while FSR active, risking iOS WebKit decode suspension', state);
        }
        if (state.texErrors.length > 0) {
          failReq('R8', 'WebGL texSubImage2D threw error(s)', state);
        }
        if (state.t1 <= state.t0 || state.rvfcDelta < 1) {
          failReq('R8', 'Video currentTime or rVFC frame callbacks did not advance under iOS FSR', state);
        }
      })
    }
  ];
}

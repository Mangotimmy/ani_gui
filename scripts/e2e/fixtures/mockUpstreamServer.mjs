// scripts/e2e/fixtures/mockUpstreamServer.mjs
// Ephemeral local HTTP fixture server + deterministic catalog/stream mock factories.

import http from 'node:http';
import {
  buildSyntheticMp4,
  buildFmp4HlsFixture,
  SUBTITLE_FIXTURES,
  buildMiruroHtmlFixtures,
  EMBED_HTML_FIXTURE,
  TINY_PNG_BUFFER
} from './mediaFixtures.mjs';

function sendCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function sendBufferWithRange(req, res, buf, contentType, { cors = true } = {}) {
  if (cors) sendCors(res);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');

  if (req.method === 'OPTIONS') {
    return res.statusCode = 204, res.end();
  }
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    res.setHeader('Content-Length', buf.length);
    return res.end();
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const m = String(rangeHeader).trim().match(/^bytes=(\d*)-(\d*)$/i);
    if (!m || (!m[1] && !m[2])) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${buf.length}`);
      return res.end();
    }
    let start = m[1] === '' ? Math.max(0, buf.length - Number(m[2])) : Number(m[1]);
    let end = m[1] === '' ? buf.length - 1 : (m[2] === '' ? buf.length - 1 : Number(m[2]));
    end = Math.min(end, buf.length - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= buf.length || end < start) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${buf.length}`);
      return res.end();
    }
    const slice = buf.subarray(start, end + 1);
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${buf.length}`);
    res.setHeader('Content-Length', slice.length);
    return res.end(slice);
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', buf.length);
  return res.end(buf);
}

export async function startMockUpstreamServer() {
  const mp4Buf = buildSyntheticMp4({ width: 32, height: 32, fps: 15, frames: 60 });
  const hls = buildFmp4HlsFixture({ width: 32, height: 32, fps: 15, segmentCount: 3, framesPerSegment: 20 });

  let baseUrl = '';
  let miruroHtml = null;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;

    if (req.method === 'OPTIONS') {
      sendCors(res);
      res.statusCode = 204;
      return res.end();
    }

    if (p === '/health') {
      sendCors(res);
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: true }));
    }

    // Progressive MP4
    if (p === '/media/sample.mp4') {
      return sendBufferWithRange(req, res, mp4Buf, 'video/mp4');
    }

    // HLS fMP4 playlists & segments
    if (p === '/media/hls/master.m3u8') {
      return sendBufferWithRange(req, res, Buffer.from(hls.masterPlaylist, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    }
    if (p === '/media/hls/single.m3u8') {
      return sendBufferWithRange(req, res, Buffer.from(hls.singleVariantMasterPlaylist, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    }
    if (p === '/media/hls/720p.m3u8' || p === '/media/hls/1080p.m3u8' || p === '/media/hls-embedded-subs/720p.m3u8') {
      return sendBufferWithRange(req, res, Buffer.from(hls.mediaPlaylist, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    }
    if (p === '/media/hls/init.mp4' || p === '/media/hls-embedded-subs/init.mp4') {
      return sendBufferWithRange(req, res, hls.initSegment, 'video/mp4');
    }
    const segMatch = p.match(/^\/media\/(?:hls|hls-embedded-subs)\/seg(\d+)\.m4s$/);
    if (segMatch) {
      const idx = Number(segMatch[1]);
      const seg = hls.segments[idx];
      if (!seg) {
        res.statusCode = 404;
        return res.end('Segment not found');
      }
      return sendBufferWithRange(req, res, seg, 'video/mp4');
    }

    // HLS with embedded WebVTT subtitle tracks
    if (p === '/media/hls-embedded-subs/master.m3u8') {
      return sendBufferWithRange(req, res, Buffer.from(hls.embeddedSubsMasterPlaylist, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    }
    if (p === '/media/hls-embedded-subs/subs.m3u8') {
      return sendBufferWithRange(req, res, Buffer.from(hls.subsPlaylistEn, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    }
    if (p === '/media/hls-embedded-subs/subs-tw.m3u8') {
      return sendBufferWithRange(req, res, Buffer.from(hls.subsPlaylistTw, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8');
    }
    if (p === '/media/hls-embedded-subs/embedded-en.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.enVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }
    if (p === '/media/hls-embedded-subs/embedded-tw.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.twVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }

    // Subtitles
    if (p === '/subs/en.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.enVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }
    if (p === '/subs/zh-tw.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.twVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }
    if (p === '/subs/zh-cn.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.cnVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }
    if (p === '/subs/overlap.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.overlapVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }
    if (p === '/subs/sample.srt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.sampleSrt, 'utf8'), 'application/x-subrip; charset=utf-8');
    }
    if (p === '/subs/sample.ass') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.sampleAss, 'utf8'), 'text/plain; charset=utf-8');
    }
    if (p === '/subs/slow.vtt') {
      const delayMs = Math.min(8000, Math.max(0, Number(url.searchParams.get('delay') || 1800)));
      await new Promise(r => setTimeout(r, delayMs));
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.delayedVtt, 'utf8'), 'text/vtt; charset=utf-8');
    }
    if (p === '/subs/no-cors.vtt') {
      return sendBufferWithRange(req, res, Buffer.from(SUBTITLE_FIXTURES.enVtt, 'utf8'), 'text/vtt; charset=utf-8', { cors: false });
    }
    if (p === '/subs/404.vtt') {
      sendCors(res);
      res.statusCode = 404;
      return res.end('Subtitle Not Found');
    }

    // Miruro HTML fixtures
    if (p === '/miruro/watch-standard.html') {
      return sendBufferWithRange(req, res, Buffer.from(miruroHtml.watchStandardHtml, 'utf8'), 'text/html; charset=utf-8');
    }
    if (p === '/miruro/watch-file-first.html') {
      return sendBufferWithRange(req, res, Buffer.from(miruroHtml.watchFileFirstHtml, 'utf8'), 'text/html; charset=utf-8');
    }

    // Mock Embed HTML
    if (p === '/embed/player.html' || p === '/embed/youtube.html') {
      return sendBufferWithRange(req, res, Buffer.from(EMBED_HTML_FIXTURE, 'utf8'), 'text/html; charset=utf-8');
    }

    // Poster / Image
    if (p === '/poster.png') {
      return sendBufferWithRange(req, res, TINY_PNG_BUFFER, 'image/png');
    }

    // Deliberate error upstream (without CORS) to verify /api/proxy CORS on errors
    if (p === '/status/502') {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'text/plain');
      return res.end('Upstream Bad Gateway');
    }

    res.statusCode = 404;
    return res.end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
  miruroHtml = buildMiruroHtmlFixtures(baseUrl);

  return {
    port,
    baseUrl,
    mp4Buf,
    hls,
    stop: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

export function createCatalogFixtures(fixtureBaseUrl) {
  const poster = `${fixtureBaseUrl}/poster.png`;
  const animeList = [
    {
      id: 1001,
      idMal: 50001,
      title: { romaji: 'Sousou no Frieren E2E', english: 'Frieren: E2E Journey', native: '葬送のフリーレン' },
      titleZhTW: '葬送的芙莉蓮',
      titleZhCN: '葬送的芙莉莲',
      coverImage: { extraLarge: poster, large: poster, medium: poster },
      bannerImage: poster,
      episodes: 12,
      averageScore: 93,
      popularity: 250000,
      season: 'SPRING',
      seasonYear: 2026,
      status: 'RELEASING',
      genres: ['Fantasy', 'Adventure', 'Drama'],
      description: 'An elven mage reflects on mortality and companionship across generations.',
      nextAiringEpisode: null,
      relations: { edges: [] }
    },
    {
      id: 1002,
      idMal: 50002,
      title: { romaji: 'Kimetsu E2E Blade', english: 'Blade Chronicle', native: '鬼滅テスト' },
      titleZhTW: '鬼滅測試篇',
      titleZhCN: '鬼灭测试篇',
      coverImage: { extraLarge: poster, large: poster, medium: poster },
      bannerImage: poster,
      episodes: 24,
      averageScore: 88,
      popularity: 200000,
      season: 'WINTER',
      seasonYear: 2026,
      status: 'FINISHED',
      genres: ['Action', 'Supernatural'],
      description: 'Action-packed deterministic test anime.',
      nextAiringEpisode: null,
      relations: { edges: [] }
    },
    {
      id: 1003,
      idMal: 50003,
      title: { romaji: 'Upcoming Horizon E2E', english: 'Upcoming Horizon', native: 'ホライゾン' },
      titleZhTW: '地平線新作',
      titleZhCN: '地平线新作',
      coverImage: { extraLarge: poster, large: poster, medium: poster },
      bannerImage: poster,
      episodes: 12,
      averageScore: 84,
      popularity: 120000,
      season: 'SUMMER',
      seasonYear: 2026,
      status: 'RELEASING',
      genres: ['Sci-Fi', 'Action'],
      description: 'Sci-fi test series.',
      nextAiringEpisode: null,
      relations: { edges: [] }
    },
    {
      id: 1004,
      idMal: 50004,
      title: { romaji: 'Magic Academy E2E', english: 'Magic Academy', native: '魔法学園' },
      titleZhTW: '魔法學園',
      titleZhCN: '魔法学园',
      coverImage: { extraLarge: poster, large: poster, medium: poster },
      bannerImage: poster,
      episodes: 12,
      averageScore: 81,
      popularity: 95000,
      season: 'FALL',
      seasonYear: 2025,
      status: 'FINISHED',
      genres: ['Fantasy', 'Comedy'],
      description: 'Fantasy test series.',
      nextAiringEpisode: null,
      relations: { edges: [] }
    }
  ];

  const todayAiring = [
    {
      id: 100101,
      episode: 5,
      airingAt: Math.floor(Date.now() / 1000) + 1800,
      media: animeList[0]
    },
    {
      id: 100201,
      episode: 11,
      airingAt: Math.floor(Date.now() / 1000) + 3600,
      media: animeList[1]
    }
  ];

  return { animeList, todayAiring };
}

export function createAvailableSourcesList() {
  return [
    { id: 'auto', name: '自動線路 (Auto Failover)', badge: '推薦' },
    { id: 'anime1', name: 'Anime1.me (1080p MP4)', badge: '繁中' },
    { id: '5dm', name: '5dm.dev (五彈幕 / 繁簡中)', badge: '繁中' },
    { id: 'bahamut', name: '巴哈姆特動畫瘋 (台灣 HLS)', badge: '動畫瘋' },
    { id: 'hianime', name: 'HiAnime (HD HLS)', badge: '國際' },
    { id: 'allanime', name: 'Miruro (ani-cli 引擎)', badge: 'ani-cli' },
    { id: 'gogoanime', name: 'Gogoanime (HD 雙語 / HLS & Embed)', badge: '極速' },
    { id: 'framextv', name: 'FramexTV (HD HLS)', badge: '備用' },
    { id: 'webembed', name: '備用網頁內嵌播放器 (Web Embed)', badge: '網頁' },
    { id: 'youtube', name: 'YouTube (正版系列影集 / 雙語)', badge: 'YouTube' }
  ];
}

/**
 * Creates a CDP Fetch route handler that isolates external AniList/scraper APIs
 * while forwarding /api/proxy, /api/settings, /api/system/info, /api/downloads/*,
 * /api/subtitles/local*, /, and /assets/* to the live Express server.
 */
export function createCdpApiRouter({ fixtureBaseUrl, onStreamRequest = null, onRouteStatusOverride = null } = {}) {
  const { animeList, todayAiring } = createCatalogFixtures(fixtureBaseUrl);
  const availableSources = createAvailableSourcesList();

  const defaultStreamResponse = (body = {}) => {
    const source = body.source || 'auto';
    if (source === 'webembed' || source === 'gogoanime' || source === 'framextv') {
      return {
        success: true,
        data: {
          activeSource: source,
          availableSources,
          type: 'embed',
          isEmbed: true,
          streamUrl: `${fixtureBaseUrl}/embed/player.html`,
          proxiedStreamUrl: `${fixtureBaseUrl}/embed/player.html`,
          referer: fixtureBaseUrl,
          subtitles: [],
          proxiedSubtitles: []
        }
      };
    }
    if (source === 'youtube') {
      return {
        success: true,
        data: {
          activeSource: 'youtube',
          availableSources,
          type: 'embed',
          isEmbed: true,
          streamUrl: `${fixtureBaseUrl}/embed/youtube.html`,
          proxiedStreamUrl: `${fixtureBaseUrl}/embed/youtube.html`,
          watchUrl: `${fixtureBaseUrl}/embed/youtube.html?watch=1`,
          videoId: 'dQw4w9WgXcQ',
          subtitles: [],
          proxiedSubtitles: []
        }
      };
    }
    if (source === 'anime1') {
      return {
        success: true,
        data: {
          activeSource: 'anime1',
          availableSources,
          type: 'mp4',
          isMp4: true,
          streamUrl: `${fixtureBaseUrl}/media/sample.mp4`,
          proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${fixtureBaseUrl}/media/sample.mp4`)}`,
          referer: fixtureBaseUrl,
          subtitles: [
            { lang: '繁體中文', url: `${fixtureBaseUrl}/subs/zh-tw.vtt` },
            { lang: 'English', url: `${fixtureBaseUrl}/subs/en.vtt` }
          ],
          proxiedSubtitles: []
        }
      };
    }
    return {
      success: true,
      data: {
        activeSource: source === 'auto' ? 'allanime' : source,
        availableSources,
        type: 'hls',
        streamUrl: `${fixtureBaseUrl}/media/hls/master.m3u8`,
        proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(`${fixtureBaseUrl}/media/hls/master.m3u8`)}`,
        referer: fixtureBaseUrl,
        subtitles: [
          { lang: 'English', url: `${fixtureBaseUrl}/subs/en.vtt`, default: true },
          { lang: '繁體中文', url: `${fixtureBaseUrl}/subs/zh-tw.vtt` }
        ]
      }
    };
  };

  return async function handleCdpRequest({ url, method, postData }) {
    const parsed = new URL(url);
    const p = parsed.pathname;

    if (onRouteStatusOverride) {
      const custom = await onRouteStatusOverride({ url, pathname: p, method, postData, parsed });
      if (custom) return custom;
    }

    // Never hit external network hosts during E2E
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      if (parsed.hostname === 'mock-cdn.aniflix.test') {
        const mapped = `${fixtureBaseUrl}${parsed.pathname}${parsed.search}`;
        const r = await fetch(mapped, { method });
        const body = Buffer.from(await r.arrayBuffer());
        return {
          status: r.status,
          headers: {
            'Content-Type': r.headers.get('content-type') || 'application/octet-stream',
            'Access-Control-Allow-Origin': '*'
          },
          body
        };
      }
      return {
        status: 204,
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: ''
      };
    }

    const jsonOk = (obj, status = 200) => ({
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify(obj)
    });

    if (p === '/api/trending' || p === '/api/popular' || p === '/api/upcoming') {
      return jsonOk({ success: true, data: animeList });
    }
    if (p.startsWith('/api/genre/')) {
      return jsonOk({ success: true, data: animeList });
    }
    if (p === '/api/catalog') {
      return jsonOk({
        success: true,
        media: animeList,
        pageInfo: { total: animeList.length, currentPage: 1, lastPage: 2, hasNextPage: true }
      });
    }
    if (p === '/api/catalog/years') {
      return jsonOk({ success: true, currentYear: 2026, future: [2027] });
    }
    if (p === '/api/catalog/current-season') {
      return jsonOk({ success: true, season: 'SPRING', year: 2026 });
    }
    if (p === '/api/schedule') {
      return jsonOk({ success: true, data: todayAiring });
    }
    if (p === '/api/notifications/airing') {
      return jsonOk({ success: true, todayAiring, notifications: [], upcoming: [] });
    }
    if (p === '/api/search' || p === '/api/search/suggest') {
      const q = (parsed.searchParams.get('q') || '').toLowerCase();
      const matched = q
        ? animeList.filter(a =>
            a.title.english.toLowerCase().includes(q) ||
            a.title.romaji.toLowerCase().includes(q) ||
            (a.titleZhTW || '').includes(q)
          )
        : animeList;
      return jsonOk({ success: true, data: matched.length ? matched : animeList });
    }
    if (p === '/api/recommendations') {
      return jsonOk({ success: true, data: animeList.map(a => ({ ...a, matchPercent: 95, recommendationReason: 'Test Match' })) });
    }
    if (p === '/api/recommendations/engine') {
      return jsonOk({ success: true, engine: 'builtin', lightfm: false });
    }
    if (p === '/api/anime/titles') {
      return jsonOk({ success: true, data: {} });
    }
    if (p.match(/^\/api\/anime\/[^/]+\/chinese-info$/)) {
      const id = Number(p.split('/')[3]);
      const found = animeList.find(a => a.id === id) || animeList[0];
      return jsonOk({
        success: true,
        titleZh: found.titleZhTW || found.title.english,
        summaryZh: found.description,
        summaryOk: true
      });
    }
    if (p.match(/^\/api\/anime\/[^/]+\/relations$/)) {
      return jsonOk({ success: true, relations: [] });
    }
    if (p.match(/^\/api\/anime\/[^/]+\/skip-times$/)) {
      return jsonOk({ success: true, found: false, intervals: [] });
    }
    if (p.match(/^\/api\/anime\/[^/]+\/episodes$/)) {
      return jsonOk({ success: true, uploadedEpisodes: [1, 2, 3, 4, 5, 6] });
    }
    if (p.match(/^\/api\/anime\/[^/]+\/media-videos$/)) {
      return jsonOk({ success: true, trailers: [], themes: { op: [], ed: [] } });
    }
    if (p.match(/^\/api\/anime\/\d+$/)) {
      const id = Number(p.split('/')[3]);
      const found = animeList.find(a => a.id === id) || animeList[0];
      return jsonOk({ success: true, data: found });
    }
    if (p === '/api/torrents' || p === '/api/anime/torrents') {
      return jsonOk({ success: true, count: 0, items: [] });
    }

    if (p === '/api/stream' && method === 'POST') {
      let body = {};
      try { body = postData ? JSON.parse(postData) : {}; } catch {}
      if (onStreamRequest) {
        const custom = await onStreamRequest(body, { fixtureBaseUrl, availableSources });
        if (custom) return jsonOk(custom);
      }
      return jsonOk(defaultStreamResponse(body));
    }

    if (p === '/api/subtitles/translate') {
      return {
        status: 200,
        headers: {
          'Content-Type': 'text/vtt; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        },
        body: SUBTITLE_FIXTURES.twVtt
      };
    }

    // Everything else (/, /assets/*, /api/system/info, /api/settings*, /api/proxy*, /api/downloads/*, /api/subtitles/local*)
    // passes through to the real Express server under test.
    return null;
  };
}

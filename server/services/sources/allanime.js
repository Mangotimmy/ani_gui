// server/services/sources/allanime.js - Official pystardust/ani-cli Miruro.cx Stream Engine
import { BoundedCache } from '../cache.js';

const MIRURO_BASE = 'https://miruro.cx';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const searchCache = new BoundedCache(250, 30 * 60 * 1000);
const searchMissCache = new BoundedCache(200, 3 * 60 * 1000);
const watchCache = new BoundedCache(250, 10 * 60 * 1000);

/**
 * Legacy helper kept for unit-test compatibility.
 */
export function decodeAllAnimeSourceUrl(encoded) {
  if (!encoded || typeof encoded !== 'string') return '';
  if (!encoded.startsWith('--')) return encoded;
  const hex = encoded.slice(2);
  let out = '';
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const byte = parseInt(hex.slice(i, i + 2), 16);
    if (!Number.isNaN(byte)) {
      out += String.fromCharCode(byte ^ 0x38);
    }
  }
  return out.replace(/\/clock(?=\?|$)/, '/clock.json');
}

function normalizeTitle(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[\(\)\[\]\{\}:;,\.!\?'"–—\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreMatch(query, item, targetAnilistId = null) {
  if (targetAnilistId && item.anilistIds.includes(String(targetAnilistId))) {
    return 2.0; // Exact AniList ID match
  }
  const qNorm = normalizeTitle(query);
  if (!qNorm) return 0;

  const titles = [item.english, item.romaji, item.native].map(normalizeTitle).filter(Boolean);
  let best = 0;
  for (const t of titles) {
    if (t === qNorm) return 1.0;
    if (t.includes(qNorm) || qNorm.includes(t)) {
      const ratio = Math.min(qNorm.length, t.length) / Math.max(qNorm.length, t.length);
      if (ratio > best) best = ratio;
    }
    const qTokens = new Set(qNorm.split(' ').filter(w => w.length > 2));
    const tTokens = new Set(t.split(' ').filter(w => w.length > 2));
    if (qTokens.size > 0 && tTokens.size > 0) {
      let common = 0;
      for (const tok of qTokens) {
        if (tTokens.has(tok)) common++;
      }
      const dice = (2 * common) / (qTokens.size + tTokens.size);
      if (dice > best) best = dice;
    }
  }
  return best;
}

/**
 * Parse Miruro's embedded SvelteKit `items:[{id:"...",external_ids:{...},title:{...}},...]` array.
 */
export function parseMiruroSearchItems(html) {
  const startIdx = html.indexOf('items:[');
  if (startIdx < 0) return [];
  const endIdx = html.indexOf('],entityItems:', startIdx);
  const block = endIdx > startIdx ? html.slice(startIdx + 7, endIdx) : html.slice(startIdx + 7, startIdx + 60000);

  const items = [];
  const chunks = block.split(/\},\{id:"/);
  for (let i = 0; i < chunks.length; i++) {
    const raw = i === 0 ? chunks[i] : `{id:"${chunks[i]}`;
    const idMatch = raw.match(/id:"([^"]+)"/);
    if (!idMatch) continue;
    const id = idMatch[1];

    const anilistBlock = (raw.match(/anilist:\[([^\]]*)\]/) || [])[1] || '';
    const anilistIds = [...anilistBlock.matchAll(/"([^"]+)"/g)].map(m => m[1]);

    const malBlock = (raw.match(/mal:\[([^\]]*)\]/) || [])[1] || '';
    const malIds = [...malBlock.matchAll(/"([^"]+)"/g)].map(m => m[1]);

    const english = (raw.match(/english:"((?:\\.|[^"\\])*)"/) || [])[1] || '';
    const romaji = (raw.match(/romaji:"((?:\\.|[^"\\])*)"/) || [])[1] || '';
    const native = (raw.match(/native:"((?:\\.|[^"\\])*)"/) || [])[1] || '';

    items.push({ id, anilistIds, malIds, english, romaji, native });
  }
  return items;
}

/**
 * Parse Miruro's `tracks:[{track:"ssub",providers:[...]}]` from `/watch/<id>/x?ep=<ep>`.
 */
export function parseMiruroWatchTracks(html, mode = 'sub') {
  const startIdx = html.indexOf('tracks:[');
  if (startIdx < 0) return null;
  const endIdx = html.indexOf('],config:', startIdx);
  const tracksStr = endIdx > startIdx ? html.slice(startIdx + 8, endIdx) : html.slice(startIdx + 8, startIdx + 90000);

  const wantedTracks = mode === 'dub' ? ['dub'] : ['ssub', 'sub'];
  const trackParts = tracksStr.split(/\{track:"/).slice(1);

  for (const wanted of wantedTracks) {
    const trackChunk = trackParts.find(p => p.startsWith(`${wanted}"`));
    if (!trackChunk) continue;

    // Extract any subtitles in this track
    const subtitles = [];
    const subRegex = /\{[^}]*?(?:language|label):"([^"]+)"[^}]*?file:"(https?:\/\/[^"]+)"[^}]*?\}/g;
    let sm;
    while ((sm = subRegex.exec(trackChunk)) !== null) {
      subtitles.push({
        lang: sm[1],
        url: sm[2],
        default: /default:true/.test(sm[0])
      });
    }

    // Extract servers and streams
    const serverParts = trackChunk.split(/\{server:"/).slice(1);
    const streams = [];
    for (const srv of serverParts) {
      const serverName = (srv.match(/^([^"]+)"/) || [])[1] || 'Miruro';
      const referer = (srv.match(/Referer:"([^"]*)"/) || [])[1] || `${MIRURO_BASE}/`;
      const origin = (srv.match(/Origin:"([^"]*)"/) || [])[1] || '';
      const streamsMatch = srv.match(/streams:\[([\s\S]*?)\]/);
      if (!streamsMatch) continue;

      const streamEntries = streamsMatch[1].split(/\},\{url:"/);
      for (let i = 0; i < streamEntries.length; i++) {
        const entry = i === 0 ? streamEntries[i] : `{url:"${streamEntries[i]}`;
        const urlMatch = entry.match(/url:"(https?:\/\/[^"]+)"/);
        if (!urlMatch) continue;
        const format = (entry.match(/format:"([^"]+)"/) || [])[1] || (urlMatch[1].includes('.m3u8') ? 'hls' : 'mp4');
        const quality = (entry.match(/quality:"([^"]+)"/) || [])[1] || '';
        streams.push({
          serverName,
          url: urlMatch[1],
          format,
          quality,
          referer: referer || `${MIRURO_BASE}/`,
          origin
        });
      }
    }

    if (streams.length > 0) {
      return { track: wanted, streams, subtitles };
    }
  }

  return null;
}

async function searchMiruro(candidates, anilistId = null) {
  const queries = Array.from(
    new Set(
      candidates
        .filter(Boolean)
        .map(s => String(s).trim())
        .filter(s => s.length >= 2 && /[a-zA-Z0-9\u3040-\u30ff]/.test(s))
    )
  ).slice(0, 5);

  // If only Chinese candidates were provided, include them as fallback
  if (queries.length === 0) {
    for (const c of candidates.filter(Boolean).slice(0, 3)) {
      queries.push(String(c).trim());
    }
  }

  const deadline = Date.now() + 9000;
  let lastError = null;

  for (const q of queries) {
    if (Date.now() >= deadline) break;
    const cacheKey = `${anilistId || ''}:${q.toLowerCase()}`;
    if (searchCache.has(cacheKey)) return { show: searchCache.get(cacheKey), error: null };
    if (searchMissCache.has(cacheKey)) continue;

    try {
      const res = await fetch(`${MIRURO_BASE}/search?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/html' },
        signal: AbortSignal.timeout(Math.min(5500, Math.max(2000, deadline - Date.now())))
      });

      if (res.status === 403 || res.status === 503) {
        const body = await res.text().catch(() => '');
        const isCf = res.headers.get('cf-mitigated') || /just a moment|cloudflare/i.test(body);
        const err = new Error(`Miruro (ani-cli) 回傳 HTTP ${res.status}${isCf ? '（Cloudflare 防護阻擋）' : ''}`);
        err.statusCode = res.status;
        err.reasonCode = isCf ? 'CLOUDFLARE_403' : `HTTP_${res.status}`;
        err.blocked = Boolean(isCf || res.status === 403);
        return { show: null, error: err };
      }
      if (!res.ok) continue;

      const html = await res.text();
      const items = parseMiruroSearchItems(html);
      if (items.length === 0) {
        searchMissCache.set(cacheKey, true);
        continue;
      }

      const scored = items
        .map(item => ({ ...item, score: scoreMatch(q, item, anilistId) }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 0.45) {
        searchCache.set(cacheKey, best);
        return { show: best, error: null };
      }
      searchMissCache.set(cacheKey, true);
    } catch (err) {
      lastError = err;
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') break;
    }
  }

  return { show: null, error: lastError };
}

export async function resolveMiruroStream({
  title,
  candidates = [],
  episode = 1,
  mode = 'sub',
  anilistId = null
}) {
  const queryList = [
    ...(Array.isArray(candidates) ? candidates : [candidates]),
    title
  ].filter(Boolean);
  const externalSearchUrl = `${MIRURO_BASE}/search?q=${encodeURIComponent(title || queryList[0] || '')}`;

  try {
    const { show, error: searchErr } = await searchMiruro(queryList, anilistId);
    if (!show?.id) {
      if (searchErr) {
        const isTimeout = searchErr.name === 'TimeoutError' || searchErr.name === 'AbortError';
        return {
          success: false,
          blocked: Boolean(searchErr.blocked),
          statusCode: searchErr.statusCode || null,
          reasonCode: isTimeout ? 'TIMEOUT' : (searchErr.reasonCode || 'NETWORK_ERROR'),
          externalSearchUrl,
          error: isTimeout ? 'Miruro (ani-cli) 連線逾時' : (searchErr.message || 'Miruro (ani-cli) 連線失敗')
        };
      }
      return {
        success: false,
        reasonCode: 'NOT_FOUND',
        externalSearchUrl,
        error: `Miruro (ani-cli) 查無《${title}》`
      };
    }

    const watchUrl = `${MIRURO_BASE}/watch/${show.id}/x?ep=${encodeURIComponent(String(episode))}`;
    let html = watchCache.get(watchUrl);
    if (!html) {
      const res = await fetch(watchUrl, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': `${MIRURO_BASE}/` },
        signal: AbortSignal.timeout(7000)
      });
      if (res.status === 403 || res.status === 503) {
        return {
          success: false,
          blocked: true,
          statusCode: res.status,
          reasonCode: 'CLOUDFLARE_403',
          externalSearchUrl: watchUrl,
          error: `Miruro (ani-cli) 播放頁回傳 HTTP ${res.status}（Cloudflare 防護）`
        };
      }
      if (!res.ok) {
        return {
          success: false,
          statusCode: res.status,
          reasonCode: `HTTP_${res.status}`,
          externalSearchUrl: watchUrl,
          error: `Miruro (ani-cli) 播放頁載入失敗 (HTTP ${res.status})`
        };
      }
      html = await res.text();
      watchCache.set(watchUrl, html);
    }

    const parsed = parseMiruroWatchTracks(html, mode);
    if (!parsed || !parsed.streams.length) {
      return {
        success: false,
        reasonCode: 'EPISODE_NOT_FOUND',
        externalSearchUrl: watchUrl,
        error: `Miruro (ani-cli) 找不到《${show.english || show.romaji || title}》第 ${episode} 集 (${mode.toUpperCase()})`
      };
    }

    // Prefer HLS streams first, then MP4
    const picked = parsed.streams.find(s => s.format === 'hls') || parsed.streams[0];
    const referer = picked.referer || `${MIRURO_BASE}/`;
    const isMp4 = picked.format !== 'hls' && !picked.url.includes('.m3u8');
    const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(picked.url)}&referer=${encodeURIComponent(referer)}`;

    const rawSubs = parsed.subtitles.map(s => ({
      lang: s.lang || 'Subtitles',
      url: s.url,
      default: Boolean(s.default)
    }));

    const hasZh = rawSubs.some(s => /chinese|繁|简|簡|zh|cht|chs/i.test(s.lang));
    const finalSubs = [...rawSubs];
    if (!hasZh && rawSubs.length > 0) {
      const baseSub = rawSubs.find(s => /en/i.test(s.lang)) || rawSubs[0];
      if (baseSub?.url) {
        finalSubs.unshift(
          {
            lang: '繁體中文 (TW/HK - AI繁中)',
            url: `/api/subtitles/translate?url=${encodeURIComponent(baseSub.url)}&referer=${encodeURIComponent(referer)}&to=zh-TW`,
            default: true,
            isAutoTranslated: true
          },
          {
            lang: '简体中文 (CN - AI简中)',
            url: `/api/subtitles/translate?url=${encodeURIComponent(baseSub.url)}&referer=${encodeURIComponent(referer)}&to=zh-CN`,
            default: false,
            isAutoTranslated: true
          }
        );
      }
    }

    const proxiedSubtitles = finalSubs.map(s => ({
      ...s,
      url: s.isAutoTranslated ? s.url : `/api/proxy?url=${encodeURIComponent(s.url)}&referer=${encodeURIComponent(referer)}`
    }));

    return {
      success: true,
      animeTitle: show.english || show.romaji || title,
      episode: Number(episode),
      mode: parsed.track === 'dub' ? 'dub' : 'sub',
      serverName: `Miruro / ${picked.serverName} (ani-cli ${picked.format.toUpperCase()})`,
      streamUrl: picked.url,
      proxiedStreamUrl,
      isMp4,
      subtitles: finalSubs,
      proxiedSubtitles,
      referer
    };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      success: false,
      reasonCode: isTimeout ? 'TIMEOUT' : 'EXCEPTION',
      externalSearchUrl,
      error: `Miruro (ani-cli) 解析失敗: ${err.message}`
    };
  }
}

export const resolveAllAnimeStream = resolveMiruroStream;
export default { resolveAllAnimeStream, resolveMiruroStream, decodeAllAnimeSourceUrl, parseMiruroSearchItems, parseMiruroWatchTracks };

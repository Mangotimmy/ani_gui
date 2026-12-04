// server/services/sources/allanime.js - Official pystardust/ani-cli Miruro.cx Stream Engine
import { BoundedCache } from '../cache.js';
import { normalizeSubtitleTracks, buildProxiedSubtitleTracks, buildAiTranslatedSubtitleTracks } from '../subtitleTracks.js';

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

export function unescapeJsString(str = '') {
  return String(str).replace(
    /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\\/"'nrtbf]))/g,
    (m, uBrace, u4, x2, esc) => {
      if (uBrace) return String.fromCodePoint(parseInt(uBrace, 16));
      if (u4) return String.fromCharCode(parseInt(u4, 16));
      if (x2) return String.fromCharCode(parseInt(x2, 16));
      switch (esc) {
        case '\\': return '\\';
        case '/': return '/';
        case '"': return '"';
        case "'": return "'";
        case 'n': return '\n';
        case 'r': return '\r';
        case 't': return '\t';
        case 'b': return '\b';
        case 'f': return '\f';
        default: return m;
      }
    }
  );
}

function readQuotedString(str, startIdx) {
  const quote = str[startIdx];
  let i = startIdx + 1;
  let escaped = false;
  while (i < str.length) {
    const ch = str[i];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === quote) {
      const rawInner = str.slice(startIdx + 1, i);
      return {
        value: unescapeJsString(rawInner),
        raw: str.slice(startIdx, i + 1),
        nextIdx: i + 1
      };
    }
    i++;
  }
  return {
    value: unescapeJsString(str.slice(startIdx + 1)),
    raw: str.slice(startIdx),
    nextIdx: str.length
  };
}

export function extractBracketed(str, openIdx, openChar = '[', closeChar = ']') {
  if (!str || openIdx < 0 || str[openIdx] !== openChar) return null;
  let depth = 0;
  let inString = null;
  let escaped = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return str.slice(openIdx, i + 1);
    }
  }
  return null;
}

export function extractTopLevelObjects(arrayBody) {
  const trimmed = String(arrayBody || '').trim();
  if (!trimmed) return [];
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']')
    ? trimmed.slice(1, -1)
    : trimmed;

  const objs = [];
  let inString = null;
  let escaped = false;
  let braceDepth = 0;
  let bracketDepth = 0;
  let objStart = -1;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']') {
      if (bracketDepth > 0) bracketDepth--;
    } else if (ch === '{') {
      if (braceDepth === 0 && bracketDepth === 0) objStart = i;
      braceDepth++;
    } else if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      if (braceDepth === 0 && bracketDepth === 0 && objStart >= 0) {
        objs.push(inner.slice(objStart, i + 1));
        objStart = -1;
      }
    }
  }

  return objs;
}

function parseTopLevelKeyValues(objStr) {
  const props = {};
  const trimmed = String(objStr || '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return props;

  let i = 1;
  const end = trimmed.length - 1;
  while (i < end) {
    while (i < end && (trimmed[i] === ',' || /\s/.test(trimmed[i]))) i++;
    if (i >= end) break;

    let key = '';
    if (trimmed[i] === '"' || trimmed[i] === "'") {
      const q = readQuotedString(trimmed, i);
      key = q.value;
      i = q.nextIdx;
    } else {
      const kStart = i;
      while (i < end && /[a-zA-Z0-9_$-]/.test(trimmed[i])) i++;
      key = trimmed.slice(kStart, i);
    }

    while (i < end && /\s/.test(trimmed[i])) i++;
    if (!key || trimmed[i] !== ':') {
      // Skip unexpected token until top-level comma
      let inStr = null;
      let esc = false;
      let depth = 0;
      while (i < end) {
        const ch = trimmed[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'" || ch === '`') {
          inStr = ch;
        } else if (ch === '{' || ch === '[' || ch === '(') {
          depth++;
        } else if (ch === '}' || ch === ']' || ch === ')') {
          if (depth > 0) depth--;
        } else if (ch === ',' && depth === 0) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    i++; // skip ':'
    while (i < end && /\s/.test(trimmed[i])) i++;
    if (i >= end) break;

    let val;
    if (trimmed[i] === '"' || trimmed[i] === "'") {
      const q = readQuotedString(trimmed, i);
      val = { type: 'string', value: q.value, raw: q.raw };
      i = q.nextIdx;
    } else if (trimmed[i] === '{') {
      const rawObj = extractBracketed(trimmed, i, '{', '}');
      if (rawObj) {
        val = { type: 'object', raw: rawObj };
        i += rawObj.length;
      } else {
        break;
      }
    } else if (trimmed[i] === '[') {
      const rawArr = extractBracketed(trimmed, i, '[', ']');
      if (rawArr) {
        val = { type: 'array', raw: rawArr };
        i += rawArr.length;
      } else {
        break;
      }
    } else {
      const vStart = i;
      let inStr = null;
      let esc = false;
      let depth = 0;
      while (i < end) {
        const ch = trimmed[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'" || ch === '`') {
          inStr = ch;
        } else if (ch === '{' || ch === '[' || ch === '(') {
          depth++;
        } else if (ch === '}' || ch === ']' || ch === ')') {
          if (depth === 0) break;
          depth--;
        } else if (ch === ',' && depth === 0) {
          break;
        }
        i++;
      }
      val = { type: 'primitive', raw: trimmed.slice(vStart, i).trim() };
    }

    props[key] = val;
  }

  return props;
}

function getStringProp(props, keys) {
  for (const k of keys) {
    const entry = props[k];
    if (entry && entry.type === 'string') {
      return entry.value.trim();
    }
  }
  return '';
}

function parseBooleanishProp(entry) {
  if (!entry) return false;
  if (entry.type === 'string') {
    return /^(?:true|1)$/i.test(entry.value.trim());
  }
  if (entry.type === 'primitive') {
    return /^(?:true|!0|1)$/i.test(entry.raw.trim());
  }
  return false;
}

function extractHeadersObject(entry) {
  if (!entry || entry.type !== 'object') return null;
  const hProps = parseTopLevelKeyValues(entry.raw);
  const out = {};
  for (const [k, v] of Object.entries(hProps)) {
    if (v?.type === 'string' && v.value !== '') {
      out[k] = v.value;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function collectSubtitleCandidatesFromObject(objStr, { inSubtitleArray = false, out = [] } = {}) {
  const props = parseTopLevelKeyValues(objStr);

  if (inSubtitleArray) {
    out.push({ props, explicit: true });
  } else {
    const hasUrl = Boolean(getStringProp(props, ['file', 'url', 'src', 'href']));
    const hasLabel = Boolean(getStringProp(props, ['language', 'label', 'lang', 'srclang', 'name']));
    if (hasUrl && hasLabel) {
      out.push({ props, explicit: false });
    }
  }

  for (const [key, val] of Object.entries(props)) {
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'streams') continue; // never scan stream objects as subtitles
    const isSubArrKey = lowerKey === 'subtitles' || lowerKey === 'subs' || lowerKey === 'captions';

    if (val?.type === 'array') {
      const items = extractTopLevelObjects(val.raw);
      for (const item of items) {
        collectSubtitleCandidatesFromObject(item, {
          inSubtitleArray: inSubtitleArray || isSubArrKey,
          out
        });
      }
    } else if (val?.type === 'object') {
      collectSubtitleCandidatesFromObject(val.raw, {
        inSubtitleArray: false,
        out
      });
    }
  }

  return out;
}

function resolveStreamCandidateUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!u || /^(?:data|blob|javascript):/i.test(u)) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('//')) return `https:${u}`;
  if (u.startsWith('/')) return `${MIRURO_BASE}${u}`;
  return '';
}

/**
 * Parse Miruro's `tracks:[{track:"ssub",providers:[...]}]` from `/watch/<id>/x?ep=<ep>`.
 */
export function parseMiruroWatchTracks(html, mode = 'sub') {
  const source = String(html || '');
  if (!source) return null;

  const wantedTracks = mode === 'dub' ? ['dub'] : ['ssub', 'sub'];
  const tracksRegex = /["']?tracks["']?\s*:\s*\[/g;
  let match;

  while ((match = tracksRegex.exec(source)) !== null) {
    const openBracketIdx = match.index + match[0].lastIndexOf('[');
    const tracksArrayStr = extractBracketed(source, openBracketIdx, '[', ']');
    if (!tracksArrayStr) continue;

    const trackObjects = extractTopLevelObjects(tracksArrayStr);
    if (trackObjects.length === 0) continue;

    const parsedTracks = trackObjects.map(objStr => {
      const props = parseTopLevelKeyValues(objStr);
      const trackName = getStringProp(props, ['track', 'type', 'kind']).toLowerCase();
      return { objStr, props, trackName };
    });

    for (const wanted of wantedTracks) {
      const trackEntry = parsedTracks.find(t => t.trackName === wanted);
      if (!trackEntry) continue;

      const { objStr: trackObjStr, props: trackProps } = trackEntry;

      // 1. Extract servers and streams (supports quoted/reordered keys & nested objects)
      const serverObjects = [];
      for (const containerKey of ['providers', 'servers']) {
        if (trackProps[containerKey]?.type === 'array') {
          serverObjects.push(...extractTopLevelObjects(trackProps[containerKey].raw));
        }
      }
      if (serverObjects.length === 0 && trackProps.streams?.type === 'array') {
        serverObjects.push(trackObjStr);
      }

      const streams = [];
      for (const srvObjStr of serverObjects) {
        const srvProps = parseTopLevelKeyValues(srvObjStr);
        const serverName = getStringProp(srvProps, ['server', 'name', 'provider', 'id']) || 'Miruro';
        const srvHeaders = extractHeadersObject(srvProps.headers) || {};
        const referer =
          srvHeaders.Referer ||
          srvHeaders.referer ||
          getStringProp(srvProps, ['Referer', 'referer']) ||
          `${MIRURO_BASE}/`;
        const origin =
          srvHeaders.Origin ||
          srvHeaders.origin ||
          getStringProp(srvProps, ['Origin', 'origin']) ||
          '';

        if (srvProps.streams?.type !== 'array') continue;
        const streamObjs = extractTopLevelObjects(srvProps.streams.raw);
        for (const streamObjStr of streamObjs) {
          const stProps = parseTopLevelKeyValues(streamObjStr);
          const rawUrl = getStringProp(stProps, ['url', 'src', 'file', 'href']);
          const url = resolveStreamCandidateUrl(rawUrl);
          if (!url) continue;

          const format =
            getStringProp(stProps, ['format', 'type']) ||
            (url.toLowerCase().includes('.m3u8') ? 'hls' : 'mp4');
          const quality = getStringProp(stProps, ['quality', 'label', 'res', 'resolution']) || '';

          streams.push({
            serverName,
            url,
            format,
            quality,
            referer: referer || `${MIRURO_BASE}/`,
            origin
          });
        }
      }

      // 2. Extract subtitle objects cleanly across key ordering, quoting, escaping & nested objects
      const rawCandidates = collectSubtitleCandidatesFromObject(trackObjStr);
      const subtitles = [];
      const seenSubUrls = new Set();

      for (const { props: subProps, explicit } of rawCandidates) {
        const kind = getStringProp(subProps, ['kind']).toLowerCase();
        const typeToken = getStringProp(subProps, ['type']).toLowerCase();
        if (
          ['thumbnails', 'chapters', 'metadata'].includes(kind) ||
          ['thumbnails', 'chapters', 'metadata'].includes(typeToken)
        ) {
          continue;
        }

        const rawUrl = getStringProp(subProps, ['file', 'url', 'src', 'href']);
        if (!rawUrl || /^(?:data|blob|javascript):/i.test(rawUrl)) continue;
        if (!explicit && /\.m3u8(?:[?#]|$)/i.test(rawUrl)) continue;

        const dedupeKey = rawUrl.toLowerCase();
        if (seenSubUrls.has(dedupeKey)) continue;
        seenSubUrls.add(dedupeKey);

        const label = getStringProp(subProps, ['label', 'name']);
        const language = getStringProp(subProps, ['language', 'lang', 'srclang', 'langCode']);
        const format = getStringProp(subProps, ['format', 'type']);
        const subHeaders = extractHeadersObject(subProps.headers);
        const isDefault = parseBooleanishProp(subProps.default);

        subtitles.push({
          url: rawUrl,
          lang: label || language || 'Subtitles',
          label: label || '',
          language: language || '',
          ...(format ? { format } : {}),
          ...(subHeaders ? { headers: subHeaders } : {}),
          default: isDefault
        });
      }

      if (streams.length > 0) {
        return { track: wanted, streams, subtitles };
      }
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
    const isHlsStream = (s) => {
      const fmt = String(s?.format || '').toLowerCase();
      const u = String(s?.url || '').toLowerCase();
      return fmt === 'hls' || fmt === 'm3u8' || u.includes('.m3u8');
    };
    const picked = parsed.streams.find(isHlsStream) || parsed.streams[0];
    const referer = picked.referer || `${MIRURO_BASE}/`;
    const isMp4 = !isHlsStream(picked);
    const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(picked.url)}&referer=${encodeURIComponent(referer)}`;
    const headers = {
      Referer: referer,
      'User-Agent': USER_AGENT,
      Origin: MIRURO_BASE
    };

    const baseSubs = normalizeSubtitleTracks({
      tracks: parsed.subtitles,
      referer,
      headers,
      source: 'allanime'
    });

    const labelOf = (sub) => `${sub.lang || ''} ${sub.label || ''} ${sub.langCode || ''}`;
    const hasZh = baseSubs.some(s => /chinese|繁|简|簡|中文|cht|chs|\b(?:zh|chi|zho)\b/i.test(labelOf(s)));
    const finalSubs = [...baseSubs];
    if (!hasZh) {
      const baseSub = baseSubs.find(s => /eng|english|\ben\b/i.test(labelOf(s))) || baseSubs[0];
      if (baseSub?.url) {
        finalSubs.unshift(...buildAiTranslatedSubtitleTracks({
          url: baseSub.url,
          referer,
          headers,
          source: 'allanime'
        }));
      }
    }

    const proxiedSubtitles = buildProxiedSubtitleTracks(finalSubs);
    const formatBadge = (picked.format || (isMp4 ? 'mp4' : 'hls')).toUpperCase();

    return {
      success: true,
      animeTitle: show.english || show.romaji || title,
      episode: Number(episode),
      mode: parsed.track === 'dub' ? 'dub' : 'sub',
      serverName: `Miruro / ${picked.serverName} (ani-cli ${formatBadge})`,
      streamUrl: picked.url,
      proxiedStreamUrl,
      isMp4,
      type: isMp4 ? 'mp4' : 'hls',
      headers,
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

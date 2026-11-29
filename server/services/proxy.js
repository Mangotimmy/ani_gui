// server/services/proxy.js - High-performance HLS & Subtitle Streaming Proxy with Disk Caching
import fs from 'fs';
import { Readable } from 'stream';
import { mediaCache } from './mediaCache.js';
import { prefetchFromPlaylistText } from './segmentPrefetcher.js';
import { convertSubtitleToVtt, detectSubtitleFormat, ensureWebVtt } from './localSubtitleService.js';

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_REFERER = 'https://zokoanime.video/';

/**
 * Rewrites an M3U8 playlist so all child playlists, video segments,
 * and key/init URLs route through the local proxy with proper Referer.
 */
function rewriteM3U8(content, baseUrl, referer, cookies = '') {
  const lines = content.split(/\r?\n/);
  const cookieParam = cookies ? `&cookies=${encodeURIComponent(cookies)}` : '';
  const rewritten = lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;

    // Rewrite tag attributes containing URI="..."
    if (trimmed.startsWith('#')) {
      return trimmed.replace(/URI="([^"]+)"/g, (match, uri) => {
        try {
          const resolvedUri = new URL(uri, baseUrl).href;
          const proxyUri = `/api/proxy?url=${encodeURIComponent(resolvedUri)}&referer=${encodeURIComponent(referer)}${cookieParam}`;
          return `URI="${proxyUri}"`;
        } catch {
          return match;
        }
      });
    }

    // Playlist or segment URI line
    try {
      const resolvedUri = new URL(trimmed, baseUrl).href;
      return `/api/proxy?url=${encodeURIComponent(resolvedUri)}&referer=${encodeURIComponent(referer)}${cookieParam}`;
    } catch {
      return line;
    }
  });

  return rewritten.join('\n');
}

/**
 * Express handler for /api/proxy
 * Proxies M3U8 playlists, TS segments (.ts / .ts.jpg), and VTT subtitles with Disk Caching.
 */
export async function handleProxyStream(req, res) {
  const targetUrl = req.query.url;
  const referer = req.query.referer || DEFAULT_REFERER;

  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing "url" query parameter' });
  }

  try {
    const isM3U8Url = targetUrl.toLowerCase().includes('.m3u8');
    const isVttUrl = targetUrl.toLowerCase().includes('.vtt');
    const isVideoSegment = targetUrl.includes('.ts') || 
                           targetUrl.includes('.jpg') || 
                           targetUrl.includes('.mp4') || 
                           targetUrl.includes('.m4s');

    // 1. Check Disk Cache for Video Segments (Instant HIT)
    if (isVideoSegment && !isM3U8Url && !isVttUrl) {
      const cached = mediaCache.getSegment(targetUrl);
      if (cached) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-Cache-Status');
        const isFmp4 = targetUrl.includes('.mp4') || targetUrl.includes('.m4s');
        res.setHeader('Content-Type', isFmp4 ? 'video/mp4' : 'video/mp2t');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('X-Cache-Status', 'HIT');

        if (req.method === 'HEAD') {
          res.status(200).setHeader('Content-Length', cached.size);
          return res.end();
        }

        if (req.headers.range) {
          const parts = String(req.headers.range).replace(/bytes=/, '').split('-');
          const start = Math.max(0, parseInt(parts[0], 10) || 0);
          let end = parts[1] ? parseInt(parts[1], 10) : cached.size - 1;
          if (!Number.isFinite(end) || end >= cached.size) end = cached.size - 1;
          if (start >= cached.size) {
            res.status(416).setHeader('Content-Range', `bytes */${cached.size}`);
            return res.end();
          }
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${cached.size}`);
          res.setHeader('Content-Length', end - start + 1);
          return fs.createReadStream(cached.filePath, { start, end }).pipe(res);
        } else {
          res.status(200);
          res.setHeader('Content-Length', cached.size);
          return fs.createReadStream(cached.filePath).pipe(res);
        }
      }
    }

    const headers = {
      'User-Agent': DEFAULT_USER_AGENT,
      'Referer': referer,
      'Accept': '*/*'
    };

    try {
      const origin = new URL(referer).origin;
      if (origin && origin !== 'null') {
        headers['Origin'] = origin;
      }
    } catch {}

    if (req.query.cookies) {
      headers['Cookie'] = req.query.cookies;
    }

    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const upstreamRes = await fetch(targetUrl, {
      headers,
      redirect: 'follow'
    });

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      console.warn(`[Proxy] Upstream error ${upstreamRes.status} for ${targetUrl}`);
      return res.status(upstreamRes.status).send(`Upstream returned ${upstreamRes.status}`);
    }

    const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    const effectiveUrl = upstreamRes.url || targetUrl;
    const isM3U8 = isM3U8Url ||
                   effectiveUrl.toLowerCase().includes('.m3u8') ||
                   contentType.includes('mpegurl') ||
                   contentType.includes('application/x-mpegurl');

    const isVtt = isVttUrl ||
                  effectiveUrl.toLowerCase().includes('.vtt') ||
                  contentType.includes('text/vtt');

    // Enable CORS for all proxied assets
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');

    // 1. M3U8 Playlist
    if (isM3U8) {
      const text = await upstreamRes.text();
      const cookies = req.query.cookies ? String(req.query.cookies) : '';
      const rewritten = rewriteM3U8(text, effectiveUrl, referer, cookies);

      // Warm the disk cache ahead of the player: the first segments of the selected
      // variant are downloaded in the background while the browser parses the playlist,
      // which removes the cold-start stall on every episode/seek.
      if (!req.query.noPrecache) {
        const cookies = req.query.cookies ? String(req.query.cookies) : undefined;
        const prefetchLimit = Math.max(1, Math.min(Number(process.env.ANIFLIX_PREFETCH_SEGMENTS || 6), 20));
        setTimeout(() => {
          prefetchFromPlaylistText(text, effectiveUrl, { referer, cookies, limit: prefetchLimit }).catch(() => {});
        }, 0);
      }

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      return res.status(upstreamRes.status).send(rewritten);
    }

    // 2. VTT Subtitles
    // `convert=to-trad|to-simp` is appended by the player when the user enabled the
    // automatic Traditional/Simplified conversion, so the same /api/proxy URL that
    // already carries the Referer can also deliver the converted text.
    if (isVtt) {
      const text = await upstreamRes.text();
      const convert = normalizeSubtitleConvertMode(req.query.convert);
      if (convert) {
        const body = await applySubtitleScriptConversion(ensureWebVtt(text), convert);
        res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
        res.setHeader('X-Subtitle-Format', 'vtt');
        res.setHeader('X-Subtitle-Convert', convert);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.status(upstreamRes.status).send(body);
      }
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(upstreamRes.status).send(text);
    }

    // 3. Video Segments (MPEG-TS, MP4, etc.)
    if (targetUrl.includes('.mp4') || contentType.includes('video/mp4') || contentType.includes('mp4')) {
      res.setHeader('Content-Type', 'video/mp4');
    } else if (targetUrl.includes('.ts') || targetUrl.includes('.jpg') || contentType.includes('video') || contentType.includes('octet-stream')) {
      res.setHeader('Content-Type', 'video/mp2t');
    } else {
      res.setHeader('Content-Type', contentType || 'application/octet-stream');
    }

    res.setHeader('Accept-Ranges', 'bytes');
    const contentLength = upstreamRes.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const contentRange = upstreamRes.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Cache-Status', 'MISS');
    res.status(upstreamRes.status);

    // Stream and cache segment simultaneously (only cache complete 200 OK responses, not 206 Partial Content)
    if (req.method === 'HEAD') {
      req.on('close', () => { try { upstreamRes.body?.cancel?.(); } catch {} });
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstreamRes.body);
    // Cache every complete 200 asset (TS, fMP4, MP4) — previously .mp4 was excluded so
    // the replayed/downloaded video was re-fetched from the CDN on every single watch.
    const upstreamLength = Number(contentLength || 0);
    const tooLargeToCache = upstreamLength > mediaCache.maxSingleFileBytes;
    const shouldCache = upstreamRes.status === 200 && !req.headers.range &&
                        !targetUrl.includes('.m3u8') && !targetUrl.includes('.vtt') && !tooLargeToCache;

    if (shouldCache) {
      const cacheFilePath = mediaCache.getSegmentPath(targetUrl);
      const tempFilePath = `${cacheFilePath}.${Date.now()}.tmp`;
      const fileWriteStream = fs.createWriteStream(tempFilePath);

      let isAborted = false;
      req.on('close', () => {
        if (!res.writableEnded) {
          isAborted = true;
        }
        nodeStream.destroy();
      });

      fileWriteStream.on('finish', () => {
        if (!isAborted) {
          try {
            fs.renameSync(tempFilePath, cacheFilePath);
            mediaCache.evictOldSegmentsIfNeeded();
          } catch {}
        } else {
          try { if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath); } catch {}
        }
      });

      fileWriteStream.on('error', () => {
        try { if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath); } catch {}
      });

      nodeStream.on('error', (err) => {
        try { if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath); } catch {}
        if (!res.headersSent) {
          res.status(500).end();
        }
      });

      // Feed client response
      nodeStream.pipe(res);
      // Tee to disk cache file
      nodeStream.pipe(fileWriteStream);
    } else {
      req.on('close', () => {
        nodeStream.destroy();
      });

      nodeStream.on('error', (err) => {
        if (!res.headersSent) {
          res.status(500).end();
        }
      });

      nodeStream.pipe(res);
    }

  } catch (err) {
    console.error(`[Proxy] Failed to proxy stream for ${targetUrl}:`, err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    }
  }
}

/**
 * Express handler for /api/proxy/image
 * High-performance image and thumbnail proxy with 30-day disk caching.
 */
export async function handleProxyImage(req, res) {
  const targetUrl = req.query.url;
  const requestedFormat = (req.query.format || '').toLowerCase().trim(); // 'avif', 'webp', 'jpg', 'jpeg'
  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing "url" query parameter' });
  }

  try {
    // 1. Determine effective URL and format preferences
    let effectiveTargetUrl = targetUrl;
    let acceptHeader = req.headers['accept'] || 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';

    if (requestedFormat === 'webp') {
      acceptHeader = 'image/webp,*/*;q=0.8';
      // Native YouTube WebP rewrite
      if (effectiveTargetUrl.includes('i.ytimg.com/vi/')) {
        effectiveTargetUrl = effectiveTargetUrl.replace('i.ytimg.com/vi/', 'i.ytimg.com/vi_webp/').replace(/\.(jpg|jpeg)$/i, '.webp');
      }
    } else if (requestedFormat === 'avif') {
      acceptHeader = 'image/avif,*/*;q=0.8';
    } else if (requestedFormat === 'jpg' || requestedFormat === 'jpeg') {
      acceptHeader = 'image/jpeg,*/*;q=0.8';
      if (effectiveTargetUrl.includes('i.ytimg.com/vi_webp/')) {
        effectiveTargetUrl = effectiveTargetUrl.replace('i.ytimg.com/vi_webp/', 'i.ytimg.com/vi/').replace(/\.webp$/i, '.jpg');
      }
    }

    // 2. Check disk cache with format distinction
    const cached = mediaCache.getImage(targetUrl, requestedFormat);
    if (cached) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Content-Length', cached.size);
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      res.setHeader('X-Cache-Status', 'HIT');
      return fs.createReadStream(cached.filePath).pipe(res);
    }

    // 3. Fetch upstream and stream it through while teeing to the disk cache
    let upstreamRes = await fetch(effectiveTargetUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'Accept': acceptHeader
      }
    });

    // Fallback to original URL if rewritten WebP/AVIF returned 404
    if (!upstreamRes.ok && effectiveTargetUrl !== targetUrl) {
      effectiveTargetUrl = targetUrl;
      upstreamRes = await fetch(effectiveTargetUrl, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          'Accept': 'image/*,*/*;q=0.8'
        }
      });
    }

    if (!upstreamRes.ok) {
      return res.status(upstreamRes.status).send('Image fetch failed');
    }

    let contentType = upstreamRes.headers.get('content-type') || 'image/jpeg';
    if (requestedFormat === 'webp' && (effectiveTargetUrl.endsWith('.webp') || contentType.includes('webp'))) {
      contentType = 'image/webp';
    } else if (requestedFormat === 'avif' && (effectiveTargetUrl.endsWith('.avif') || contentType.includes('avif'))) {
      contentType = 'image/avif';
    } else if ((requestedFormat === 'jpg' || requestedFormat === 'jpeg') && (effectiveTargetUrl.endsWith('.jpg') || contentType.includes('jpeg'))) {
      contentType = 'image/jpeg';
    }

    const upstreamLength = Number(upstreamRes.headers.get('content-length') || 0);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.setHeader('X-Cache-Status', 'MISS');
    if (upstreamLength > 0) res.setHeader('Content-Length', upstreamLength);

    if (!upstreamRes.body) return res.end();

    const nodeStream = Readable.fromWeb(upstreamRes.body);
    const tempPath = `${mediaCache.getImagePath(targetUrl, requestedFormat)}.${process.pid}.${Date.now()}.tmp`;
    const fileStream = fs.createWriteStream(tempPath);
    let aborted = false;

    nodeStream.on('error', () => {
      aborted = true;
      try { fileStream.destroy(); } catch {}
      try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
      if (!res.headersSent) res.status(502).end();
    });

    req.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
        nodeStream.destroy();
        try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
      }
    });

    fileStream.on('error', () => {
      aborted = true;
      try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
    });

    fileStream.on('finish', () => {
      if (aborted) return;
      mediaCache.commitImageTemp(targetUrl, tempPath, contentType, requestedFormat);
    });

    nodeStream.pipe(fileStream);
    nodeStream.on('end', () => { try { fileStream.end(); } catch {} });

    return nodeStream.pipe(res);

  } catch (err) {
    console.warn(`[ProxyImage] Failed for ${targetUrl}:`, err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    }
  }
}

// ---------------------------------------------------------------------------
// Remote subtitle proxy (/api/subtitles/proxy)
//
// Why a dedicated handler instead of reusing handleProxyStream:
//   * subtitles live on arbitrary CDNs that may return SRT / ASS / Big5 text,
//     while <track> only accepts UTF-8 WebVTT;
//   * the body is small (capped at 5 MB) so it can be buffered, transcoded and
//     converted (OpenCC) before it is sent;
//   * the target URL comes from the renderer, so it must be SSRF-guarded: http(s)
//     only, no loopback / private / link-local address literals.
// ---------------------------------------------------------------------------

const SUBTITLE_MAX_BYTES = 5 * 1024 * 1024;
const SUBTITLE_MAX_REDIRECTS = 3;
const SUBTITLE_CACHE_MAX_ENTRIES = 64;
const SUBTITLE_CACHE_MAX_ENTRY_BYTES = 512 * 1024;
const SUBTITLE_CACHE_TTL_MS = 30 * 60 * 1000;
const SUBTITLE_CONVERT_MODES = new Set(['to-trad', 'to-simp']);

// url|convert -> { at, body, format }
const subtitleMemoryCache = new Map();

// Subtitles may carry several `convert` values at once (the source builder emits
// `convert=1` to request WebVTT transcoding, the player appends `convert=to-trad`),
// so scan every value for a script conversion mode.
function normalizeSubtitleConvertMode(raw) {
  const values = Array.isArray(raw) ? raw : [raw];
  for (const value of values) {
    const mode = String(value || '').toLowerCase().trim();
    if (SUBTITLE_CONVERT_MODES.has(mode)) return mode;
  }
  return '';
}

function setSubtitleCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type, X-Subtitle-Format, X-Subtitle-Convert');
}

function subtitleProxyError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizeHostname(hostname) {
  return String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function parseIPv4Part(part) {
  const str = String(part || '').trim();
  if (!str) return NaN;
  if (/^0x[0-9a-f]+$/i.test(str)) return parseInt(str, 16);
  if (/^0[0-7]+$/.test(str) && str.length > 1) return parseInt(str, 8);
  if (/^\d+$/.test(str)) return Number(str);
  return NaN;
}

function isPrivateIPv4(host) {
  const raw = String(host || '').trim();
  // Bare integer IPv4 literals (http://2130706433/ === 127.0.0.1) and any other
  // all-numeric hostname are never a legitimate public subtitle host.
  if (/^\d+$/.test(raw)) return true;

  const parts = raw.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map(parseIPv4Part);
  // Octal / hex dotted forms (http://0x7f.0.0.1) are rejected outright when malformed.
  if (nums.some(n => !Number.isFinite(n) || n < 0 || n > 255)) return true;
  const [a, b] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;                 // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;       // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true;    // benchmarking nets
  if (a >= 224) return true;                               // multicast / reserved
  return false;
}

function isPrivateIPv6(host) {
  const h = String(host).toLowerCase();
  if (h === '::1' || h === '::') return true;
  if (h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd')) return true; // link-local / ULA
  if (h.startsWith('::ffff:')) return isPrivateIPv4(h.slice('::ffff:'.length));
  return false;
}

/**
 * Throws when `rawUrl` is not a plain public http(s) URL. Only literal
 * loopback / private / link-local hosts are rejected — the caller passes
 * renderer-supplied URLs, so this is the SSRF boundary.
 */
function assertPublicSubtitleTarget(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw subtitleProxyError('Invalid subtitle URL', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw subtitleProxyError('Only http(s) subtitle URLs are allowed', 403);
  }
  const host = normalizeHostname(url.hostname);
  if (!host) throw subtitleProxyError('Subtitle URL has no host', 400);
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal'
  ) {
    throw subtitleProxyError('Subtitle URL host is not allowed', 403);
  }
  // Bracketed IPv6 literals arrive already stripped of brackets.
  if (host.includes(':') ? isPrivateIPv6(host) : isPrivateIPv4(host)) {
    throw subtitleProxyError('Subtitle URL host is not allowed', 403);
  }
  return url;
}

function decodeSubtitleBuffer(buffer, contentType = '') {
  const charsetMatch = String(contentType || '').match(/charset=([^;]+)/i);
  const declaredCharset = (charsetMatch?.[1] || '').trim().toLowerCase().replace(/["']/g, '');
  if (declaredCharset && declaredCharset !== 'utf-8' && declaredCharset !== 'utf8') {
    try {
      return new TextDecoder(declaredCharset, { fatal: false }).decode(buffer);
    } catch {}
  }
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  if (!utf8.includes('\uFFFD')) return utf8;
  // Legacy Chinese subtitle files are still common: pick the candidate that
  // decodes with the fewest replacement characters.
  let best = utf8;
  let bestBad = (utf8.match(/\uFFFD/g) || []).length;
  for (const legacy of ['gbk', 'big5', 'utf-16le']) {
    try {
      const decoded = new TextDecoder(legacy, { fatal: false }).decode(buffer);
      if (!decoded.includes('\uFFFD')) return decoded;
      const bad = (decoded.match(/\uFFFD/g) || []).length;
      if (bad < bestBad) {
        best = decoded;
        bestBad = bad;
      }
    } catch {}
  }
  return best;
}

/**
 * Follows redirects manually so every hop is re-validated by the SSRF guard.
 */
async function fetchSubtitleText(rawUrl, { referer = '', cookies = '', maxBytes = SUBTITLE_MAX_BYTES } = {}) {
  let current = assertPublicSubtitleTarget(rawUrl);
  let response = null;

  for (let hop = 0; hop <= SUBTITLE_MAX_REDIRECTS; hop++) {
    const headers = {
      'User-Agent': DEFAULT_USER_AGENT,
      'Accept': 'text/vtt,text/srt,text/plain,application/x-subrip,*/*'
    };
    if (referer) {
      headers.Referer = referer;
      try {
        const origin = new URL(referer).origin;
        if (origin && origin !== 'null' && /^https?:/i.test(origin)) headers.Origin = origin;
      } catch {}
    }
    if (cookies) headers.Cookie = cookies;

    response = await fetch(current.href, { headers, redirect: 'manual' });

    const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
    if (!isRedirect) break;
    const location = response.headers.get('location');
    if (!location) break;
    try { await response.body?.cancel?.(); } catch {}
    current = assertPublicSubtitleTarget(new URL(location, current).href);
    response = null;
  }

  if (!response) throw subtitleProxyError('Subtitle fetch failed (too many redirects)', 502);
  if (!response.ok) {
    try { await response.body?.cancel?.(); } catch {}
    throw subtitleProxyError(`Upstream subtitle error ${response.status}`, response.status === 404 ? 404 : 502);
  }

  const contentType = response.headers.get('content-type') || '';
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) {
    try { await response.body?.cancel?.(); } catch {}
    throw subtitleProxyError('Subtitle file is too large (limit 5 MB)', 413);
  }

  if (!response.body) {
    return { text: '', contentType, finalUrl: current.href };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch {}
      throw subtitleProxyError('Subtitle file is too large (limit 5 MB)', 413);
    }
    chunks.push(Buffer.from(value));
  }

  const buffer = Buffer.concat(chunks);
  return { text: decodeSubtitleBuffer(buffer, contentType), contentType, finalUrl: current.href };
}

let openccModulePromise = null;
const openccConverters = { 'to-trad': null, 'to-simp': null };

/** Lazily loads opencc-js; a missing/broken module degrades to "no conversion". */
async function loadOpenccConverter(mode) {
  if (openccConverters[mode]) return openccConverters[mode];
  try {
    if (!openccModulePromise) {
      openccModulePromise = import('opencc-js').catch(() => null);
    }
    const mod = await openccModulePromise;
    const OpenCC = mod?.default?.Converter ? mod.default : mod;
    if (!OpenCC || typeof OpenCC.Converter !== 'function') return null;
    openccConverters[mode] = mode === 'to-trad'
      ? OpenCC.Converter({ from: 'cn', to: 'tw' })
      : OpenCC.Converter({ from: 'tw', to: 'cn' });
    return openccConverters[mode];
  } catch {
    return null;
  }
}

/** Applies Traditional <-> Simplified conversion to a WebVTT body. */
async function applySubtitleScriptConversion(text, mode) {
  const convert = normalizeSubtitleConvertMode(mode);
  if (!convert) return text;
  const converter = await loadOpenccConverter(convert);
  if (!converter) return text;
  try {
    return converter(String(text || ''));
  } catch {
    return text;
  }
}

function subtitleCacheGet(key) {
  const entry = subtitleMemoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > SUBTITLE_CACHE_TTL_MS) {
    subtitleMemoryCache.delete(key);
    return null;
  }
  return entry;
}

function subtitleCacheSet(key, value) {
  // Only small tracks are worth caching; a burst of huge files must not pin hundreds of
  // megabytes of subtitle text in the server process.
  if (!value || typeof value.body !== 'string' || value.body.length > SUBTITLE_CACHE_MAX_ENTRY_BYTES) return;
  if (subtitleMemoryCache.size >= SUBTITLE_CACHE_MAX_ENTRIES) {
    const oldest = subtitleMemoryCache.keys().next().value;
    if (oldest !== undefined) subtitleMemoryCache.delete(oldest);
  }
  subtitleMemoryCache.set(key, { at: Date.now(), ...value });
}

/**
 * Express handler for the proxied remote subtitle endpoint.
 *
 * Query parameters:
 *   url      (required) absolute http(s) subtitle URL
 *   referer  optional Referer/Origin to send upstream
 *   cookies  optional Cookie header to send upstream
 *   convert  optional 'to-trad' | 'to-simp' (OpenCC)
 *
 * Always answers UTF-8 `text/vtt` (SRT/ASS are converted) with
 * `Access-Control-Allow-Origin: *` and an `X-Subtitle-Format` header.
 */
export async function handleSubtitleProxy(req, res) {
  const targetUrl = req.query.url;
  const convert = normalizeSubtitleConvertMode(req.query.convert);
  const referer = String(req.query.referer || '');
  const cookies = String(req.query.cookies || '');

  setSubtitleCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing "url" query parameter' });
  }

  try {
    const validated = assertPublicSubtitleTarget(targetUrl);
    const cacheKey = `${convert}|${validated.href}|${referer}`;
    const cached = subtitleCacheGet(cacheKey);

    if (cached) {
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('X-Subtitle-Format', cached.format || 'vtt');
      res.setHeader('X-Cache-Status', 'HIT');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', Buffer.byteLength(cached.body, 'utf8'));
        return res.status(200).end();
      }
      return res.status(200).send(cached.body);
    }

    const { text, contentType, finalUrl } = await fetchSubtitleText(validated.href, { referer, cookies });
    const sourceFormat = detectSubtitleFormat({ content: text, url: finalUrl, contentType });
    let body = convertSubtitleToVtt(text, sourceFormat);
    if (convert) body = await applySubtitleScriptConversion(body, convert);

    subtitleCacheSet(cacheKey, { body, format: sourceFormat });

    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('X-Subtitle-Format', sourceFormat);
    if (convert) res.setHeader('X-Subtitle-Convert', convert);
    res.setHeader('X-Cache-Status', 'MISS');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Length', Buffer.byteLength(body, 'utf8'));

    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(body);
  } catch (err) {
    const statusCode = Number(err?.statusCode) || 500;
    if (statusCode >= 500) {
      console.warn(`[SubtitleProxy] Failed for ${targetUrl}:`, err.message);
    }
    if (!res.headersSent) {
      return res.status(statusCode).json({ error: err.message || 'Subtitle proxy failed' });
    }
  }
}

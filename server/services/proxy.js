// server/services/proxy.js - High-performance HLS & Subtitle Streaming Proxy with Disk Caching
import fs from 'fs';
import { Readable } from 'stream';
import { mediaCache } from './mediaCache.js';
import { prefetchFromPlaylistText } from './segmentPrefetcher.js';
import { convertSubtitleToVtt, detectSubtitleFormat } from './localSubtitleService.js';

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_REFERER = 'https://zokoanime.video/';
const SUBTITLE_EXT_RE = /\.(?:vtt|webvtt|srt|ass|ssa)$/i;
const SUBTITLE_CT_RE = /(?:text\/vtt|webvtt|subrip|x-subrip|\/srt\b|\/ass\b|\/ssa\b)/i;

export function setProxyCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Cache-Status, X-Subtitle-Format, X-Subtitle-Convert'
  );
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function getUrlPathnameLower(rawUrl) {
  try {
    return new URL(String(rawUrl)).pathname.toLowerCase();
  } catch {
    return String(rawUrl || '').toLowerCase().split(/[?#]/)[0];
  }
}

function isSubtitleOnlyPlaylist(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.some(l => l.startsWith('#EXT-X-STREAM-INF'))) return false;
  const mediaUris = lines.filter(l => !l.startsWith('#'));
  if (mediaUris.length === 0) {
    return lines.some(l => l.startsWith('#EXT-X-MEDIA') && /TYPE=SUBTITLES/i.test(l));
  }
  return mediaUris.every(u => SUBTITLE_EXT_RE.test(getUrlPathnameLower(u)));
}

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
        if (/^(?:data|blob):/i.test(uri) || uri.startsWith('/api/proxy?')) {
          return match;
        }
        try {
          const resolvedUri = new URL(uri, baseUrl).href;
          const proxyUri = `/api/proxy?url=${encodeURIComponent(resolvedUri)}&referer=${encodeURIComponent(referer)}${cookieParam}`;
          return `URI="${proxyUri}"`;
        } catch {
          return match;
        }
      });
    }

    if (/^(?:data|blob):/i.test(trimmed) || trimmed.startsWith('/api/proxy?')) {
      return line;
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
 * Proxies M3U8 playlists, TS segments (.ts / .ts.jpg), and VTT/SRT/ASS subtitles with Disk Caching.
 */
export async function handleProxyStream(req, res) {
  setProxyCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const rawTargetUrl = req.query.url;
  const referer = req.query.referer || DEFAULT_REFERER;

  if (!rawTargetUrl) {
    return res.status(400).json({ error: 'Missing "url" query parameter' });
  }

  let parsedTargetUrl;
  try {
    parsedTargetUrl = new URL(String(rawTargetUrl).trim());
  } catch {
    return res.status(400).json({ error: 'Invalid "url" query parameter' });
  }
  if (parsedTargetUrl.protocol !== 'http:' && parsedTargetUrl.protocol !== 'https:') {
    return res.status(400).json({ error: 'Only http(s) URLs are allowed' });
  }
  const targetUrl = parsedTargetUrl.href;

  try {
    const targetPathname = getUrlPathnameLower(targetUrl);
    const isM3U8Url = /\.m3u8$/i.test(targetPathname);
    const isSubtitleUrl = SUBTITLE_EXT_RE.test(targetPathname);
    const isVideoSegment = /\.(?:ts|jpe?g|mp4|m4s|m4v|aac|m4a)$/i.test(targetPathname);

    // 1. Check Disk Cache for Video Segments (Instant HIT)
    if (isVideoSegment && !isM3U8Url && !isSubtitleUrl) {
      const cached = mediaCache.getSegment(targetUrl);
      if (cached) {
        const isFmp4 = /\.(?:mp4|m4s|m4v)$/i.test(targetPathname);
        res.setHeader('Content-Type', isFmp4 ? 'video/mp4' : 'video/mp2t');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('X-Cache-Status', 'HIT');

        if (req.method === 'HEAD') {
          res.status(200).setHeader('Content-Length', cached.size);
          return res.end();
        }

        if (req.headers.range) {
          const m = String(req.headers.range).trim().match(/^bytes=(\d*)-(\d*)$/i);
          if (!m || (!m[1] && !m[2])) {
            res.status(416).setHeader('Content-Range', `bytes */${cached.size}`);
            return res.end();
          }
          let start, end;
          if (m[1] === '') {
            const suffix = Number(m[2]);
            if (!Number.isFinite(suffix) || suffix <= 0 || cached.size === 0) {
              res.status(416).setHeader('Content-Range', `bytes */${cached.size}`);
              return res.end();
            }
            start = Math.max(0, cached.size - suffix);
            end = cached.size - 1;
          } else {
            start = Number(m[1]);
            end = m[2] === '' ? cached.size - 1 : Number(m[2]);
          }
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= cached.size || end < start) {
            res.status(416).setHeader('Content-Range', `bytes */${cached.size}`);
            return res.end();
          }
          end = Math.min(end, cached.size - 1);
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${cached.size}`);
          res.setHeader('Content-Length', end - start + 1);
          const stream = fs.createReadStream(cached.filePath, { start, end });
          req.on('close', () => stream.destroy());
          stream.on('error', () => {
            if (!res.headersSent) res.status(500).end();
            else res.end();
          });
          return stream.pipe(res);
        } else {
          res.status(200);
          res.setHeader('Content-Length', cached.size);
          const stream = fs.createReadStream(cached.filePath);
          req.on('close', () => stream.destroy());
          stream.on('error', () => {
            if (!res.headersSent) res.status(500).end();
            else res.end();
          });
          return stream.pipe(res);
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

    if (req.headers.range && !isM3U8Url && !isSubtitleUrl) {
      headers['Range'] = req.headers.range;
    }

    const upstreamAbort = new AbortController();
    const onPreStreamClose = () => {
      if (!res.writableEnded) upstreamAbort.abort();
    };
    req.on('close', onPreStreamClose);

    const upstreamRes = await fetch(targetUrl, {
      headers,
      redirect: 'follow',
      signal: upstreamAbort.signal
    });

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      try { await upstreamRes.body?.cancel?.(); } catch {}
      console.warn(`[Proxy] Upstream error ${upstreamRes.status} for ${targetUrl}`);
      return res.status(upstreamRes.status).send(`Upstream returned ${upstreamRes.status}`);
    }

    const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    const effectiveUrl = upstreamRes.url || targetUrl;
    const effectivePathname = getUrlPathnameLower(effectiveUrl);
    const isM3U8 = isM3U8Url ||
                   /\.m3u8$/i.test(effectivePathname) ||
                   contentType.includes('mpegurl') ||
                   contentType.includes('application/x-mpegurl');

    let isSubtitle = isSubtitleUrl ||
                     SUBTITLE_EXT_RE.test(effectivePathname) ||
                     SUBTITLE_CT_RE.test(contentType);

    // 1. M3U8 Playlist
    if (isM3U8) {
      const text = await upstreamRes.text();
      const cookies = req.query.cookies ? String(req.query.cookies) : '';
      const rewritten = rewriteM3U8(text, effectiveUrl, referer, cookies);

      // Warm the disk cache ahead of the player: the first segments of the selected
      // variant are downloaded in the background while the browser parses the playlist,
      // which removes the cold-start stall on every episode/seek.
      // Never prefetch subtitle-only playlists into the video segment cache.
      if (!req.query.noPrecache && !isSubtitleOnlyPlaylist(text)) {
        const prefetchCookies = req.query.cookies ? String(req.query.cookies) : undefined;
        const prefetchLimit = Math.max(1, Math.min(Number(process.env.ANIFLIX_PREFETCH_SEGMENTS || 6), 20));
        setTimeout(() => {
          prefetchFromPlaylistText(text, effectiveUrl, { referer, cookies: prefetchCookies, limit: prefetchLimit }).catch(() => {});
        }, 0);
      }

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', Buffer.byteLength(rewritten, 'utf8'));
        return res.status(upstreamRes.status).end();
      }
      return res.status(upstreamRes.status).send(rewritten);
    }

    // Sniff text/plain responses (e.g. extensionless HLS subtitle segments)
    let bufferedRaw = null;
    let sniffedDecoded = null;
    let sniffedFormat = '';
    if (!isSubtitle && !isVideoSegment && contentType.includes('text/plain')) {
      bufferedRaw = Buffer.from(await upstreamRes.arrayBuffer());
      sniffedDecoded = decodeSubtitleBuffer(bufferedRaw, contentType);
      sniffedFormat = detectSubtitleFormat({ content: sniffedDecoded, url: effectiveUrl, contentType });
      if (sniffedFormat !== 'unknown') {
        isSubtitle = true;
      }
    }

    // 2. WebVTT / SRT / ASS Subtitles
    // Always decode & normalize to valid WebVTT (even when `convert` is unset), and
    // optionally apply Traditional/Simplified OpenCC conversion when `convert=to-trad|to-simp`.
    if (isSubtitle) {
      const buffer = bufferedRaw || Buffer.from(await upstreamRes.arrayBuffer());
      const decoded = sniffedDecoded !== null ? sniffedDecoded : decodeSubtitleBuffer(buffer, contentType);
      const sourceFormat = sniffedFormat && sniffedFormat !== 'unknown'
        ? sniffedFormat
        : detectSubtitleFormat({ content: decoded, url: effectiveUrl, contentType });
      let body = convertSubtitleToVtt(decoded, sourceFormat);
      const convert = normalizeSubtitleConvertMode(req.query.convert);
      if (convert) {
        body = await applySubtitleScriptConversion(body, convert);
        res.setHeader('X-Subtitle-Convert', convert);
      }
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('X-Subtitle-Format', sourceFormat);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Content-Length', Buffer.byteLength(body, 'utf8'));
      if (req.method === 'HEAD') {
        return res.status(upstreamRes.status).end();
      }
      return res.status(upstreamRes.status).send(body);
    }

    // Plain text that was buffered for sniffing but is not a subtitle
    if (bufferedRaw !== null) {
      res.setHeader('Content-Type', contentType || 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Content-Length', bufferedRaw.length);
      if (req.method === 'HEAD') {
        return res.status(upstreamRes.status).end();
      }
      return res.status(upstreamRes.status).send(bufferedRaw);
    }

    // 3. Video Segments (MPEG-TS, MP4, fMP4, keys, etc.)
    const isMp4Ext = /\.(?:mp4|m4s|m4v)$/i.test(effectivePathname) || /\.(?:mp4|m4s|m4v)$/i.test(targetPathname);
    const isKeyExt = /\.key$/i.test(effectivePathname) || /\.key$/i.test(targetPathname);
    const isTsExt = /\.(?:ts|jpe?g)$/i.test(effectivePathname) || /\.(?:ts|jpe?g)$/i.test(targetPathname);

    if (isMp4Ext || contentType.includes('video/mp4') || contentType.includes('mp4')) {
      res.setHeader('Content-Type', 'video/mp4');
    } else if (isKeyExt) {
      res.setHeader('Content-Type', 'application/octet-stream');
    } else if (isTsExt || contentType.includes('video') || (isVideoSegment && contentType.includes('octet-stream'))) {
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
    if (req.method === 'HEAD' || !upstreamRes.body) {
      try { await upstreamRes.body?.cancel?.(); } catch {}
      req.off('close', onPreStreamClose);
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstreamRes.body);
    // Cache every complete 200 asset (TS, fMP4, MP4) — previously .mp4 was excluded so
    // the replayed/downloaded video was re-fetched from the CDN on every single watch.
    const upstreamLength = Number(contentLength || 0);
    const tooLargeToCache = upstreamLength > mediaCache.maxSingleFileBytes;
    const shouldCache = upstreamRes.status === 200 && !req.headers.range &&
                        !isM3U8 && !isSubtitle && !isKeyExt && !tooLargeToCache;

    req.off('close', onPreStreamClose);

    if (shouldCache) {
      const cacheFilePath = mediaCache.getSegmentPath(targetUrl);
      const tempFilePath = `${cacheFilePath}.${process.pid}.${Date.now()}.tmp`;
      const fileWriteStream = fs.createWriteStream(tempFilePath);
      const unlinkTemp = () => {
        try { if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath); } catch {}
      };

      let isAborted = false;
      let cleanedUp = false;

      const abortBoth = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        isAborted = true;
        upstreamAbort.abort();
        try { nodeStream.unpipe(res); } catch {}
        try { nodeStream.unpipe(fileWriteStream); } catch {}
        try { nodeStream.destroy(); } catch {}
        try { fileWriteStream.destroy(); } catch {}
      };

      req.on('close', () => {
        if (!res.writableEnded) {
          abortBoth();
        }
      });

      res.on('error', () => {
        abortBoth();
      });

      fileWriteStream.once('close', () => {
        if (isAborted) {
          unlinkTemp();
        }
      });

      fileWriteStream.on('finish', () => {
        if (!isAborted) {
          try {
            fs.renameSync(tempFilePath, cacheFilePath);
            mediaCache.scheduleEviction();
          } catch {
            unlinkTemp();
          }
        } else {
          unlinkTemp();
        }
      });

      fileWriteStream.on('error', () => {
        isAborted = true;
        try { nodeStream.unpipe(fileWriteStream); } catch {}
        try { fileWriteStream.destroy(); } catch {}
      });

      nodeStream.on('error', () => {
        isAborted = true;
        try { fileWriteStream.destroy(); } catch {}
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          try { res.end(); } catch {}
        }
      });

      // Feed client response
      nodeStream.pipe(res);
      // Tee to disk cache file
      nodeStream.pipe(fileWriteStream);
    } else {
      const abortUpstream = () => {
        upstreamAbort.abort();
        try { nodeStream.destroy(); } catch {}
      };

      req.on('close', () => {
        if (!res.writableEnded) {
          abortUpstream();
        }
      });

      res.on('error', () => {
        abortUpstream();
      });

      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          try { res.end(); } catch {}
        }
      });

      nodeStream.pipe(res);
    }

  } catch (err) {
    if (err?.name === 'AbortError' || req.destroyed) {
      if (!res.writableEnded) {
        try { res.end(); } catch {}
      }
      return;
    }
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
  setProxyCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const targetUrl = req.query.url;
  const requestedFormat = (req.query.format || '').toLowerCase().trim(); // 'avif', 'webp', 'jpg', 'jpeg'
  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing "url" query parameter' });
  }

  let parsedImageUrl;
  try {
    parsedImageUrl = new URL(String(targetUrl).trim());
  } catch {
    return res.status(400).json({ error: 'Invalid "url" query parameter' });
  }
  if (parsedImageUrl.protocol !== 'http:' && parsedImageUrl.protocol !== 'https:') {
    return res.status(400).json({ error: 'Only http(s) URLs are allowed' });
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
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Content-Length', cached.size);
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      res.setHeader('X-Cache-Status', 'HIT');
      if (req.method === 'HEAD') return res.status(200).end();
      const readStream = fs.createReadStream(cached.filePath);
      req.on('close', () => readStream.destroy());
      res.on('error', () => readStream.destroy());
      readStream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else try { res.end(); } catch {}
      });
      return readStream.pipe(res);
    }

    // 3. Fetch upstream and stream it through while teeing to the disk cache
    const imageAbort = new AbortController();
    const onImageReqClose = () => {
      if (!res.writableEnded) imageAbort.abort();
    };
    req.on('close', onImageReqClose);

    let upstreamRes = await fetch(effectiveTargetUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'Accept': acceptHeader
      },
      signal: imageAbort.signal
    });

    // Fallback to original URL if rewritten WebP/AVIF returned 404
    if (!upstreamRes.ok && effectiveTargetUrl !== targetUrl) {
      try { await upstreamRes.body?.cancel?.(); } catch {}
      effectiveTargetUrl = targetUrl;
      upstreamRes = await fetch(effectiveTargetUrl, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          'Accept': 'image/*,*/*;q=0.8'
        },
        signal: imageAbort.signal
      });
    }

    if (!upstreamRes.ok) {
      try { await upstreamRes.body?.cancel?.(); } catch {}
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

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.setHeader('X-Cache-Status', 'MISS');
    if (upstreamLength > 0) res.setHeader('Content-Length', upstreamLength);

    if (req.method === 'HEAD') {
      try { upstreamRes.body?.cancel?.(); } catch {}
      return res.status(200).end();
    }

    if (!upstreamRes.body) return res.end();

    const nodeStream = Readable.fromWeb(upstreamRes.body);
    const tempPath = `${mediaCache.getImagePath(targetUrl, requestedFormat)}.${process.pid}.${Date.now()}.tmp`;
    const fileStream = fs.createWriteStream(tempPath);
    const unlinkTemp = () => {
      try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
    };
    let aborted = false;

    req.off('close', onImageReqClose);

    const abortImageStreams = () => {
      if (aborted) return;
      aborted = true;
      imageAbort.abort();
      try { nodeStream.unpipe(res); } catch {}
      try { nodeStream.unpipe(fileStream); } catch {}
      try { nodeStream.destroy(); } catch {}
      try { fileStream.destroy(); } catch {}
    };

    nodeStream.on('error', () => {
      aborted = true;
      try { fileStream.destroy(); } catch {}
      if (!res.headersSent) res.status(502).end();
      else try { res.end(); } catch {}
    });

    req.on('close', () => {
      if (!res.writableEnded) {
        abortImageStreams();
      }
    });

    res.on('error', () => {
      abortImageStreams();
    });

    fileStream.once('close', () => {
      if (aborted) unlinkTemp();
    });

    fileStream.on('error', () => {
      aborted = true;
      try { nodeStream.unpipe(fileStream); } catch {}
      try { fileStream.destroy(); } catch {}
    });

    fileStream.on('finish', () => {
      if (aborted) {
        unlinkTemp();
        return;
      }
      mediaCache.commitImageTemp(targetUrl, tempPath, contentType, requestedFormat);
    });

    nodeStream.pipe(fileStream);
    nodeStream.on('end', () => { try { fileStream.end(); } catch {} });

    return nodeStream.pipe(res);

  } catch (err) {
    if (err?.name === 'AbortError' || req.destroyed) {
      if (!res.writableEnded) {
        try { res.end(); } catch {}
      }
      return;
    }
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
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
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

export function decodeSubtitleBuffer(buffer, contentType = '') {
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

    response = await fetch(current.href, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000)
    });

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
    const hintFormat = req.query.format ? String(req.query.format).trim().replace(/^\./, '') : '';
    let sourceFormat = detectSubtitleFormat({ content: text, url: finalUrl, contentType });
    if (sourceFormat === 'unknown' && hintFormat) {
      sourceFormat = detectSubtitleFormat({ content: text, url: `subtitle.${hintFormat}` });
    }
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

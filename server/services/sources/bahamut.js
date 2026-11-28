// server/services/sources/bahamut.js - ani.gamer.com.tw (巴哈姆特動畫瘋) Stream Resolver
import crypto from 'node:crypto';
import * as OpenCC from 'opencc-js';
import { BoundedCache } from '../cache.js';
import { getAliasCandidates } from '../db.js';
import { verifyTitleMatch } from './anime1.js';

const s2tw = OpenCC.Converter({ from: 'cn', to: 'tw' });

const BASE_URL = 'https://ani.gamer.com.tw';
const REFERER = 'https://ani.gamer.com.tw/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const searchCache = new BoundedCache(200, 30 * 60 * 1000);
const searchMissCache = new BoundedCache(200, 3 * 60 * 1000);
const episodeMapCache = new BoundedCache(200, 20 * 60 * 1000);

function cleanQuery(str = '') {
  return s2tw(String(str))
    .replace(/[【】\[\]\(\)（）《》]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTwQueries(title, candidates = []) {
  const rawList = [
    ...(Array.isArray(candidates) ? candidates : [candidates]),
    title
  ].filter(Boolean);

  const querySet = new Set();
  const hasCjk = (s) => /[\u4e00-\u9fff]/.test(s);

  for (const raw of rawList) {
    const dbAliases = getAliasCandidates(raw);
    for (const a of dbAliases) {
      const cleaned = cleanQuery(a);
      if (cleaned.length >= 2) querySet.add(cleaned);
    }

    const parts = String(raw).split(/[\/、，,\|\+]/).map(s => cleanQuery(s)).filter(Boolean);
    for (const p of parts) {
      if (p.length >= 2) querySet.add(p);
      const noSeason = p.replace(/(season\s*\d+|第\s*[一二三四五六七八九十\d]+\s*[季期]|part\s*\d+)/gi, '').trim();
      if (noSeason.length >= 2) querySet.add(noSeason);
    }
  }

  const all = Array.from(querySet);
  return [...all.filter(hasCjk), ...all.filter(q => !hasCjk(q))].slice(0, 6);
}

function mergeCookies(existing = '', res) {
  const jar = new Map();
  for (const part of String(existing || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  try {
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    for (const raw of setCookies) {
      const pair = String(raw).split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  } catch {}
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function normalizeUserCookie(rawCookie = '') {
  const trimmed = String(rawCookie || '').trim();
  if (!trimmed) return '';
  // Allow user to paste either raw BAHAENUR value or full Cookie header string
  if (trimmed.includes('=')) return trimmed;
  return `BAHAENUR=${trimmed}`;
}

async function searchBahamut(queries) {
  const deadline = Date.now() + 7000;

  for (const q of queries) {
    if (Date.now() >= deadline) break;
    const key = q.toLowerCase();
    if (searchCache.has(key)) return searchCache.get(key);
    if (searchMissCache.has(key)) continue;

    try {
      const url = `${BASE_URL}/search.php?keyword=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': REFERER },
        signal: AbortSignal.timeout(Math.min(4500, Math.max(1500, deadline - Date.now())))
      });
      if (!res.ok) continue;
      const html = await res.text();

      // Match search result cards: <a href="animeRef.php?sn=12345" ...> ... <p class="theme-name">Title</p>
      const cardRegex = /<a[^>]+href="(anime(?:Ref|Video)\.php\?sn=(\d+))"[^>]*>([\s\S]*?)<\/a>/gi;
      const items = [];
      let m;
      while ((m = cardRegex.exec(html)) !== null) {
        const sn = m[2];
        const inner = m[3];
        const nameMatch = inner.match(/class="theme-name"[^>]*>([\s\S]*?)<\/p>/i);
        const titleText = (nameMatch ? nameMatch[1] : inner).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!titleText) continue;
        items.push({
          sn,
          href: m[1],
          title: titleText,
          score: verifyTitleMatch(queries, titleText)
        });
      }

      const best = items.filter(i => i.score > 0).sort((a, b) => b.score - a.score)[0];
      if (best) {
        searchCache.set(key, best);
        return best;
      }
      searchMissCache.set(key, true);
    } catch {
      // Continue on transient error
    }
  }
  return null;
}

async function getEpisodeSnMap(refSn, cookieStr = '') {
  if (episodeMapCache.has(refSn)) return episodeMapCache.get(refSn);

  const res = await fetch(`${BASE_URL}/animeRef.php?sn=${encodeURIComponent(refSn)}`, {
    headers: {
      'User-Agent': USER_AGENT,
      'Referer': REFERER,
      ...(cookieStr ? { 'Cookie': cookieStr } : {})
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(6000)
  });

  if (!res.ok) {
    throw new Error(`動畫瘋作品頁載入失敗 (HTTP ${res.status})`);
  }

  const finalUrl = res.url || '';
  const currentSnMatch = finalUrl.match(/[?&]sn=(\d+)/);
  const html = await res.text();

  const epMap = new Map();
  // Parse <section class="season"> episode links: <a href="?sn=12345">1</a>
  const seasonBlockMatch = html.match(/<section[^>]*class="season"[^>]*>([\s\S]*?)<\/section>/i);
  const searchArea = seasonBlockMatch ? seasonBlockMatch[1] : html;

  const epRegex = /<a[^>]+href="\?sn=(\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = epRegex.exec(searchArea)) !== null) {
    const epSn = m[1];
    const label = m[2].replace(/<[^>]*>/g, '').trim();
    const num = parseFloat(label);
    if (!Number.isNaN(num) && Number.isInteger(num)) {
      if (!epMap.has(String(num))) {
        epMap.set(String(num), epSn);
      }
    }
  }

  // Fallback for single-episode movies/OVAs
  if (epMap.size === 0 && currentSnMatch) {
    epMap.set('1', currentSnMatch[1]);
  }

  if (epMap.size > 0) {
    episodeMapCache.set(refSn, epMap);
  }
  return epMap;
}

export async function resolveBahamutStream({
  title,
  candidates = [],
  episode = 1,
  bahamutCookie = ''
}) {
  const queries = buildTwQueries(title, candidates);
  if (queries.length === 0) {
    return { success: false, error: '巴哈姆特動畫瘋缺少搜尋關鍵字' };
  }

  let cookies = normalizeUserCookie(bahamutCookie);

  try {
    const matched = await searchBahamut(queries);
    if (!matched?.sn) {
      return { success: false, error: `巴哈姆特動畫瘋查無《${title}》` };
    }

    const epMap = await getEpisodeSnMap(matched.sn, cookies);
    const epSn = epMap.get(String(episode));
    if (!epSn) {
      return { success: false, error: `巴哈姆特動畫瘋找不到《${matched.title}》第 ${episode} 集` };
    }

    // Step 1: Obtain deviceId
    const devRes = await fetch(`${BASE_URL}/ajax/getdeviceid.php`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Referer': `${BASE_URL}/animeVideo.php?sn=${epSn}`,
        ...(cookies ? { 'Cookie': cookies } : {})
      },
      signal: AbortSignal.timeout(5000)
    });
    if (!devRes.ok) {
      return { success: false, error: `動畫瘋無法取得裝置驗證碼 (HTTP ${devRes.status})` };
    }
    cookies = mergeCookies(cookies, devRes);
    const devJson = await devRes.json();
    const deviceId = devJson?.deviceid;
    if (!deviceId) {
      return { success: false, error: '動畫瘋未回傳有效裝置 ID' };
    }

    // Step 2: Request playback token
    const hash = crypto.randomBytes(6).toString('hex');
    const tokenRes = await fetch(
      `${BASE_URL}/ajax/token.php?adID=0&sn=${encodeURIComponent(epSn)}&device=${encodeURIComponent(deviceId)}&hash=${hash}`,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'Referer': `${BASE_URL}/animeVideo.php?sn=${epSn}`,
          'Origin': BASE_URL,
          ...(cookies ? { 'Cookie': cookies } : {})
        },
        signal: AbortSignal.timeout(5000)
      }
    );
    cookies = mergeCookies(cookies, tokenRes);
    const tokenData = await tokenRes.json().catch(() => ({}));

    if (tokenData?.error) {
      const code = tokenData.error.code;
      const msg = tokenData.error.message || '無法播放此影片';
      // 1001 / region errors -> clean message for Auto Failover
      if (code === 1001 || /台灣|地區|region|ip/i.test(msg)) {
        return {
          success: false,
          geoBlocked: true,
          error: `巴哈姆特動畫瘋僅限台灣地區 IP 播放 (${msg})。`
        };
      }
      return {
        success: false,
        error: `巴哈姆特動畫瘋播放受限 (${msg})`
      };
    }

    // Step 3: Check if ad gate is required (non-VIP accounts return time > 0)
    const adWaitSec = Number(tokenData?.time || 0);
    if (adWaitSec > 0 && !cookies.includes('BAHAENUR=')) {
      return {
        success: false,
        requiresVipCookie: true,
        error: `巴哈姆特動畫瘋免費觀看需等待 ${adWaitSec} 秒廣告驗證。請在「設定」填入您的巴哈姆特 VIP Cookie (BAHAENUR) 以直接播放 1080p，或切換其他線路。`
      };
    }

    // Step 4: Fetch M3U8 playlist
    const m3u8Res = await fetch(
      `${BASE_URL}/ajax/m3u8.php?sn=${encodeURIComponent(epSn)}&device=${encodeURIComponent(deviceId)}`,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'Referer': `${BASE_URL}/animeVideo.php?sn=${epSn}`,
          'Origin': BASE_URL,
          ...(cookies ? { 'Cookie': cookies } : {})
        },
        signal: AbortSignal.timeout(6000)
      }
    );
    cookies = mergeCookies(cookies, m3u8Res);
    const m3u8Data = await m3u8Res.json().catch(() => ({}));
    const srcUrl = m3u8Data?.src || '';

    if (!srcUrl || !srcUrl.startsWith('http')) {
      return {
        success: false,
        error: m3u8Data?.error?.message || `巴哈姆特動畫瘋未回傳《${matched.title}》第 ${episode} 集的 HLS 串流（可能需台灣 IP 或登入 Cookie）。`
      };
    }

    const cookieParam = cookies ? `&cookies=${encodeURIComponent(cookies)}` : '';
    const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(srcUrl)}&referer=${encodeURIComponent(REFERER)}${cookieParam}`;

    return {
      success: true,
      animeTitle: matched.title || title,
      episode: Number(episode),
      mode: 'sub',
      serverName: cookies.includes('BAHAENUR=')
        ? '巴哈姆特動畫瘋 (VIP 1080p HLS / 繁中)'
        : '巴哈姆特動畫瘋 (HLS / 繁中)',
      streamUrl: srcUrl,
      proxiedStreamUrl,
      subtitles: [],
      proxiedSubtitles: [],
      referer: REFERER,
      cookies
    };
  } catch (err) {
    return { success: false, error: `巴哈姆特動畫瘋解析失敗: ${err.message}` };
  }
}

export default { resolveBahamutStream };

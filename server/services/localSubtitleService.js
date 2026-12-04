// server/services/localSubtitleService.js - Local Subtitle Discovery & ASS/SRT/VTT Conversion
import fs from 'fs';
import path from 'path';
import os from 'os';

/**
 * Converts ASS/SSA subtitle content to standard WebVTT
 */
export function assToVtt(assContent) {
  const lines = String(assContent || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const cues = [];
  let inEvents = false;
  let formatKeys = ['start', 'end', 'text'];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[[^\]]+\]$/.test(trimmed)) {
      inEvents = /^\[events\]$/i.test(trimmed);
      continue;
    }
    if (inEvents && /^Format:/i.test(trimmed)) {
      formatKeys = trimmed.replace(/^Format:\s*/i, '').split(',').map(k => k.trim().toLowerCase());
      continue;
    }
    if (inEvents && /^(?:Dialogue|Comment):/i.test(trimmed)) {
      if (/^Comment:/i.test(trimmed)) continue;
      const rawValues = trimmed.replace(/^Dialogue:\s*/i, '');
      const commaLimit = formatKeys.length - 1;
      let parts = [];
      let cur = '';
      for (let i = 0; i < rawValues.length; i++) {
        if (rawValues[i] === ',' && parts.length < commaLimit) {
          parts.push(cur.trim());
          cur = '';
        } else {
          cur += rawValues[i];
        }
      }
      parts.push(cur.trim());

      const startIdx = formatKeys.indexOf('start');
      const endIdx = formatKeys.indexOf('end');
      const textIdx = formatKeys.indexOf('text') !== -1 ? formatKeys.indexOf('text') : parts.length - 1;

      if (startIdx !== -1 && endIdx !== -1 && parts[startIdx] && parts[endIdx]) {
        const toVttTime = (t) => {
          const p = String(t).trim().split(':');
          if (p.length === 3) {
            const h = p[0].trim().padStart(2, '0');
            const m = p[1].trim().padStart(2, '0');
            const secParts = p[2].trim().split(/[.,]/);
            const s = secParts[0].trim().padStart(2, '0');
            const ms = (secParts[1] || '0').trim().padEnd(3, '0').slice(0, 3);
            return `${h}:${m}:${s}.${ms}`;
          }
          return t;
        };

        const cleanText = (parts[textIdx] || '')
          .replace(/\{[^\}]*\}/g, '') // remove ASS style tags {\...}
          .replace(/\\N/gi, '\n')     // line breaks
          .replace(/\\n/gi, '\n')
          .replace(/\\h/gi, ' ')
          .trim();

        if (cleanText) {
          cues.push(`${toVttTime(parts[startIdx])} --> ${toVttTime(parts[endIdx])}\n${cleanText}`);
        }
      }
    }
  }

  return 'WEBVTT\n\n' + cues.map((c, i) => `${i + 1}\n${c}`).join('\n\n');
}

/**
 * Normalizes a single WebVTT/SRT timing line (containing `-->`) so all timestamps
 * use zero-padded `HH:MM:SS.mmm` (comma -> dot, 1-2 digit hours -> 2 digits, 1-3+ digit ms -> 3 digits).
 */
export function normalizeVttTimingLine(line) {
  const str = String(line || '');
  if (!str.includes('-->')) return str;
  return str
    .replace(/(\d{1,2}):(\d{1,2}):(\d{1,2})[.,](\d{1,6})/g, (_, h, m, s, ms) => {
      return `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}.${ms.padEnd(3, '0').slice(0, 3)}`;
    })
    .replace(/(?<![:\d])(\d{1,2}):(\d{2})[.,](\d{1,6})(?!\d)/g, (_, m, s, ms) => {
      return `00:${m.padStart(2, '0')}:${s}.${ms.padEnd(3, '0').slice(0, 3)}`;
    });
}

/**
 * Converts SRT subtitle content to WebVTT
 */
export function srtToVtt(srtContent) {
  return ensureWebVtt(srtContent);
}

// ---------------------------------------------------------------------------
// Shared subtitle format detection / normalisation (used by the remote
// subtitle proxy and the local /import path).
// ---------------------------------------------------------------------------

/** WebVTT is the only format <track> accepts, so every subtitle passes through here. */
export function ensureWebVtt(content) {
  const raw = String(content || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/^[\uFEFF\s]+/, '');

  if (!raw) return 'WEBVTT\n\n';

  const lines = raw.split('\n').map(line => (line.includes('-->') ? normalizeVttTimingLine(line) : line));

  if (/^WEBVTT(?:$|[ \t])/i.test(lines[0])) {
    // Ensure uppercase WEBVTT at byte 0 while preserving optional header text on line 0.
    lines[0] = 'WEBVTT' + lines[0].slice(6);

    // Preserve header metadata lines (e.g. X-TIMESTAMP-MAP, Kind:, Language:) immediately
    // following WEBVTT, and guarantee a blank line before cues/NOTE/STYLE/REGION blocks.
    let headerEnd = 0;
    for (let i = 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed === '') {
        return lines.join('\n');
      }
      const nextLine = lines[i + 1] || '';
      const isMetadataLine =
        !trimmed.includes('-->') &&
        !/^(?:NOTE|STYLE|REGION)\b/i.test(trimmed) &&
        (
          /^X-TIMESTAMP-MAP\s*=/i.test(trimmed) ||
          /^(?:Kind|Language|Comment)\s*:/i.test(trimmed) ||
          (/^[A-Za-z][A-Za-z0-9_-]*\s*:/.test(trimmed) && !nextLine.includes('-->'))
        );
      if (isMetadataLine) {
        headerEnd = i;
        continue;
      }
      break;
    }

    // No blank line separated the header from cues/blocks — insert one.
    lines.splice(headerEnd + 1, 0, '');
    return lines.join('\n');
  }

  return 'WEBVTT\n\n' + lines.join('\n');
}

/**
 * Detects the subtitle container format from the URL extension, the upstream
 * Content-Type and finally the body itself (headers lie frequently).
 * @returns {'vtt'|'srt'|'ass'|'unknown'}
 */
export function detectSubtitleFormat({ content = '', url = '', contentType = '' } = {}) {
  let pathname = '';
  try {
    pathname = new URL(String(url), 'http://127.0.0.1').pathname.toLowerCase();
  } catch {
    pathname = String(url || '').toLowerCase().split('?')[0];
  }
  const ct = String(contentType || '').toLowerCase();

  if (/\.(ass|ssa)$/.test(pathname) || ct.includes('ass') || ct.includes('ssa')) return 'ass';
  if (/\.srt$/.test(pathname) || ct.includes('subrip') || ct.includes('x-subrip')) return 'srt';
  if (/\.vtt$/.test(pathname) || ct.includes('text/vtt') || ct.includes('webvtt')) return 'vtt';

  const head = String(content || '').replace(/^\uFEFF/, '').trimStart().slice(0, 8192);
  if (!head) return 'unknown';
  if (/^WEBVTT/i.test(head)) return 'vtt';
  if (/^\[Script Info\]/im.test(head) || /^\[Events\]/im.test(head) || /^Dialogue:/im.test(head)) return 'ass';
  if (/\d{1,2}:\d{2}:\d{2},\d{3}\s*-->/.test(head)) return 'srt';
  if (/\d{1,2}:\d{2}:\d{2}\.\d{3}\s*-->/.test(head)) return 'vtt';
  if (/-->/.test(head)) return 'srt';
  return 'unknown';
}

/**
 * Converts any supported subtitle body to WebVTT.
 * Unknown bodies get a WEBVTT header (never "WEBVTT" twice).
 */
export function convertSubtitleToVtt(content, format = '') {
  const text = String(content || '');
  const resolved = format && format !== 'unknown' ? format : detectSubtitleFormat({ content: text });
  if (resolved === 'ass') return assToVtt(text);
  if (resolved === 'srt') return ensureWebVtt(text);
  return ensureWebVtt(text);
}

/**
 * Scans directories for subtitle files matching the anime title and episode
 */
export async function findLocalSubtitles({ animeTitle = '', episode = 1, baseDir = '' }) {
  const epNum = parseInt(episode, 10);
  const epPad = String(epNum).padStart(2, '0');
  const epRegex = new RegExp(`(^|\\D)(0*${epNum}|e0*${epNum}|ep0*${epNum}|e${epPad}|ep${epPad})(\\D|$)`, 'i');

  const supportedExts = new Set(['.vtt', '.srt', '.ass', '.ssa']);
  const matchedFiles = [];
  const visitedPaths = new Set();

  const searchDirs = [];
  if (baseDir && fs.existsSync(baseDir)) searchDirs.push({ dir: baseDir, maxDepth: 3 });
  
  const defaultAnimeDir = path.join(os.homedir(), 'Downloads', 'Anime');
  if (fs.existsSync(defaultAnimeDir) && defaultAnimeDir !== baseDir) {
    searchDirs.push({ dir: defaultAnimeDir, maxDepth: 3 });
  }

  const downloadsDir = path.join(os.homedir(), 'Downloads');
  if (fs.existsSync(downloadsDir) && downloadsDir !== baseDir && downloadsDir !== defaultAnimeDir) {
    searchDirs.push({ dir: downloadsDir, maxDepth: 2 });
  }

  // Keywords to prioritize matching anime title
  const cleanTitleWords = animeTitle
    ? animeTitle.toLowerCase().replace(/[:!?,._-]/g, ' ').split(/\s+/).filter(w => w.length >= 2)
    : [];

  for (const { dir, maxDepth } of searchDirs) {
    function scanDir(currentDir, depth = 0) {
      if (depth > maxDepth) return;
      try {
        const entries = fs.readdirSync(currentDir, { withFileTypes: true });
        for (const ent of entries) {
          const fullPath = path.join(currentDir, ent.name);
          if (visitedPaths.has(fullPath)) continue;
          visitedPaths.add(fullPath);

          if (ent.isDirectory()) {
            scanDir(fullPath, depth + 1);
          } else if (ent.isFile()) {
            const ext = path.extname(ent.name).toLowerCase();
            if (supportedExts.has(ext)) {
              const nameLower = ent.name.toLowerCase();
              const fullLower = fullPath.toLowerCase();

              // Check if episode matches
              if (epRegex.test(nameLower)) {
                // Calculate match score
                let score = 0;
                for (const word of cleanTitleWords) {
                  if (nameLower.includes(word)) score += 10;
                  else if (fullLower.includes(word)) score += 5;
                }

                const isTw = /(繁|繁體|繁体|cht|tc|tw|hk)/i.test(nameLower) && !/\bdutch\b/i.test(nameLower);
                const isCn = /(简|簡|简体|簡體|chs|sc|cn)/i.test(nameLower);
                if (isTw) score += 20;
                else if (isCn) score += 15;

                matchedFiles.push({
                  fullPath,
                  filename: ent.name,
                  ext,
                  score,
                  isTw,
                  isCn
                });
              }
            }
          }
        }
      } catch {}
    }

    scanDir(dir);
  }

  // Sort by score descending
  matchedFiles.sort((a, b) => b.score - a.score);

  return matchedFiles.map(f => {
    let tag = `[本地字幕] ${f.filename}`;
    if (f.isTw) tag = `[本地繁中] ${f.filename}`;
    else if (f.isCn) tag = `[本地簡中] ${f.filename}`;

    return {
      lang: tag,
      filename: f.filename,
      fullPath: f.fullPath,
      url: `/api/subtitles/local/file?path=${encodeURIComponent(f.fullPath)}`,
      default: f.isTw || f.isCn
    };
  });
}


// src/components/player/vttParser.js - Lightweight WebVTT parser for deterministic cue rendering.

/**
 * Parses a WebVTT timestamp (`HH:MM:SS.mmm` or `MM:SS.mmm`, also tolerating comma decimals)
 * into seconds, or returns `NaN` if invalid.
 */
export function parseVttTimestamp(raw) {
  const value = String(raw || '').trim();
  if (!value) return NaN;
  const match = value.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!match) return NaN;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = match[4] ? Number(match[4].padEnd(3, '0')) : 0;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds) || !Number.isFinite(millis)) {
    return NaN;
  }
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

/**
 * Parses WebVTT text into sorted `{ startTime, endTime, text }` cue objects.
 * Supports BOM, header metadata, NOTE/STYLE/REGION blocks, cue IDs, and cue settings.
 */
export function parseVtt(vttText) {
  if (!vttText || typeof vttText !== 'string') return [];

  const normalized = vttText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i].trim();
    if (!block) continue;

    const lines = block.split('\n');
    const firstLine = lines[0].trim();

    if (
      firstLine.startsWith('WEBVTT') ||
      firstLine.startsWith('NOTE') ||
      firstLine.startsWith('STYLE') ||
      firstLine.startsWith('REGION')
    ) {
      continue;
    }

    let timingIdx = -1;
    for (let j = 0; j < lines.length; j++) {
      if (lines[j].includes('-->')) {
        timingIdx = j;
        break;
      }
    }
    if (timingIdx === -1) continue;

    const timingLine = lines[timingIdx].trim();
    const arrowIdx = timingLine.indexOf('-->');
    const startRaw = timingLine.slice(0, arrowIdx).trim();
    const restRaw = timingLine.slice(arrowIdx + 3).trim();
    const endRaw = restRaw.split(/\s+/)[0] || '';

    const startTime = parseVttTimestamp(startRaw);
    const endTime = parseVttTimestamp(endRaw);
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime < startTime) {
      continue;
    }

    const text = lines.slice(timingIdx + 1).join('\n').trim();
    if (!text) continue;

    cues.push({ startTime, endTime, text });
  }

  cues.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  return cues;
}

export default parseVtt;

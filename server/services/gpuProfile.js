// server/services/gpuProfile.js
// Vendor-aware hardware video decode/encode & VSR/FSR profile helper for
// NVIDIA (NVDEC/NVENC/RTX VSR), Intel iGPU (QuickSync/Intel VSR),
// Intel Arc (QSV + AV1/Intel VSR), AMD (VCN/AMF/FSR), and CPU software fallback.

import { execFile } from 'child_process';
import { findBinary } from './environment.js';

export const VALID_GPU_PROFILES = [
  'auto',
  'nvidia',
  'intel-igpu',
  'intel-arc',
  'amd',
  'software',
  // Legacy aliases preserved for backward compatibility
  'igpu',
  'standard'
];

export const VALID_UPSCALE_ENGINES = [
  'off',
  'auto',
  'intel-vsr',
  'nvidia-vsr',
  'fsr'
];

/** Normalize legacy GPU profile ids to canonical vendor keys. */
export function normalizeGpuProfile(raw = 'auto') {
  const val = String(raw || 'auto').trim().toLowerCase();
  if (val === 'igpu') return 'intel-igpu';
  if (val === 'standard') return 'auto';
  if (['auto', 'nvidia', 'intel-igpu', 'intel-arc', 'amd', 'software'].includes(val)) {
    return val;
  }
  return 'auto';
}

export function normalizeUpscaleEngine(raw = 'off') {
  const val = String(raw || 'off').trim().toLowerCase();
  if (VALID_UPSCALE_ENGINES.includes(val)) return val;
  return 'off';
}

/**
 * Return FFmpeg hardware decode (`-hwaccel`) and hardware encode (`h264_*` / `hevc_*` / `av1_*`)
 * configuration tailored to the selected GPU profile.
 */
export function getFfmpegHwArgs(gpuProfile = 'auto') {
  const profile = normalizeGpuProfile(gpuProfile);
  if (profile === 'software') {
    return {
      profile,
      hwaccel: null,
      downloaderArgs: null,
      h264Encoder: 'libx264',
      hevcEncoder: 'libx265',
      av1Encoder: 'libaom-av1'
    };
  }
  if (profile === 'nvidia') {
    return {
      profile,
      hwaccel: 'cuda',
      downloaderArgs: 'ffmpeg_i:-hwaccel cuda -hwaccel_fallback_profile 1',
      h264Encoder: 'h264_nvenc',
      hevcEncoder: 'hevc_nvenc',
      av1Encoder: 'av1_nvenc'
    };
  }
  if (profile === 'intel-arc') {
    return {
      profile,
      hwaccel: 'qsv',
      downloaderArgs: 'ffmpeg_i:-hwaccel qsv',
      h264Encoder: 'h264_qsv',
      hevcEncoder: 'hevc_qsv',
      av1Encoder: 'av1_qsv'
    };
  }
  if (profile === 'intel-igpu') {
    return {
      profile,
      hwaccel: 'qsv',
      downloaderArgs: 'ffmpeg_i:-hwaccel qsv',
      h264Encoder: 'h264_qsv',
      hevcEncoder: 'hevc_qsv',
      av1Encoder: 'av1_qsv'
    };
  }
  if (profile === 'amd') {
    return {
      profile,
      hwaccel: 'd3d11va',
      downloaderArgs: 'ffmpeg_i:-hwaccel d3d11va',
      h264Encoder: 'h264_amf',
      hevcEncoder: 'hevc_amf',
      av1Encoder: 'av1_amf'
    };
  }
  // auto
  return {
    profile: 'auto',
    hwaccel: 'auto',
    downloaderArgs: 'ffmpeg_i:-hwaccel auto',
    h264Encoder: 'auto',
    hevcEncoder: 'auto',
    av1Encoder: 'auto'
  };
}

/**
 * Build vendor-optimal MPV hardware decode, video output, and VSR/FSR scaling flags.
 */
export function getMpvGpuArgs({
  gpuProfile = 'auto',
  mpvProfile = 'igpu',
  upscaleEngine = 'off',
  enableUpscale = false
} = {}) {
  const profile = normalizeGpuProfile(gpuProfile);
  const engine = normalizeUpscaleEngine(upscaleEngine);
  const isHighQuality = mpvProfile === 'high-quality' || enableUpscale === true || engine !== 'off';

  if (profile === 'software') {
    return [
      '--hwdec=no',
      '--vo=gpu',
      '--scale=bilinear',
      '--cscale=bilinear'
    ];
  }

  const args = ['--gpu-context=d3d11'];

  // Hardware decode selection by vendor
  if (profile === 'nvidia') {
    args.push('--hwdec=nvdec,d3d11va,auto-safe');
  } else {
    // Intel iGPU, Intel Arc, AMD, and Auto all use D3D11VA on Windows (QuickSync / VCN)
    args.push('--hwdec=d3d11va,auto-safe');
  }

  // Upscaler engine selection (NVIDIA RTX VSR, Intel VSR, FSR/Spline36, or low-power Bilinear)
  if (engine === 'nvidia-vsr') {
    args.push(
      '--vo=gpu-next,gpu',
      '--vf=d3d11vpp:scale=2:scaling-mode=nvidia',
      '--video-sync=display-resample'
    );
  } else if (engine === 'intel-vsr') {
    args.push(
      '--vo=gpu-next,gpu',
      '--vf=d3d11vpp:scale=2',
      '--video-sync=display-resample'
    );
  } else if (isHighQuality && profile !== 'intel-igpu') {
    args.push(
      '--vo=gpu-next,gpu',
      '--scale=spline36',
      '--cscale=spline36',
      '--video-sync=display-resample'
    );
  } else {
    // Low-power iGPU / QuickSync path (0% 3D shader overhead)
    args.push(
      '--vo=gpu',
      '--scale=bilinear',
      '--cscale=bilinear'
    );
  }

  return args;
}

let cachedFfmpegProbe = null;

function runExecFile(bin, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
        if (err && !stdout) return resolve('');
        resolve(String(stdout || ''));
      });
    } catch {
      resolve('');
    }
  });
}

/**
 * Probe local FFmpeg once to detect real hardware decode (`hwaccels`) and encode
 * (`nvenc`, `qsv`, `amf`) capabilities.
 */
export async function probeFfmpegGpuCapabilities() {
  if (cachedFfmpegProbe) return cachedFfmpegProbe;
  const ffmpegBin = findBinary('ffmpeg', 'ffmpeg');
  const [hwaccelsOut, encodersOut] = await Promise.all([
    runExecFile(ffmpegBin, ['-hide_banner', '-hwaccels']),
    runExecFile(ffmpegBin, ['-hide_banner', '-encoders'])
  ]);

  const hwaccels = hwaccelsOut
    .split(/\r?\n/)
    .map(l => l.trim().toLowerCase())
    .filter(l => l && !l.startsWith('hardware acceleration'));

  const hasEnc = (name) => new RegExp(`\\b${name}\\b`, 'i').test(encodersOut);

  cachedFfmpegProbe = {
    ffmpegAvailable: Boolean(hwaccelsOut || encodersOut),
    hwaccels,
    decode: {
      d3d11va: hwaccels.includes('d3d11va'),
      dxva2: hwaccels.includes('dxva2'),
      cuda: hwaccels.includes('cuda'),
      qsv: hwaccels.includes('qsv'),
      vaapi: hwaccels.includes('vaapi'),
      videotoolbox: hwaccels.includes('videotoolbox')
    },
    encode: {
      nvenc: hasEnc('h264_nvenc') || hasEnc('hevc_nvenc'),
      qsv: hasEnc('h264_qsv') || hasEnc('hevc_qsv'),
      amf: hasEnc('h264_amf') || hasEnc('hevc_amf'),
      av1Nvenc: hasEnc('av1_nvenc'),
      av1Qsv: hasEnc('av1_qsv'),
      av1Amf: hasEnc('av1_amf')
    }
  };
  return cachedFfmpegProbe;
}

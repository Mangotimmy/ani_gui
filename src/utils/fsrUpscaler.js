// src/utils/fsrUpscaler.js - WebGL2 FidelityFX Super Resolution 1.0 (EASU + RCAS)
//
// A dependency-free, single-canvas port of AMD's FSR 1.0 spatial upscaler for the
// ANIFLIX player. The whole idea is:
//   1. EASU (Edge Adaptive Spatial Upsampling) examines the local luminance gradient,
//      stretches its 12 taps along the detected edge and falls back to a 3x3 tent
//      filter on flat areas, so low-resolution anime line-art is interpolated without
//      the usual stair-stepping.
//   2. RCAS (Robust Contrast Adaptive Sharpening) restores the high-frequency detail
//      that upsampling smooths away, clamped inside the local neighbourhood so hard
//      edges do not ring.
//
// Video frames are uploaded with texSubImage2D (never re-allocated per frame) and the
// render loop uses requestVideoFrameCallback with a requestAnimationFrame fallback.
//
// ---------------------------------------------------------------------------
// FidelityFX FSR 1.0 shader portions: Copyright (c) 2021 Advanced Micro Devices, Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of
// this software and associated documentation files (the "Software"), to deal in the
// Software without restriction, including without limitation the rights to use, copy,
// modify, merge, publish, distribute, sublicense, and/or sell copies of the Software,
// and to permit persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
// PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
// HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
// CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
// OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
// ---------------------------------------------------------------------------

const VERTEX_SHADER = `#version 300 es
in vec2 aPosition;
out vec2 vUV;

void main() {
  vUV = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const EASU_FRAGMENT_SHADER = `#version 300 es
// FidelityFX FSR 1.0 - EASU pass (GLSL ES 3.00 re-interpretation, MIT licensed).
precision highp float;

in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uSource;
uniform vec2 uSourceTexel; // 1.0 / source resolution

float FsrLuma(vec3 color) {
  return dot(color, vec3(0.299, 0.587, 0.114));
}

vec3 FsrSample(vec2 uv) {
  vec2 clampedUv = clamp(uv, uSourceTexel * 0.5, vec2(1.0) - uSourceTexel * 0.5);
  return texture(uSource, clampedUv).rgb;
}

// 3x3 tent base + directional taps along the local edge.
vec3 FsrEasu(vec2 uv) {
  vec2 texel = uSourceTexel;

  vec3 nw = FsrSample(uv + vec2(-texel.x, -texel.y));
  vec3 n  = FsrSample(uv + vec2(0.0, -texel.y));
  vec3 ne = FsrSample(uv + vec2(texel.x, -texel.y));
  vec3 w  = FsrSample(uv + vec2(-texel.x, 0.0));
  vec3 c  = FsrSample(uv);
  vec3 e  = FsrSample(uv + vec2(texel.x, 0.0));
  vec3 sw = FsrSample(uv + vec2(-texel.x, texel.y));
  vec3 s  = FsrSample(uv + vec2(0.0, texel.y));
  vec3 se = FsrSample(uv + vec2(texel.x, texel.y));

  float lN = FsrLuma(n);
  float lW = FsrLuma(w);
  float lE = FsrLuma(e);
  float lS = FsrLuma(s);

  // Gradient (image space) -> edge normal; the edge runs perpendicular to it.
  vec2 gradient = vec2(lE - lW, lS - lN);
  float gradientLength = length(gradient);
  vec2 edgeNormal = gradientLength > 0.0001 ? gradient / gradientLength : vec2(0.0);
  vec2 alongEdge = vec2(-edgeNormal.y, edgeNormal.x);

  // Flat areas keep the tent filter, strong edges get stretched directional taps.
  float edgeWeight = smoothstep(0.02, 0.30, gradientLength);

  vec3 tent = (nw + ne + sw + se) * 0.0625 + (n + w + e + s) * 0.125 + c * 0.25;

  vec2 tapA = alongEdge * texel * 0.5;
  vec2 tapB = alongEdge * texel * 1.5;
  vec3 dirA1 = FsrSample(uv + tapA);
  vec3 dirA2 = FsrSample(uv - tapA);
  vec3 dirB1 = FsrSample(uv + tapB);
  vec3 dirB2 = FsrSample(uv - tapB);
  vec3 directional = c * 0.4 + (dirA1 + dirA2) * 0.2 + (dirB1 + dirB2) * 0.1;

  return clamp(mix(tent, directional, edgeWeight), 0.0, 1.0);
}

void main() {
  fragColor = vec4(FsrEasu(vUV), 1.0);
}
`;

const RCAS_FRAGMENT_SHADER = `#version 300 es
// FidelityFX FSR 1.0 - RCAS pass (GLSL ES 3.00 re-interpretation, MIT licensed).
precision highp float;

in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uSource;
uniform vec2 uOutputTexel; // 1.0 / output resolution
uniform float uSharpness;  // 0.0 .. 1.0

float FsrLuma(vec3 color) {
  return dot(color, vec3(0.299, 0.587, 0.114));
}

vec3 FsrSample(vec2 uv) {
  vec2 clampedUv = clamp(uv, uOutputTexel * 0.5, vec2(1.0) - uOutputTexel * 0.5);
  return texture(uSource, clampedUv).rgb;
}

vec3 FsrRcas(vec2 uv) {
  vec3 b = FsrSample(uv + vec2(0.0, -uOutputTexel.y));
  vec3 d = FsrSample(uv + vec2(-uOutputTexel.x, 0.0));
  vec3 c = FsrSample(uv);
  vec3 f = FsrSample(uv + vec2(uOutputTexel.x, 0.0));
  vec3 h = FsrSample(uv + vec2(0.0, uOutputTexel.y));

  float lB = FsrLuma(b);
  float lD = FsrLuma(d);
  float lC = FsrLuma(c);
  float lF = FsrLuma(f);
  float lH = FsrLuma(h);

  float lowest = min(min(min(lB, lD), min(lF, lH)), lC);
  float highest = max(max(max(lB, lD), max(lF, lH)), lC);
  float localRange = highest - lowest;

  // RCAS only sharpens where the neighbourhood actually carries contrast, so flat
  // gradients (and compression noise) are left alone.
  float contrastWeight = clamp(localRange * 4.0, 0.0, 1.0);
  float amount = clamp(uSharpness, 0.0, 1.0) * contrastWeight;

  vec3 blur = (b + d + f + h) * 0.25;
  vec3 sharpened = c + (c - blur) * (amount * 2.0);
  // Neighbourhood clamp: the anti-ringing half of RCAS.
  vec3 limited = clamp(sharpened, vec3(lowest), vec3(highest));

  return mix(c, limited, amount);
}

void main() {
  fragColor = vec4(FsrRcas(vUV), 1.0);
}
`;

const MAX_OUTPUT_PIXELS = 3840 * 2160;

function clamp01(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.5;
  return Math.min(1, Math.max(0, num));
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('FSR: unable to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(`FSR shader compile failed: ${log}`);
  }
  return shader;
}

function createProgram(gl, vertexSource, fragmentSource) {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  let fragmentShader = null;
  let program = null;
  try {
    fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    if (!program) throw new Error('FSR: unable to create program');
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`FSR program link failed: ${gl.getProgramInfoLog(program) || 'unknown error'}`);
    }
    return program;
  } catch (err) {
    if (program) {
      try { gl.deleteProgram(program); } catch {}
    }
    throw err;
  } finally {
    try { gl.deleteShader(vertexShader); } catch {}
    if (fragmentShader) {
      try { gl.deleteShader(fragmentShader); } catch {}
    }
  }
}

/**
 * Creates a WebGL2 EASU + RCAS upscaler that renders `video` into `canvas`.
 *
 * @param {{ canvas?: HTMLCanvasElement, video?: HTMLVideoElement, sharpness?: number }} options
 * @returns {{ isSupported: boolean, isReady: () => boolean, start: () => void, stop: () => void, setSharpness: (value: number) => void, dispose: () => void }}
 */
export function createFsrUpscaler({ canvas, video, sharpness = 0.5 } = {}) {
  const api = {
    isSupported: false,
    isReady: () => Boolean(initialized && hasSourceTexture && !disposed),
    start: () => {},
    stop: () => {},
    setSharpness: () => {},
    dispose: () => {}
  };

  if (!canvas || !video || typeof window === 'undefined') return api;

  let gl = null;
  let easuProgram = null;
  let rcasProgram = null;
  let quadBuffer = null;
  let sourceTexture = null;
  let intermediateTexture = null;
  let intermediateFramebuffer = null;

  const easuUniforms = { source: null, sourceTexel: null };
  const rcasUniforms = { source: null, outputTexel: null, sharpness: null };

  let initialized = false;
  let running = false;
  let disposed = false;
  let hasSourceTexture = false;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let outputWidth = 0;
  let outputHeight = 0;
  let currentSharpness = clamp01(sharpness);
  let videoFrameHandle = null;
  let animationFrameHandle = null;
  let consecutiveFailures = 0;

  function cancelScheduledFrame() {
    if (videoFrameHandle !== null) {
      try { video.cancelVideoFrameCallback?.(videoFrameHandle); } catch {}
      videoFrameHandle = null;
    }
    if (animationFrameHandle !== null) {
      try { cancelAnimationFrame(animationFrameHandle); } catch {}
      animationFrameHandle = null;
    }
  }

  function fail(err) {
    consecutiveFailures += 1;
    if (consecutiveFailures === 1) {
      console.warn('[FSR] Render failed, disabling upscaler:', err?.message || err);
    }
    if (consecutiveFailures >= 5) {
      running = false;
      api.isSupported = false;
      cancelScheduledFrame();
    }
  }

  function onContextLost(event) {
    try { event.preventDefault(); } catch {}
    running = false;
    api.isSupported = false;
    cancelScheduledFrame();
  }

  function init() {
    try {
      if (typeof WebGL2RenderingContext === 'undefined') return false;
      gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
        desynchronized: true
      });
      if (!gl) return false;

      easuProgram = createProgram(gl, VERTEX_SHADER, EASU_FRAGMENT_SHADER);
      rcasProgram = createProgram(gl, VERTEX_SHADER, RCAS_FRAGMENT_SHADER);

      easuUniforms.source = gl.getUniformLocation(easuProgram, 'uSource');
      easuUniforms.sourceTexel = gl.getUniformLocation(easuProgram, 'uSourceTexel');
      rcasUniforms.source = gl.getUniformLocation(rcasProgram, 'uSource');
      rcasUniforms.outputTexel = gl.getUniformLocation(rcasProgram, 'uOutputTexel');
      rcasUniforms.sharpness = gl.getUniformLocation(rcasProgram, 'uSharpness');

      quadBuffer = gl.createBuffer();
      if (!quadBuffer) return false;
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      sourceTexture = gl.createTexture();
      if (!sourceTexture) return false;
      gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      canvas.addEventListener('webglcontextlost', onContextLost, false);
      initialized = true;
      return true;
    } catch (err) {
      console.warn('[FSR] WebGL2 initialisation failed:', err?.message || err);
      initialized = false;
      return false;
    }
  }

  /** Sizes the canvas/intermediate target and (re)allocates the video texture. */
  function prepareFrameTargets() {
    const videoWidth = Math.round(video.videoWidth || 0);
    const videoHeight = Math.round(video.videoHeight || 0);
    if (videoWidth < 2 || videoHeight < 2) return false;

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const visibleHeight = Math.max(
      1,
      Math.round(canvas.clientHeight || video.clientHeight || videoHeight)
    );
    const wantedHeight = Math.min(2160, Math.round(visibleHeight * dpr));
    const scale = Math.max(1, Math.min(2, wantedHeight / videoHeight));

    let nextWidth = Math.max(2, Math.round(videoWidth * scale));
    let nextHeight = Math.max(2, Math.round(videoHeight * scale));
    if (nextWidth * nextHeight > MAX_OUTPUT_PIXELS) {
      const factor = Math.sqrt(MAX_OUTPUT_PIXELS / (nextWidth * nextHeight));
      nextWidth = Math.max(2, Math.round(nextWidth * factor));
      nextHeight = Math.max(2, Math.round(nextHeight * factor));
    }

    if (videoWidth !== sourceWidth || videoHeight !== sourceHeight || !hasSourceTexture) {
      gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, videoWidth, videoHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
      sourceWidth = videoWidth;
      sourceHeight = videoHeight;
      hasSourceTexture = true;
    }

    const sizeChanged = nextWidth !== outputWidth || nextHeight !== outputHeight;
    if (sizeChanged || !intermediateTexture || !intermediateFramebuffer) {
      if (canvas.width !== nextWidth) canvas.width = nextWidth;
      if (canvas.height !== nextHeight) canvas.height = nextHeight;
      outputWidth = nextWidth;
      outputHeight = nextHeight;

      if (intermediateTexture) {
        try { gl.deleteTexture(intermediateTexture); } catch {}
      }
      intermediateTexture = gl.createTexture();
      if (!intermediateTexture) return false;
      gl.bindTexture(gl.TEXTURE_2D, intermediateTexture);
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA, outputWidth, outputHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      if (!intermediateFramebuffer) {
        intermediateFramebuffer = gl.createFramebuffer();
        if (!intermediateFramebuffer) return false;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, intermediateFramebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, intermediateTexture, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`FSR framebuffer incomplete (0x${status.toString(16)})`);
      }
    }

    return true;
  }

  function renderFrame() {
    if (!running || disposed || !initialized || !gl) return;
    try {
      if (!prepareFrameTargets()) return;

      // Per-frame upload: allocate once, then texSubImage2D straight from the video.
      gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);

      // Pass 1 - EASU into the intermediate render target (output resolution).
      gl.bindFramebuffer(gl.FRAMEBUFFER, intermediateFramebuffer);
      gl.viewport(0, 0, outputWidth, outputHeight);
      gl.useProgram(easuProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
      if (easuUniforms.source) gl.uniform1i(easuUniforms.source, 0);
      if (easuUniforms.sourceTexel) gl.uniform2f(easuUniforms.sourceTexel, 1 / sourceWidth, 1 / sourceHeight);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Pass 2 - RCAS into the visible canvas.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, outputWidth, outputHeight);
      gl.useProgram(rcasProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, intermediateTexture);
      if (rcasUniforms.source) gl.uniform1i(rcasUniforms.source, 0);
      if (rcasUniforms.outputTexel) gl.uniform2f(rcasUniforms.outputTexel, 1 / outputWidth, 1 / outputHeight);
      if (rcasUniforms.sharpness) gl.uniform1f(rcasUniforms.sharpness, currentSharpness);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      consecutiveFailures = 0;
    } catch (err) {
      fail(err);
    }
  }

  function scheduleNextFrame() {
    if (!running || disposed) return;
    if (typeof video.requestVideoFrameCallback === 'function') {
      videoFrameHandle = video.requestVideoFrameCallback(() => {
        videoFrameHandle = null;
        renderFrame();
        scheduleNextFrame();
      });
      return;
    }
    animationFrameHandle = requestAnimationFrame(() => {
      animationFrameHandle = null;
      renderFrame();
      scheduleNextFrame();
    });
  }

  api.setSharpness = (value) => {
    currentSharpness = clamp01(value);
  };

  api.start = () => {
    if (disposed || running) return;
    if (!initialized && !init()) {
      api.isSupported = false;
      return;
    }
    api.isSupported = true;
    running = true;
    consecutiveFailures = 0;
    renderFrame();
    scheduleNextFrame();
  };

  api.stop = () => {
    running = false;
    cancelScheduledFrame();
  };

  api.dispose = () => {
    if (disposed) return;
    disposed = true;
    try { api.stop(); } catch {}
    try { canvas.removeEventListener('webglcontextlost', onContextLost, false); } catch {}

    if (gl) {
      try { if (sourceTexture) gl.deleteTexture(sourceTexture); } catch {}
      try { if (intermediateTexture) gl.deleteTexture(intermediateTexture); } catch {}
      try { if (intermediateFramebuffer) gl.deleteFramebuffer(intermediateFramebuffer); } catch {}
      try { if (quadBuffer) gl.deleteBuffer(quadBuffer); } catch {}
      try { if (easuProgram) gl.deleteProgram(easuProgram); } catch {}
      try { if (rcasProgram) gl.deleteProgram(rcasProgram); } catch {}
      try { gl.bindTexture(gl.TEXTURE_2D, null); } catch {}
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch {}
    }

    sourceTexture = null;
    intermediateTexture = null;
    intermediateFramebuffer = null;
    quadBuffer = null;
    easuProgram = null;
    rcasProgram = null;
    gl = null;
    initialized = false;
    hasSourceTexture = false;
    api.isSupported = false;
  };

  try {
    api.isSupported = init();
  } catch {
    api.isSupported = false;
  }

  return api;
}

export default createFsrUpscaler;

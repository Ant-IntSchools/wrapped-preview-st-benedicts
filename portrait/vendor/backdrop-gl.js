// The Backdrop's waves (GLOSSARY.md, docs/adr/0005), drawn with WebGL 1 and
// no libraries. Browser-only: build.mjs copies this file into each
// composition's vendor/ folder, and the composition calls
// window.createBackdrop(canvas, scale).
//
// It only draws what it's given: the composition works out the colours, the
// speed and the wave phase (backdrop.mjs) and decides when to draw (on
// HyperFrames' seek in a Wrapped video, or every frame in the Web story).
//
// Kept cheap enough for low-end phones, and for SwiftShader when the render
// machine has no GPU: one full-screen triangle, one loop over five Waves, no textures, and
// a backing store at `scale` backing pixels per CSS pixel (the composition
// picks it: full size in video, sized to the real screen on the web). The grain is a CSS layer, not here,
// so it stays sharp whatever the scale.
(function () {
  const VERTEX = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

  // Coordinates: the desktop frame (16:9 landscape) is the reference, and
  // every other shape crops it from the centre. One unit is the desktop
  // frame's height: p.y spans -0.5..0.5 in landscape, and a portrait screen
  // shows a little more, uPortraitSpan units (blended in from square to 9:16),
  // so a phone sees about the desktop's Waves rather than all of them. p.x is
  // in the same units, so a narrower screen sees less of each swell, not a
  // squeezed one. u runs 0..1 across the desktop frame, the unit the fade,
  // blur and gradient points and the left/right blends use: a phone sees the
  // middle of each.
  //
  // Five Waves, painted back to front (top Wave first). Each is a layer filled
  // down to the bottom of the frame and lit from behind: a soft Glow above its
  // line falls on the layers behind it, a sharp Rim sits on the line, and under
  // the line the Wave hides everything behind it, leaving only a short, dim
  // falloff of its own light.
  // The gradient texture holds alpha / ALPHA_MAX in a byte; backdrop.mjs
  // ALPHA_MAX must match (test/scenes.test.mjs checks).
  const ALPHA_MAX = 4;

  const FRAGMENT = `
precision mediump float;
const float ALPHA_MAX = ${ALPHA_MAX.toFixed(1)};
uniform vec2 uRes;
uniform float uPhase;
uniform float uAmp;
uniform float uPulse;
uniform vec3 uBase;
// Each Wave's gradient (backdrop.mjs waveGradients), one row per Wave, top
// Wave first: colour, and alpha / ALPHA_MAX. uGradientSamples texels wide.
uniform sampler2D uGradient;
uniform float uGradientSamples;
uniform vec3 uLit[5];  // fully lit from x to y across the frame; dies away over z outside
uniform vec2 uBlur[5]; // centre, width
// The shape: backdrop-tuning.json "shape", one uniform each (see SHAPE below).
uniform float uTilt, uGradientDrift, uGradientRate, uPortraitSpan;
const float REF_WIDTH = 16.0 / 9.0; // the desktop frame's width, in its heights
uniform float uRimSharpness, uRimBrightnessAbove, uRimBrightnessBelow, uGlowNear, uGlowNearFalloff, uGlowTail, uGlowTailFalloff;
uniform float uUnderStrength, uUnderFalloff, uExposure, uSaturation;
// Each Wave's own sine (shape.waves, top Wave first; WAVE_A/WAVE_B below),
// packed two vec4s a Wave: a float array would spend a whole uniform slot
// per entry, and some phones allow only 64 slots.
uniform vec4 uWaveA[5]; // frequency, amplitude left, amplitude right, offset X
uniform vec4 uWaveB[5]; // offset Y left, offset Y right, speed, unused

void main() {
  float span = mix(1.0, uPortraitSpan, clamp((uRes.y / uRes.x - 1.0) / (16.0 / 9.0 - 1.0), 0.0, 1.0));
  float s = uRes.y / span; // pixels per unit
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / s;
  float u = p.x / REF_WIDTH + 0.5;
  float aa = 1.0 / s; // one pixel, in p units
  float shade = 0.82 + 0.18 * (gl_FragCoord.y / uRes.y);
  vec3 under = uBase * shade;
  vec3 col = under;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    // One plain sine per Wave, in desktop frame heights: its line sits at an
    // offset Y and rises and falls by an amplitude, each blended straight
    // from its left edge value to its right (0 = centre, up is positive;
    // the amplitude scaled by the beat's motion, uAmp, and the shared tilt
    // on top). It repeats every 2pi/frequency, is slid along by offset X and
    // travels at its own fixed speed, so Waves may cross.
    vec4 wa = uWaveA[i], wb = uWaveB[i];
    float amplitude = mix(wa.y, wa.z, clamp(u, 0.0, 1.0));
    float offsetY = mix(wb.x, wb.y, clamp(u, 0.0, 1.0));
    float y = offsetY - uTilt * p.x + uAmp * amplitude * sin(wa.x * (p.x + wa.w) + uPhase * wb.z);
    float d = p.y - y;
    // The gradient runs left to right across the frame, drifting. Its alpha
    // scales this Wave's light: below 1 it thins into the background, above
    // 1 it brightens. The beat's fade (uLit) masks it on top.
    float g = clamp(u + uGradientDrift * sin(uPhase * uGradientRate + fi * 1.9), 0.0, 1.0);
    vec4 gs = texture2D(uGradient, vec2((0.5 + g * (uGradientSamples - 1.0)) / uGradientSamples, (fi + 0.5) / 5.0));
    vec3 c = gs.rgb;
    vec3 lw = uLit[i];
    float lit = gs.a * ALPHA_MAX
      * smoothstep(lw.x - lw.z, lw.x, u) * (1.0 - smoothstep(lw.y, lw.y + lw.z, u));
    vec2 bl = uBlur[i];
    float z = (u - bl.x) / bl.y; // squared by hand: WebGL 1 leaves a power of a negative number undefined
    float b = bl.y > 0.0 ? exp(-z * z) : 0.0;
    // A blur widens and dims the Rim and softens the Glow by fixed ratios.
    // The Rim has its own brightness on each side of the line (above: toward
    // the Glow; below: over the Wave's body), blended across the same pixel
    // as the edge, so the two sides meet without a seam.
    float rimBrightness = mix(uRimBrightnessBelow, uRimBrightnessAbove, smoothstep(-aa, aa, d));
    float rim = exp(-abs(d) * uRimSharpness * mix(1.0, 0.227, b)) * rimBrightness * mix(1.0, 0.31, b)
      * (1.0 + 0.5 * uPulse);
    // Above the line: the layers behind, lit by a bright bloom close to the
    // line with a long, soft tail. Below it: this Wave's body, hiding them as
    // far as the Wave is opaque. Its opacity is its light up to 1, so where
    // it fades out its body fades too, and the layers behind show through
    // whole (a solid body would cut their bloom off along an invisible line).
    float da = max(d, 0.0), db = min(d, 0.0);
    float glow = uGlowNear * exp(-da * uGlowNearFalloff * mix(1.0, 0.43, b))
      + uGlowTail * exp(-da * uGlowTailFalloff * mix(1.0, 0.6, b));
    float opacity = min(lit, 1.0);
    vec3 above = col + c * glow * (1.0 + 1.2 * uPulse) * lit;
    vec3 below = mix(col, under, opacity) + c * exp(db * uUnderFalloff) * uUnderStrength * lit;
    // Antialiasing: blend the two across one pixel at the line, instead of
    // switching in a single pixel and leaving a stair-stepped edge.
    col = mix(below, above, smoothstep(-aa, aa, d));
    col += c * rim * lit;
  }
  // Soft shoulder, so overlapping glows never clip to flat white.
  col = 1.0 - exp(-col * uExposure);
  // The shoulder greys out strong colours; push them back to the design's.
  col = clamp(mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, uSaturation), 0.0, 1.0);
  gl_FragColor = vec4(col, 1.0);
}`;

  /** backdrop-tuning.json "shape" keys, and the uniform each one sets. */
  const SHAPE = {
    tilt: "uTilt", portraitSpan: "uPortraitSpan",
    gradientDrift: "uGradientDrift", gradientRate: "uGradientRate",
    rimSharpness: "uRimSharpness", rimBrightnessAbove: "uRimBrightnessAbove", rimBrightnessBelow: "uRimBrightnessBelow",
    glowNear: "uGlowNear", glowNearFalloff: "uGlowNearFalloff", glowTail: "uGlowTail", glowTailFalloff: "uGlowTailFalloff",
    underStrength: "uUnderStrength", underFalloff: "uUnderFalloff", exposure: "uExposure", saturation: "uSaturation",
  };
  /** Each Wave's own numbers (backdrop-tuning.json "shape.waves"), as packed into uWaveA and uWaveB. */
  const WAVE_A = ["frequency", "amplitudeLeft", "amplitudeRight", "offsetX"];
  const WAVE_B = ["offsetYLeft", "offsetYRight", "speed"];
  const pack = (/** @type {Record<string, number>[]} */ waves, /** @type {string[]} */ keys) =>
    new Float32Array(waves.flatMap((w) => [0, 1, 2, 3].map((c) => (c < keys.length ? w[keys[c]] : 0))));

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {number} scale backing-store pixels per CSS pixel (may exceed 1 on a dense screen)
   * @param {any} shape backdrop-tuning.json "shape" (shared numbers, plus waves[]); the
   *   dev tuning panel edits it in place, and the next draw uses it
   */
  window.createBackdrop = function createBackdrop(canvas, scale, shape) {
    const fail = (/** @type {string} */ why) => {
      console.error("[backdrop] " + why + "; showing the still image instead");
      return { failed: true, scale, shape, draw() {}, setScale() {} };
    };
    const gl = canvas.getContext("webgl", {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true, // the video capture reads the frame after we draw
    });
    if (!gl) return fail("WebGL is unavailable");

    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : (console.error(gl.getShaderInfoLog(s)), null);
    };
    const vs = shader(gl.VERTEX_SHADER, VERTEX);
    const fs = shader(gl.FRAGMENT_SHADER, FRAGMENT);
    if (!vs || !fs) return fail("the shader didn't compile");
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fail("the shader didn't link");
    gl.useProgram(program);

    // One triangle that covers the whole screen.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const u = {};
    for (const name of ["uRes", "uPhase", "uAmp", "uPulse", "uBase", "uGradient", "uGradientSamples", "uLit[0]", "uBlur[0]", ...Object.values(SHAPE), "uWaveA[0]", "uWaveB[0]"]) {
      u[name] = gl.getUniformLocation(program, name);
    }
    // The gradient texture: linear between samples, clamped at the edges (so
    // any width works in WebGL 1), no mipmaps.
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    let bytes = new Uint8Array(0);
    /** Every Wave's `key` as one flat array, for a uniform array. */
    const flat = (/** @type {any[]} */ waves, /** @type {string} */ key) =>
      new Float32Array(waves.flatMap((w) => w[key]));

    const backdrop = {
      failed: false,
      scale,
      shape,
      /** @param {number} next */
      setScale(next) {
        backdrop.scale = next;
      },
      /**
       * @param {{ base: number[], waves: { lit: number[], blur: number[] }[], gradient: number[], amplitude: number }} state
       *   five Waves, top first, and their gradients (backdrop.mjs waveGradients, blended)
       * @param {number} phase
       * @param {number} [pulse] 0-1, the Pulse's level (backdrop.mjs pulseAt)
       */
      draw(state, phase, pulse = 0) {
        const w = Math.max(1, Math.round(canvas.clientWidth * backdrop.scale));
        const h = Math.max(1, Math.round(canvas.clientHeight * backdrop.scale));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        gl.viewport(0, 0, w, h);
        gl.uniform2f(u.uRes, w, h);
        gl.uniform1f(u.uPhase, phase);
        gl.uniform1f(u.uAmp, state.amplitude);
        gl.uniform1f(u.uPulse, pulse);
        gl.uniform3fv(u.uBase, state.base);
        // The gradient: 5 rows of samples, each [r, g, b, alpha], as bytes.
        const samples = state.gradient.length / 20;
        if (bytes.length !== state.gradient.length) bytes = new Uint8Array(state.gradient.length);
        for (let k = 0; k < state.gradient.length; k++) {
          const v = k % 4 === 3 ? state.gradient[k] / ALPHA_MAX : state.gradient[k];
          bytes[k] = Math.round(Math.min(1, Math.max(0, v)) * 255);
        }
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, samples, 5, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        gl.uniform1i(u.uGradient, 0);
        gl.uniform1f(u.uGradientSamples, samples);
        gl.uniform3fv(u["uLit[0]"], flat(state.waves, "lit"));
        gl.uniform2fv(u["uBlur[0]"], flat(state.waves, "blur"));
        for (const [key, name] of Object.entries(SHAPE)) gl.uniform1f(u[name], backdrop.shape[key]);
        gl.uniform4fv(u["uWaveA[0]"], pack(backdrop.shape.waves, WAVE_A));
        gl.uniform4fv(u["uWaveB[0]"], pack(backdrop.shape.waves, WAVE_B));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
    return backdrop;
  };
})();

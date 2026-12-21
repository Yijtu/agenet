import { useEffect, useRef } from 'react';
import { useTheme } from '../core/theme.ts';

interface HeroFluidShaderProps {
  /** Monotonic trigger number fired whenever user broadcasts an intent */
  burstTrigger: number;
}

const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Real GLSL Domain-Warped Simplex Fluid Shader.
 * Renders warm sunlit alabaster + billowing molten amber / sunset terracotta silk
 * with inertial mouse refraction, golden shockwave ripples on broadcast, and
 * fine organic film grain so there is zero color banding.
 */
const FRAG_SRC = `
precision highp float;

uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_mouse;
uniform float u_burst;
uniform float u_dark;

// 2D Simplex noise (Ashima)
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * snoise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy;
  float aspect = u_res.x / max(1.0, u_res.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  vec2 m = (u_mouse - 0.5) * vec2(aspect, 1.0);

  // Silky inertial cursor light refraction
  float mDist = length(p - m);
  vec2 pull = (p - m) * exp(-mDist * 2.1) * 0.16;
  vec2 sp = p - pull;

  float t = u_time * 0.22;

  // Ultra-smooth low-frequency cinematic silk mesh (zero busy marble noise)
  float n1 = snoise(sp * 0.62 + vec2(t * 0.45, -t * 0.28));
  float n2 = snoise(sp * 0.85 + vec2(-t * 0.35, t * 0.32) + n1 * 0.45);

  // Sweeping golden-hour light ribbons (top-right sunset & bottom-left honey glow)
  float sunTopRight = exp(-length(sp - vec2(0.58 + sin(t) * 0.14, 0.34 + cos(t * 0.8) * 0.08)) * 1.45);
  float sunBotLeft  = exp(-length(sp - vec2(-0.56 + cos(t * 0.7) * 0.12, -0.32 + sin(t * 0.9) * 0.10)) * 1.55);
  float silkWave    = smoothstep(-0.25, 0.85, sin(sp.x * 1.7 - sp.y * 1.4 + n1 * 1.65 + t * 0.6) * 0.5 + 0.5);
  float cursorBloom = exp(-mDist * 2.4) * 0.38;

  // Broadcast shockwave ring expanding smoothly across the silk light
  float cDist = length(p);
  float wave = 0.0;
  if (u_burst > 0.0 && u_burst < 1.8) {
    float ringR = u_burst * 0.88;
    wave = exp(-abs(cDist - ringR) * 14.0) * (1.0 - u_burst / 1.8) * 0.55;
  }

  // Calm center halo so editorial typography breathes with luxury clarity
  float centerCalm = smoothstep(0.08, 0.78, length(p * vec2(0.85, 1.15)));

  // Restrained Light Mode: 85% clean alabaster #FAF9F6 + subtle sunlit sand/amber whisper
  vec3 lCream = vec3(0.980, 0.976, 0.965); // #FAF9F6
  vec3 lSand  = vec3(0.953, 0.933, 0.902); // Barely-warm stone mist
  vec3 lHoney = vec3(0.945, 0.835, 0.710); // Delicate champagne sunlight
  vec3 lTerra = vec3(0.875, 0.535, 0.365); // Soft muted terracotta clay

  float wash1 = clamp((sunTopRight * 0.65 + sunBotLeft * 0.58 + silkWave * 0.24 + n2 * 0.12) * (0.20 + centerCalm * 0.72), 0.0, 0.85);
  float wash2 = clamp((sunTopRight * 0.45 + cursorBloom * 0.45 + wave * 0.9) * (0.14 + centerCalm * 0.80), 0.0, 0.65);
  float wash3 = clamp((sunBotLeft * 0.24 * silkWave + wave * 0.75), 0.0, 0.45);

  vec3 lightCol = mix(lCream, lSand, wash1);
  lightCol = mix(lightCol, lHoney, wash2 * 0.42);
  lightCol = mix(lightCol, lTerra, wash3 * 0.34);

  // Restrained Dark Mode: Calm neutral warm charcoal #121211 + subtle amber rim light
  vec3 dBase   = vec3(0.071, 0.071, 0.067); // #121211
  vec3 dCopper = vec3(0.145, 0.118, 0.098);
  vec3 dAmber  = vec3(0.380, 0.215, 0.125);
  vec3 dGold   = vec3(0.760, 0.440, 0.220);

  vec3 darkCol = mix(dBase, dCopper, clamp(wash1 * 0.85, 0.0, 0.80));
  darkCol = mix(darkCol, dAmber, clamp(wash2 * 0.55, 0.0, 0.62));
  darkCol = mix(darkCol, dGold, clamp(wash3 * 0.48, 0.0, 0.52));

  vec3 col = mix(lightCol, darkCol, u_dark);

  // Subtle physical paper grain (zero banding)
  float grain = (hash12(gl_FragCoord.xy + fract(u_time) * 100.0) - 0.5) * 0.012;
  col += grain;

  // Seamless fade at bottom edge
  float bottomFade = smoothstep(0.0, 0.16, uv.y);
  vec3 bgTarget = mix(lCream, dBase, u_dark);
  col = mix(bgTarget, col, bottomFade);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export default function HeroFluidShader({ burstTrigger }: HeroFluidShaderProps) {
  const { theme } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const burstStartRef = useRef<number>(-999);
  const darkTargetRef = useRef(theme === 'dark' ? 1 : 0);

  useEffect(() => {
    darkTargetRef.current = theme === 'dark' ? 1 : 0;
  }, [theme]);

  useEffect(() => {
    if (burstTrigger > 0) {
      burstStartRef.current = performance.now();
    }
  }, [burstTrigger]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const gl =
      canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' }) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return undefined;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return undefined;

    const prog = gl.createProgram();
    if (!prog) return undefined;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return undefined;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const aPos = gl.getAttribLocation(prog, 'a_pos');
    const uRes = gl.getUniformLocation(prog, 'u_res');
    const uTime = gl.getUniformLocation(prog, 'u_time');
    const uMouse = gl.getUniformLocation(prog, 'u_mouse');
    const uBurst = gl.getUniformLocation(prog, 'u_burst');
    const uDark = gl.getUniformLocation(prog, 'u_dark');

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    let visible = true;
    const mouseTarget = { x: 0.62, y: 0.56 };
    const mouseCur = { x: 0.62, y: 0.56 };
    let darkCur = darkTargetRef.current;

    function resize() {
      if (!canvas || !gl) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    }

    function onMove(e: PointerEvent) {
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      mouseTarget.x = (e.clientX - rect.left) / rect.width;
      mouseTarget.y = 1 - (e.clientY - rect.top) / rect.height;
    }

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.02 },
    );
    io.observe(canvas);
    window.addEventListener('pointermove', onMove, { passive: true });

    const t0 = performance.now();

    function render(now: number) {
      if (!gl || !canvas) return;
      if (visible) {
        mouseCur.x += (mouseTarget.x - mouseCur.x) * 0.06;
        mouseCur.y += (mouseTarget.y - mouseCur.y) * 0.06;
        darkCur += (darkTargetRef.current - darkCur) * 0.12;

        const elapsed = reducedMotion ? 1.4 : (now - t0) * 0.001;
        const burstAge = burstStartRef.current > 0 ? (now - burstStartRef.current) * 0.001 : 99;

        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uTime, elapsed);
        gl.uniform2f(uMouse, mouseCur.x, mouseCur.y);
        gl.uniform1f(uBurst, burstAge);
        gl.uniform1f(uDark, darkCur);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    }

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('pointermove', onMove);
    };
  }, []);

  return <canvas ref={canvasRef} className="hero-shader-canvas" aria-hidden="true" />;
}

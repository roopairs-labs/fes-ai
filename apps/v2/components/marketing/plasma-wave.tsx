"use client";

import { useEffect, useRef } from "react";
import { Camera, Geometry, Mesh, Program, Renderer, Transform } from "ogl";

type PlasmaWaveProps = {
  colors?: [string, string];
  speed1?: number;
  speed2?: number;
  dir2?: number;
  focalLength?: number;
  bend1?: number;
  bend2?: number;
  rotationDeg?: number;
  xOffset?: number;
  yOffset?: number;
  className?: string;
};

const WHIRL_BLUES: [string, string] = ["#0C82F2", "#38BDF8"];

const VERTEX_SHADER = /* glsl */ `
attribute vec2 position;

void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision mediump float;

uniform float iTime;
uniform vec2 iResolution;
uniform vec2 uOffset;
uniform float uRotation;
uniform float uFocalLength;
uniform float uSpeed1;
uniform float uSpeed2;
uniform float uDir2;
uniform float uBend1;
uniform float uBend2;
uniform vec3 uColor1;
uniform vec3 uColor2;

const float lt = 0.3;
const float pi = 3.14159;
const float pi2 = 6.28318;
const float pi_2 = 1.5708;
#define MAX_STEPS 14

void mainImage(out vec4 C, in vec2 U) {
  float t = iTime * pi;
  float s = 1.0;
  float d = 0.0;
  vec2 R = iResolution;

  vec3 o = vec3(0.0, 0.0, -7.0);
  vec3 u = normalize(vec3((U - 0.5 * R) / R.y, uFocalLength));
  vec2 k = vec2(0.0);
  vec3 p;

  float t1 = t * 0.7;
  float t2 = t * 0.9;
  float tSpeed1 = t * uSpeed1;
  float tSpeed2 = t * uSpeed2 * uDir2;

  for (int i = 0; i < MAX_STEPS; ++i) {
    p = o + u * d;
    p.x -= 15.0;

    float px = p.x;
    float wob1 = uBend1 + sin(t1 + px * 0.8) * 0.1;
    float wob2 = uBend2 + cos(t2 + px * 1.1) * 0.1;

    float px2 = px + pi_2;
    vec2 sinOffset = sin(vec2(px, px2) + tSpeed1) * wob1;
    vec2 cosOffset = cos(vec2(px, px2) + tSpeed2) * wob2;

    vec2 yz = p.yz;
    float pxLt = px + lt;
    k.x = max(pxLt, length(yz - sinOffset) - lt);
    k.y = max(pxLt, length(yz - cosOffset) - lt);

    float current = min(k.x, k.y);
    s = min(s, current);
    if (s < 0.001 || d > 300.0) break;
    d += s * 0.7;
  }

  float sqrtD = sqrt(d);
  vec3 raw = max(cos(d * pi2) - s * sqrtD - vec3(k, 0.0), 0.0);
  raw.gb += 0.1;
  float maxC = max(raw.r, max(raw.g, raw.b));
  if (maxC < 0.15) discard;

  raw = raw * 0.4 + raw.brg * 0.6 + raw * raw;
  float lum = dot(raw, vec3(0.299, 0.587, 0.114));
  float w1 = max(0.0, 1.0 - k.x * 2.0);
  float w2 = max(0.0, 1.0 - k.y * 2.0);
  float wt = w1 + w2 + 0.001;
  vec3 c = (uColor1 * w1 + uColor2 * w2) / wt * lum * 3.5;
  C = vec4(c, 1.0);
}

void main() {
  vec2 coord = gl_FragCoord.xy + uOffset;
  coord -= 0.5 * iResolution;
  float c = cos(uRotation);
  float s = sin(uRotation);
  coord = mat2(c, -s, s, c) * coord;
  coord += 0.5 * iResolution;

  vec4 color;
  mainImage(color, coord);
  gl_FragColor = color;
}
`;

function hexToRgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16) / 255,
    Number.parseInt(hex.slice(3, 5), 16) / 255,
    Number.parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

export function PlasmaWave({
  xOffset = 0,
  yOffset = 0,
  rotationDeg = 0,
  focalLength = 0.8,
  speed1 = 0.05,
  speed2 = 0.05,
  dir2 = 1,
  bend1 = 1,
  bend2 = 0.5,
  colors = WHIRL_BLUES,
  className = "",
}: PlasmaWaveProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef({
    xOffset,
    yOffset,
    rotationDeg,
    focalLength,
    speed1,
    speed2,
    dir2,
    bend1,
    bend2,
    colors,
  });
  const initialSettingsRef = useRef({
    xOffset,
    yOffset,
    rotationDeg,
    focalLength,
    speed1,
    speed2,
    dir2,
    bend1,
    bend2,
    colors,
  });

  useEffect(() => {
    settingsRef.current = {
      xOffset,
      yOffset,
      rotationDeg,
      focalLength,
      speed1,
      speed2,
      dir2,
      bend1,
      bend2,
      colors,
    };
  }, [
    bend1,
    bend2,
    colors,
    dir2,
    focalLength,
    rotationDeg,
    speed1,
    speed2,
    xOffset,
    yOffset,
  ]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const initial = initialSettingsRef.current;

    let renderer: Renderer;
    try {
      renderer = new Renderer({
        alpha: true,
        dpr: Math.min(window.devicePixelRatio, 1.5),
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
    } catch {
      /* ogl throws when the browser gives it no WebGL. The wave is only
         decoration, so the card stays plain and the page carries on. */
      return;
    }
    const gl = renderer.gl;
    gl.clearColor(0, 0, 0, 0);
    container.appendChild(gl.canvas);

    const camera = new Camera(gl);
    const scene = new Transform();
    const geometry = new Geometry(gl, {
      position: {
        size: 2,
        data: new Float32Array([-1, -1, 3, -1, -1, 3]),
      },
    });
    const resolution = new Float32Array([1, 1]);
    const offset = new Float32Array([initial.xOffset, initial.yOffset]);
    const program = new Program(gl, {
      vertex: VERTEX_SHADER,
      fragment: FRAGMENT_SHADER,
      uniforms: {
        iTime: { value: 0 },
        iResolution: { value: resolution },
        uOffset: { value: offset },
        uRotation: { value: (initial.rotationDeg * Math.PI) / 180 },
        uFocalLength: { value: initial.focalLength },
        uSpeed1: { value: initial.speed1 },
        uSpeed2: { value: initial.speed2 },
        uDir2: { value: initial.dir2 },
        uBend1: { value: initial.bend1 },
        uBend2: { value: initial.bend2 },
        uColor1: { value: hexToRgb(initial.colors[0]) },
        uColor2: { value: hexToRgb(initial.colors[1]) },
      },
    });
    new Mesh(gl, { geometry, program }).setParent(scene);

    const resize = () => {
      const { width, height } = container.getBoundingClientRect();
      renderer.setSize(width, height);
      resolution[0] = width * renderer.dpr;
      resolution[1] = height * renderer.dpr;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    };
    const lessMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const startTime = performance.now();
    let animationFrame = 0;
    const update = (now: number) => {
      const current = settingsRef.current;
      offset[0] = current.xOffset;
      offset[1] = current.yOffset;
      /* One still picture for people who ask their device for less motion. */
      const still = lessMotion.matches;
      program.uniforms.iTime.value = still ? 0 : (now - startTime) * 0.001;
      program.uniforms.uRotation.value =
        (current.rotationDeg * Math.PI) / 180;
      program.uniforms.uFocalLength.value = current.focalLength;
      program.uniforms.uSpeed1.value = current.speed1;
      program.uniforms.uSpeed2.value = current.speed2;
      program.uniforms.uDir2.value = current.dir2;
      program.uniforms.uBend1.value = current.bend1;
      program.uniforms.uBend2.value = current.bend2;
      program.uniforms.uColor1.value = hexToRgb(current.colors[0]);
      program.uniforms.uColor2.value = hexToRgb(current.colors[1]);
      renderer.render({ scene, camera });
      if (!still) animationFrame = requestAnimationFrame(update);
    };
    const draw = () => {
      cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(update);
    };
    lessMotion.addEventListener("change", draw);

    /* A new size empties the canvas, so a still picture is drawn again. */
    const resizeObserver = new ResizeObserver(() => {
      resize();
      draw();
    });
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(animationFrame);
      lessMotion.removeEventListener("change", draw);
      resizeObserver.disconnect();
      if (gl.canvas.parentNode === container) {
        container.removeChild(gl.canvas);
      }
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={`h-full w-full ${className}`}
    />
  );
}

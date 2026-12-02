import { MAX_ANIMATION_STEPS } from '~/usecase/animation';
import { TILE as DEFAULT_TILE } from '~/components/MapCanvas/constants';

const ATLAS_DIM = 4096;
const ANIM_TEX_W = 1024;
const ANIM_TIME_WRAP = 3_600_000;

export function atlasLayout(tileSize = DEFAULT_TILE) {
  const cols = ATLAS_DIM / tileSize;
  return { cols, slots: cols * cols };
}

export const ATLAS_SLOTS = atlasLayout().slots;

function buildVertSrc(tile: number): string {
  return `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec2 aPos;
layout(location=2) in vec2 aUV;
layout(location=3) in float aTint;
layout(location=4) in float aSpawn;
layout(location=5) in float aZone;
layout(location=6) in vec2 aAnim;
uniform highp sampler2D uAnim;
uniform float uTime;
uniform vec2 uCam;
uniform float uScale;
uniform float uSnap;
uniform vec2 uViewport;
uniform vec2 uFloorOffset;
out vec2 vUV;
out vec2 vSlot;
out float vTint;
out float vSpawn;
out float vZone;
const float T = ${tile.toFixed(1)};
const float A = ${ATLAS_DIM.toFixed(1)};
const int AW = ${ANIM_TEX_W};
vec4 animTexel(int i) {
	return texelFetch(uAnim, ivec2(i % AW, i / AW), 0);
}
void main() {
	vec2 uv = aUV;
	float visible = 1.0;
	if (aAnim.x > 0.5) {
		int base = int(aAnim.x + 0.5);
		vec4 head = animTexel(base);
		int steps = int(head.x + 0.5);
		float t = mod(uTime + aAnim.y, head.y);
		for (int i = 1; i <= ${MAX_ANIMATION_STEPS}; i++) {
			if (i > steps) break;
			vec4 f = animTexel(base + i);
			uv = f.xy;
			visible = 1.0 - f.w;
			if (t < f.z) break;
		}
	}
	vec2 world = aPos + aCorner * T * visible + uFloorOffset;
	vec2 sp = (world - uCam) * uScale;
	vec2 screen = mix(sp, floor(sp + 0.5), uSnap);
	vec2 clip = (screen / uViewport) * 2.0 - 1.0;
	gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
	vUV = uv + aCorner * (T / A);
	vSlot = uv;
	vTint = aTint;
	vSpawn = aSpawn;
	vZone = aZone;
}`;
}

function buildFragSrc(tile: number): string {
  return `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vSlot;
in float vTint;
in float vSpawn;
in float vZone;
uniform sampler2D uAtlas;
uniform float uScale;
uniform vec3 uHlColor;
uniform float uHlMix;
out vec4 frag;
const float T = ${tile.toFixed(1)};
const float A = ${ATLAS_DIM.toFixed(1)};
void main() {
	vec2 texel = vUV * A;
	vec2 slotO = vSlot * A;
	vec2 lo = slotO + 0.5;
	vec2 hi = slotO + (T - 0.5);
	vec4 c;
	if (uScale >= 1.0) {
		vec2 cd = fract(texel) - 0.5;
		vec2 region = vec2(0.5 - 0.5 / uScale);
		vec2 mt = floor(texel) + (cd - clamp(cd, -region, region)) * uScale + 0.5;
		c = texture(uAtlas, clamp(mt, lo, hi) / A);
	} else {
		float inv = 1.0 / uScale;
		if (abs(inv - floor(inv + 0.5)) < 0.01) {
			c = texture(uAtlas, clamp(floor(texel) + 0.5, lo, hi) / A);
		} else {
			float h = 0.25 / uScale;
			c = 0.25 * (
				texture(uAtlas, clamp(texel + vec2(-h, -h), lo, hi) / A) +
				texture(uAtlas, clamp(texel + vec2(h, -h), lo, hi) / A) +
				texture(uAtlas, clamp(texel + vec2(-h, h), lo, hi) / A) +
				texture(uAtlas, clamp(texel + vec2(h, h), lo, hi) / A)
			);
		}
	}
	if (c.a < 0.01) discard;
	vec3 col = c.rgb * vec3(1.0, vSpawn, vSpawn);
	int zf = int(vZone + 0.5);
	if ((zf & 256) != 0) { col.r *= 0.35; col.g *= 0.45; }
	if ((zf & 512) != 0) { col.r *= 0.35; col.g *= 0.45; }
	if ((zf & 1024) != 0) { col.r *= 0.15; col.g = min(col.g * 0.9, 1.0); col.b = min(col.b * 1.4, 1.0); }
	if ((zf & 1) != 0 && (zf & 1792) == 0) { col.r *= 0.5; col.b *= 0.5; }
	if ((zf & 16) != 0) { col.g = col.r * 0.25; col.b *= 0.66796875; }
	if ((zf & 8) != 0) { col.b *= 0.5; }
	if ((zf & 4) != 0) { col.g *= 0.5; }
	if ((zf & 2048) != 0) { col.r = min(col.r * 1.4 + 0.18, 1.0); col.g *= 0.55; col.b *= 0.55; }
	if ((zf & 4096) != 0) { col = mix(col, uHlColor, uHlMix); }
	frag = vec4(mix(col, vec3(0.0), vTint * 0.45), c.a);
}`;
}

function buildGhostFragSrc(tile: number): string {
  return `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vSlot;
in float vSpawn;
uniform sampler2D uAtlas;
uniform float uAlpha;
out vec4 frag;
const float T = ${tile.toFixed(1)};
const float A = ${ATLAS_DIM.toFixed(1)};
void main() {
	vec2 lo = vSlot * A + 0.5;
	vec2 hi = vSlot * A + (T - 0.5);
	vec4 c = texture(uAtlas, clamp(vUV * A, lo, hi) / A);
	if (c.a < 0.01) discard;
	vec3 col = min(c.rgb * vec3(1.0, vSpawn, vSpawn) * 1.15, vec3(1.0));
	frag = vec4(col, c.a * uAlpha);
}`;
}

const DIM_VERT_SRC = `#version 300 es
void main() {
	vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
	gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const DIM_FRAG_SRC = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 frag;
void main() {
	frag = uColor;
}`;

function buildSelVertSrc(tile: number): string {
  return `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec2 aPos;
uniform vec2 uCam;
uniform float uScale;
uniform vec2 uViewport;
const float T = ${tile.toFixed(1)};
void main() {
	vec2 world = aPos + aCorner * T;
	vec2 sp = (world - uCam) * uScale;
	vec2 screen = floor(sp + 0.5);
	vec2 clip = (screen / uViewport) * 2.0 - 1.0;
	gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;
}

const SEL_FRAG_SRC = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 frag;
void main() {
	frag = uColor;
}`;

function buildLightVertSrc(tile: number): string {
  return `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aLight;
layout(location=2) in vec3 aColor;
uniform vec2 uCam;
uniform float uScale;
uniform vec2 uViewport;
out vec2 vLocal;
out float vIntensity;
out vec3 vColor;
const float T = ${tile.toFixed(1)};
void main() {
	vec2 local = (aCorner * 2.0 - 1.0) * aLight.z;
	vec2 world = aLight.xy + local * T;
	vec2 clip = ((world - uCam) * uScale / uViewport) * 2.0 - 1.0;
	gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
	vLocal = local;
	vIntensity = aLight.z;
	vColor = aColor;
}`;
}

const LIGHT_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vLocal;
in float vIntensity;
in vec3 vColor;
out vec4 frag;
void main() {
	float k = clamp((vIntensity - length(vLocal)) * 0.2, 0.0, 1.0);
	if (k < 0.01) discard;
	frag = vec4(vColor * k, 1.0);
}`;

const LIGHT_COMPOSITE_FRAG_SRC = `#version 300 es
precision mediump float;
uniform sampler2D uLightMap;
uniform vec2 uBufSize;
out vec4 frag;
void main() {
	frag = vec4(texture(uLightMap, gl_FragCoord.xy / uBufSize).rgb, 1.0);
}`;

const LIGHT_DOWNSCALE = 4;
const LIGHT_STRIDE = 6 * 4;

export const FLOATS_PER_INSTANCE = 9;
const INSTANCE_STRIDE = FLOATS_PER_INSTANCE * 4;

export function slotUV(slot: number, tileSize = DEFAULT_TILE): { u0: number; v0: number } {
  const cols = ATLAS_DIM / tileSize;
  const col = slot % cols;
  const row = Math.floor(slot / cols);
  return { u0: (col * tileSize) / ATLAS_DIM, v0: (row * tileSize) / ATLAS_DIM };
}

interface ChunkMesh {
  buffer: WebGLBuffer;
  count: number;
}

export class GLRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private quad: WebGLBuffer;
  private atlas: WebGLTexture;
  private uCam: WebGLUniformLocation;
  private uScale: WebGLUniformLocation;
  private uSnap: WebGLUniformLocation;
  private uViewport: WebGLUniformLocation;
  private uFloorOffset: WebGLUniformLocation;
  private uHlColor: WebGLUniformLocation;
  private uHlMix: WebGLUniformLocation;
  private dimProgram: WebGLProgram;
  private dimVao: WebGLVertexArrayObject;
  private uDimColor: WebGLUniformLocation;
  private hlVao: WebGLVertexArrayObject;
  private hlBuffer: WebGLBuffer;
  private selProgram: WebGLProgram;
  private selVao: WebGLVertexArrayObject;
  private selBuffer: WebGLBuffer;
  private selCam: WebGLUniformLocation;
  private selScale: WebGLUniformLocation;
  private selViewport: WebGLUniformLocation;
  private selColor: WebGLUniformLocation;
  private ghostProgram: WebGLProgram;
  private ghostCam: WebGLUniformLocation;
  private ghostScale: WebGLUniformLocation;
  private ghostSnap: WebGLUniformLocation;
  private ghostViewport: WebGLUniformLocation;
  private ghostFloorOffset: WebGLUniformLocation;
  private ghostAlpha: WebGLUniformLocation;
  private uTime: WebGLUniformLocation;
  private animTex: WebGLTexture;
  private animData = new Float32Array(ANIM_TEX_W * 4 * 16);
  private animRows = 16;
  private animTexRows = 0;
  private animDirtyLo = Infinity;
  private animDirtyHi = -1;
  private lightProgram: WebGLProgram;
  private lightVao: WebGLVertexArrayObject;
  private lightBuffer: WebGLBuffer;
  private lightCam: WebGLUniformLocation;
  private lightScale: WebGLUniformLocation;
  private lightViewport: WebGLUniformLocation;
  private lightCount = 0;
  private compositeProgram: WebGLProgram;
  private compositeBufSize: WebGLUniformLocation;
  private lightTex: WebGLTexture;
  private lightFbo: WebGLFramebuffer;
  private lightW = 0;
  private lightH = 0;
  private bufW = 0;
  private bufH = 0;
  private meshes = new Map<string, ChunkMesh>();
  readonly tileSize: number;
  private atlasCols: number;

  constructor(canvas: HTMLCanvasElement, tileSize = DEFAULT_TILE) {
    this.tileSize = tileSize;
    this.atlasCols = ATLAS_DIM / tileSize;
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;

    this.program = this.link(buildVertSrc(tileSize), buildFragSrc(tileSize));
    this.uCam = gl.getUniformLocation(this.program, 'uCam')!;
    this.uScale = gl.getUniformLocation(this.program, 'uScale')!;
    this.uHlColor = gl.getUniformLocation(this.program, 'uHlColor')!;
    this.uHlMix = gl.getUniformLocation(this.program, 'uHlMix')!;
    this.uSnap = gl.getUniformLocation(this.program, 'uSnap')!;
    this.uViewport = gl.getUniformLocation(this.program, 'uViewport')!;
    this.uFloorOffset = gl.getUniformLocation(this.program, 'uFloorOffset')!;
    this.uTime = gl.getUniformLocation(this.program, 'uTime')!;
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, 'uAnim'), 1);

    this.dimProgram = this.link(DIM_VERT_SRC, DIM_FRAG_SRC);
    this.uDimColor = gl.getUniformLocation(this.dimProgram, 'uColor')!;
    this.dimVao = gl.createVertexArray()!;

    this.ghostProgram = this.link(buildVertSrc(tileSize), buildGhostFragSrc(tileSize));
    this.ghostCam = gl.getUniformLocation(this.ghostProgram, 'uCam')!;
    this.ghostScale = gl.getUniformLocation(this.ghostProgram, 'uScale')!;
    this.ghostSnap = gl.getUniformLocation(this.ghostProgram, 'uSnap')!;
    this.ghostViewport = gl.getUniformLocation(this.ghostProgram, 'uViewport')!;
    this.ghostFloorOffset = gl.getUniformLocation(this.ghostProgram, 'uFloorOffset')!;
    this.ghostAlpha = gl.getUniformLocation(this.ghostProgram, 'uAlpha')!;
    gl.useProgram(this.ghostProgram);
    gl.uniform1i(gl.getUniformLocation(this.ghostProgram, 'uAnim'), 1);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribDivisor(5, 1);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribDivisor(6, 1);
    gl.bindVertexArray(null);

    this.hlVao = gl.createVertexArray()!;
    this.hlBuffer = gl.createBuffer()!;
    gl.bindVertexArray(this.hlVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hlBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, INSTANCE_STRIDE, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, INSTANCE_STRIDE, 8);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, INSTANCE_STRIDE, 20);
    gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 2, gl.FLOAT, false, INSTANCE_STRIDE, 28);
    gl.vertexAttribDivisor(6, 1);
    gl.bindVertexArray(null);

    this.selProgram = this.link(buildSelVertSrc(tileSize), SEL_FRAG_SRC);
    this.selCam = gl.getUniformLocation(this.selProgram, 'uCam')!;
    this.selScale = gl.getUniformLocation(this.selProgram, 'uScale')!;
    this.selViewport = gl.getUniformLocation(this.selProgram, 'uViewport')!;
    this.selColor = gl.getUniformLocation(this.selProgram, 'uColor')!;
    this.selVao = gl.createVertexArray()!;
    this.selBuffer = gl.createBuffer()!;
    gl.bindVertexArray(this.selVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.selBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 8, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    this.lightProgram = this.link(buildLightVertSrc(tileSize), LIGHT_FRAG_SRC);
    this.lightCam = gl.getUniformLocation(this.lightProgram, 'uCam')!;
    this.lightScale = gl.getUniformLocation(this.lightProgram, 'uScale')!;
    this.lightViewport = gl.getUniformLocation(this.lightProgram, 'uViewport')!;
    this.lightVao = gl.createVertexArray()!;
    this.lightBuffer = gl.createBuffer()!;
    gl.bindVertexArray(this.lightVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lightBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, LIGHT_STRIDE, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, LIGHT_STRIDE, 12);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);

    this.compositeProgram = this.link(DIM_VERT_SRC, LIGHT_COMPOSITE_FRAG_SRC);
    this.compositeBufSize = gl.getUniformLocation(this.compositeProgram, 'uBufSize')!;
    gl.useProgram(this.compositeProgram);
    gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'uLightMap'), 2);

    this.lightTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.lightFbo = gl.createFramebuffer()!;

    this.atlas = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_DIM, ATLAS_DIM, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.animTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.animTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.flushAnim();

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error(`Shader compile failed: ${log}`);
      }
      return sh;
    };
    const program = gl.createProgram()!;
    const v = compile(gl.VERTEX_SHADER, vs);
    const f = compile(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(program, v);
    gl.attachShader(program, f);
    gl.linkProgram(program);
    gl.deleteShader(v);
    gl.deleteShader(f);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  uploadSprite(slot: number, rgba: Uint8Array) {
    const gl = this.gl;
    const t = this.tileSize;
    const col = slot % this.atlasCols;
    const row = Math.floor(slot / this.atlasCols);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, col * t, row * t, t, t, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  writeAnim(index: number, texels: Float32Array) {
    const end = index + texels.length / 4;
    const rowsNeeded = Math.ceil(end / ANIM_TEX_W);
    if (rowsNeeded > this.animRows) {
      let rows = this.animRows;
      while (rows < rowsNeeded) rows *= 2;
      const grown = new Float32Array(ANIM_TEX_W * 4 * rows);
      grown.set(this.animData);
      this.animData = grown;
      this.animRows = rows;
    }
    this.animData.set(texels, index * 4);
    this.animDirtyLo = Math.min(this.animDirtyLo, Math.floor(index / ANIM_TEX_W));
    this.animDirtyHi = Math.max(this.animDirtyHi, Math.floor((end - 1) / ANIM_TEX_W));
  }

  private flushAnim() {
    const gl = this.gl;
    if (this.animTexRows === this.animRows && this.animDirtyHi < 0) return;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.animTex);
    if (this.animTexRows !== this.animRows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, ANIM_TEX_W, this.animRows, 0, gl.RGBA, gl.FLOAT, this.animData);
      this.animTexRows = this.animRows;
    } else {
      const lo = this.animDirtyLo;
      const rows = this.animDirtyHi - lo + 1;
      const src = this.animData.subarray(lo * ANIM_TEX_W * 4, (lo + rows) * ANIM_TEX_W * 4);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, lo, ANIM_TEX_W, rows, gl.RGBA, gl.FLOAT, src);
    }
    this.animDirtyLo = Infinity;
    this.animDirtyHi = -1;
    gl.activeTexture(gl.TEXTURE0);
  }

  setChunkMesh(key: string, data: Float32Array) {
    const gl = this.gl;
    let mesh = this.meshes.get(key);
    if (!mesh) {
      mesh = { buffer: gl.createBuffer()!, count: 0 };
      this.meshes.set(key, mesh);
    }
    mesh.count = data.length / FLOATS_PER_INSTANCE;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }

  hasChunkMesh(key: string): boolean {
    return this.meshes.has(key);
  }

  deleteChunkMesh(key: string) {
    const mesh = this.meshes.get(key);
    if (!mesh) return;
    this.gl.deleteBuffer(mesh.buffer);
    this.meshes.delete(key);
  }

  beginFrame(bufW: number, bufH: number, camX: number, camY: number, scale: number, snap: number, timeMs = 0) {
    const gl = this.gl;
    this.bufW = bufW;
    this.bufH = bufH;
    this.flushAnim();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.animTex);
    gl.viewport(0, 0, bufW, bufH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.uniform2f(this.uCam, camX, camY);
    gl.uniform1f(this.uScale, scale);
    gl.uniform1f(this.uSnap, snap);
    gl.uniform2f(this.uViewport, bufW, bufH);
    gl.uniform2f(this.uFloorOffset, 0, 0);
    gl.uniform1f(this.uTime, timeMs % ANIM_TIME_WRAP);
    gl.uniform3f(this.uHlColor, 1.0, 0.82, 0.25);
    gl.uniform1f(this.uHlMix, 0);
  }

  setHighlight(mix: number) {
    this.gl.uniform1f(this.uHlMix, mix);
  }

  setFloorOffset(x: number, y: number) {
    this.gl.uniform2f(this.uFloorOffset, x, y);
  }

  dimViewport(alpha: number) {
    const gl = this.gl;
    gl.useProgram(this.dimProgram);
    gl.bindVertexArray(this.dimVao);
    gl.uniform4f(this.uDimColor, 0, 0, 0, alpha);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
  }

  drawChunkMesh(key: string) {
    const mesh = this.meshes.get(key);
    if (!mesh || mesh.count === 0) return;
    this.flushAnim();
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, INSTANCE_STRIDE, 0);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, INSTANCE_STRIDE, 8);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, INSTANCE_STRIDE, 16);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, INSTANCE_STRIDE, 20);
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, INSTANCE_STRIDE, 24);
    gl.vertexAttribPointer(6, 2, gl.FLOAT, false, INSTANCE_STRIDE, 28);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, mesh.count);
  }

  drawGhost(data: Float32Array, camX: number, camY: number, scale: number, alpha: number) {
    if (data.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.ghostProgram);
    gl.bindVertexArray(this.hlVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.uniform2f(this.ghostCam, camX, camY);
    gl.uniform1f(this.ghostScale, scale);
    gl.uniform1f(this.ghostSnap, 1);
    gl.uniform2f(this.ghostViewport, this.bufW, this.bufH);
    gl.uniform2f(this.ghostFloorOffset, 0, 0);
    gl.uniform1f(this.ghostAlpha, alpha);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hlBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.length / FLOATS_PER_INSTANCE);
  }

  drawSelectionTiles(data: Float32Array, camX: number, camY: number, scale: number, color: [number, number, number, number]) {
    if (data.length === 0) return;
    const gl = this.gl;
    gl.useProgram(this.selProgram);
    gl.bindVertexArray(this.selVao);
    gl.uniform2f(this.selCam, camX, camY);
    gl.uniform1f(this.selScale, scale);
    gl.uniform2f(this.selViewport, this.bufW, this.bufH);
    gl.uniform4f(this.selColor, color[0], color[1], color[2], color[3]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.selBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.length / 2);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
  }

  setLights(data: Float32Array) {
    const gl = this.gl;
    this.lightCount = data.length / 6;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lightBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }

  private ensureLightTarget(): boolean {
    const gl = this.gl;
    const w = Math.max(1, Math.ceil(this.bufW / LIGHT_DOWNSCALE));
    const h = Math.max(1, Math.ceil(this.bufH / LIGHT_DOWNSCALE));
    if (w === this.lightW && h === this.lightH) return true;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.lightTex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) return false;
    this.lightW = w;
    this.lightH = h;
    return true;
  }

  drawLights(camX: number, camY: number, scale: number, ambient: number) {
    const gl = this.gl;
    if (!this.ensureLightTarget()) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lightFbo);
    gl.viewport(0, 0, this.lightW, this.lightH);
    gl.clearColor(ambient, ambient, ambient, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.lightCount > 0) {
      gl.useProgram(this.lightProgram);
      gl.bindVertexArray(this.lightVao);
      gl.uniform2f(this.lightCam, camX, camY);
      gl.uniform1f(this.lightScale, scale);
      gl.uniform2f(this.lightViewport, this.bufW, this.bufH);
      gl.blendEquation(gl.MAX);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lightCount);
      gl.blendEquation(gl.FUNC_ADD);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.bufW, this.bufH);

    gl.useProgram(this.compositeProgram);
    gl.bindVertexArray(this.dimVao);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform2f(this.compositeBufSize, this.bufW, this.bufH);
    gl.blendFuncSeparate(gl.DST_COLOR, gl.ZERO, gl.ZERO, gl.ONE);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
  }

  endFrame() {
    this.gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.gl;
    for (const mesh of this.meshes.values()) gl.deleteBuffer(mesh.buffer);
    this.meshes.clear();
    gl.deleteTexture(this.atlas);
    gl.deleteTexture(this.animTex);
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.hlBuffer);
    gl.deleteBuffer(this.selBuffer);
    gl.deleteBuffer(this.lightBuffer);
    gl.deleteTexture(this.lightTex);
    gl.deleteFramebuffer(this.lightFbo);
    gl.deleteVertexArray(this.lightVao);
    gl.deleteProgram(this.lightProgram);
    gl.deleteProgram(this.compositeProgram);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.dimVao);
    gl.deleteVertexArray(this.hlVao);
    gl.deleteVertexArray(this.selVao);
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.dimProgram);
    gl.deleteProgram(this.ghostProgram);
    gl.deleteProgram(this.selProgram);
  }
}

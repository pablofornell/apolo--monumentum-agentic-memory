// Draws the nodes and the links with WebGL 2. All shapes are calculated in the shader, so they are sharp at each zoom.
import type { Rgb } from "./colours";

const NODE_V = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec2 pos;
layout(location=2) in vec4 data;   // radius, shape, life (-1: no end), worth
layout(location=3) in vec4 colour; // rgb, and how much of the node is in view
layout(location=4) in float glow;
uniform vec3 camera; uniform vec2 view; uniform float ratio, power;
out vec2 p; flat out vec4 d; flat out vec4 c; flat out float g;
void main() {
  float r = max(data.x * pow(camera.z, power), 1.3) * ratio;
  float room = r * (1.0 + 1.6 * glow) + 3.0 * ratio;
  p = corner * room; d = vec4(r, data.yzw); c = colour; g = glow;
  vec2 at = (pos - camera.xy) * camera.z * ratio + corner * vec2(room);
  gl_Position = vec4(at / (view * ratio * 0.5) * vec2(1, -1), 0, 1);
}`;
// Shapes: 0 entry, 1 page, 2 correction. +4: hidden (hollow). +8: candidate. +16: protected. +32: draft.
const NODE_F = `#version 300 es
precision highp float;
in vec2 p; flat in vec4 d; flat in vec4 c; flat in float g;
uniform vec3 ground; uniform float ratio, shine;
out vec4 o;
float fill(float s) { return clamp(0.5 - s, 0.0, 1.0); }
float line(float s, float w) { return clamp(0.5 + w * 0.5 - abs(s), 0.0, 1.0); }
float box(vec2 q, float r) { q = abs(q); return max(q.x, q.y) - r; }
void main() {
  float r = d.x; int kind = int(d.y + 0.5); int shape = kind & 3;
  float life = d.z, worth = d.w, w = 1.2 * ratio, len = length(p);
  // Small nodes are one simple point. Large ones show the ring and the core.
  float fine = smoothstep(4.5, 7.5, r / ratio);
  vec3 full = c.rgb, faint = mix(ground, c.rgb, 0.22 + 0.78 * worth);
  float a = 0.0; vec3 rgb = faint;
  if ((kind & 4) != 0) {
    float s = shape == 1 ? box(p, r * 0.8) : len - r * 0.8;
    a = max(line(s, w) * 0.75, fill(s)); rgb = mix(ground, full, line(s, w) * 0.55);
  } else if (shape == 1) {
    float s = box(p, r * 0.82);
    a = fill(s); rgb = full;
    if ((kind & 32) != 0) rgb = mix(ground, full, line(s + w * 0.5, w));
    if ((kind & 16) != 0) { float b = line(box(p, r * 0.82 + 2.6 * ratio), w); rgb = mix(rgb, full, b); a = max(a, b); }
  } else {
    float solid = shape == 2 ? (abs(p.x) + abs(p.y)) * 0.7071 - r * 0.78 : len - r;
    float back = fill(len - r);
    if (life < 0.0 || shape == 2) {
      float s = (kind & 8) != 0 ? box(p, r * 0.55) : solid;
      a = max(fill(s), (kind & 8) != 0 ? back : 0.0); rgb = mix(ground, faint, fill(s));
      if ((kind & 8) != 0) { float e = line(len - r + w * 0.5, w); rgb = mix(rgb, full, e * 0.7); }
    } else {
      float turn = fract(atan(p.x, -p.y) / 6.2831853 + 1.0);
      float on = clamp((life - turn) * 6.2831853 * r / ratio + 0.5, 0.0, 1.0);
      float ring = line(len - r + w * 0.6, w * 1.15);
      vec3 detail = mix(ground, faint, fill(len - r * 0.5));
      detail = mix(detail, full, ring * mix(0.2, 1.0, on));
      a = back; rgb = mix(faint, detail, fine);
    }
  }
  vec4 dot_ = vec4(rgb, 1.0) * a;
  // Fresh things shine a little, only on a dark ground.
  float halo = g * shine * 0.34 * exp(-3.2 * max(0.0, len - r) / (r * 1.6 * g + 0.001)) * step(0.001, g);
  o = (dot_ + vec4(full, 1.0) * halo * (1.0 - a)) * c.a;
}`;
const LINE_V = `#version 300 es
layout(location=0) in vec4 ends;
layout(location=1) in vec4 colour;
layout(location=2) in float width;
uniform vec3 camera; uniform vec2 view; uniform float ratio, parts, bend;
out float side; flat out vec4 c; flat out float w;
void main() {
  float t = float(gl_VertexID >> 1) / parts;
  vec2 a = (ends.xy - camera.xy) * camera.z * ratio, b = (ends.zw - camera.xy) * camera.z * ratio;
  vec2 ab = b - a, m = (a + b) * 0.5 + vec2(-ab.y, ab.x) * bend;
  vec2 at = mix(mix(a, m, t), mix(m, b, t), t), dir = mix(m - a, b - m, t);
  float l = length(dir);
  vec2 n = l > 0.0 ? vec2(-dir.y, dir.x) / l : vec2(0);
  w = width * ratio * 0.5; side = (float(gl_VertexID & 1) * 2.0 - 1.0) * (w + 1.0); c = colour;
  gl_Position = vec4((at + n * side) / (view * ratio * 0.5) * vec2(1, -1), 0, 1);
}`;
const LINE_F = `#version 300 es
precision highp float;
in float side; flat in vec4 c; flat in float w; out vec4 o;
void main() { o = vec4(c.rgb, 1.0) * c.a * clamp(w + 0.5 - abs(side), 0.0, 1.0); }`;

export interface Camera {
  x: number;
  y: number;
  k: number;
}
export class Renderer {
  private gl: WebGL2RenderingContext;
  private node: WebGLProgram;
  private line: WebGLProgram;
  private where = new Map<string, WebGLUniformLocation | null>();
  private buffers: Record<"corner" | "pos" | "data" | "colour" | "glow" | "ends" | "lineColour" | "lineWidth", WebGLBuffer>;
  private nodes: WebGLVertexArrayObject;
  private lines: WebGLVertexArrayObject;
  count = 0;
  links = 0;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: true, powerPreference: "low-power" });
    if (!gl) throw new Error("WebGL 2 is not available");
    this.gl = gl;
    this.node = this.program(NODE_V, NODE_F);
    this.line = this.program(LINE_V, LINE_F);
    const b = () => gl.createBuffer()!;
    this.buffers = { corner: b(), pos: b(), data: b(), colour: b(), glow: b(), ends: b(), lineColour: b(), lineWidth: b() };
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const attribute = (i: number, buffer: WebGLBuffer, size: number, type: number = gl.FLOAT, each = 1) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, type, type === gl.UNSIGNED_BYTE, 0, 0);
      gl.vertexAttribDivisor(i, each);
    };
    this.nodes = gl.createVertexArray()!;
    gl.bindVertexArray(this.nodes);
    attribute(0, this.buffers.corner, 2, gl.FLOAT, 0);
    attribute(1, this.buffers.pos, 2);
    attribute(2, this.buffers.data, 4);
    attribute(3, this.buffers.colour, 4, gl.UNSIGNED_BYTE);
    attribute(4, this.buffers.glow, 1);
    this.lines = gl.createVertexArray()!;
    gl.bindVertexArray(this.lines);
    attribute(0, this.buffers.ends, 4);
    attribute(1, this.buffers.lineColour, 4, gl.UNSIGNED_BYTE);
    attribute(2, this.buffers.lineWidth, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  private program(vertex: string, fragment: string) {
    const { gl } = this;
    const p = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? "The shader has an error");
    return p;
  }
  private uniform(p: WebGLProgram, name: string) {
    const key = (p === this.node ? "n:" : "l:") + name;
    if (!this.where.has(key)) this.where.set(key, this.gl.getUniformLocation(p, name));
    return this.where.get(key)!;
  }
  set(name: "pos" | "data" | "colour" | "glow" | "ends" | "lineColour" | "lineWidth", data: Float32Array | Uint8Array) {
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers[name]);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.DYNAMIC_DRAW);
  }
  draw(o: { camera: Camera; width: number; height: number; ratio: number; ground: Rgb; light: boolean; power: number }) {
    const { gl, canvas } = this;
    const [w, h] = [Math.round(o.width * o.ratio), Math.round(o.height * o.ratio)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const common = (p: WebGLProgram) => {
      gl.useProgram(p);
      gl.uniform3f(this.uniform(p, "camera"), o.camera.x, o.camera.y, o.camera.k);
      gl.uniform2f(this.uniform(p, "view"), o.width, o.height);
      gl.uniform1f(this.uniform(p, "ratio"), o.ratio);
    };
    if (this.links) {
      const parts = this.links > 6000 ? 6 : 14;
      common(this.line);
      gl.uniform1f(this.uniform(this.line, "parts"), parts);
      gl.uniform1f(this.uniform(this.line, "bend"), 0.09);
      gl.bindVertexArray(this.lines);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, parts * 2 + 2, this.links);
    }
    if (this.count) {
      common(this.node);
      gl.uniform1f(this.uniform(this.node, "power"), o.power);
      gl.uniform1f(this.uniform(this.node, "shine"), o.light ? 0.35 : 1);
      gl.uniform3f(this.uniform(this.node, "ground"), o.ground[0] / 255, o.ground[1] / 255, o.ground[2] / 255);
      gl.bindVertexArray(this.nodes);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    }
  }
  /** Gives the memory back. A browser permits only some contexts at the same time. */
  free() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

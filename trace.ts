import { stackSize } from "./bvh"

export const trace = `
struct Camera {
  eye: vec3f, orthographic: f32,
  forward: vec3f, scale: f32,
  right: vec3f, shiftX: f32,
  up: vec3f, shiftY: f32,
  width: f32, height: f32, samples: f32, environment: f32,
  row: f32, rows: f32, span: f32, floorY: f32
}
struct Node { lo: vec3f, first: u32, hi: vec3f, count: u32 }
struct Vertex { p: vec3f, u: f32, n: vec3f, v: f32, color: vec4f }
struct Face { a: u32, b: u32, c: u32, paint: u32, layer: u32 }
struct Paint { color: vec4f, roughness: f32, metalness: f32, clearcoat: f32, specular: f32, extent: vec4f, emission: vec3f, transmission: f32 }
struct Hit { t: f32, weights: vec3f, face: u32, transmission: f32 }

@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> nodes: array<Node>;
@group(0) @binding(2) var<storage, read> vertices: array<Vertex>;
@group(0) @binding(3) var<storage, read> faces: array<Face>;
@group(0) @binding(4) var<storage, read> paints: array<Paint>;
@group(0) @binding(5) var atlas: texture_2d<f32>;
@group(0) @binding(6) var<storage, read_write> pixels: array<u32>;

const miss = 0xffffffffu;
const far = 1e30;

fn texel(image: texture_2d<f32>, p: vec2i) -> vec4f {
  let c = textureLoad(image, p, 0);
  return vec4f(c.rgb * c.a, c.a);
}

fn filtered(image: texture_2d<f32>, p: vec2i, q: vec2i, f: vec2f) -> vec4f {
  let top = mix(texel(image,p), texel(image,vec2i(q.x,p.y)), f.x);
  let bottom = mix(texel(image,vec2i(p.x,q.y)), texel(image,q), f.x);
  return mix(top, bottom, f.y);
}

fn ink(extent: vec4f, uv: vec2f) -> vec4f {
  let local = clamp(uv * extent.zw - 0.5, vec2f(0), extent.zw - 1.0);
  let p = vec2i(extent.xy) + vec2i(local);
  let q = min(p + 1, vec2i(extent.xy + extent.zw) - 1);
  let c = filtered(atlas,p,q,fract(local));
  return vec4f(c.rgb / max(c.a, 1e-8), c.a);
}

fn albedo(face: Face, w: vec3f) -> vec4f {
  let paint = paints[face.paint];
  let a = vertices[face.a];
  let b = vertices[face.b];
  let c = vertices[face.c];
  var color = paint.color * (a.color * w.x + b.color * w.y + c.color * w.z);
  if (paint.extent.z > 0.0) {
    let uv = vec2f(a.u, a.v) * w.x + vec2f(b.u, b.v) * w.y + vec2f(c.u, c.v) * w.z;
    color *= ink(paint.extent, uv);
  }
  return saturate(color);
}

fn entry(node: Node, origin: vec3f, inv: vec3f, parallel: vec3<bool>, start: f32) -> f32 {
  if (any(parallel & ((origin < node.lo) | (origin > node.hi)))) { return far; }
  let a = (node.lo - origin) * inv;
  let b = (node.hi - origin) * inv;
  let lo = select(min(a,b),vec3f(-far),parallel);
  let hi = select(max(a,b),vec3f(far),parallel);
  let front = max(max(lo.x,lo.y),max(lo.z,start));
  let back = min(min(hi.x,hi.y),hi.z);
  return select(far, front, front <= back + cam.span * 0.000001);
}

fn permute(p: vec3f, axis: u32) -> vec3f {
  return select(select(p,p.yzx,axis == 0u),p.zxy,axis == 1u);
}

fn topLeft(a: vec2f, b: vec2f) -> bool {
  return a.y < b.y || (a.y == b.y && a.x > b.x);
}

fn edge(a: vec2f, b: vec2f) -> f32 {
  let forward = topLeft(a,b);
  let p = select(b,a,forward);
  let q = select(a,b,forward);
  let area = p.x*q.y - p.y*q.x;
  return select(-area,area,forward);
}

fn trace(origin: vec3f, dir: vec3f, start: f32, layer: u32, limit: f32, shadow: bool) -> Hit {
  var result = Hit(limit, vec3f(0), miss, 1.0);
  let parallel = abs(dir) < vec3f(1e-25);
  let inv = 1.0 / select(dir,vec3f(1),parallel);
  if (entry(nodes[0], origin, inv, parallel, start) >= limit) { return result; }
  let mainAxis = select(0u,1u,abs(dir.y)>abs(dir.x));
  let z = select(mainAxis,2u,abs(dir.z)>abs(dir[mainAxis]));
  let local = permute(dir,z);
  let invZ = 1.0/local.z;
  let shear = local.xy*invZ;
  var stack: array<u32, ${stackSize}>;
  var depth = 0u;
  var index = 0u;
  var rank = 0u;
  loop {
    let node = nodes[index];
    if (node.count == 0u) {
      let a = entry(nodes[node.first], origin, inv, parallel, start);
      let b = entry(nodes[node.first+1u], origin, inv, parallel, start);
      if (min(a,b) <= result.t && min(a,b) < far) {
        if (max(a,b) <= result.t && max(a,b) < far) {
          stack[depth] = select(node.first, node.first+1u, a <= b);
          depth++;
        }
        index = select(node.first+1u, node.first, a <= b);
        continue;
      }
    } else {
      for (var i = node.first; i < node.first + node.count; i++) {
        let face = faces[i];
        let p = permute(vertices[face.a].p - origin,z);
        let q = permute(vertices[face.b].p - origin,z);
        let r = permute(vertices[face.c].p - origin,z);
        let a = p.xy - shear*p.z;
        let b = q.xy - shear*q.z;
        let c = r.xy - shear*r.z;
        let edges = vec3f(edge(b,c),edge(c,a),edge(a,b));
        if (any(edges < vec3f(0)) && any(edges > vec3f(0))) { continue; }
        let det = edges.x + edges.y + edges.z;
        if (det == 0.0) { continue; }
        if ((edges.x == 0.0 && topLeft(b,c) != (det>0.0)) ||
            (edges.y == 0.0 && topLeft(c,a) != (det>0.0)) ||
            (edges.z == 0.0 && topLeft(a,b) != (det>0.0))) { continue; }
        let w = edges / det;
        let t = (p.z + w.y*(q.z-p.z) + w.z*(r.z-p.z))*invZ;
        if (t < start || t > result.t || (t == start && face.layer >= layer)) { continue; }
        if (shadow) {
          result.transmission *= 1.0 - albedo(face, w).a * (1.0 - paints[face.paint].transmission);
          if (result.transmission < 0.001) { return result; }
        } else if (t < result.t || face.layer > rank) {
          result.t = t;
          result.weights = w;
          result.face = i;
          rank = face.layer;
        }
      }
    }
    if (depth == 0u) { break; }
    depth--;
    index = stack[depth];
  }
  return result;
}

fn visible(p: vec3f, dir: vec3f, distance: f32) -> f32 {
  return trace(p, dir, cam.span * 0.000001, 0u, distance, true).transmission;
}
`

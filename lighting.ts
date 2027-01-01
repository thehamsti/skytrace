export const lighting = `
const pi = 3.14159265;
const worldUp = vec3f(0,1,0);

fn hash(value: u32) -> u32 {
  var x = value;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return x ^ (x >> 16u);
}

fn randomPair(seed: u32) -> vec2f {
  let bits = hash(seed);
  return vec2f(vec2u(bits & 65535u, bits >> 16u)) * (1.0 / 65536.0);
}

fn disk(sample: vec2f) -> vec2f {
  let angle = sample.x * (2.0 * pi);
  return sqrt(sample.y) * vec2f(cos(angle),sin(angle));
}

fn oriented(n: vec3f, xy: vec2f, z: f32) -> vec3f {
  let axis = select(worldUp, vec3f(1,0,0), abs(n.y) > 0.95);
  let tangent = normalize(cross(axis,n));
  return tangent * xy.x + cross(n,tangent) * xy.y + n * z;
}

fn keyDirection() -> vec3f {
  if (cam.environment == 2.0) { return normalize(vec3f(0.84,0.32,-0.52)); }
  if (cam.environment > 0.0) { return normalize(vec3f(-0.52,0.85,0.34)); }
  return normalize(worldUp * 1.25 - cam.right * 0.64 - cam.forward * 0.52);
}

fn noise(p: vec2f) -> f32 {
  let grid = vec2u(vec2i(floor(p)));
  let cell = grid.x + grid.y * 15731u;
  let f = smoothstep(vec2f(0),vec2f(1),fract(p));
  let a = randomPair(cell);
  let b = randomPair(cell + 1u);
  let c = randomPair(cell + 15731u);
  let d = randomPair(cell + 15732u);
  return mix(mix(a.x,b.x,f.x),mix(c.x,d.x,f.x),f.y);
}

fn clouds(x: vec2f) -> f32 {
  let low = 0.54 * noise(x) + 0.27 * noise(x * 2.1);
  return low + 0.13 * noise(x * 4.3) + 0.06 * noise(x * 8.8);
}

fn sky(dir: vec3f) -> vec3f {
  let dusk = cam.environment == 2.0;
  let horizon = select(vec3f(0.89,0.93,0.99), vec3f(1.1,0.56,0.25), dusk);
  let zenith = select(vec3f(0.075,0.28,0.65), vec3f(0.085,0.15,0.34), dusk);
  let base = mix(horizon,zenith,smoothstep(-0.05,0.7,dir.y));
  let sun = pow(saturate(dot(dir,keyDirection())),42.0);
  return base + sun * select(vec3f(0.87),vec3f(2.9,1.4,0.45),dusk);
}

fn backdrop(origin: vec3f, dir: vec3f, screen: vec2f, light: vec3f, ambient: vec2f) -> vec3f {
  let studio = cam.environment == 0.0;
  let flight = cam.environment == 3.0;
  var base = vec3f(0.805,0.835,0.88) + 0.105 * screen.y - 0.15 * dot(screen,screen);
  let flightDir = select(dir,normalize(dir + (cam.right * screen.x - cam.up * screen.y) * 0.65),cam.orthographic > 0.0);
  if (!studio) {
    base = sky(flightDir);
    if (flight && flightDir.y < 0.0) {
      let p = flightDir.xz / (0.04 - flightDir.y);
      let f = clouds(p * 2.7);
      let land = mix(vec3f(0.07,0.19,0.21),vec3f(0.33,0.41,0.25),f);
      let banks = smoothstep(0.42,0.69,clouds(p * 1.3 + 3.0));
      let ground = mix(land,vec3f(0.68,0.8,0.95) + 0.23*f,banks);
      return mix(base,ground,smoothstep(0.01,0.58,-flightDir.y));
    }
    if (flightDir.y > 0.0) {
      let p = flightDir.xz / (0.04 + flightDir.y);
      let cloud = smoothstep(0.48,0.79,clouds(p * 1.6));
      base = mix(base,vec3f(1,0.98,0.96), cloud * smoothstep(0.0,0.22,flightDir.y));
    }
  }
  if (flight || dir.y >= -0.0001 || origin.y <= cam.floorY) { return base; }
  let t = (cam.floorY - origin.y) / dir.y;
  let point = origin + dir * t;
  if (!studio) {
    let p = point.xz / cam.span;
    let joint = abs(fract(p * 2.2) - 0.5);
    let contrast = smoothstep(0.0005,0.0035,min(joint.x,joint.y));
    let concrete = 0.21 + 0.06*noise(p*6.0) + 0.042*noise(p*340.0) + 0.055*contrast;
    let tint = select(vec3f(1.0,0.99,0.97),vec3f(1.14,0.78,0.61),cam.environment == 2.0);
    base = mix(concrete*tint,base,smoothstep(2.0,22.0,t / cam.span));
  }
  let sunlight = visible(point,light,far);
  let nearby = visible(point,vec3f(ambient.x, sqrt(max(0.0,1.0-dot(ambient,ambient))),ambient.y),cam.span*0.24);
  let shadow = select(0.47,0.31,studio);
  return base * (1.0 - shadow*(1.0-sunlight)) * (0.72 + 0.28 * nearby);
}

fn reflection(dir: vec3f, roughness: f32) -> vec3f {
  if (cam.environment != 0.0) {
    return mix(vec3f(0.27,0.265,0.26), sky(dir), smoothstep(-0.18,0.1,dir.y));
  }
  let r = vec3f(dot(dir,cam.right),dir.y,dot(dir,cam.forward));
  let floorLight = mix(0.64,0.12,smoothstep(-0.55,0.22,r.y));
  let overhead = 1.0 - smoothstep(0.18,0.22 + roughness,abs(r.z + 0.12));
  let rim = 1.0 - smoothstep(0.09,0.13 + roughness,abs(r.z - 0.61));
  let panels = 2.5 * overhead * smoothstep(0.45,0.85,r.y) + 3.1 * rim * smoothstep(-0.4,0.3,r.y);
  return vec3f(floorLight + panels/(1.0 + 4.0*roughness));
}

fn fresnel(f0: vec3f, cosine: f32) -> vec3f {
  let f = 1.0 - saturate(cosine);
  let f2 = f*f;
  return f0 + (1.0 - f0) * f2*f2*f;
}

fn emission(paint: Paint, base: vec3f) -> vec3f {
  return paint.emission * select(vec3f(1),base,paint.extent.z>0.0);
}

fn reflectance(paint: Paint, base: vec3f) -> vec3f {
  return mix(vec3f(0.04*(paint.specular+paint.clearcoat)),base,saturate(paint.metalness));
}

fn transmission(paint: Paint, tint: vec4f, cosine: f32) -> vec3f {
  let glass = paint.transmission * (1.0-fresnel(vec3f(0.04),cosine)) * sqrt(tint.rgb);
  return mix(vec3f(1),glass,tint.a);
}

struct Bounce {
  start: f32, layer: u32, remaining: f32, depth: u32,
  normal: vec3f, color: vec3f, emission: vec3f
}

fn firstBounce() -> Bounce {
  return Bounce(cam.span*0.000001,0u,1.0,0u,vec3f(0),vec3f(0),vec3f(0));
}

fn nextBounce(point: vec3f, dir: vec3f, ray: ptr<function,Bounce>) -> bool {
  while ((*ray).depth < 32u && (*ray).remaining >= 0.001) {
    let hit = trace(point,dir,(*ray).start,(*ray).layer,far,false);
    if (hit.face == miss) { return false; }
    let face = faces[hit.face];
    let paint = paints[face.paint];
    let tint = albedo(face,hit.weights);
    (*ray).start = hit.t;
    (*ray).layer = face.layer;
    (*ray).depth++;
    if (tint.a == 0.0) { continue; }
    let normal = normalize(cross(vertices[face.b].p-vertices[face.a].p,vertices[face.c].p-vertices[face.a].p));
    let weight = (*ray).remaining*tint.a;
    (*ray).normal = select(-normal,normal,dot(normal,dir)<0.0);
    (*ray).emission = weight*emission(paint,tint.rgb);
    (*ray).color = weight*(1.0-paint.transmission)*tint.rgb;
    (*ray).remaining -= weight*(1.0-paint.transmission);
    return true;
  }
  return false;
}

struct Surface { point: vec3f, front: vec3f, normal: vec3f }

fn surface(hit: Hit, view: vec3f) -> Surface {
  let face = faces[hit.face];
  let a = vertices[face.a];
  let b = vertices[face.b];
  let c = vertices[face.c];
  let w = hit.weights;
  let raw = a.n * w.x + b.n * w.y + c.n * w.z;
  let geometric = normalize(cross(b.p - a.p, c.p - a.p));
  let front = select(-geometric,geometric,dot(geometric, view) >= 0.0);
  let shadingNormal = normalize(select(front,raw,dot(raw,raw)>1e-12));
  let n = select(-shadingNormal,shadingNormal,dot(shadingNormal,view)>=0.0);
  let point = a.p*w.x + b.p*w.y + c.p*w.z + front*(cam.span*0.000003);
  return Surface(point,front,n);
}

fn shadeBuiltin(s: Surface, paint: Paint, base: vec3f, view: vec3f, light: vec3f, ambient: vec2f) -> vec3f {
  let start = s.point;
  let n = s.normal;
  let skyRay = oriented(n,ambient,sqrt(max(0.0,1.0-dot(ambient,ambient))));
  let access = visible(start,skyRay,cam.span*0.18);
  let rough = clamp(paint.roughness,0.045,1.0);
  let metal = saturate(paint.metalness);
  let key = keyDirection();
  let nl = saturate(dot(n,key));
  let nv = max(dot(n,view),0.0001);
  let halfway = normalize(view+key);
  let nh = saturate(dot(n,halfway));
  let vh = saturate(dot(view,halfway));
  let f0 = reflectance(paint,base);
  let F = fresnel(f0,vh);
  let alpha = rough*rough + select(0.027,0.13,cam.environment == 0.0);
  let a2 = alpha*alpha;
  let d = nh*nh*(a2-1.0) + 1.0;
  let distribution = a2 / (d*d);
  let smithV = nl*sqrt(a2+(1.0-a2)*nv*nv);
  let smithL = nv*sqrt(a2+(1.0-a2)*nl*nl);
  let specular = F * distribution * 0.5 / max(0.0001,smithV+smithL);
  let diffuse = base * (1.0-metal) * (1.0-paint.transmission);
  let studio = cam.environment == 0.0;
  let late = cam.environment == 2.0;
  let tint = select(vec3f(1),vec3f(1.22,0.76,0.43),late);
  let power = select(0.79,0.64,studio);
  var direct = vec3f(0);
  if (nl > 0.0) {
    direct = ((1.0-F)*diffuse + specular) * nl * tint * power * visible(start,light,far);
  }
  let fill = select(vec3f(0.33,0.39,0.48),vec3f(0.465),studio);
  let hemi = (0.85 + 0.2*n.y) * (0.42 + 0.58*access);
  let indirect = diffuse * fill * hemi;
  let r = reflect(-view,n);
  var incoming = reflection(r,rough);
  if ((rough < 0.32 || metal > 0.45) && dot(s.front,r) > 0.0) {
    let reflectedDir = normalize(oriented(r,ambient*rough*rough,1.0));
    var ray = firstBounce();
    var sum = vec3f(0);
    while (nextBounce(start,reflectedDir,&ray)) {
      sum += ray.color*(fill + tint*power*saturate(dot(key,ray.normal))) + ray.emission;
    }
    incoming = sum + ray.remaining*incoming;
  }
  let reflected = incoming * fresnel(f0,nv) * (1.0 - 0.63*rough) * (0.4 + 0.6*access);
  return direct + indirect + reflected;
}

fn sampleRay(origin: vec3f, dir: vec3f, screen: vec2f, light: vec3f, ambient: vec2f) -> vec3f {
  var sum = vec3f(0);
  var throughput = vec3f(1);
  var start = 0.0;
  var layer = miss;
  for (var i = 0u; i < 32u; i++) {
    let hit = trace(origin,dir,start,layer,far,false);
    if (hit.face == miss) { break; }
    let face = faces[hit.face];
    let tint = albedo(face,hit.weights);
    if (tint.a > 0.0) {
      let paint = paints[face.paint];
      let s = surface(hit,-dir);
      let shaded = shadeBuiltin(s,paint,tint.rgb,-dir,light,ambient);
      sum += throughput * tint.a * (shaded + emission(paint,tint.rgb));
      throughput *= transmission(paint,tint,-dot(dir,s.normal));
      if (all(throughput < vec3f(0.001))) { return sum; }
    }
    start = hit.t;
    layer = face.layer;
  }
  return sum + throughput * backdrop(origin,dir,screen,light,ambient);
}

fn srgb(rgb: vec3f) -> vec3f {
  let x = max(rgb, vec3f(0.0));
  let shoulder = max(x - 0.82, vec3f(0.0));
  let y = min(x,vec3f(0.82)) + 0.18 * shoulder / (0.18 + shoulder);
  return select(12.92*y, 1.055*pow(y,vec3f(1.0/2.4))-0.055,y>vec3f(0.0031308));
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cam.width) || id.y >= u32(cam.rows)) { return; }
  let pixel = id.xy + vec2u(0,u32(cam.row));
  let index = pixel.y * u32(cam.width) + pixel.x;
  let shift = randomPair(index);
  let rotation = randomPair(index + 12983u);
  let jitter = randomPair(index + 8931u);
  var sum = vec3f(0.0);
  for(var i=0u; i<u32(cam.samples); i++) {
    let t = (f32(i) + 0.5) / cam.samples;
    let h = vec2f(t, f32(reverseBits(i)) * 2.3283064365e-10);
    let aa = select(fract(h + shift),vec2f(0.5),cam.samples == 1.0);
    let xy = vec2f(pixel) + aa;
    let plane = (cam.right*(xy.x + cam.shiftX) + cam.up*(cam.shiftY - xy.y))*cam.scale;
    let origin = cam.eye + plane*cam.orthographic;
    let dir = normalize(cam.forward + plane*(1.0-cam.orthographic));
    let radius = select(0.051,0.285,cam.environment == 0.0);
    let light = normalize(oriented(keyDirection(),radius*disk(fract(h.yx + rotation)),1.0));
    let ambient = disk(fract(vec2f(0.75487767,0.56984029)*f32(i) + jitter));
    let screen = (xy - 0.5*vec2f(cam.width,cam.height))/cam.height;
    sum += sampleRay(origin,dir,screen,light,ambient);
  }
  pixels[index] = pack4x8unorm(vec4f(srgb(sum/cam.samples),1.0));
}
`

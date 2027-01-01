export const environment = `
struct Sun { direction: vec3f, radius: f32, irradiance: vec3f }
struct Area {
  position: vec3f, disk: f32,
  power: vec3f, pad: f32,
  right: vec3f, width: f32,
  up: vec3f, height: f32
}
struct Environment {
  rotation: f32, intensity: f32, exposure: f32, agx: f32,
  strength: f32, center: f32, crop: vec2f,
  size: f32, bump: f32, fade: vec2f,
  bounce: vec3f, sunCount: f32,
  lightCount: f32, pad1: f32, pad2: vec2f,
  suns: array<Sun,2>, lights: array<Area,4>
}
struct Sample { color: vec4f, normal: vec3f, base: vec3f }
@group(0) @binding(7) var<uniform> world: Environment;
@group(0) @binding(8) var radiance: texture_2d<f32>;
@group(0) @binding(9) var plate: texture_2d<f32>;
@group(0) @binding(10) var ground: texture_2d<f32>;
@group(0) @binding(11) var bilinear: sampler;
@group(0) @binding(12) var<storage,read_write> samples: array<vec4u>;

@group(0) @binding(13) var diffuseMap: texture_2d<f32>;
@group(0) @binding(14) var projection: texture_storage_2d<rgba16float,write>;
@group(0) @binding(15) var tiled: sampler;

fn spherical(dir: vec3f) -> vec2f {
  return vec2f(0.5 + (atan2(dir.z,dir.x) - world.rotation)/(2.0*pi),acos(clamp(dir.y,-1.0,1.0))/pi);
}

fn ambientLight(dir: vec3f) -> vec3f {
  let env = textureSampleLevel(radiance,bilinear,spherical(dir),0.0).rgb * world.intensity;
  if (any(world.bounce > vec3f(0.0))) {
    return mix(world.bounce,env,smoothstep(-0.06,0.0,dir.y));
  }
  return env;
}

@compute @workgroup_size(8,8)
fn convolve(@builtin(global_invocation_id) id: vec3u) {
  let uv = (vec2f(id.xy)+0.5)/vec2f(textureDimensions(projection));
  let a = (uv.x-0.5)*2.0*pi;
  let b = uv.y*pi;
  let n = vec3f(cos(a)*sin(b),cos(b),sin(a)*sin(b));
  var sum = vec3f(0);
  for (var i=0u; i<2048u; i++) {
    let h = vec2f(f32(reverseBits(i))*2.3283064365e-10,(f32(i)+0.5)/2048.0);
    sum += ambientLight(oriented(n,disk(h),sqrt(1.0-h.y)));
  }
  textureStore(projection,id.xy,vec4f(sum/2048.0,1));
}

fn diffuseSky(n: vec3f) -> vec3f {
  let uv = vec2f(0.5 + atan2(n.z,n.x)/(2.0*pi),acos(clamp(n.y,-1.0,1.0))/pi);
  return textureSampleLevel(diffuseMap,bilinear,uv,0.0).rgb;
}

fn background(dir: vec3f, uv: vec2f, blur: vec2f) -> vec4f {
  if (world.strength == 0.0) { return vec4f(0); }
  var st: vec2f;
  if (world.crop.x > 0.0) {
    let blurred = normalize(oriented(dir,blur,1.0));
    let delta = spherical(blurred) - vec2f(world.center,0.5);
    st = 0.5 + (delta - round(delta)) / world.crop;
  } else {
    let inset = 0.5 / vec2f(textureDimensions(plate));
    let offset = 0.5 * blur * vec2f(cam.height/cam.width,1);
    st = clamp(uv+offset,inset,1.0-inset);
  }
  let size = vec2i(textureDimensions(plate));
  let position = vec2f(fract(st.x),st.y)*vec2f(size) - 0.5;
  let base = vec2i(floor(position));
  let p = vec2i(select(base.x,size.x-1,base.x<0),clamp(base.y,0,size.y-1));
  let q = vec2i(select(p.x+1,0,p.x==size.x-1),clamp(base.y+1,0,size.y-1));
  let pixel = filtered(plate,p,q,fract(position));
  return vec4f(pixel.rgb * world.strength,pixel.a);
}

fn ggx(n: vec3f, view: vec3f, l: vec3f, alpha: f32) -> f32 {
  let nv = max(dot(n,view),0.0001);
  let nl = saturate(dot(n,l));
  let nh = saturate(dot(n,normalize(view+l)));
  let a2 = alpha*alpha;
  let d = nh*nh*(a2-1.0) + 1.0;
  let gv = nl*sqrt(a2+(1.0-a2)*nv*nv);
  let gl = nv*sqrt(a2+(1.0-a2)*nl*nl);
  return 0.5*a2/(d*d*max(0.0001,gv+gl));
}

fn reflectedLight(point: vec3f, dir: vec3f) -> vec3f {
  var ray = firstBounce();
  var sum = vec3f(0);
  while (nextBounce(point,dir,&ray)) {
    var indirect = 0.4 * diffuseSky(ray.normal);
    for (var i=0u; i<u32(world.sunCount); i++) {
      let sun = world.suns[i];
      indirect += sun.irradiance * saturate(dot(ray.normal,sun.direction)) * (0.55/pi);
    }
    sum += ray.color*indirect + ray.emission;
  }
  return sum + ray.remaining*ambientLight(dir);
}

fn shade(point: vec3f, n: vec3f, view: vec3f, base: vec3f, paint: Paint, hemi: vec2f, jitter: vec2f, floor: bool) -> vec3f {
  let metal = paint.metalness;
  let rough = max(0.045,paint.roughness);
  let alpha = rough*rough;
  let diffuse = base * (1.0-metal) * (1.0-paint.transmission);
  let f0 = reflectance(paint,base);
  let lightRay = oriented(n,disk(hemi),sqrt(1.0-hemi.y));
  let ao = visible(point,lightRay,far);
  let ambient = mix(diffuseSky(n),ambientLight(lightRay),0.28);
  var color = diffuse * mix(world.bounce * 0.35,ambient,ao);
  let reflectionRay = reflect(-view,n);
  let fres = fresnel(f0,saturate(dot(view,n)));
  if (floor) { color += mix(ambientLight(reflectionRay),ambient,0.6) * fres * 0.12 * ao; }
  if (!floor) {
    let cone = 2.0*alpha*sqrt(jitter.y/max(0.02,1.0-jitter.y));
    let dir = normalize(oriented(reflectionRay,disk(vec2f(jitter.x,1.0))*cone,1.0));
    if (dot(dir,n)>0.0) {
      color += reflectedLight(point,dir)*fres*(1.0-0.6*alpha);
    }
  }
  for(var i=0u; i<u32(world.sunCount); i++) {
    let sun = world.suns[i];
    let l = normalize(oriented(sun.direction,sun.radius*disk(jitter),1.0));
    let nl = dot(n,l);
    if (nl > 0.0) {
      let f = fresnel(f0,saturate(dot(view,normalize(view+l))));
      let spec = f * ggx(n,view,l,alpha);
      color += (diffuse*(1.0-f) + spec)*sun.irradiance*(nl/pi)*visible(point,l,far);
    }
  }
  for(var i=0u; i<u32(world.lightCount); i++) {
    let lamp = world.lights[i];
    let xy = select(jitter-0.5,0.5*disk(jitter),lamp.disk>0.0);
    let delta = lamp.position - point;
    let toLight = delta + lamp.right*(lamp.width*xy.x) + lamp.up*(lamp.height*xy.y);
    let distance = length(toLight);
    let l = toLight / distance;
    let front = cross(lamp.right,lamp.up);
    let nl = saturate(dot(n,l));
    let falloff = saturate(dot(l,front))/(distance*distance);
    if (nl>0.0 && falloff>0.0) {
      let light = lamp.power * (falloff*nl/(pi*pi)) * visible(point,l,distance);
      color += diffuse * light;
    }
    if (!floor) {
      let facing = dot(reflectionRay,front);
      if (facing <= 0.0) { continue; }
      let hitDistance = dot(delta,front)/facing;
      if (hitDistance <= 0.0) { continue; }
      let projected = reflectionRay * hitDistance - delta;
      let offset = vec2f(dot(projected,lamp.right),dot(projected,lamp.up));
      let size = vec2f(lamp.width,lamp.height);
      let edge = abs(offset)-size*0.5;
      let outside = select(max(edge.x,edge.y),length(offset)-0.5*lamp.width,lamp.disk>0.0);
      let spread = alpha * hitDistance * 2.0;
      let coverage = 1.0 - smoothstep(-spread,spread,outside);
      if (coverage>0.0) {
        let area = lamp.width * lamp.height * select(1.0,pi*0.25,lamp.disk>0.0);
        color += fres * lamp.power * (coverage/(pi*(area+spread*spread))) * visible(point,reflectionRay,hitDistance);
      }
    }
  }
  return color;
}

fn floorSample(point: vec3f, view: vec3f, hemi: vec2f, jitter: vec2f, back: vec4f, distance: f32) -> Sample {
  let uv = point.xz/world.size + 0.5;
  let tex = textureSampleLevel(ground,tiled,uv,0.0).rgb;
  let dx = textureSampleLevel(ground,tiled,uv,0.0,vec2i(1,0)).g - tex.g;
  let dz = textureSampleLevel(ground,tiled,uv,0.0,vec2i(0,1)).g - tex.g;
  let slope = -world.bump * f32(textureDimensions(ground).x) / world.size;
  let normal = normalize(vec3f(dx*slope,1.0,dz*slope));
  let paint = Paint(vec4f(tex,1),0.83,0.0,0.0,1.0,vec4f(0),vec3f(0),0.0);
  let color = shade(point,normal,view,tex,paint,hemi,jitter,true);
  let t = saturate((distance-world.fade.x)/(world.fade.y-world.fade.x));
  let fade = t*t*t*(t*(6.0*t-15.0)+10.0);
  return Sample(mix(vec4f(color,1),back,fade),worldUp,mix(tex,back.rgb,fade));
}

fn integrate(origin: vec3f, dir: vec3f, uv: vec2f, hemi: vec2f, jitter: vec2f) -> Sample {
  var result: Sample;
  var throughput = vec3f(1);
  var start = 0.0;
  var layer = miss;
  var glassRoughness = 0.0;
  for (var i=0u; i<32u; i++) {
    let hit = trace(origin,dir,start,layer,far,false);
    if (hit.face == miss) { break; }
    let face = faces[hit.face];
    let material = paints[face.paint];
    let tint = albedo(face,hit.weights);
    start = hit.t;
    layer = face.layer;
    if (tint.a==0.0) { continue; }
    let s = surface(hit,-dir);
    let shaded = shade(s.point,s.normal,-dir,tint.rgb,material,hemi,jitter,false);
    let contribution = throughput*tint.a;
    result.color += vec4f(contribution*(shaded+emission(material,tint.rgb)),0.0);
    let transmit = material.transmission;
    let weight = contribution*(1.0-transmit);
    result.base += weight*tint.rgb;
    result.normal += max(weight.x,max(weight.y,weight.z))*s.normal;
    glassRoughness = max(glassRoughness,transmit*material.roughness);
    throughput *= transmission(material,tint,-dot(dir,s.normal));
    if (all(throughput < vec3f(0.001))) {
      result.color.a = 1.0;
      return result;
    }
  }
  var back = background(dir,uv,disk(hemi)*glassRoughness);
  if (world.size>0.0 && dir.y<0.0) {
    let distance = (cam.floorY-origin.y)/dir.y;
    if (distance>0.0 && distance<world.fade.y) {
      let sample = floorSample(origin+dir*distance,-dir,hemi,jitter,back,distance);
      back = sample.color;
      result.normal += throughput*sample.normal;
      result.base += throughput*sample.base;
    }
  }
  let coverage = 1.0-(1.0-back.a)*dot(throughput,vec3f(1.0/3.0));
  result.color += vec4f(throughput*back.rgb,coverage);
  return result;
}

@compute @workgroup_size(8,8)
fn illuminate(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u32(cam.width) || id.y >= u32(cam.rows)) { return; }
  let pixel = id.xy + vec2u(0,u32(cam.row));
  let index = pixel.y * u32(cam.width) + pixel.x;
  let shift = randomPair(index);
  let rotation = randomPair(index+12983u);
  let jitter = randomPair(index+8931u);
  var sum: Sample;
  for(var i=0u; i<u32(cam.samples); i++) {
    let h = vec2f((f32(i)+0.5)/cam.samples,f32(reverseBits(i))*2.3283064365e-10);
    let aa = select(fract(h+shift),vec2f(0.5),cam.samples==1.0);
    let xy = vec2f(pixel)+aa;
    let plane = (cam.right*(xy.x + cam.shiftX) + cam.up*(cam.shiftY - xy.y))*cam.scale;
    let origin = cam.eye + plane*cam.orthographic;
    let dir = normalize(cam.forward + plane*(1.0-cam.orthographic));
    let sample = integrate(origin,dir,xy/vec2f(cam.width,cam.height),
      fract(h.yx+rotation),fract(vec2f(0.75487767,0.56984029)*f32(i)+jitter));
    sum.color += sample.color;
    sum.normal += sample.normal;
    sum.base += sample.base;
  }
  let color = sum.color/cam.samples;
  samples[index] = vec4u(pack2x16float(color.rg),pack2x16float(color.ba),
    pack4x8snorm(vec4f(sum.normal/cam.samples,0)),pack4x8unorm(vec4f(sum.base/cam.samples,0)));
}

fn agxContrast(v: f32) -> f32 {
  let curve = array<f32,27>(0.00022,0.00082,0.0021,0.00452,0.00877,0.01583,0.02756,0.04626,0.06983,
    0.09874,0.13377,0.17612,0.22887,0.2928,0.36877,0.45657,0.54592,0.62788,
    0.69901,0.76074,0.81379,0.85825,0.89652,0.92931,0.95708,0.98124,1.0);
  let x = clamp(2.0*(log2(max(v,1e-10))+10.0),0.0,26.0);
  let i = u32(x);
  return mix(curve[i],curve[min(i+1u,26u)],fract(x));
}

fn display(linear: vec3f) -> vec3f {
  var rgb = max(vec3f(0),linear * world.exposure);
  if (world.agx>0.0) {
    let inset = mat3x3f(vec3f(0.63211,0.10916,0.08975),vec3f(0.27447,0.77766,0.16771),vec3f(0.09342,0.11318,0.74254));
    let outset = mat3x3f(vec3f(1.55909,-0.16731,-0.14757),vec3f(-0.43013,1.17926,-0.22153),vec3f(-0.12896,-0.01195,1.3691));
    let v = inset*rgb;
    let y = vec3f(agxContrast(v.x),agxContrast(v.y),agxContrast(v.z));
    return pow(saturate(outset*pow(y,vec3f(2.15643))),vec3f(1.0/2.15643));
  }
  return select(12.92*rgb,1.055*pow(rgb,vec3f(1.0/2.4))-0.055,rgb>vec3f(0.0031308));
}

@compute @workgroup_size(8,8)
fn resolve(@builtin(global_invocation_id) id: vec3u) {
  if (id.x>=u32(cam.width) || id.y>=u32(cam.height)) { return; }
  let index = id.y*u32(cam.width)+id.x;
  let center = samples[index];
  let color = vec4f(unpack2x16float(center.x),unpack2x16float(center.y));
  let normal = unpack4x8snorm(center.z).xyz;
  let base = unpack4x8unorm(center.w).rgb;
  var filtered = color.rgb;
  var total = 1.0;
  if (dot(normal,normal)>0.1 && color.a>=0.999 && cam.samples>1.0) {
    for (var y=-3; y<=3; y++) {
      for (var x=-3; x<=3; x++) {
        let pos = vec2i(id.xy)+vec2i(x,y);
        if (any(pos<vec2i(0)) || any(pos>=vec2i(i32(cam.width),i32(cam.height)))) { continue; }
        let other = samples[u32(pos.y)*u32(cam.width)+u32(pos.x)];
        let dn = unpack4x8snorm(other.z).xyz-normal;
        let albedo = unpack4x8unorm(other.w).rgb;
        let db = albedo-base;
        let value = vec4f(unpack2x16float(other.x),unpack2x16float(other.y));
        let adjusted = value.rgb*(base+0.055)/(albedo+0.055);
        let diff = (adjusted-color.rgb)/(color.rgb+adjusted+0.06);
        let weight = exp(-0.15*f32(x*x+y*y) - 34.0*dot(dn,dn) - 90.0*dot(db,db) - 3.0*dot(diff,diff));
        filtered += adjusted*weight;
        total += weight;
      }
    }
  }
  let rgb = filtered/(total*max(color.a,0.0001));
  pixels[index] = pack4x8unorm(vec4f(display(rgb),color.a));
}
`

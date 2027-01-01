export type Triple = [number, number, number]

export interface Material {
  color: [number, number, number, number]
  roughness: number
  metalness: number
  texture?: ImageData
  clearcoat?: number
  specular?: number
  emissive?: Triple
  transmission?: number
}

export interface Scene {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  colors: Float32Array
  uvs?: Float32Array
  materials?: Material[]
  triangleMaterials?: Uint32Array
  camera: {
    eye: Triple
    target: Triple
    up: Triple
    fov: number
    orthoHeight?: number
    shift?: [number, number]
  }
}

export interface Environment {
  radiance: { width: number; height: number; rgba16f: Uint16Array }
  rotation: number
  intensity: number
  exposure: number
  toneMapping: "agx" | "standard"
  background?: {
    image: ImageBitmap
    strength: number
    panorama?: { center: number; width: number; height: number }
  }
  ground?: { image: ImageBitmap; size: number; fade: [number, number]; bump: number }
  floorBounce?: Triple
  suns: { direction: Triple; irradiance: Triple; radius: number }[]
  lights: {
    position: Triple
    target?: Triple
    power: Triple
    width: number
    height: number
    shape: "disk" | "rectangle"
  }[]
}

export interface RenderOptions {
  width: number
  height: number
  samples?: number
  signal?: AbortSignal
  preview?: { width: number; height: number; samples?: number; onFrame: (frame: ImageData) => void }
  environment?: "studio" | "daylight" | "dusk" | "sky" | Environment
}

const environments = ["studio", "daylight", "dusk", "sky"]

function unit(x: number, y: number, z: number): Triple {
  const length = Math.hypot(x, y, z)
  if (!Number.isFinite(length) || !length) throw new RangeError("Invalid camera basis")
  return [x / length, y / length, z / length]
}

function cross([x, y, z]: Triple, [a, b, c]: Triple) {
  return unit(y * c - z * b, z * a - x * c, x * b - y * a)
}

export function cameraUniforms(
  { eye, target, up, fov, orthoHeight, shift = [0, 0] }: Scene["camera"],
  { width, height, samples = 16, environment = "studio" }: RenderOptions,
) {
  if (
    ![width, height, samples].every((value) => Number.isSafeInteger(value) && value > 0) ||
    samples > 256
  ) {
    throw new RangeError("Expected positive integer dimensions and 1–256 samples")
  }
  const lighting = typeof environment === "string" ? environments.indexOf(environment) : 4
  if (
    lighting < 0 ||
    !(fov > 0 && fov < 180) ||
    !shift.every(Number.isFinite) ||
    (orthoHeight !== undefined && (!(orthoHeight > 0) || !Number.isFinite(orthoHeight)))
  ) {
    throw new RangeError("Invalid camera or environment")
  }
  const forward = unit(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2])
  const right = cross(forward, up)
  const vertical = cross(right, forward)
  const scale = (orthoHeight ?? 2 * Math.tan((fov * Math.PI) / 360)) / height
  return new Float32Array([
    ...eye,
    orthoHeight === undefined ? 0 : 1,
    ...forward,
    scale,
    ...right,
    width * (shift[0] - 0.5),
    ...vertical,
    width * shift[1] + height * 0.5,
    width,
    height,
    samples,
    lighting,
    0,
    0,
    0,
    0,
  ])
}

export function environmentUniforms(world: Environment) {
  const { radiance, rotation, intensity, exposure, background, ground, suns, lights } = world
  if (radiance.rgba16f.length !== radiance.width * radiance.height * 4 || !radiance.rgba16f.length)
    throw new RangeError("Invalid RGBA16F panorama")
  if (suns.length > 2 || lights.length > 4) throw new RangeError("Too many light sources")
  const panorama = background?.panorama
  const data = new Float32Array(100)
  data.set([
    rotation,
    intensity,
    2 ** exposure,
    world.toneMapping === "agx" ? 1 : 0,
    background?.strength ?? 0,
    panorama?.center ?? 0,
    panorama?.width ?? 0,
    panorama?.height ?? 0,
    ground?.size ?? 0,
    ground?.bump ?? 0,
    ...(ground?.fade ?? [0, 0]),
    ...(world.floorBounce ?? [0, 0, 0]),
    suns.length,
    lights.length,
  ])
  suns.forEach(({ direction, irradiance, radius }, i) => {
    data.set([...unit(...direction), radius, ...irradiance], 20 + 8 * i)
  })
  lights.forEach(({ position, target = [0, 0, 0], power, width, height, shape }, i) => {
    const n = unit(target[0] - position[0], target[1] - position[1], target[2] - position[2])
    const right = cross(n, Math.abs(n[1]) > 0.9999 ? [0, 0, 1] : [0, 1, 0])
    data.set(
      [
        ...position,
        shape === "disk" ? 1 : 0,
        ...power,
        0,
        ...right,
        width,
        ...cross(right, n),
        height,
      ],
      36 + 16 * i,
    )
  })
  if (!data.every(Number.isFinite)) throw new RangeError("Nonfinite light or environment")
  return data
}

export function vertices({ positions, normals, colors, uvs, indices, triangleMaterials }: Scene) {
  const count = positions.length / 3
  if (
    !Number.isInteger(count) ||
    normals.length !== positions.length ||
    colors.length !== count * 4 ||
    (uvs && uvs.length !== count * 2) ||
    !indices.length ||
    indices.length % 3 ||
    (triangleMaterials && triangleMaterials.length !== indices.length / 3)
  ) {
    throw new RangeError("Inconsistent vertex or triangle attributes")
  }
  const data = new Float32Array(count * 12)
  for (let i = 0; i < count; i++) {
    const k = i * 12
    for (let axis = 0; axis < 3; axis++) {
      data[k + axis] = positions[i * 3 + axis]
      data[k + axis + 4] = normals[i * 3 + axis]
    }
    data[k + 3] = uvs?.[i * 2] ?? 0
    data[k + 7] = uvs?.[i * 2 + 1] ?? 0
    data[k + 8] = colors[i * 4]
    data[k + 9] = colors[i * 4 + 1]
    data[k + 10] = colors[i * 4 + 2]
    data[k + 11] = colors[i * 4 + 3]
    for (let j = k; j < k + 12; j++)
      if (!Number.isFinite(data[j])) throw new RangeError("Nonfinite vertex attribute")
  }
  return data
}

const white: Material = { color: [1, 1, 1, 1], roughness: 0.36, metalness: 0 }

export function atlas({ materials, uvs }: Scene, limit: number) {
  const paints = materials?.length ? materials : [white]
  const offsets = new Map<ImageData, [number, number]>()
  let area = 0
  let widest = 1
  for (const { texture } of paints) {
    if (!texture || offsets.has(texture)) continue
    if (!uvs || !(texture.data instanceof Uint8ClampedArray) || texture.colorSpace !== "srgb") {
      throw new RangeError("Textures require UVs and 8-bit sRGB ImageData")
    }
    area += texture.width * texture.height
    widest = Math.max(widest, texture.width)
    offsets.set(texture, [0, 0])
  }
  let width = Math.max(widest, Math.ceil(Math.sqrt(area)))
  const images = [...offsets.keys()].sort((a, b) => b.height - a.height)
  let height = 1
  for (;;) {
    if (width > limit) throw new RangeError("Texture exceeds GPU limit")
    let x = 0
    let y = 0
    height = 1
    for (const image of images) {
      if (x + image.width > width) {
        x = 0
        y = height
      }
      offsets.set(image, [x, y])
      x += image.width
      height = Math.max(height, y + image.height)
    }
    if (height <= limit) break
    if (width === limit) throw new RangeError("Texture atlas exceeds GPU limit")
    width = Math.min(limit, width * 2)
  }
  const data = new Float32Array(16 * paints.length)
  paints.forEach(
    (
      {
        color,
        roughness,
        metalness,
        texture,
        clearcoat = 0,
        specular = 1,
        emissive = [0, 0, 0],
        transmission = 0,
      },
      i,
    ) => {
      if (
        ![...color, roughness, metalness, clearcoat, specular, ...emissive, transmission].every(
          Number.isFinite,
        )
      )
        throw new RangeError("Nonfinite material")
      data.set([...color, roughness, metalness, clearcoat, specular], 16 * i)
      data.set([...emissive, transmission], 16 * i + 12)
      if (texture) data.set([...offsets.get(texture)!, texture.width, texture.height], 16 * i + 8)
    },
  )
  return { width, height, offsets, data }
}

import {
  isSupported,
  render,
  type Scene,
  type RenderOptions,
  type Environment,
  type Material,
} from "../index"
import { loadHierarchy } from "../wasm"
import { syntheticMesh } from "./jet"

function assert(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}

async function save(name: string, image: ImageData) {
  const canvas = new OffscreenCanvas(image.width, image.height)
  canvas.getContext("2d")!.putImageData(image, 0, 0)
  const response = await fetch(name + ".png", {
    method: "POST",
    body: await canvas.convertToBlob(),
  })
  assert(response.ok, "Could not save " + name)
}

type Panel = [left: number, right: number, z: number, material: Material]

function panels(...quads: Panel[]): Scene {
  const positions = new Float32Array(12 * quads.length)
  const indices = new Uint32Array(6 * quads.length)
  const uvs = new Float32Array(8 * quads.length)
  const triangleMaterials = new Uint32Array(2 * quads.length)
  quads.forEach(([left, right, z], i) => {
    const k = i * 4
    positions.set([left, -1, z, right, -1, z, right, 1, z, left, 1, z], i * 12)
    indices.set([k, k + 1, k + 2, k, k + 2, k + 3], i * 6)
    uvs.set([0, 1, 1, 1, 1, 0, 0, 0], i * 8)
    triangleMaterials.set([i, i], i * 2)
  })
  return {
    positions,
    indices,
    uvs,
    triangleMaterials,
    normals: new Float32Array(positions.length),
    colors: new Float32Array(16 * quads.length).fill(1),
    materials: quads.map((quad) => quad[3]),
    camera: { eye: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 45, orthoHeight: 2 },
  }
}

function layers(): Scene {
  const texture = new ImageData(
    new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 255, 0, 0, 255, 0, 255, 0, 0, 255, 128]),
    2,
    2,
  )
  return panels(
    [-1, 1, 0, { color: [0.5, 0.5, 0, 1], roughness: 0.49, metalness: 0 }],
    [-1, 1, 0, { color: [0.5, 0.5, 1, 1], roughness: 0.49, metalness: 0, texture }],
  )
}

function pixel(image: ImageData, x: number, y: number) {
  const start = (y * image.width + x) * 4
  return image.data.subarray(start, start + 4)
}

async function checkPixels() {
  const scene = layers()
  const image = await render(scene, { width: 64, height: 64, samples: 1 })
  const small = await render(scene, { width: 23, height: 17, samples: 1 })
  let previews = 0
  const final = await render(scene, {
    width: 64,
    height: 64,
    samples: 1,
    preview: {
      width: 23,
      height: 17,
      onFrame(frame) {
        previews++
        assert(frame.width === 23 && frame.height === 17, "Incorrect preview extent")
        assert(
          frame.data.every((value, i) => value === small.data[i]),
          "Preview changed pixels",
        )
      },
    },
  })
  assert(previews === 1, "The preview must precede the final frame")
  assert(
    final.data.every((value, i) => value === image.data[i]),
    "Preview altered the final frame",
  )
  const reason = new Error("Rejected preview")
  const cancelled = await render(scene, {
    width: 64,
    height: 64,
    preview: {
      width: 8,
      height: 8,
      onFrame() {
        throw reason
      },
    },
  }).catch((error) => error)
  assert(cancelled === reason, "A rejected preview should stop rendering")
  const [r, g, b, a] = pixel(image, 4, 4)
  assert(r > 130 && r < 195 && g < 55 && b < 55 && a === 255, "Wrong UV origin or material color")
  const clear = pixel(image, 60, 4)
  assert(clear[0] === r && clear[1] === r && clear[2] === b, "Transparent ink covered the base")
  const green = pixel(image, 4, 60)
  assert(green[0] === g && green[1] === r && green[2] === b, "UVs were vertically flipped")
  const blue = pixel(image, 60, 60)
  assert(blue[0] < r && blue[0] > g && blue[2] > blue[0], "Half-transparent ink failed to blend")
  scene.materials![1].texture!.data.fill(128)
  const diagonal = await render(scene, { width: 65, height: 65, samples: 1 })
  await save("diagonal", diagonal)
  const match = diagonal.data.slice(0, 4)
  for (let i = 0; i < diagonal.data.length; i++) {
    assert(
      Math.abs(diagonal.data[i] - match[i % 4]) < 2,
      "Double blend or hole on shared triangle edge: " + i + " " + match + " " + diagonal.data[i],
    )
  }
  return scene
}

function unlit(): Environment {
  return {
    radiance: { width: 2, height: 1, rgba16f: new Uint16Array(8) },
    intensity: 1,
    rotation: 0,
    exposure: 0,
    toneMapping: "standard",
    suns: [],
    lights: [],
  }
}

async function checkLighting() {
  const scene = layers()
  scene.camera.orthoHeight = 4
  scene.materials![1].emissive = [1, 1, 1]
  const environment = unlit()
  const options = { width: 64, height: 64, samples: 8, environment }
  const cutout = await render(scene, options)
  const red = 4 * (19 * 64 + 19)
  const green = 4 * (44 * 64 + 19)
  assert(cutout.data[3] === 0, "An unlit cutout lost its alpha")
  assert(
    Math.abs(cutout.data[red] - 188) <= 1 && cutout.data[red + 1] === 0,
    "Emission lost the decal",
  )
  assert(
    Math.abs(cutout.data[green + 1] - 188) <= 1 && cutout.data[green] === 0,
    "Denoising erased paint",
  )
  const pixel = new Uint8ClampedArray([45, 96, 217, 255])
  const image = await createImageBitmap(new ImageData(pixel, 1, 1))
  environment.background = { image, strength: 1 }
  const backed = await render(scene, options)
  image.close()
  assert(
    pixel.every((v, i) => Math.abs(v - backed.data[i]) <= 1),
    "Incorrect backplate color space",
  )
}

const black: Material = { color: [0, 0, 0, 1], roughness: 0.5, metalness: 0, specular: 0 }
const glass: Material = { ...black, color: [1, 1, 1, 1], transmission: 1 }
const mirror: Material = { color: [1, 1, 1, 1], roughness: 0.045, metalness: 1 }
const frame = { width: 128, height: 64, samples: 1 }

async function checkLeafEdges() {
  const strips = Array.from({ length: 8 }, (_, i): Panel => [
    i - 4,
    i - 3,
    0,
    { ...black, color: [1 - (i % 2), i % 2, 0, 1] },
  ])
  const image = await render(panels(...strips), { ...frame, width: 255 })
  await save("edges", image)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgba = pixel(image, x, y)
      const channel = Math.floor(x / 32) % 2
      assert(
        rgba[channel] > 150 && rgba[1 - channel] < 10 && rgba[2] < 10,
        "Wrong shared edge at " + x + "," + y,
      )
    }
  }
}

async function checkBuiltinMaterials() {
  const red: Material = { ...black, emissive: [0.75, 0, 0] }
  const scene = panels(
    [-3, -2, 0, black],
    [-2, -1, 0, { ...black, specular: 1 }],
    [-1, 0, 0, { ...black, specular: 1, clearcoat: 1 }],
    [0, 1, 0, red],
    [1, 2, 0, red],
    [2, 3, 0, { ...black, emissive: [0, 0, 0.75] }],
    [1, 3, 0.25, glass],
  )
  for (const environment of ["studio", "daylight", "dusk", "sky"] as const) {
    const image = await render(scene, { ...frame, width: 192, environment })
    await save("materials" + environment, image)
    const matte = pixel(image, 16, 32)[0]
    const glossy = pixel(image, 48, 32)[0]
    const coated = pixel(image, 80, 32)[0]
    assert(
      glossy > matte + 10 && coated > glossy + 5,
      environment + " ignored specular or clearcoat",
    )
    const glow = pixel(image, 112, 32)
    const left = pixel(image, 144, 32)
    const right = pixel(image, 176, 32)
    assert(glow[0] > 220 && glow[1] < 10, environment + " ignored emission")
    assert(
      left[0] > 210 && left[1] < 10 && right[2] > 210 && right[0] < 10,
      environment + " obscured the mesh behind glass",
    )
  }
}

async function checkGlassBackground() {
  const scene = panels([-1, 1, 0, glass])
  const environment = unlit()
  environment.radiance.rgba16f.set([0x3c00, 0, 0, 0x3c00, 0x3c00, 0, 0, 0x3c00])
  const options = { ...frame, samples: 32, environment }
  const clear = await render(scene, options)
  await save("glass", clear)
  const center = pixel(clear, 64, 32)
  assert(
    center[0] < 5 && Math.abs(center[3] - 10) <= 1,
    "Rough glass replaced transparency with radiance",
  )
  const cyan = panels([-1, 1, 0, { ...glass, color: [0, 1, 1, 1] }])
  const tinted = await render(cyan, { ...frame, environment })
  assert(Math.abs(pixel(tinted, 64, 32)[3] - 92) <= 1, "Glass alpha depends on a single channel")
  const split = new ImageData(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 0]), 2, 1)
  const backdrop = await createImageBitmap(split)
  environment.background = { image: backdrop, strength: 1 }
  const border = await render(panels([1, 2, 0, black]), { ...frame, width: 129, environment })
  backdrop.close()
  const midpoint = pixel(border, 64, 32)
  assert(
    midpoint.slice(0, 3).every((v) => v === 255) && Math.abs(midpoint[3] - 128) <= 1,
    "Transparent backplate pixels darkened an opaque edge",
  )
  const stripe = new ImageData(64, 1)
  for (let x = 0; x < 64; x++) stripe.data.set(x < 32 ? [0, 255, 0, 255] : [0, 0, 255, 128], x * 4)
  const image = await createImageBitmap(stripe)
  environment.background = { image, strength: 1 }
  const plate = await render(scene, options)
  await save("plate", plate)
  const green = pixel(plate, 36, 32)
  const blue = pixel(plate, 92, 32)
  const edge = pixel(plate, 60, 32)
  assert(
    green[1] > 240 && green[0] < 5 && blue[2] > 230 && Math.abs(blue[3] - 133) < 3,
    "Glass lost the backplate color or alpha",
  )
  assert(edge[1] > 100 && edge[2] > 60, "Glass did not blur the backplate edge")
  environment.background.panorama = { center: 0.25, width: 0.5, height: 1 }
  const panorama = await render(scene, options)
  image.close()
  await save("panorama", panorama)
  const mix = pixel(panorama, 64, 32)
  assert(
    mix[0] < 5 && mix[1] > 120 && mix[2] > 80 && mix[3] > 160 && mix[3] < 220,
    "Glass did not blur the configured panorama",
  )
}

async function checkLightPlanes() {
  const scene = panels([-2, 2, 0, mirror], [-1.25, -0.5, 0.5, black], [-0.5, 0.5, 1.2, black])
  scene.camera.eye[2] = 0.25
  const environment = unlit()
  environment.lights = [
    {
      position: [0, 0, -1],
      target: [0, 0, -2],
      power: [10, 0, 0],
      width: 3,
      height: 1.5,
      shape: "disk",
    },
    {
      position: [1, 0, 1],
      target: [1, 0, 0],
      power: [0, 20, 0],
      width: 5,
      height: 1.5,
      shape: "rectangle",
    },
  ]
  const image = await render(scene, { ...frame, environment })
  await save("lights", image)
  const center = pixel(image, 64, 32)
  assert(center[0] === 0, "A light behind the mirror produced a highlight")
  assert(
    center[1] > 200 && pixel(image, 96, 32)[1] > 200,
    "Geometry beyond the light plane blocked its highlight",
  )
  assert(pixel(image, 32, 32)[1] === 0, "Geometry before the light plane did not occlude it")
}

async function checkReflectedDecals() {
  const texture = new ImageData(new Uint8ClampedArray([0, 255, 0, 0, 0, 255, 0, 128]), 2, 1)
  const scene = panels(
    [-2, 2, 0, mirror],
    [-2, 2, 1, { ...black, color: [1, 0, 0, 1], emissive: [0.5, 0, 0] }],
    [-2, 2, 1, { ...black, color: [1, 1, 1, 1], texture, emissive: [1, 1, 1] }],
  )
  scene.camera.eye[2] = 0.25
  for (const environment of ["studio", unlit()] as const) {
    const image = await render(scene, { ...frame, environment })
    await save(environment === "studio" ? "mirror" : "reflection", image)
    const clear = pixel(image, 16, 32)
    const half = pixel(image, 112, 32)
    assert(
      clear[0] > 160 && clear[1] < 45 && clear[2] < 45,
      "Transparent ink hid the reflected base",
    )
    assert(
      half[0] > 120 && half[0] < clear[0] - 20 && half[1] > 125 && half[2] < 45,
      "Reflected decal layers blended out of order",
    )
  }
}

async function checkGroundTiling() {
  const scene = panels([4, 5, 0, black])
  scene.camera = { ...scene.camera, eye: [0, 3, 0], up: [0, 0, -1], orthoHeight: 4 }
  const environment = unlit()
  const image = await createImageBitmap(
    new ImageData(
      new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
      2,
      2,
    ),
  )
  environment.ground = { image, size: 1, bump: 0.15, fade: [6, 8] }
  environment.suns = [{ direction: [0, 1, 0], irradiance: [3, 3, 3], radius: 0 }]
  const floor = await render(scene, { ...frame, height: 128, environment })
  image.close()
  await save("ground", floor)
  assert(pixel(floor, 24, 24)[0] > 200 && pixel(floor, 24, 8)[2] > 200, "Ground texture is missing")
  for (let y = 0; y < floor.height; y++) {
    for (let x = 0; x < floor.width; x++) {
      const tile = pixel(floor, x % 32, y % 32)
      const actual = pixel(floor, x, y)
      assert(
        tile.every((v, i) => Math.abs(actual[i] - v) <= 1),
        "Ground did not repeat at " + x + "," + y,
      )
    }
  }
}

async function benchmark() {
  const started = performance.now()
  assert(navigator.gpu, "WebGPU unavailable")
  let device: GPUDevice | undefined
  const requestDevice = GPUAdapter.prototype.requestDevice
  GPUAdapter.prototype.requestDevice = async function (options) {
    device = await requestDevice.call(this, options)
    return device
  }
  try {
    const [supported] = await Promise.all([isSupported(), loadHierarchy()])
    assert(supported, "WebGPU hardware adapter or pipeline unavailable")
  } finally {
    GPUAdapter.prototype.requestDevice = requestDevice
  }
  const pipelineMs = performance.now() - started
  const selected = device as GPUDevice | undefined
  assert(selected, "No device was requested")
  const { vendor, architecture, isFallbackAdapter } = selected.adapterInfo
  const scene = await checkPixels()
  await checkLighting()
  await checkLeafEdges()
  await checkBuiltinMaterials()
  await checkGlassBackground()
  await checkLightPlanes()
  await checkReflectedDecals()
  await checkGroundTiling()
  const triangle: Scene = {
    positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    colors: new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]),
    indices: new Uint32Array([0, 1, 2]),
    camera: { eye: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 46 },
  }
  const workload = syntheticMesh()
  const frames = []
  for (const [name, mesh, options] of [
    ["triangle", triangle, { width: 480, height: 360, samples: 16 }],
    ["synthetic", workload, { width: 1600, height: 1000, samples: 64 }],
    ["daylight", workload, { width: 1280, height: 800, samples: 16, environment: "daylight" }],
    ["dusk", workload, { width: 960, height: 600, samples: 16, environment: "dusk" }],
    ["sky", workload, { width: 960, height: 600, samples: 16, environment: "sky" }],
  ] as [string, Scene, RenderOptions][]) {
    const start = performance.now()
    const image = await render(mesh, options)
    frames.push({
      name,
      triangles: mesh.indices.length / 3,
      ...options,
      ms: performance.now() - start,
    })
    assert(image.data.length === options.width * options.height * 4, "Incomplete frame")
  }
  const controller = new AbortController()
  const start = performance.now()
  const pending = render(scene, {
    width: 1024,
    height: 1024,
    samples: 128,
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 0)
  const aborted = await pending.catch((error) => error)
  const abortMs = performance.now() - start
  assert(aborted?.name === "AbortError", "In-flight cancellation failed")
  const losing = render(scene, { width: 1024, height: 1024, samples: 128 })
  setTimeout(() => selected.destroy(), 0)
  const result = await losing.catch((error) => error)
  assert(result instanceof Error, "Rendering succeeded on a destroyed device")
  await selected.lost
  const recovered = await render(scene, { width: 24, height: 24, samples: 1 })
  assert(recovered.data[3] === 255, "Device recovery failed")
  return {
    vendor,
    architecture,
    isFallbackAdapter,
    pipelineMs,
    frames,
    abortMs,
    deviceRecovery: true,
  }
}

benchmark().then(
  (result) => fetch("result.json", { method: "POST", body: JSON.stringify(result) }),
  (error) => fetch("error.txt", { method: "POST", body: String(error) + "\n" + error.stack }),
)

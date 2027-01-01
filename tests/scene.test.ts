import { expect, test } from "bun:test"
import { hierarchy, stackSize } from "../bvh"
import { isSupported, render, type Scene } from "../index"
import { atlas, cameraUniforms, environmentUniforms, vertices, type Environment } from "../scene"

const triangle: Scene = {
  positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  colors: new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]),
  camera: { eye: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 90 },
}

test("camera uses vertical degrees, right-handed projection and horizontal sensor shift", () => {
  const options = { width: 320, height: 160 }
  const camera = cameraUniforms({ ...triangle.camera, shift: [0.1, -0.05] }, options)
  expect(camera.slice(0, 7)).toEqual(new Float32Array([0, 0, 3, 0, 0, 0, -1]))
  expect(camera[7]).toBeCloseTo(2 / 160)
  expect(camera[8]).toBe(1)
  expect(camera[11]).toBe(-128)
  expect(camera[13]).toBe(1)
  expect(camera[15]).toBe(64)
  const ortho = cameraUniforms({ ...triangle.camera, orthoHeight: 8 }, options)
  expect(ortho[3]).toBe(1)
  expect(ortho[7]).toBeCloseTo(8 / 160)
})

test("a preview must fit in the final frame before any GPU request", async () => {
  for (const [width, height] of [
    [41, 20],
    [40, 21],
    [0, 5],
  ]) {
    await expect(
      render(triangle, {
        width: 40,
        height: 20,
        preview: {
          width,
          height,
          onFrame: () => {
            throw new Error("Unexpected preview")
          },
        },
      }),
    ).rejects.toThrow(RangeError)
  }
})

test("invalid dimensions, camera basis and mesh references fail before submission", () => {
  const options = { width: 100, height: 50 }
  for (const samples of [0, NaN, 1.3, 257]) {
    expect(() => cameraUniforms(triangle.camera, { ...options, samples })).toThrow(RangeError)
  }
  expect(() => cameraUniforms({ ...triangle.camera, up: [0, 0, 1] }, options)).toThrow(RangeError)
  expect(() => vertices({ ...triangle, colors: new Float32Array(9) })).toThrow(RangeError)
  expect(() => vertices({ ...triangle, uvs: new Float32Array(6).fill(NaN) })).toThrow(RangeError)
  expect(() => hierarchy({ ...triangle, indices: new Uint32Array([0, 1, 3]) })).toThrow(RangeError)
  expect(() => hierarchy({ ...triangle, triangleMaterials: new Uint32Array([1]) })).toThrow(
    RangeError,
  )
})

test("atlas deduplicates shared image data and keeps rows in bounds", () => {
  const materials = [7, 3, 6].map((width) => ({
    texture: {
      width,
      height: 3,
      data: new Uint8ClampedArray(width * 12),
      colorSpace: "srgb",
    } as ImageData,
    color: [1, 1, 1, 1] as [number, number, number, number],
    roughness: 0.3,
    metalness: 0,
  }))
  const scene = { ...triangle, uvs: new Float32Array(6), materials: [...materials, materials[1]] }
  const result = atlas(scene, 10)
  expect(result.offsets.size).toBe(3)
  expect(result.data.slice(24, 28)).toEqual(result.data.slice(56, 60))
  const used = new Set<number>()
  for (const [image, [x, y]] of result.offsets) {
    for (let i = 0; i < image.width; i++)
      for (let j = 0; j < image.height; j++) {
        expect(x + i).toBeLessThan(result.width)
        expect(y + j).toBeLessThan(result.height)
        used.add(x + i + (y + j) * result.width)
      }
  }
  expect(used.size).toBe(48)
  expect(() => atlas(scene, 6)).toThrow(RangeError)
  expect(() => atlas({ ...scene, uvs: undefined }, 10)).toThrow(RangeError)
})

test("binned hierarchy encloses every triangle once, preserving source order for decal ties", () => {
  const count = 4096
  const positions = new Float32Array(count * 9)
  const indices = new Uint32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const x = (i * 143) % 101
    const y = (i * 31) % 79
    positions.set([x, y, 0, x + 1, y, 0, x, y + 1, 0], i * 9)
    indices.set([i * 3, i * 3 + 1, i * 3 + 2], i * 3)
  }
  const original = indices.slice()
  const { nodes, faces } = hierarchy({ ...triangle, positions, indices })
  const words = new Uint32Array(nodes.buffer)
  const layers = new Set<number>()
  function visit(i: number, depth: number) {
    if (depth >= stackSize) throw new Error("Traversal stack overflow")
    const start = words[i + 3]
    const length = words[i + 7]
    if (!length) {
      for (const child of [8 * start, 8 * start + 8]) {
        for (let axis = 0; axis < 3; axis++) {
          if (
            nodes[i + axis] > nodes[child + axis] ||
            nodes[i + 4 + axis] < nodes[child + 4 + axis]
          )
            throw new Error("Parent excludes child")
        }
        visit(child, depth + 1)
      }
    }
    for (let j = start; j < start + length; j++) {
      const layer = faces[j * 5 + 4]
      layers.add(layer)
      for (let k = 0; k < 3; k++) {
        const vertex = faces[j * 5 + k]
        if (original[3 * layer + k] !== vertex) throw new Error("Face changed")
        for (let axis = 0; axis < 3; axis++) {
          const p = positions[3 * vertex + axis]
          if (nodes[i + axis] > p || nodes[i + 4 + axis] < p) throw new Error("Leaf excludes face")
        }
      }
    }
  }
  visit(0, 0)
  expect(indices).toEqual(original)
  expect(layers.size).toBe(count)
  expect(nodes.length / 8).toBeLessThan(count)
})

test("pre-cancelled work skips device discovery and unsupported runtimes can fall back", async () => {
  await expect(
    render(triangle, { width: 32, height: 32, signal: AbortSignal.abort() }),
  ).rejects.toHaveProperty("name", "AbortError")
  expect(await isSupported()).toBe(false)
  await expect(render(triangle, { width: 32, height: 32 })).rejects.toHaveProperty(
    "name",
    "NotSupportedError",
  )
})

test("lighting uploads linear exposure, oriented area lights and distinct solar sources", () => {
  const world: Environment = {
    radiance: { width: 2, height: 1, rgba16f: new Uint16Array(8) },
    intensity: 0.5,
    rotation: -0.25,
    exposure: -1,
    toneMapping: "agx",
    suns: [
      { direction: [0, 2, 0], irradiance: [1, 2, 3], radius: 0.125 },
      { direction: [0, 0, -5], irradiance: [2, 3, 4], radius: 0.0625 },
    ],
    lights: [{ position: [0, 0, 2], power: [12, 8, 4], width: 1, height: 2, shape: "disk" }],
  }
  const uniform = environmentUniforms(world)
  expect([...uniform.subarray(0, 4)]).toEqual([-0.25, 0.5, 0.5, 1])
  expect([...uniform.subarray(15, 17)]).toEqual([2, 1])
  expect([...uniform.subarray(20, 27)]).toEqual([0, 1, 0, 0.125, 1, 2, 3])
  expect([...uniform.subarray(28, 35)]).toEqual([0, 0, -1, 0.0625, 2, 3, 4])
  expect([...uniform.subarray(36, 43)]).toEqual([0, 0, 2, 1, 12, 8, 4])
  expect(uniform[44]).toBe(1)
  expect(uniform[49]).toBe(1)
  expect(uniform[51]).toBe(2)
  expect(() =>
    environmentUniforms({ ...world, radiance: { ...world.radiance, width: 3 } }),
  ).toThrow("panorama")
  expect(() => environmentUniforms({ ...world, suns: [...world.suns, ...world.suns] })).toThrow(
    "Too many",
  )
  expect(() => environmentUniforms({ ...world, exposure: NaN })).toThrow("Nonfinite")
})

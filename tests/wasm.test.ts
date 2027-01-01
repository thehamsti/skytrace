import { expect, test } from "bun:test"
import { hierarchy, stackSize } from "../bvh"
import type { Scene } from "../scene"
import { loadHierarchy } from "../wasm"
import { syntheticMesh } from "./jet"

test("the standalone Blood module needs no runtime imports", async () => {
  const bytes = await Bun.file(new URL("../bvh.wasm", import.meta.url)).arrayBuffer()
  const module = await WebAssembly.compile(bytes)
  expect(WebAssembly.Module.imports(module)).toEqual([])
})

function triangles(xs: number[], high?: number): Scene {
  const positions = new Float32Array(xs.flatMap((x) => [x, -0, 0, high ?? x, 0, -0, x, 0, 0]))
  return {
    positions,
    normals: new Float32Array(positions.length),
    colors: new Float32Array(xs.length * 12),
    indices: Uint32Array.from({ length: xs.length * 3 }, (_, i) => i),
    camera: { eye: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 45 },
  }
}

test("Blood preserves every node and face word across ties, memory growth and reuse", async () => {
  const scenes = [
    triangles([0, 1, 0, 1, 3, 2, 1, 2], 2 ** 28),
    triangles(Array.from({ length: 40 }, (_, i) => 16 ** (i - 20))),
    syntheticMesh({ paint: false }),
    triangles([1, 1, 1, 1, 1, 1]),
  ]
  const build = await loadHierarchy()
  const results = scenes.map(build)
  for (const [i, scene] of scenes.entries()) {
    const { nodes, faces } = hierarchy(scene)
    const actual = results[i]
    expect(
      new Uint32Array(actual.nodes.buffer, actual.nodes.byteOffset, actual.nodes.length),
    ).toEqual(new Uint32Array(nodes.buffer, nodes.byteOffset, nodes.length))
    expect(actual.faces).toEqual(faces)
  }
  expect(results[1].nodes.length / 8).toBe(2 * stackSize - 1)
})

test("Blood rejects invalid vertex and material indices before emitting faces", async () => {
  const build = await loadHierarchy()
  const scene = triangles([1])
  for (const bad of [3, 0xffffffff]) {
    const indices = new Uint32Array([0, 1, bad])
    expect(() => build({ ...scene, indices })).toThrow(RangeError)
  }
  expect(() => build({ ...scene, triangleMaterials: new Uint32Array([1]) })).toThrow(RangeError)
})

import { stackSize } from "./bvh"
import type { Scene } from "./scene"

interface Kernel extends WebAssembly.Exports {
  memory: WebAssembly.Memory
  __wasm_call_ctors(): void
  blood_alloc(bytes: number, alignment: number): number
  blood_free(pointer: number, bytes: number): void
  build(
    positions: number,
    vertices: number,
    indices: number,
    triangles: number,
    paints: number,
    paintLength: number,
    paintCount: number,
    stack: number,
    items: number,
    itemCount: number,
    nodes: number,
    nodeCount: number,
    faces: number,
    faceCount: number,
  ): number
}

let initialization: ReturnType<typeof initialize> | undefined

async function initialize() {
  const response = await fetch(new URL("./bvh.wasm", import.meta.url))
  if (!response.ok) throw new Error("Could not load Skytrace BVH")
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer())
  const kernel = instance.exports as Kernel
  kernel.__wasm_call_ctors()
  return (scene: Scene) => buildHierarchy(kernel, scene)
}

export function loadHierarchy() {
  return (initialization ??= initialize().catch((error) => {
    initialization = undefined
    throw error
  }))
}

function buildHierarchy(
  kernel: Kernel,
  { positions, indices, triangleMaterials, materials }: Scene,
) {
  const count = indices.length / 3
  if (!count || !Number.isInteger(count) || positions.length % 3) {
    throw new RangeError("Inconsistent vertex or triangle attributes")
  }
  const capacity = 2 * count - 1
  const itemBytes = count * 64
  const nodeBytes = capacity * 32
  const faceBytes = count * 20
  const bytes =
    itemBytes +
    nodeBytes +
    faceBytes +
    positions.byteLength +
    indices.byteLength +
    (triangleMaterials?.byteLength ?? 0)
  const items = bytes <= 0xffffffff ? kernel.blood_alloc(bytes, 16) >>> 0 : 0
  if (!items) throw new RangeError("Scene exceeds WebAssembly memory limits")
  try {
    const nodes = items + itemBytes
    const faces = nodes + nodeBytes
    const points = faces + faceBytes
    const triangles = points + positions.byteLength
    const paints = triangles + indices.byteLength
    const { buffer } = kernel.memory
    new Float32Array(buffer, points, positions.length).set(positions)
    new Uint32Array(buffer, triangles, indices.length).set(indices)
    if (triangleMaterials)
      new Uint32Array(buffer, paints, triangleMaterials.length).set(triangleMaterials)
    const used = kernel.build(
      points,
      positions.length / 3,
      triangles,
      count,
      paints,
      triangleMaterials?.length ?? 0,
      materials?.length || 1,
      stackSize,
      items,
      count,
      nodes,
      capacity,
      faces,
      count,
    )
    if (!used) throw new RangeError("Triangle references a missing vertex or material")
    return {
      nodes: new Float32Array(buffer, nodes, used * 8).slice(),
      faces: new Uint32Array(buffer, faces, count * 5).slice(),
    }
  } finally {
    kernel.blood_free(items, bytes)
  }
}

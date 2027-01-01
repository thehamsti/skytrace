import type { Scene } from "./scene"

const bins = 12
export const stackSize = 32

function area(bounds: Float32Array, i: number) {
  const x = bounds[i + 3] - bounds[i]
  const y = bounds[i + 4] - bounds[i + 1]
  const z = bounds[i + 5] - bounds[i + 2]
  return x * y + y * z + z * x
}

function clear(bounds: Float32Array, i: number) {
  for (let axis = 0; axis < 3; ++axis) {
    bounds[i + axis] = Infinity
    bounds[i + 3 + axis] = -Infinity
  }
}

function merge(bounds: Float32Array, i: number, other: Float32Array, j: number) {
  for (let axis = 0; axis < 3; ++axis) {
    bounds[i + axis] = Math.min(bounds[i + axis], other[j + axis])
    bounds[i + 3 + axis] = Math.max(bounds[i + 3 + axis], other[j + 3 + axis])
  }
}

export function hierarchy({ positions, indices, triangleMaterials, materials }: Scene) {
  const count = indices.length / 3
  const order = new Uint32Array(count)
  const bounds = new Float32Array(count * 6)
  const paintCount = materials?.length || 1
  for (let i = 0; i < count; ++i) {
    const a = indices[i * 3] * 3
    const b = indices[i * 3 + 1] * 3
    const c = indices[i * 3 + 2] * 3
    if (Math.max(a, b, c) >= positions.length || (triangleMaterials?.[i] ?? 0) >= paintCount) {
      throw new RangeError("Triangle references a missing vertex or material")
    }
    order[i] = i
    for (let j = 0; j < 3; ++j) {
      bounds[6 * i + j] = Math.min(positions[a + j], positions[b + j], positions[c + j])
      bounds[6 * i + 3 + j] = Math.max(positions[a + j], positions[b + j], positions[c + j])
    }
  }
  const nodes = new Float32Array((2 * count - 1) * 8)
  const words = new Uint32Array(nodes.buffer)
  const bucket = new Float32Array(6 * bins)
  const sizes = new Uint32Array(bins)
  const rightCost = new Float64Array(bins)
  const box = new Float32Array(6)
  const range = new Float64Array(6)
  let used = 1

  function split(node: number, start: number, end: number, depth: number) {
    clear(box, 0)
    range.fill(Infinity, 0, 3)
    range.fill(-Infinity, 3)
    for (let i = start; i < end; ++i) {
      const offset = order[i] * 6
      merge(box, 0, bounds, offset)
      for (let j = 0; j < 3; ++j) {
        const center = bounds[offset + j] + bounds[offset + 3 + j]
        range[j] = Math.min(range[j], center)
        range[j + 3] = Math.max(range[j + 3], center)
      }
    }
    const n = node * 8
    for (let j = 0; j < 3; ++j) {
      nodes[n + j] = box[j]
      nodes[n + 4 + j] = box[j + 3]
    }
    const length = end - start
    let axis = 0
    for (let j = 1; j < 3; ++j) {
      if (range[j + 3] - range[j] > range[axis + 3] - range[axis]) axis = j
    }
    const extent = range[axis + 3] - range[axis]
    if (length <= 4 || depth === stackSize - 1 || extent === 0) {
      words[n + 3] = start
      words[n + 7] = length
      return
    }
    const low = range[axis]
    const scale = bins / extent
    sizes.fill(0)
    for (let i = 0; i < bins; i++) clear(bucket, i * 6)
    for (let i = start; i < end; ++i) {
      const offset = order[i] * 6
      const center = bounds[offset + axis] + bounds[offset + 3 + axis]
      const bin = Math.min(bins - 1, Math.floor((center - low) * scale))
      ++sizes[bin]
      merge(bucket, 6 * bin, bounds, offset)
    }
    clear(box, 0)
    let size = 0
    for (let j = bins - 1; j > 0; --j) {
      size += sizes[j]
      merge(box, 0, bucket, 6 * j)
      rightCost[j] = area(box, 0) * size
    }
    clear(box, 0)
    size = 0
    let best = Infinity
    let cut = 1
    for (let j = 0; j < bins - 1; ++j) {
      size += sizes[j]
      merge(box, 0, bucket, 6 * j)
      const cost = area(box, 0) * size + rightCost[j + 1]
      if (cost < best) {
        best = cost
        cut = j + 1
      }
    }
    let mid = start
    for (let i = start; i < end; ++i) {
      const offset = order[i] * 6 + axis
      if ((bounds[offset] + bounds[offset + 3] - low) * scale < cut) {
        const swap = order[mid]
        order[mid++] = order[i]
        order[i] = swap
      }
    }
    const left = used
    used += 2
    words[n + 3] = left
    split(left, start, mid, depth + 1)
    split(left + 1, mid, end, depth + 1)
  }
  split(0, 0, count, 0)
  const faces = new Uint32Array(5 * count)
  for (let i = 0; i < count; ++i) {
    const face = order[i]
    faces[i * 5] = indices[face * 3]
    faces[i * 5 + 1] = indices[face * 3 + 1]
    faces[i * 5 + 2] = indices[face * 3 + 2]
    faces[i * 5 + 3] = triangleMaterials?.[face] ?? 0
    faces[i * 5 + 4] = face
  }
  return { nodes: nodes.subarray(0, used * 8), faces }
}

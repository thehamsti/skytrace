import { hierarchy } from "../bvh"
import { loadHierarchy } from "../wasm"
import { syntheticMesh } from "./jet"

const scene = syntheticMesh({ paint: false })
const methods = [
  hierarchy,
  async function wasmHierarchy(input: typeof scene) {
    return (await loadHierarchy())(input)
  },
]
const times: number[][] = [[], []]
const cold: number[] = []
for (let i = 0; i < 14; i++) {
  for (let j = 0; j < methods.length; j++) {
    const k = (i + j) % methods.length
    const start = performance.now()
    await methods[k](scene)
    const elapsed = performance.now() - start
    if (i === 0) cold[k] = elapsed
    if (i >= 3) times[k].push(elapsed)
  }
}
console.table(
  methods.map((build, i) => ({
    builder: build.name,
    triangles: scene.indices.length / 3,
    coldMs: cold[i],
    medianMs: times[i].sort((a, b) => a - b)[5],
  })),
)

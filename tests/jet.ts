import type { Material, Scene } from "../index"

type Point = [number, number, number]
const tau = Math.PI * 2

function livery() {
  const canvas = new OffscreenCanvas(4096, 1536)
  const ctx = canvas.getContext("2d")!
  ctx.fillStyle = "#fdfdfc"
  ctx.fillRect(0, 0, 4096, 1536)
  for (let side = 0; side < 2; side++) {
    ctx.save()
    if (side) {
      ctx.translate(0, 1536)
      ctx.scale(1, -1)
    }
    for (const [offset, color] of [
      [0, "#ef743b"],
      [11, "#fdfdfc"],
      [21, "#005f73"],
      [54, "#09283b"],
    ] as const) {
      ctx.save()
      ctx.translate(0, offset)
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(0, 432)
      ctx.bezierCurveTo(1870, 452, 2660, 483, 4096, 94)
      ctx.lineTo(4096, 768)
      ctx.lineTo(0, 768)
      ctx.fill()
      ctx.restore()
    }
    ctx.lineWidth = 3
    ctx.strokeStyle = "#83939b"
    ctx.fillStyle = "#152535"
    for (let i = 0; i < 17; i++) {
      ctx.beginPath()
      ctx.roundRect(1090 + 102 * i, 317, 52, 65, 22)
      ctx.fill()
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.roundRect(840, 270, 154, 293, 28)
    ctx.stroke()
    ctx.fillRect(860, 390, 27, 6)
    for (const corners of [
      [
        [386, 198],
        [540, 236],
        [498, 358],
        [331, 333],
      ],
      [
        [558, 241],
        [668, 268],
        [699, 329],
        [518, 358],
      ],
      [
        [679, 272],
        [729, 284],
        [775, 311],
        [711, 327],
      ],
    ]) {
      ctx.beginPath()
      for (const [x, y] of corners) ctx.lineTo(x, y)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    }
    ctx.restore()
  }
  return ctx.getImageData(0, 0, 4096, 1536)
}

export function syntheticMesh({ paint = true } = {}): Scene {
  const positions: number[] = []
  const indices: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const triangleMaterials: number[] = []
  const materials: Material[] = [
    {
      color: [1, 1, 1, 1],
      roughness: 0.24,
      metalness: 0.04,
      texture: paint ? livery() : undefined,
    },
    { color: [0.87, 0.9, 0.93, 1], roughness: 0.28, metalness: 0.09 },
    { color: [0.006, 0.048, 0.085, 1], roughness: 0.21, metalness: 0.14 },
    { color: [0.71, 0.73, 0.76, 1], roughness: 0.24, metalness: 0.92 },
    { color: [0.017, 0.019, 0.021, 1], roughness: 0.8, metalness: 0.03 },
    { color: [0.9, 0.18, 0.039, 1], roughness: 0.29, metalness: 0.02 },
    { color: [0.006, 0.16, 0.21, 1], roughness: 0.22, metalness: 0.09 },
  ]
  function patch(
    steps: number,
    rings: number,
    paint: number,
    point: (u: number, v: number) => Point,
  ) {
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= rings; j++) {
        const u = i / steps
        const v = j / rings
        const a = point(u - 0.0001, v)
        const b = point(u + 0.0001, v)
        const c = point(u, v - 0.0001)
        const d = point(u, v + 0.0001)
        const [x, y, z] = a.map((p, k) => p - b[k])
        const [l, m, n] = c.map((p, k) => p - d[k])
        const normal = [y * n - z * m, z * l - x * n, x * m - y * l]
        const length = Math.hypot(...normal) || 1
        const k = positions.length / 3
        positions.push(...point(u, v))
        uvs.push(u, v)
        normals.push(...normal.map((p) => p / length))
        if (i && j) {
          indices.push(k - rings - 2, k - rings - 1, k, k - rings - 2, k, k - 1)
          triangleMaterials.push(paint, paint)
        }
      }
    }
  }
  patch(240, 104, 0, (u, v) => {
    const x = -6 * Math.cos(u * Math.PI)
    const nose = Math.max(0, (-x - 3.45) / 2.55)
    const taper = Math.max(0, (x - 1.25) / 4.75)
    const r =
      0.76 * Math.sqrt(Math.max(0, 1 - nose * nose)) * (1 - 0.98 * taper * taper * (2 - taper))
    const y = -0.18 * nose * nose + 0.53 * taper * taper
    return [x, y + r * Math.cos(v * tau), r * Math.sin(v * tau)]
  })
  function fin(start: number, end: number, paint: number) {
    patch(4, 48, paint, (u, v) => {
      const height = start + (end - start) * u
      const chord = 2.43 - 1.58 * height
      return [
        2.72 + 2.29 * height + chord * (0.5 - 0.5 * Math.cos(v * tau)),
        0.38 + 2.41 * height,
        0.049 * chord * Math.sin(v * tau),
      ]
    })
  }
  fin(0, 0.65, 2)
  fin(0.65, 0.81, 6)
  fin(0.81, 0.865, 5)
  fin(0.865, 1, 2)
  for (const side of [-1, 1]) {
    for (const tail of [false, true]) {
      patch(44, 56, 1, (u, v) => {
        const chord = tail ? 1.62 - 1.04 * u : 3.18 - 2.49 * u
        const x = (tail ? 3.79 : -1.52) + u * (tail ? 1.33 : 3.12)
        const y = (tail ? 0.46 : -0.44) + u * (tail ? 0.28 : 0.46)
        return [
          x + chord * (0.5 - 0.5 * Math.cos(tau * v)),
          y + 0.056 * chord * Math.sin(tau * v) * (1 + 0.36 * Math.cos(tau * v)),
          side * u * (tail ? 2.29 : 5.89),
        ]
      })
    }
    patch(12, 36, 2, (u, v) => [
      1.6 + u * 0.49 + (0.69 - 0.46 * u) * (0.5 - 0.5 * Math.cos(v * tau)),
      0.02 + 0.74 * u,
      side * (5.89 + 0.32 * u + 0.021 * Math.sin(v * tau)),
    ])
    const engineZ = side * 2.04
    patch(2, 28, 1, (u, v) => [
      -1.1 + 0.6 * u + 0.73 * (1 - Math.cos(v * tau)),
      -0.49 + u * 0.32,
      engineZ + 0.07 * Math.sin(v * tau),
    ])
    function ring(x: number, r: number, x2: number, r2: number, paint: number) {
      patch(1, 64, paint, (u, v) => {
        const radius = r + (r2 - r) * u
        return [
          x + (x2 - x) * u,
          -0.72 + radius * Math.cos(v * tau),
          engineZ + radius * Math.sin(v * tau),
        ]
      })
    }
    ring(-1.59, 0.39, -1.58, 0.45, 3)
    ring(-1.58, 0.45, -1.53, 0.48, 3)
    ring(-1.53, 0.48, -1.42, 0.49, 3)
    ring(-1.42, 0.49, -0.45, 0.46, 6)
    ring(-0.45, 0.46, 0, 0.36, 2)
    ring(0, 0.36, 0.21, 0.31, 3)
    ring(-1.59, 0.39, -1.24, 0.389, 4)
    ring(-1.24, 0.39, -1.24, 0.001, 4)
    ring(-1.48, 0.01, -1.24, 0.092, 3)
    for (let blade = 0; blade < 22; blade++) {
      patch(3, 2, 3, (u, v) => {
        const r = 0.08 + 0.306 * u
        const angle = (blade * tau) / 22 + 0.46 * u + 0.15 * v
        return [-1.31 + v * 0.06, -0.72 + r * Math.cos(angle), engineZ + r * Math.sin(angle)]
      })
    }
    for (const nose of [true, false]) {
      const x = nose ? -3.84 : 0.77
      const z = nose ? 0 : 1.27 * side
      const radius = nose ? 0.135 : 0.19
      const y = -1.65 + radius * 1.32
      patch(1, 20, 3, (u, v) => [
        x + 0.055 * Math.cos(v * tau),
        y + 1.08 * u,
        z + 0.055 * Math.sin(v * tau),
      ])
      for (const k of nose ? [side] : [-1, 1]) {
        const center = z + k * 0.102
        patch(16, 40, 4, (u, v) => {
          const r = radius * (1 + 0.32 * Math.cos(u * tau))
          return [
            x + r * Math.sin(v * tau),
            y + r * Math.cos(v * tau),
            center + 0.075 * Math.sin(u * tau),
          ]
        })
        patch(1, 32, 3, (u, v) => [
          x + radius * u * Math.sin(v * tau),
          y + radius * u * Math.cos(v * tau),
          center + 0.042 * k,
        ])
      }
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    uvs: new Float32Array(uvs),
    colors: new Float32Array((positions.length / 3) * 4).fill(1),
    materials,
    triangleMaterials: new Uint32Array(triangleMaterials),
    camera: { eye: [-10, 4.7, 15], target: [0, 0.04, 0], up: [0, 1, 0], fov: 28 },
  }
}

import { hierarchy } from "./bvh"
import { loadHierarchy } from "./wasm"
import { environment } from "./environment"
import { lighting } from "./lighting"
import {
  atlas,
  cameraUniforms,
  environmentUniforms,
  vertices,
  type RenderOptions,
  type Scene,
} from "./scene"
import { trace } from "./trace"

export type { Environment, Material, RenderOptions, Scene, Triple } from "./scene"

let initialization: ReturnType<typeof initialize> | undefined

async function initialize() {
  const gpu = globalThis.navigator?.gpu
  const adapter =
    (await gpu?.requestAdapter({ powerPreference: "high-performance" })) ??
    (await gpu?.requestAdapter())
  if (!adapter || adapter.info?.isFallbackAdapter || typeof ImageData === "undefined") {
    throw new DOMException("A hardware WebGPU adapter is required", "NotSupportedError")
  }
  const builder = loadHierarchy().catch(() => hierarchy)
  const device = await adapter.requestDevice()
  const loss = new AbortController()
  try {
    const module = device.createShaderModule({ code: trace + lighting + environment })
    const [pipeline, illuminate, resolve, convolve] = await Promise.all(
      ["main", "illuminate", "resolve", "convolve"].map((entryPoint) =>
        device.createComputePipelineAsync({
          layout: "auto",
          compute: { module, entryPoint },
        }),
      ),
    )
    device.lost.then((info) => {
      initialization = undefined
      loss.abort(new Error("WebGPU device lost: " + info.message))
    })
    return { device, pipeline, illuminate, resolve, convolve, builder, loss: loss.signal }
  } catch (error) {
    device.destroy()
    throw error
  }
}

function renderer() {
  return (initialization ??= initialize().catch((error) => {
    initialization = undefined
    throw error
  }))
}

export async function isSupported(): Promise<boolean> {
  try {
    await renderer()
    return true
  } catch {
    return false
  }
}

async function checked<T>(device: GPUDevice, submit: () => T) {
  device.pushErrorScope("validation")
  device.pushErrorScope("out-of-memory")
  device.pushErrorScope("internal")
  let checks: Promise<GPUError | null>[]
  let value: T
  try {
    value = submit()
  } finally {
    checks = [device.popErrorScope(), device.popErrorScope(), device.popErrorScope()]
  }
  const error = (await Promise.all(checks)).find(Boolean)
  if (error) throw new Error(error.message)
  return value
}

function wait<T>(task: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    function abort() {
      reject(signal.reason)
    }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

export async function render(scene: Scene, options: RenderOptions): Promise<ImageData> {
  const { width, height, preview, signal } = options
  signal?.throwIfAborted()
  const camera = cameraUniforms(scene.camera, options)
  const trial =
    preview &&
    cameraUniforms(scene.camera, {
      width: preview.width,
      height: preview.height,
      samples: preview.samples ?? 1,
      environment: options.environment,
    })
  if (preview && (preview.width > width || preview.height > height))
    throw new RangeError("Preview dimensions must fit inside the final frame")
  const world = typeof options.environment === "object" ? options.environment : undefined
  const uniforms = world && environmentUniforms(world)
  const gpu = await (signal ? wait(renderer(), signal) : renderer())
  const { device, loss } = gpu
  const pipeline = world ? gpu.illuminate : gpu.pipeline
  const cancel = signal ? AbortSignal.any([signal, loss]) : loss
  cancel.throwIfAborted()
  const { limits, queue } = device
  const bytes = width * height * 4
  const max = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize)
  if (
    Math.max(width, height) > 8 * limits.maxComputeWorkgroupsPerDimension ||
    Math.max(
      world ? bytes * 4 : bytes,
      scene.positions.length * 16,
      (scene.indices.length / 3) * 20,
    ) > max
  ) {
    throw new RangeError("Scene or output exceeds WebGPU buffer limits")
  }
  const build = await wait(gpu.builder, cancel)
  const images = atlas(scene, limits.maxTextureDimension2D)
  const mesh = vertices(scene)
  const { nodes, faces } = build(scene)
  if (Math.max(nodes.byteLength, images.data.byteLength) > max)
    throw new RangeError("Scene exceeds WebGPU buffer limits")
  const span = Math.max(nodes[4] - nodes[0], nodes[5] - nodes[1], nodes[6] - nodes[2])
  if (!(span > 0)) throw new RangeError("Empty scene bounds")
  const resources: (GPUBuffer | GPUTexture)[] = []
  function allocate(size: number, usage: number, data?: Float32Array | Uint32Array) {
    const buffer = device.createBuffer({ size, usage, mappedAtCreation: !!data })
    resources.push(buffer)
    if (data) {
      new Uint8Array(buffer.getMappedRange()).set(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      )
      buffer.unmap()
    }
    return buffer
  }
  try {
    const { group, uniform, output, readback, resolveGroup } = await checked(device, () => {
      const uniform = allocate(camera.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
      const storage = [nodes, mesh, faces, images.data].map((data) =>
        allocate(data.byteLength, GPUBufferUsage.STORAGE, data),
      )
      const texture = device.createTexture({
        format: "rgba8unorm-srgb",
        size: [images.width, images.height],
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      })
      resources.push(texture)
      for (const [image, origin] of images.offsets) {
        queue.writeTexture({ texture, origin }, image.data, { bytesPerRow: image.width * 4 }, [
          image.width,
          image.height,
        ])
      }
      const output = allocate(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
      const readback = allocate(bytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST)
      const entries: GPUBindGroupEntry[] = []
      let resolveGroup: GPUBindGroup | undefined
      if (world && uniforms) {
        const config = allocate(uniforms.byteLength, GPUBufferUsage.UNIFORM, uniforms)
        const linear = allocate(bytes * 4, GPUBufferUsage.STORAGE)
        const { width, height, rgba16f } = world.radiance
        const hdr = device.createTexture({
          size: [width, height],
          format: "rgba16float",
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        })
        resources.push(hdr)
        queue.writeTexture({ texture: hdr }, rgba16f, { bytesPerRow: width * 8 }, [width, height])
        function bitmap(image?: ImageBitmap) {
          const size = [image?.width ?? 1, image?.height ?? 1]
          const texture = device.createTexture({
            size,
            format: "rgba8unorm-srgb",
            usage:
              GPUTextureUsage.TEXTURE_BINDING |
              GPUTextureUsage.COPY_DST |
              GPUTextureUsage.RENDER_ATTACHMENT,
          })
          resources.push(texture)
          if (image) queue.copyExternalImageToTexture({ source: image }, { texture }, size)
          return texture.createView()
        }
        const filtering = {
          addressModeU: "repeat",
          magFilter: "linear",
          minFilter: "linear",
        } as const
        const sky = [
          { binding: 7, resource: { buffer: config } },
          { binding: 8, resource: hdr.createView() },
          { binding: 11, resource: device.createSampler(filtering) },
        ]
        entries.push(
          ...sky,
          { binding: 9, resource: bitmap(world.background?.image) },
          { binding: 10, resource: bitmap(world.ground?.image) },
          { binding: 12, resource: { buffer: linear } },
          { binding: 15, resource: device.createSampler({ ...filtering, addressModeV: "repeat" }) },
        )
        const diffuse = device.createTexture({
          size: [64, 32],
          format: "rgba16float",
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
        })
        resources.push(diffuse)
        entries.push({ binding: 13, resource: diffuse.createView() })
        const projection = device.createBindGroup({
          layout: gpu.convolve.getBindGroupLayout(0),
          entries: [...sky, { binding: 14, resource: diffuse.createView() }],
        })
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginComputePass()
        pass.setPipeline(gpu.convolve)
        pass.setBindGroup(0, projection)
        pass.dispatchWorkgroups(8, 4)
        pass.end()
        queue.submit([encoder.finish()])
        resolveGroup = device.createBindGroup({
          layout: gpu.resolve.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uniform } },
            { binding: 6, resource: { buffer: output } },
            { binding: 7, resource: { buffer: config } },
            { binding: 12, resource: { buffer: linear } },
          ],
        })
      } else {
        entries.push({ binding: 6, resource: { buffer: output } })
      }
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          ...[uniform, ...storage].map((buffer, binding) => ({ binding, resource: { buffer } })),
          { binding: 5, resource: texture.createView() },
          ...entries,
        ],
      })
      return { group, uniform, output, readback, resolveGroup }
    })
    async function draw(camera: Float32Array) {
      const width = camera[16]
      const height = camera[17]
      const samples = camera[18]
      const bytes = width * height * 4
      camera[22] = span
      camera[23] = nodes[1] - span * 0.0001
      const batch = 8 * Math.max(1, Math.floor(2 ** 21 / (width * samples * 8)))
      for (let row = 0; row < height; row += batch) {
        cancel.throwIfAborted()
        const rows = Math.min(batch, height - row)
        const last = row + rows === height
        camera[20] = row
        camera[21] = rows
        await checked(device, () => {
          queue.writeBuffer(uniform, 0, camera)
          const encoder = device.createCommandEncoder()
          const pass = encoder.beginComputePass()
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, group)
          pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(rows / 8))
          pass.end()
          if (last) {
            if (resolveGroup) {
              const filter = encoder.beginComputePass()
              filter.setPipeline(gpu.resolve)
              filter.setBindGroup(0, resolveGroup)
              filter.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
              filter.end()
            }
            encoder.copyBufferToBuffer(output, 0, readback, 0, bytes)
          }
          queue.submit([encoder.finish()])
        })
        if (!last && (row / batch) % 3 === 2) await wait(queue.onSubmittedWorkDone(), cancel)
      }
      await wait(readback.mapAsync(GPUMapMode.READ, 0, bytes), cancel)
      cancel.throwIfAborted()
      const pixels = new Uint8ClampedArray(readback.getMappedRange(0, bytes)).slice()
      readback.unmap()
      return new ImageData(pixels, width, height)
    }
    if (trial) preview!.onFrame(await draw(trial))
    return await draw(camera)
  } finally {
    for (const resource of resources) resource.destroy()
  }
}

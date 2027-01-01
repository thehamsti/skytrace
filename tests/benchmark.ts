import { mkdtemp, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, "browser.ts")],
  target: "browser",
})
if (!bundle.success) throw new AggregateError(bundle.logs, "Could not bundle benchmark")
const folder = await mkdtemp(join(homedir(), "skytrace-"))
const profile = join(folder, "profile")
process.chdir(folder)
const done = Promise.withResolvers<string>()
const id = crypto.randomUUID()
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    const [, token, file] = url.pathname.split("/")
    if (token !== id) return new Response(null, { status: 404 })
    if (!file)
      return new Response('<script>new Worker("benchmark.js",{type:"module"})</script>', {
        headers: { "Content-Type": "text/html" },
      })
    if (file === "bvh.wasm") return new Response(Bun.file(new URL("../bvh.wasm", import.meta.url)))
    if (file === "benchmark.js")
      return new Response(bundle.outputs[0], { headers: { "Content-Type": "text/javascript" } })
    if (request.method !== "POST" || request.headers.get("Origin") !== url.origin)
      return new Response(null, { status: 403 })
    if (file === "error.txt") done.reject(new Error(await request.text()))
    else if (file === "result.json") done.resolve(JSON.stringify(await request.json(), null, 2))
    else if (/^[a-z]+\.png$/.test(file)) await Bun.write(file, await request.arrayBuffer())
    else return new Response(null, { status: 404 })
    return new Response(null, { status: 204 })
  },
})
const browser = Bun.spawn(
  [
    process.env.CHROMIUM ?? "chromium",
    "--headless",
    "--no-first-run",
    "--disable-background-networking",
    "--user-data-dir=" + profile,
    ...process.argv.slice(2),
    server.url + id + "/",
  ],
  { stderr: "inherit", env: { ...process.env, TMPDIR: folder } },
)
const timeout = setTimeout(() => done.reject(new Error("Browser benchmark timed out")), 120000)
try {
  const result = await Promise.race([
    done.promise,
    browser.exited.then((code) => {
      throw new Error("Browser exited " + code)
    }),
  ])
  await Bun.write("result.json", result)
  console.log(result, folder)
} finally {
  clearTimeout(timeout)
  server.stop(true)
  browser.kill()
  await browser.exited
  await rm(profile, { recursive: true, force: true })
}

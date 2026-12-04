// Minimal static file server for local development: node tools/serve.mjs [port]
// Serves on 127.0.0.1 only. Any static file server works just as well.
import { createReadStream, statSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, extname, join, normalize, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const port = Number(process.argv[2] ?? 8000)

// Only what the site needs is served; tooling and dotfiles are not.
const served = ["index.html", "config.js", "LICENSE", "static", "py"]

const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".py": "text/x-python; charset=utf-8",
    ".png": "image/png",
    ".webp": "image/webp",
    ".map": "application/json",
}

createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, "http://localhost").pathname)
    if (path === "/") path = "/index.html"

    const relative = normalize(path).replace(/^[\\/]+/, "")
    const file = join(root, relative)
    const top = relative.split(sep)[0]

    let isFile = false
    try {
        isFile = file.startsWith(root + sep) && served.includes(top) && statSync(file).isFile()
    } catch {}

    if (!isFile) {
        res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found")
        return
    }

    const headers = {
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-cache",
    }

    res.writeHead(200, headers)
    createReadStream(file).pipe(res)
}).listen(port, "127.0.0.1", () => {
    console.log(`Serving on http://127.0.0.1:${port}/`)
})

// Minimal static file server for local development: npm run serve [port]
// Serves on 127.0.0.1 only. Any static file server works just as well.
import { createReadStream, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, extname, join, normalize, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const port = Number(process.argv[2] ?? 8000)

// Only what the site needs is served; tests, tooling and dotfiles are not.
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

// Local development convenience: private Overpass endpoints are put in front of
// the defaults in the served copy of config.js. The file on disk is not
// changed. Sources, in order: OVERPASS_URL or OVERPASS_PRIMARY_URL, then
// .overpass-url in this folder; followed by OVERPASS_SECONDARY_URL, then
// .overpass-secondary-url. These URLs can be secret, so they are never logged.
const readTrimmed = (path) => {
    try {
        return readFileSync(path, "utf8").trim() || null
    } catch {
        return null
    }
}

const privateOverpassUrls = [
    process.env.OVERPASS_URL ||
        process.env.OVERPASS_PRIMARY_URL ||
        readTrimmed(join(root, ".overpass-url")),
    process.env.OVERPASS_SECONDARY_URL ||
        readTrimmed(join(root, ".overpass-secondary-url")),
].filter((url) => url && /^https?:\/\//.test(url))

const configSource = () => {
    const source = readFileSync(join(root, "config.js"), "utf8")
    if (privateOverpassUrls.length === 0) return source
    return (
        source +
        `
// added by tools/serve.mjs
config.defaultOverpassUrls.unshift(...${JSON.stringify(privateOverpassUrls)})
`
    )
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

    if (relative === "config.js") {
        res.writeHead(200, headers).end(configSource())
        return
    }

    res.writeHead(200, headers)
    createReadStream(file).pipe(res)
}).listen(port, "127.0.0.1", () => {
    console.log(`Serving on http://127.0.0.1:${port}/`)
    if (privateOverpassUrls.length > 0)
        console.log(`Using ${privateOverpassUrls.length} private Overpass endpoint(s) from local configuration`)
})

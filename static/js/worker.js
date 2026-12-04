// Runs the Python core (py/) inside Pyodide, off the main thread.
import { config } from "../../config.js"

const post = (message) => self.postMessage(message)

const boot = (async () => {
    post({ type: "status", stage: "runtime" })
    const { loadPyodide } = await import(`${config.pyodideBaseUrl}pyodide.mjs`)
    const pyodide = await loadPyodide({ indexURL: config.pyodideBaseUrl })

    post({ type: "status", stage: "code" })
    const base = new URL("../../py/", import.meta.url)
    // no-cache: always revalidate, so a new deployment is picked up at once
    const fetchText = async (path) => {
        const resp = await fetch(new URL(path, base), { cache: "no-cache" })
        if (!resp.ok) throw new Error(`Failed to load py/${path} (${resp.status})`)
        return resp.text()
    }
    const manifest = JSON.parse(await fetchText("manifest.json"))
    const sources = await Promise.all(manifest.map(fetchText))

    for (const [i, path] of manifest.entries()) {
        const target = `/app/${path}`
        pyodide.FS.mkdirTree(target.substring(0, target.lastIndexOf("/")))
        pyodide.FS.writeFile(target, sources[i])
    }
    pyodide.runPython("import sys; sys.path.insert(0, '/app')")

    const dispatch = pyodide.pyimport("api").dispatch
    post({ type: "status", stage: "ready" })
    return dispatch
})()

boot.catch((error) => {
    console.error(error)
    post({ type: "status", stage: "failed", detail: String(error?.message ?? error) })
})

self.onmessage = async (e) => {
    const { id, method, payload } = e.data
    try {
        const dispatch = await boot
        post({ type: "result", id, json: await dispatch(method, payload) })
    } catch (error) {
        post({ type: "result", id, failure: String(error?.message ?? error) })
    }
}

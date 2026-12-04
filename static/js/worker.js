// Runs the engine (static/js/engine) off the main thread: route calculation
// can take seconds, and the page should stay responsive meanwhile.
import { createEngine } from "./engine/engine.js"

const engine = createEngine({ log: (message) => console.debug(message) })

self.onmessage = async (e) => {
    const { id, method, model } = e.data
    self.postMessage({ type: "result", id, envelope: await engine.dispatch(method, model) })
}

self.postMessage({ type: "status", stage: "ready" })

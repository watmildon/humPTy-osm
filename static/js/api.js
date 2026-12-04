// Calls into the engine (static/js/engine), which runs in a worker. This
// replaces the HTTP and WebSocket endpoints of the original server.

export class ApiError extends Error {
    constructor(status, detail) {
        super(detail)
        this.status = status
        this.detail = detail
    }
}

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" })
const pending = new Map()
const statusListeners = []
let nextId = 1
let status = { stage: "starting" }

worker.onmessage = (e) => {
    const message = e.data

    if (message.type === "status") {
        status = message
        for (const listener of statusListeners) listener(status)
        return
    }

    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)

    const envelope = message.envelope
    if (envelope.ok) resolve(envelope.result)
    else reject(new ApiError(envelope.error.status, envelope.error.detail))
}

worker.onerror = (e) => {
    console.error(e)
    status = { stage: "failed", detail: e.message || "The background worker could not be started" }
    for (const listener of statusListeners) listener(status)
}

// Stages: starting, ready, failed
export const onEngineStatus = (listener) => {
    statusListeners.push(listener)
    listener(status)
}

export const call = (method, model) =>
    new Promise((resolve, reject) => {
        const id = nextId++
        pending.set(id, { resolve, reject })
        worker.postMessage({ id, method, model })
    })

export const describeError = (error) => {
    if (error instanceof ApiError) return error.status ? `${error.detail} (${error.status})` : error.detail
    return String(error?.message ?? error)
}

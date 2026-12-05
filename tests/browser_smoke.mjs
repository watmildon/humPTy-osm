// End-to-end smoke test in a real browser (headless Chrome or Edge), using the
// DevTools protocol directly so that no test framework is needed.
//
//   node tests/browser_smoke.mjs [--overpass] [relation id] [screenshot path]
//
// It starts the development server, loads a relation, waits for the route to
// be calculated, opens the summary and builds the .osc file. This talks to
// real servers: the OpenStreetMap API, and for the map data the Postpass
// server in config.js. It first sets "Download from" to Postpass in Settings,
// the way a visitor does. Postpass is the default here because it has been
// the steadier of the two.
//
// With --overpass it leaves "Download from" as it is and uses the configured
// Overpass servers: those the development server is given (OVERPASS_URL,
// OVERPASS_SECONDARY_URL, or the files it reads in the repository root), and
// otherwise the public one in config.js.
//
// SMOKE_SERVER_PORT and SMOKE_DEBUG_PORT change the two local ports it uses.

import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const usePostpass = !process.argv.includes("--overpass")
const relationId = args[0] ?? "4748655"
const screenshotPath = args[1]
const serverPort = Number(process.env.SMOKE_SERVER_PORT ?? 8765)
const debugPort = Number(process.env.SMOKE_DEBUG_PORT ?? 9333)

const browserPath = [
    process.env.BROWSER_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path))

if (!browserPath) {
    console.error("No Chrome or Edge found; set BROWSER_PATH")
    process.exit(2)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const profileDir = mkdtempSync(join(tmpdir(), "humpty-smoke-"))

const server = spawn(process.execPath, [join(root, "tools/serve.mjs"), String(serverPort)], { stdio: "ignore" })
const browser = spawn(
    browserPath,
    [
        "--headless=new",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--disable-gpu",
        "--window-size=1400,900",
        "about:blank",
    ],
    { stdio: "ignore" },
)

const cleanup = async () => {
    browser.kill()
    server.kill()
    await sleep(500)
    try {
        rmSync(profileDir, { recursive: true, force: true })
    } catch {}
}

const fail = async (message) => {
    console.error(`FAIL: ${message}`)
    await cleanup()
    process.exit(1)
}

// connect to the page
let target = null
for (let attempt = 0; attempt < 50 && !target; attempt++) {
    await sleep(200)
    try {
        const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
        target = targets.find((t) => t.type === "page")
    } catch {}
}
if (!target) await fail("could not connect to the browser")

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
})

let nextId = 1
const waiting = new Map()
const consoleLines = []
const pageErrors = []

socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id) {
        waiting.get(message.id)?.(message)
        waiting.delete(message.id)
    } else if (message.method === "Runtime.consoleAPICalled") {
        const text = message.params.args.map((a) => a.value ?? a.description ?? "").join(" ")
        consoleLines.push(`[${message.params.type}] ${text}`)
    } else if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails
        pageErrors.push(details.exception?.description ?? details.text)
    }
}

const send = (method, params = {}) =>
    new Promise((resolve) => {
        const id = nextId++
        waiting.set(id, resolve)
        socket.send(JSON.stringify({ id, method, params }))
    })

const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description)
    return reply.result?.result?.value
}

const waitFor = async (description, expression, timeoutMs) => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
        if (await evaluate(expression)) {
            console.log(`ok   ${description} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
            return
        }
        // an error dialog means the step will never succeed
        const dialog = await evaluate(
            `document.querySelector("#message-modal.show") ? document.querySelector("#message-modal .modal-title").innerText + ": " + document.querySelector("#message-modal .modal-body").innerText : null`,
        )
        if (dialog) await fail(`${description}: the page showed "${dialog}"`)
        await sleep(250)
    }
    console.error(consoleLines.slice(-15).join("\n"))
    await fail(`${description}: timed out after ${timeoutMs / 1000}s`)
}

// false while the page is still loading and the element does not exist yet
const visible = (selector) =>
    `(document.querySelector(${JSON.stringify(selector)})?.classList.contains("d-none") === false)`

process.on("uncaughtException", async (error) => {
    console.error(error)
    await cleanup()
    process.exit(1)
})
process.on("unhandledRejection", async (error) => {
    console.error(error)
    await cleanup()
    process.exit(1)
})

await send("Runtime.enable")
await send("Page.enable")

if (usePostpass) {
    // through the Settings dialog, the way a visitor does it
    await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/` })
    await waitFor("page ready", `document.getElementById("engine-status")?.innerText === ""`, 180000)
    await evaluate(`
        bootstrap.Modal.getOrCreateInstance(document.getElementById("settings-modal")).show()
        const select = document.querySelector("#settings-form select[name=download-source]")
        select.value = "postpass"
        select.dispatchEvent(new Event("change"))
        if (document.querySelector("#settings-form [data-source=postpass]").classList.contains("d-none")) throw new Error("the Postpass endpoint field is hidden")
        document.querySelector("#settings-form button[type=submit]").click()
    `)
    await waitFor("Postpass turned on in Settings", `localStorage.getItem("humpty.downloadSource") === "postpass" && !document.querySelector("#settings-modal.show")`, 10000)
}

await send("Page.navigate", { url: `http://127.0.0.1:${serverPort}/?relation=${relationId}&load=1` })

await waitFor("relation loaded, editor shown", visible("#view-edit"), 180000)
await waitFor("route calculated, warnings rendered or finish button shown", `${visible("#view-edit .btn-next")} || document.querySelectorAll("#edit-warnings .warning").length > 0`, 60000)

await waitFor("map layers set up", `(async () => (await import("/static/js/mapView.js")).shownCounts().ready)()`, 30000)

const summary = await evaluate(`(async () => JSON.stringify({
    tags: [...document.querySelectorAll("#edit-tags tr")].map((tr) => tr.innerText.replace(/\\s+/g, " ")),
    dataAge: document.getElementById("edit-data-age").innerText,
    warnings: [...document.querySelectorAll("#edit-warnings .warning-message")].map((e) => e.innerText),
    canFinish: ${visible("#view-edit .btn-next")},
    stopMarkers: (await import("/static/js/mapView.js")).shownCounts().stops,
    mapReady: (await import("/static/js/mapView.js")).shownCounts().ready,
    pinImages: (await import("/static/js/mapView.js")).shownCounts().pinImages,
    pinImagesExpected: (await import("/static/js/mapView.js")).shownCounts().pinImagesExpected,
    engineStatus: document.getElementById("engine-status").innerText,
}))()`)
console.log(`     ${summary}`)
const state = JSON.parse(summary)
if (state.stopMarkers === 0) await fail("no stop markers on the map")
if (!state.mapReady) await fail("the map layers were not set up")
if (state.pinImages !== state.pinImagesExpected) await fail(`only ${state.pinImages} of the ${state.pinImagesExpected} pin images loaded`)
if (usePostpass !== state.dataAge.includes("Postpass"))
    await fail(`expected data from ${usePostpass ? "Postpass" : "Overpass"}, the page says "${state.dataAge}"`)

if (screenshotPath) {
    await sleep(1500) // let map tiles arrive
    const shot = await send("Page.captureScreenshot", { format: "png" })
    writeFileSync(screenshotPath, Buffer.from(shot.result.data, "base64"))
    console.log(`     screenshot saved`)
}

if (state.canFinish) {
    await evaluate(`document.querySelector("#view-edit .btn-next").click()`)
    await waitFor("summary shown", `${visible("#view-submit")} && document.querySelectorAll("#route-summary .route-summary-item").length > 0`, 10000)

    // capture the generated file instead of saving it
    await evaluate(`
        window.__osc = null
        URL.createObjectURL = (blob) => { blob.text().then((text) => { window.__osc = text }); return "blob:captured" }
        HTMLAnchorElement.prototype.click = function () {}
        document.querySelector("#view-submit .btn-download").click()
    `)
    await waitFor("osmChange file built", `window.__osc !== null`, 60000)
    const osc = await evaluate(`window.__osc`)
    if (!osc.includes("<osmChange") || !osc.includes(`<relation id="${relationId}"`))
        await fail("the generated file is not an osmChange for this relation")
    console.log(`     ${osc.length} characters, ${(osc.match(/<member /g) ?? []).length} members`)

    const uploadLabel = await evaluate(`document.querySelector(".upload-label").innerText`)
    console.log(`     upload button: "${uploadLabel}"`)
} else {
    console.log("     route has blocking warnings; summary and download not exercised")
}

if (pageErrors.length > 0) await fail(`uncaught errors on the page:\n${pageErrors.join("\n")}`)

console.log("smoke test passed")
await cleanup()
process.exit(0)

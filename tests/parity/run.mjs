// Runs the scenarios through the engine.
//
//   node tests/parity/run.mjs record              query live servers and store fixtures
//   node tests/parity/run.mjs replay [out.json]   replay the fixtures, write the results
//   node tests/parity/run.mjs compare a.json b.json
//
// "replay" also takes --inputs file.json, to write the request of every step.
// When recording, Overpass endpoints come from OVERPASS_URL (or
// OVERPASS_PRIMARY_URL) and OVERPASS_SECONDARY_URL, then from .overpass-url and
// .overpass-secondary-url in the repository root, then public servers. They may
// be private and are never printed.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createEngine } from "../../static/js/engine/engine.js"
import { fetchTransport } from "../../static/js/engine/net.js"
import { RELATIONS, ROOT, firstDifference, loadFixture, normalize, recordTransport, replayTransport, runRelation, saveFixture } from "./scenarios.mjs"

const PUBLIC_OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]

const readTrimmed = (path) => {
    try {
        return readFileSync(path, "utf8").trim() || null
    } catch {
        return null
    }
}

const overpassUrls = () =>
    [
        process.env.OVERPASS_URL || process.env.OVERPASS_PRIMARY_URL || readTrimmed(join(ROOT, ".overpass-url")),
        process.env.OVERPASS_SECONDARY_URL || readTrimmed(join(ROOT, ".overpass-secondary-url")),
        ...PUBLIC_OVERPASS,
    ].filter(Boolean)

export const runAll = async (mode) => {
    const results = {}
    const inputs = {}
    for (const [relationId, description] of RELATIONS) {
        const fixture = mode === "record" ? {} : loadFixture(relationId)
        const engine = createEngine({ transport: mode === "record" ? recordTransport(fixture, fetchTransport) : replayTransport(fixture) })
        if (mode === "record") await engine.call("configure", { overpassUrls: overpassUrls() })

        const run = await runRelation(engine, relationId)
        results[relationId] = run.results
        inputs[relationId] = run.inputs

        if (mode === "record") {
            saveFixture(relationId, fixture)
            console.error(`recorded ${relationId} (${description}): ${Object.keys(fixture).length} responses`)
        }
    }
    return { results, inputs }
}

export const compare = (first, second, floatTolerance = 1e-9) => {
    let failures = 0
    for (const [relationId, description] of RELATIONS) {
        const a = first[relationId] ?? {}
        const b = second[relationId] ?? {}
        for (const name of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            const diff = firstDifference(normalize(name, a[name]), normalize(name, b[name]), name, floatTolerance)
            const note = !diff && a[name]?.error ? `  (both fail: ${a[name].error.slice(0, 70)})` : ""
            console.log(`${diff ? "DIFF" : "ok  "} ${relationId} ${description.padEnd(28)} ${name.padEnd(11)}${note}`)
            if (diff) {
                failures += 1
                console.log(`       ${diff}`)
            }
        }
    }
    console.log(`\n${failures} difference(s)`)
    return failures
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop())) {
    const [mode, ...rest] = process.argv.slice(2)
    const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))

    if (mode === "compare") process.exit(compare(readJson(rest[0]), readJson(rest[1])) ? 1 : 0)
    else if (mode === "record" || mode === "replay") {
        const inputsAt = rest.indexOf("--inputs")
        const inputsPath = inputsAt === -1 ? null : rest.splice(inputsAt, 2)[1]
        const { results, inputs } = await runAll(mode)
        if (rest[0]) writeFileSync(rest[0], JSON.stringify(results))
        if (inputsPath) writeFileSync(inputsPath, JSON.stringify(inputs))
    } else {
        console.error("usage: run.mjs record | replay [out.json] [--inputs file.json] | compare a.json b.json")
        process.exit(2)
    }
}

// The end-to-end scenarios: a handful of real routes, run through the engine
// with recorded network traffic (tests/fixtures, see run.mjs).
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync, gzipSync } from "node:zlib"


export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..")
export const FIXTURES = join(ROOT, "tests/fixtures")

// PTv2 routes used as test data: [relation id, description]
export const RELATIONS = [
    [6752443, "bus, Seattle"],
    [6833791, "bus, Seattle, short"],
    [5145486, "bus, Seattle, long"],
    [1621889, "bus, Krakow"],
    [4748655, "tram, Seattle"],
    [4566679, "tram, Portland, roundtrip"],
]

// --- fixtures: { request key: response text } ---

export const overpassKey = (query) => `overpass:${createHash("sha256").update(query).digest("hex")}`

const osmKey = (method, url) => {
    const { pathname, searchParams } = new URL(url)
    const parts = [...searchParams].map(([k, v]) => [k, v.split(",").sort().join(",")]).sort((a, b) => (a[0] < b[0] ? -1 : 1))
    return `osm:${method} ${pathname.replace(/^\/api/, "")}?${parts.map(([k, v]) => `${k}=${v}`).join("&")}`
}

export const requestKey = (method, url, body) => {
    if (body?.startsWith("data=")) return overpassKey(new URLSearchParams(body).get("data"))
    return osmKey(method, url)
}

export const fixturePath = (relationId) => join(FIXTURES, `${relationId}.json.gz`)
export const haveFixtures = () => RELATIONS.every(([relationId]) => existsSync(fixturePath(relationId)))
export const loadFixture = (relationId) => JSON.parse(gunzipSync(readFileSync(fixturePath(relationId))).toString("utf8"))

export const saveFixture = (relationId, data) => {
    mkdirSync(FIXTURES, { recursive: true })
    const sorted = Object.fromEntries(Object.entries(data).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
    writeFileSync(fixturePath(relationId), gzipSync(JSON.stringify(sorted), { level: 9 }))
}

export const replayTransport = (fixture) => async (method, url, body) => {
    const key = requestKey(method, url, body)
    if (!(key in fixture)) throw new Error(`No recorded response for ${key.slice(0, 80)}`)
    return { status: 200, text: fixture[key] }
}

export const recordTransport = (fixture, live) => async (method, url, body, headers, timeout) => {
    const response = await live(method, url, body, headers, timeout)
    if (response.status === 200) fixture[requestKey(method, url, body)] = response.text
    return response
}

// --- scenario steps ---

// The route calculation request, built the way the page does (waysRoute.js).
export const calcInput = (relationId, queryResult, { deselect = new Set(), stopWay = null } = {}) => {
    const allWays = Object.values(queryResult.ways).map((way) => (deselect.has(way.id) ? { ...way, member: false } : way))

    const ways = {}
    const memberPrefixes = new Set()
    for (const way of allWays) {
        if (!way.member) continue
        ways[way.id] = way
        if (way.id.includes("_")) memberPrefixes.add(way.id.split("_")[0])
    }
    for (const way of allWays) {
        if (way.member) continue
        if (way.id.includes("_") && memberPrefixes.has(way.id.split("_")[0])) ways[way.id] = way
    }

    const startId = queryResult.startWay.id
    const stopId = stopWay ?? queryResult.stopWay.id
    ways[startId] ??= allWays.find((way) => way.id === startId)
    ways[stopId] ??= allWays.find((way) => way.id === stopId)

    return {
        relationId: relationId,
        startWay: startId,
        stopWay: stopId,
        ways: ways,
        busStops: queryResult.busStops.filter((c) => c.platform?.member || c.stop?.member),
        tags: queryResult.tags,
    }
}

// Shortens the route so that it ends part-way along an OSM way. Returns
// [new stop way id, way ids to deselect]. The generated change then has to
// split that way and update the other relations it belongs to.
export const pickTruncation = (calcResult) => {
    const path = calcResult.ways.map((w) => w.way.id)
    for (let k = Math.floor((path.length * 2) / 3); k < path.length - 1; k++) {
        const current = path[k]
        const following = path[k + 1]
        if (!current.includes("_") || current.split("_")[0] !== following.split("_")[0]) continue
        const kept = new Set(path.slice(0, k + 1))
        const dropped = new Set(path.slice(k + 1).filter((id) => !kept.has(id)))
        if (dropped.has(following)) return [current, dropped]
    }
    return null
}

export const pickMergeTargets = (queryResult) => {
    const ids = Object.keys(queryResult.downloadTriggers).sort()
    return ids.length > 0 ? queryResult.downloadTriggers[ids[0]] : null
}

// Runs every step for one relation. -> { results: { step: result }, inputs: { step: request } }
export const runRelation = async (engine, relationId) => {
    const results = {}
    const inputs = {}
    const call = async (name, method, model) => {
        inputs[name] = model
        const envelope = await engine.dispatch(method, model)
        results[name] = envelope.ok ? envelope.result : { error: `${envelope.error.status}: ${envelope.error.detail}` }
        return results[name]
    }
    const failed = (result) => typeof result === "object" && "error" in result

    const q = await call("query", "query", { relationId })
    if (failed(q)) return { results, inputs }

    const calc = await call("calc", "calc_route", calcInput(relationId, q))
    if (!failed(calc)) await call("osc", "download_osm_change", { relationId, route: calc, tags: q.tags })

    const truncation = failed(calc) ? null : pickTruncation(calc)
    if (truncation) {
        const [stopWay, deselect] = truncation
        const split = await call("calc_split", "calc_route", calcInput(relationId, q, { deselect, stopWay }))
        if (!failed(split)) await call("osc_split", "download_osm_change", { relationId, route: split, tags: q.tags })
    }

    const targets = pickMergeTargets(q)
    if (targets) await call("merge", "query", { relationId, downloadHistory: q.downloadHistory, downloadTargets: targets })

    return { results, inputs }
}

// --- comparing results ---

const sortConnected = (way) => ({ ...way, connectedTo: [...way.connectedTo].sort() })
const byXY = (a, b) => a.x - b.x || a.y - b.y
const stopKey = (c) => [c.platform?.type ?? "", c.platform?.id ?? "", c.stop?.type ?? "", c.stop?.id ?? ""].join("\n")

// Removes the differences that are expected from one run to the next: random
// ids, and the order of things that have none.
export const normalize = (name, value) => {
    if (value === null || value === undefined) return value
    if (typeof value === "object" && "error" in value && Object.keys(value).length === 1) return value
    if (name.startsWith("query") || name.startsWith("merge")) {
        return {
            ...value,
            // not in the original application's response
            dataSource: undefined,
            overpassTimestamp: undefined,
            relationVersion: undefined,
            downloadHistory: { history: value.downloadHistory.history.map((cells) => [...cells].sort(byXY)) },
            busStops: [...value.busStops].sort((a, b) => (stopKey(a) < stopKey(b) ? -1 : stopKey(a) > stopKey(b) ? 1 : 0)),
            ways: Object.fromEntries(Object.entries(value.ways).map(([k, w]) => [k, sortConnected(w)])),
            startWay: sortConnected(value.startWay),
            stopWay: sortConnected(value.stopWay),
            downloadTriggers: Object.fromEntries(Object.entries(value.downloadTriggers).map(([k, v]) => [k, [...v].sort(byXY)])),
        }
    }
    if (name.startsWith("calc")) {
        return {
            ...value,
            ways: value.ways.map((w) => ({ ...w, way: sortConnected(w.way) })),
            extraWaysToUpdate: value.extraWaysToUpdate.map(sortConnected),
            warnings: value.warnings.map((w) => ({ ...w, extra: [...w.extra].sort() })),
        }
    }
    if (name.startsWith("osc")) return value.replace(/generator="[^"]*"/, 'generator="X"')
    return value
}

// Describes the first difference between two JSON values, or returns null.
// floatTolerance is relative.
export const firstDifference = (a, b, path = "", floatTolerance = 0) => {
    if (typeof a === "number" && typeof b === "number") {
        if (a === b || Math.abs(a - b) <= floatTolerance * Math.max(Math.abs(a), Math.abs(b), 1)) return null
        return `${path}: ${a} != ${b}`
    }
    const kind = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v)
    if (kind(a) !== kind(b)) return `${path}: ${kind(a)} != ${kind(b)}`
    if (kind(a) === "array") {
        if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`
        for (let i = 0; i < a.length; i++) {
            const diff = firstDifference(a[i], b[i], `${path}[${i}]`, floatTolerance)
            if (diff) return diff
        }
        return null
    }
    if (kind(a) === "object") {
        for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            if (!(key in a) || !(key in b)) return `${path}.${key}: only in ${key in a ? "the first" : "the second"}`
            const diff = firstDifference(a[key], b[key], `${path}.${key}`, floatTolerance)
            if (diff) return diff
        }
        return null
    }
    return a === b ? null : `${path}: ${JSON.stringify(a)?.slice(0, 120)} != ${JSON.stringify(b)?.slice(0, 120)}`
}



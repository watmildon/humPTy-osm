// The engine: everything the editor does that is not user interface. It has no
// dependency on the browser beyond fetch(), so it also runs under Node.
//
//   const engine = createEngine()
//   await engine.call("configure", { overpassUrls: [...] })
//   const relation = await engine.call("query", { relationId: 123 })
//
// Methods (see each function below): configure, routes_in_view, query,
// calc_route, download_osm_change, upload_osm. They take and return plain JSON-compatible
// data. calc_route can be stopped: pass { signal } (of an AbortController) as
// the third argument of call() or dispatch(). Failures are thrown as ApiError, HttpStatusError or NetworkError;
// dispatch() turns them into messages for the user instead.
import {
    ERROR_OVERPASS_RATE_LIMITED,
    ERROR_OVERPASS_UNAVAILABLE,
    ERROR_OVERPASS_UNREACHABLE,
    ERROR_POSTPASS_REJECTED,
    ERROR_POSTPASS_UNAVAILABLE,
    ERROR_POSTPASS_UNREACHABLE,
    ERROR_ROUTE_CANCELLED,
} from "./codes.js"
import { CREATED_BY } from "./config.js"
import { ApiError, AssertionError, HttpStatusError, NetworkError, assert } from "./errors.js"
import { fetchTransport, makeRequest } from "./net.js"
import { OpenStreetMap } from "./openstreetmap.js"
import { Overpass, lengthAndMidpoint, makeSession } from "./overpass.js"
import { Postpass } from "./postpass.js"
import { buildMembers, buildOsmChange, getRelationMembers } from "./relationBuilder.js"
import { finalizeRoute, searchRoute } from "./route.js"
import { checkedBox, summarizeRoutes } from "./routesInBox.js"
import { assignMembers } from "./stops.js"
import { TtlCache } from "./ttlCache.js"
import { checkForIssues } from "./warnings.js"

// "bus" or "tram" for a PTv2 route relation that can be edited, otherwise null.
export const getRouteType = (tags) => {
    if (tags["public_transport:version"] !== "2") return null
    const type = tags.type
    if (!["route", "disused:route", "was:route"].includes(type)) return null
    const specifier = tags[type]
    if (specifier === "trolleybus") return "bus"
    return specifier === "bus" || specifier === "tram" ? specifier : null
}

// The first and the last way of the relation that were downloaded, as the
// start and end of the route.
export const findStartStopWays = (ways, idMap, relation) => {
    const memberIds = relation.members.filter((m) => m.type === "way" && ["", "forward", "backward", "route"].includes(m.role)).map((m) => m.ref)
    assert(memberIds.length > 0, "Relation has no way members")

    // of the way's pieces: one at an end of the route
    const endpointId = (wayId) => {
        const pieceIds = idMap.get(wayId) ?? []
        if (pieceIds.length === 0) return null
        if (pieceIds.length === 1) return pieceIds[0]

        for (const pieceId of [pieceIds[0], pieceIds.at(-1)])
            if (ways.get(pieceId).connectedTo.filter((id) => ways.get(id).member).length <= 1) return pieceId

        return pieceIds[pieceIds.length >> 1]
    }

    let startId = null
    for (const id of memberIds) if ((startId = endpointId(id)) !== null) break
    let stopId = null
    for (const id of [...memberIds].reverse()) if ((stopId = endpointId(id)) !== null) break

    startId ??= stopId ?? ways.keys().next().value
    stopId ??= startId

    return [ways.get(startId), ways.get(stopId)]
}

export const makeComment = (relationId, tags) => {
    const name = tags.name ?? ""
    let ref = tags.ref ?? ""

    // only include ref if it's not already in the name
    if (ref && name.includes(ref)) ref = ""

    if (name && ref) return `Updated route: ${ref} ${name}, #${relationId}`
    if (name || ref) return `Updated route: ${name || ref}, #${relationId}`
    return `Updated route #${relationId}`
}

// -> [detail, code]: what went wrong, in words that can be shown to the user,
// and which error it is (see codes.js). What to do about it in the page is
// for the page to say.
const describeHttpError = (e) => {
    if (e.service === "Overpass") {
        if (e.statusCode === 429) return ["The Overpass server is rate limiting requests (429). Wait a minute and try again.", ERROR_OVERPASS_RATE_LIMITED]
        if (e.statusCode >= 500 || e.statusCode === 408)
            return [`The Overpass server is overloaded or unavailable (${e.statusCode}). Try again later.`, ERROR_OVERPASS_UNAVAILABLE]
        return [`The Overpass server rejected the request (${e.statusCode}).`, null]
    }
    if (e.service === "Postpass") {
        if (e.statusCode === 400) {
            // the database's own message; the server sometimes sends it twice
            const lines = new Set(
                e.text
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean),
            )
            const reason = [...lines].join(" ").slice(0, 300)
            return [`The Postpass server rejected the query (400).${reason ? ` ${reason}.` : ""} Try again later.`, ERROR_POSTPASS_REJECTED]
        }
        return [`The Postpass server is overloaded or unavailable (${e.statusCode}). Try again later.`, ERROR_POSTPASS_UNAVAILABLE]
    }
    const detail = e.text.trim().slice(0, 500)
    return [`${e.service} responded with status ${e.statusCode}.${detail ? ` ${detail}` : ""}`, null]
}

const describeNetworkError = (e) => {
    let message = `Could not reach ${e.service} (${e.reason}). Check your connection.`
    if (e.service === "Overpass")
        message +=
            " If you set a custom Overpass endpoint, check the URL, that it allows cross-origin requests," +
            " and that it is served over https when this page is."
    if (e.service === "Postpass") message += " If you set a custom Postpass endpoint, check the URL and that it allows cross-origin requests."

    const code = { Overpass: ERROR_OVERPASS_UNREACHABLE, Postpass: ERROR_POSTPASS_UNREACHABLE }[e.service] ?? null
    return [message, code]
}

// The error as { status, detail }, with a detail that can be shown to the
// user. Errors that the caller may want to tell apart also have a code (see
// codes.js); the others have no such property. An error about one object of
// OpenStreetMap names it in `element`, as { type, id }.
export const describeError = (error) => {
    const described = (status, detail, code) => (code ? { status, detail, code } : { status, detail })

    if (error instanceof ApiError) return { ...described(error.status, error.detail, error.code), ...(error.element && { element: error.element }) }
    if (error instanceof HttpStatusError) return described(error.statusCode, ...describeHttpError(error))
    if (error instanceof NetworkError) return described(0, ...describeNetworkError(error))
    if (error instanceof AssertionError) return described(400, error.message)
    return described(500, `${error?.name ?? "Error"}: ${error?.message ?? error}`)
}

// The search for the route, right here. It cannot be stopped while it runs.
const searchHere = ({ ways, startWayId, stopWayId, collections }) => searchRoute(ways, startWayId, stopWayId, collections)

// transport: see net.js (default: fetch). log: receives progress messages.
// routeSearch: ({ ways, startWayId, stopWayId, collections }, signal) -> what
// searchRoute returns (see route.js), or a promise of it. For running the
// search somewhere it can be stopped; it should reject once the signal aborts.
export const createEngine = ({ transport = fetchTransport, log = () => {}, routeSearch = searchHere } = {}) => {
    const request = makeRequest(transport)
    const elementCache = new TtlCache({ maxsize: 1024, ttl: 60 })
    const osm = new OpenStreetMap(request, { cache: elementCache })
    const overpass = new Overpass(request, { log })
    const postpass = new Postpass(request, osm, { log })
    const settings = { website: "", usePostpass: false }

    // where map data is downloaded from: the "Download from" choice in Settings
    const source = () => (settings.usePostpass ? postpass : overpass)

    const clearCaches = () => {
        elementCache.clear()
        overpass.clearCaches()
        postpass.clearCaches()
    }

    const timed = async (message, work) => {
        const started = performance.now()
        try {
            return await work()
        } finally {
            log(`${message} took ${((performance.now() - started) / 1000).toFixed(3)}s`)
        }
    }

    // { overpassUrls?, usePostpass?, postpassUrl?, website? }
    const configure = async (model) => {
        const previousUrls = overpass.urls.join("\n")
        overpass.setUrls(model.overpassUrls)
        const previousPostpassUrl = postpass.url
        postpass.setUrl(model.postpassUrl)
        const usePostpass = Boolean(model.usePostpass)

        if (overpass.urls.join("\n") !== previousUrls || usePostpass !== settings.usePostpass || postpass.url !== previousPostpassUrl) clearCaches()

        settings.usePostpass = usePostpass
        settings.website = model.website || ""
        return { overpassEndpoints: overpass.urls.length, dataSource: source().name, createdBy: CREATED_BY }
    }

    // The routes that can be opened, in a part of the map:
    // { bounds: { minlat, minlon, maxlat, maxlon } }, no larger than
    // ROUTES_IN_BOX_MAX_SIDE either way.
    // -> { routes, masters, truncated, dataSource } (see summarizeRoutes)
    const routes_in_view = async (model) => {
        const bb = checkedBox(model.bounds)
        log("Searching for routes")
        const found = await timed("Searching for routes", () => source().queryRoutesInBox(bb))
        const editable = found.routes.filter((route) => getRouteType(route.tags) !== null)
        return { ...summarizeRoutes(editable, found.masters), truncated: found.truncated, dataSource: source().name }
    }

    // Loads a relation and the map around it: { relationId }. To download more
    // map cells for a loaded relation: { relationId, downloadHistory, downloadTargets },
    // and reload: true to download everything in the history again.
    const query = async (model) => {
        const relationId = Number(model.relationId)
        const reload = Boolean(model.reload)
        log(`Querying relation (${relationId})`)

        let downloadHistory = null
        let downloadTargets = null
        if (model.downloadHistory != null) {
            assert(model.downloadTargets != null)
            downloadHistory = model.downloadHistory
            downloadTargets = model.downloadTargets
            if (reload) downloadHistory = { session: makeSession(), history: [downloadHistory.history.flat()] }
        }

        let relation
        try {
            relation = await osm.getRelation(relationId)
        } catch (error) {
            if (error instanceof HttpStatusError && error.statusCode === 404) throw new ApiError(404, "Relation not found")
            if (error instanceof HttpStatusError && error.statusCode === 410) throw new ApiError(410, "Relation has been deleted")
            throw error
        }

        const tags = relation.tags ?? {}
        const routeType = getRouteType(tags)
        if (routeType === null) throw new ApiError(400, "Relation must be a PTv2 bus/tram/trolleybus route")

        const data = await timed("Querying relation data", () => source().queryRelation(relationId, downloadHistory, downloadTargets, routeType))

        const [startWay, stopWay] = findStartStopWays(data.ways, data.idMap, relation)

        return {
            fetchMerge: data.downloadHistory.history.length > 1 || reload,
            nameOrRef: (tags.name ?? tags.ref ?? "").trim(),
            bounds: data.bounds,
            downloadHistory: data.downloadHistory,
            downloadTriggers: data.downloadTriggers,
            tags: tags,
            startWay: startWay,
            stopWay: stopWay,
            ways: Object.fromEntries(data.ways),
            busStops: assignMembers(data.stopCollections, relation),
            // lets the page warn about stale data
            overpassTimestamp: source().lastTimestamp,
            dataSource: source().name,
            // saved drafts record it, so the page can tell when the relation
            // was changed on OpenStreetMap after a draft
            relationVersion: relation.version ?? null,
        }
    }

    // Calculates the route through the member ways:
    // { relationId, startWay, stopWay, ways: { id: way }, busStops: [collection], tags }
    // ways holds the members and the other pieces of their ways; busStops the
    // member stops. Returns the route, with members and warnings.
    // signal: aborting it stops the calculation, which then fails with
    // ERROR_ROUTE_CANCELLED.
    const calc_route = async (model, { signal = null } = {}) => {
        const stopIfCancelled = () => {
            if (signal?.aborted) throw new ApiError(499, "Route calculation was cancelled", ERROR_ROUTE_CANCELLED)
        }

        const relationId = Number(model.relationId)
        const startWayId = String(model.startWay)
        const stopWayId = String(model.stopWay)
        log(`Calculating route (${relationId})`)

        const members = new Map()
        const nonMembers = []
        // ways may also be a Map or a list of entries, which keep their order
        const entries = model.ways instanceof Map || Array.isArray(model.ways) ? [...model.ways] : Object.entries(model.ways)
        for (let [id, way] of entries) {
            assert(String(id) === way.id, "Way ids must match")
            if (way.length == null || way.midpoint == null) {
                const [length, midpoint] = lengthAndMidpoint(way.latLngs)
                way = { ...way, length, midpoint }
            }
            if (way.member) members.set(way.id, way)
            else nonMembers.push(way)
        }
        assert(entries.some(([id]) => String(id) === startWayId), "Start way not in ways")
        assert(entries.some(([id]) => String(id) === stopWayId), "Stop way not in ways")
        assert(members.size > 0, "No ways are members of the relation")

        const collections = model.busStops
        assert(
            collections.every((c) => !c.platform || c.platform.member),
            "All bus platforms must be members of the relation",
        )
        assert(
            collections.every((c) => !c.stop || c.stop.member),
            "All bus stops must be members of the relation",
        )

        const relationMembers = getRelationMembers(await osm.getRelation(relationId))

        stopIfCancelled()

        let found
        try {
            found = await timed("Searching for the route", async () => routeSearch({ ways: members, startWayId, stopWayId, collections }, signal))
        } catch (error) {
            stopIfCancelled()
            throw error
        }
        stopIfCancelled()

        const route = finalizeRoute(found, members, collections, model.tags)

        // the remaining pieces of split ways, which are not members of the route
        route.extraWaysToUpdate = nonMembers
        route.members = buildMembers(route, relationMembers)
        route.warnings = checkForIssues(route, members, stopWayId, collections, relationMembers)
        return route
    }

    // The change as an osmChange (.osc) document: { relationId, route, relationVersion? }
    // relationVersion: the version that query gave when the relation was
    // loaded. The change is refused when the relation has another one by now.
    const download_osm_change = async (model) => {
        const relationId = Number(model.relationId)
        log(`Downloading OSM change (${relationId})`)
        return timed("Building OSM change", () => buildOsmChange(relationId, model.route, false, source(), osm, model.relationVersion))
    }

    // Uploads the change to OpenStreetMap: { relationId, route, tags, accessToken, relationVersion? }
    // -> { ok, error_code, error_message, changeset_id }
    const upload_osm = async (model) => {
        const relationId = Number(model.relationId)
        if (!model.accessToken) throw new ApiError(401, "You need to sign in with OpenStreetMap to upload")
        log(`Uploading OSM change (${relationId})`)

        const osmChange = await timed("Building OSM change", () => buildOsmChange(relationId, model.route, true, source(), osm, model.relationVersion))

        const userOsm = new OpenStreetMap(request, { accessToken: model.accessToken })
        let user
        try {
            user = await userOsm.getAuthorizedUser()
        } catch (error) {
            if (error instanceof HttpStatusError && (error.statusCode === 401 || error.statusCode === 403))
                throw new ApiError(401, "Your OpenStreetMap sign-in is no longer valid. Sign in again.")
            throw error
        }

        const result = await userOsm.uploadOsmChange(osmChange, {
            changesets_count: user.changesets.count + 1,
            comment: makeComment(relationId, model.tags),
            created_by: CREATED_BY,
            host: settings.website,
        })
        log(result.ok ? `Changeset upload success: #${result.changeset_id}` : `Changeset upload failure: ${result.error_code}`)
        return result
    }

    const methods = { configure, routes_in_view, query, calc_route, download_osm_change, upload_osm }

    // options: { signal } for calc_route
    const call = (method, model, options) => {
        if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method: ${method}`)
        return methods[method](model, options)
    }

    // Like call(), but never throws:
    // -> { ok: true, result } or { ok: false, error: { status, detail, code? } }
    const dispatch = async (method, model, options) => {
        try {
            return { ok: true, result: await call(method, model, options) }
        } catch (error) {
            if (!(error instanceof ApiError || error instanceof HttpStatusError || error instanceof NetworkError)) console.error(error)
            return { ok: false, error: describeError(error) }
        }
    }

    return { call, dispatch, clearCaches, source }
}

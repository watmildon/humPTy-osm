// Postpass as the download source, in place of Overpass.
//
// Postpass (https://github.com/woodpeck/postpass) answers SQL queries against an
// osm2pgsql database. It lags behind OpenStreetMap by a few minutes and keeps no
// object versions, so it is only asked *which* objects are of interest. The
// objects themselves are then downloaded from the OpenStreetMap API, and filtered
// again on their current tags. What comes out has the same shape as the Overpass
// result, so everything after the download is shared with overpass.js.
//
// Known differences from the Overpass download:
// - Objects created after the Postpass timestamp are missing until it catches up.
// - A stop area is found through its members that are tagged as public transport
//   or railway objects. One with no such node or way inside the downloaded area
//   is not found.
// - Roads mapped as areas are not looked up; isRoutable() rejects them anyway.
import { DEFAULT_POSTPASS_API_INTERPRETER } from "./config.js"
import { ApiError, HttpStatusError } from "./errors.js"
import { batches, gatherLimited } from "./openstreetmap.js"
import { NON_ROUTABLE_SERVICE, Overpass, ROUTABLE_HIGHWAY, ROUTABLE_HIGHWAY_DESIGNATED, collectParents, isRoutable, parseParentsXml } from "./overpass.js"
import { TtlCache } from "./ttlCache.js"

const SERVICE = "Postpass"
const TYPES = { N: "node", W: "way", R: "relation" }

// Tags that put an object on the list of possible stops and platforms. This is
// deliberately wider than what is shown: the exact rules are applied to the
// current tags in isStop(), and the wider set also leads to the stop areas.
const STOP_CANDIDATE_TAGS = [
    ["public_transport", "platform"],
    ["public_transport", "stop_position"],
    ["highway", "bus_stop"],
    ["highway", "platform"],
    ["railway", "platform"],
    ["railway", "tram_stop"],
]
const BUS_ACCESS_KEYS = ["bus", "psv", "bus:conditional"]
// Any of these keys makes an object a possible member of a stop area.
const STOP_AREA_MEMBER_KEYS = ["public_transport", "railway", "disused:public_transport", "disused:railway"]

const sqlList = (values) =>
    [...values]
        .sort()
        .map((v) => `'${v.replaceAll("'", "''")}'`)
        .join(",")

const sqlArea = (bbs) =>
    `(${bbs
        .map(
            (bb) =>
                `ST_Intersects(geom,ST_MakeEnvelope(${bb.minlon.toFixed(7)},${bb.minlat.toFixed(7)},${bb.maxlon.toFixed(7)},${bb.maxlat.toFixed(7)},4326))`,
        )
        .join(" OR ")})`

const sqlTagEquals = ([k, v]) => `tags @> '${JSON.stringify({ [k]: v })}'`

// Ids of the ways that can carry the route. A superset of isRoutable().
export const buildRoadsSql = (cellBbs, routeType) => {
    let tags
    if (routeType === "bus") {
        const designated = `tags ?| ARRAY[${sqlList(BUS_ACCESS_KEYS)}]`
        tags =
            `(tags->>'highway' IN (${sqlList(ROUTABLE_HIGHWAY)})` +
            ` OR (tags->>'highway' IN (${sqlList(ROUTABLE_HIGHWAY_DESIGNATED)}) AND ${designated}))` +
            " AND NOT tags ? 'footway'" +
            ` AND (COALESCE(tags->>'service','') NOT IN (${sqlList(NON_ROUTABLE_SERVICE)}) OR ${designated})`
    } else if (routeType === "tram") tags = `tags @> '{"railway":"tram"}'`
    else throw new Error(`Unsupported route type '${routeType}'`)

    return `SELECT osm_id FROM postpass_line WHERE osm_type='W' AND ${tags} AND ${sqlArea(cellBbs)}`
}

// Ids of everything that may be a stop or a platform.
export const buildStopsSql = (cellBbsExpanded) =>
    `SELECT osm_type, osm_id FROM postpass_pointlinepolygon WHERE (${STOP_CANDIDATE_TAGS.map(sqlTagEquals).join(" OR ")}) AND ${sqlArea(cellBbsExpanded)}`

// The most stop areas one query returns for each member type, and the most
// boxes one query asks for (see below).
export const STOP_AREA_LIMIT = 1000
export const STOP_AREA_BOXES = 10
const STOP_AREA_MEMBER_TYPES = ["N", "W"]

// Ids of the stop_area relations with a member in the area: rows of
// { osm_id, via }, where via is the type of the member that led to it. A
// relation can be in the result more than once.
//
// Relations of this kind have no geometry in the database, so they are found
// through their members: anything in the area that looks like public
// transport. One branch per member type, with the ids as an array from a
// sub-select: this is the form for which the database uses its member indexes.
//
// The LIMIT is there for the server's scheduling. Postpass sorts queries into
// queues by the cost the database estimates, and the estimate for a search by
// member is far too high: without a limit this query, which takes a second,
// is queued with the slowest ones and can wait behind them until it times
// out. When a branch returns as many rows as the limit allows there may be
// more, and the area has to be asked for in parts (see _stopAreaIds). The
// estimate also grows with the number of boxes, so those are limited too.
export const buildStopAreasSql = (cellBbsExpanded) => {
    const tags = [`tags ?| ARRAY[${sqlList(STOP_AREA_MEMBER_KEYS)}]`, ...STOP_CANDIDATE_TAGS.map(sqlTagEquals)].join(" OR ")
    return (
        "WITH c AS (SELECT osm_type, osm_id FROM postpass_pointlinepolygon" +
        ` WHERE (${tags}) AND ${sqlArea(cellBbsExpanded)}) ` +
        STOP_AREA_MEMBER_TYPES.map(
            (memberType) =>
                `(SELECT id AS osm_id, '${memberType}' AS via FROM planet_osm_rels` +
                ` WHERE planet_osm_member_ids(members,'${memberType}'::character(1))` +
                ` && (SELECT array_agg(osm_id) FROM c WHERE osm_type='${memberType}')` +
                ` AND tags @> '{"public_transport":"stop_area"}'` +
                ` LIMIT ${STOP_AREA_LIMIT})`,
        ).join(" UNION ALL ")
    )
}

// The most routes, and the most route masters, one search returns.
export const ROUTES_LIMIT = 1000

// The PTv2 route relations with a member way in the box: rows of { id, tags }.
// Route relations have no geometry in the database either, so they are found
// through the roads and tram tracks in the box, as the stop areas are through
// their stops. The LIMIT is there for the same reason as above.
export const buildRoutesInBoxSql = (bb) =>
    "WITH w AS (SELECT osm_id FROM postpass_line" +
    ` WHERE osm_type='W' AND (tags ? 'highway' OR tags @> '{"railway":"tram"}') AND ${sqlArea([bb])}) ` +
    "SELECT id, tags FROM planet_osm_rels" +
    " WHERE planet_osm_member_ids(members,'W'::character(1)) && (SELECT array_agg(osm_id) FROM w)" +
    ` AND tags @> '{"public_transport:version":"2"}'` +
    " AND tags->>'type' IN ('route','disused:route','was:route')" +
    ` LIMIT ${ROUTES_LIMIT}`

// The route masters the given routes are members of: rows of { id, tags, routes },
// where routes is the ids of all the relations in the master. The database has
// no index for this, so it takes some seconds however few routes there are.
export const buildRouteMastersSql = (routeIds) =>
    "SELECT id, tags, planet_osm_member_ids(members,'R'::character(1)) AS routes FROM planet_osm_rels" +
    ` WHERE planet_osm_member_ids(members,'R'::character(1)) && ARRAY[${routeIds.map(Number).join(",")}]::bigint[]` +
    ` AND tags @> '{"type":"route_master"}'` +
    ` LIMIT ${ROUTES_LIMIT}`

// The two halves of a box, cut across its longer side.
const halveBox = (bb) => {
    if (bb.maxlon - bb.minlon >= bb.maxlat - bb.minlat) {
        const lon = (bb.minlon + bb.maxlon) / 2
        return [{ ...bb, maxlon: lon }, { ...bb, minlon: lon }]
    }
    const lat = (bb.minlat + bb.maxlat) / 2
    return [{ ...bb, maxlat: lat }, { ...bb, minlat: lat }]
}

// Below this size (in degrees; about 100 m) a box is not cut further.
const SMALLEST_BOX = 0.001

// The Overpass road filter and isRoutable(), on the way's current tags.
const isRoad = (way, routeType) => {
    const tags = way.tags ?? {}
    if (!way.nodes?.length) return false
    if (routeType === "bus") return "highway" in tags && !("footway" in tags) && isRoutable(tags, routeType)
    if (routeType === "tram") return tags.railway === "tram"
    throw new Error(`Unsupported route type '${routeType}'`)
}

// The Overpass stop and platform filters of buildQuery(), on the current tags.
const isStop = (element, routeType) => {
    const tags = element.tags ?? {}
    const isNode = element.type === "node"
    const publicTransport = tags.public_transport
    const named = "name" in tags
    const labelled = named || "ref" in tags

    if (routeType === "bus") {
        if (publicTransport === "platform") return (isNode && tags.highway === "bus_stop" && named) || (tags.highway === "platform" && labelled)
        return isNode && publicTransport === "stop_position" && named
    }
    if (routeType === "tram") {
        if (publicTransport === "platform") return (tags.railway === "platform" && labelled) || ("tram" in tags && named)
        return isNode && publicTransport === "stop_position" && tags.railway === "tram_stop" && named
    }
    throw new Error(`Unsupported route type '${routeType}'`)
}

const contains = (bbs, node) => bbs.some((bb) => bb.minlat <= node.lat && node.lat <= bb.maxlat && bb.minlon <= node.lon && node.lon <= bb.maxlon)

// 7 decimals, like every other coordinate in OpenStreetMap
const round7 = (x) => Number(x.toFixed(7))

// Center of the bounding box, as Overpass computes "out center"; null without nodes.
const center = (nodes) => {
    if (nodes.length === 0) return null
    const lats = nodes.map((n) => n.lat)
    const lons = nodes.map((n) => n.lon)
    return [round7((Math.min(...lats) + Math.max(...lats)) / 2), round7((Math.min(...lons) + Math.max(...lons)) / 2)]
}

const point = (element, lat, lon) => ({ type: element.type, id: element.id, lat, lon, tags: { ...element.tags } })

const ascending = (a, b) => a - b

export class Postpass extends Overpass {
    name = "Postpass"

    constructor(request, osm, options) {
        super(request, options)
        this.osm = osm
        this.url = DEFAULT_POSTPASS_API_INTERPRETER
        this.postpassCellsCache = new TtlCache({ maxsize: 1024, ttl: 7200 }) // 2 hours
    }

    clearCaches() {
        super.clearCaches()
        this.postpassCellsCache.clear()
    }

    setUrl(url) {
        url = (url ?? "").trim() || DEFAULT_POSTPASS_API_INTERPRETER
        if (!url.startsWith("https://") && !url.startsWith("http://")) throw new ApiError(400, "The Postpass URL must start with https:// or http://")
        this.url = url
    }

    async _sql(sql, timeout = 120) {
        // A form-encoded POST without extra headers is a "simple" cross-origin
        // request. The server does not answer preflight requests, so keep it so.
        const r = await this.request(SERVICE, "POST", this.url, { form: { data: sql, "options[geojson]": "false" }, timeout })
        r.raiseForStatus()
        let data
        try {
            data = r.json()
            if (!Array.isArray(data.result)) throw new Error("no result")
        } catch {
            throw new HttpStatusError(SERVICE, 502)
        }
        this.lastTimestamp = data.postpass_properties?.timestamp || null
        return data.result
    }

    async _queryRelationWayBounds(relationId) {
        // No index needed for this: the relation's own ways come from the OSM API.
        const elements = (await this.osm.getRelationFull(relationId)) ?? []
        const nodes = new Map(elements.filter((e) => e.type === "node").map((e) => [e.id, e]))
        const result = []
        for (const way of elements) {
            if (way.type !== "way") continue
            const wayNodes = (way.nodes ?? []).map((n) => nodes.get(n)).filter(Boolean)
            if (wayNodes.length === 0) continue
            result.push({
                type: "way",
                id: way.id,
                bounds: {
                    minlat: Math.min(...wayNodes.map((n) => n.lat)),
                    minlon: Math.min(...wayNodes.map((n) => n.lon)),
                    maxlat: Math.max(...wayNodes.map((n) => n.lat)),
                    maxlon: Math.max(...wayNodes.map((n) => n.lon)),
                },
            })
        }
        return result
    }

    _downloadCells(session, cellBbs, cellBbsExpanded, routeType) {
        const key = JSON.stringify([session, cellBbs, cellBbsExpanded, routeType])
        return this.postpassCellsCache.get(key, () => this._downloadCellsNow(cellBbs, cellBbsExpanded, routeType))
    }

    // Ids of the stop areas with a member in the boxes. When the answer may
    // have been cut off by the limit of the query, the boxes are asked for in
    // two parts, and so on.
    async _stopAreaIds(bbs) {
        if (bbs.length > STOP_AREA_BOXES) {
            const ids = new Set()
            for (let i = 0; i < bbs.length; i += STOP_AREA_BOXES)
                for (const id of await this._stopAreaIds(bbs.slice(i, i + STOP_AREA_BOXES))) ids.add(id)
            return ids
        }

        const rows = await this._sql(buildStopAreasSql(bbs))
        const ids = new Set(rows.map((row) => row.osm_id))

        const cutOff = STOP_AREA_MEMBER_TYPES.some((type) => rows.filter((row) => row.via === type).length >= STOP_AREA_LIMIT)
        if (!cutOff) return ids

        let parts
        if (bbs.length > 1) parts = [bbs.slice(0, Math.ceil(bbs.length / 2)), bbs.slice(Math.ceil(bbs.length / 2))]
        else if (Math.max(bbs[0].maxlon - bbs[0].minlon, bbs[0].maxlat - bbs[0].minlat) > SMALLEST_BOX) parts = halveBox(bbs[0]).map((bb) => [bb])
        else {
            this.log(`[POSTPASS] More than ${STOP_AREA_LIMIT} stop areas in one small box, some are left out`)
            return ids
        }

        for (const part of parts) for (const id of await this._stopAreaIds(part)) ids.add(id)
        return ids
    }

    async _downloadCellsNow(cellBbs, cellBbsExpanded, routeType) {
        const osm = this.osm

        // 1. Postpass: which objects? One query at a time, to go easy on the server.
        const roadIds = new Set((await this._sql(buildRoadsSql(cellBbs, routeType))).map((row) => row.osm_id))
        const candidateIds = { node: new Set(), way: new Set(), relation: new Set() }
        for (const row of await this._sql(buildStopsSql(cellBbsExpanded))) candidateIds[TYPES[row.osm_type]].add(row.osm_id)
        const stopAreaIds = await this._stopAreaIds(cellBbsExpanded)
        this.log(
            `[POSTPASS] ${roadIds.size} ways, ${candidateIds.node.size + candidateIds.way.size + candidateIds.relation.size} possible stops, ` +
                `${stopAreaIds.size} stop areas`,
        )

        // 2. OpenStreetMap API: the current version of each of them.
        const ways = await osm.fetchElements("ways", [...roadIds, ...candidateIds.way])
        const relations = await osm.fetchElements("relations", stopAreaIds)

        const stopAreas = [...relations.values()].filter((r) => r.tags?.public_transport === "stop_area").sort((a, b) => a.id - b.id)
        for (const relation of stopAreas) relation.members ??= []

        const platformRefs = { node: new Set(), way: new Set(), relation: new Set() }
        const stopRefs = new Set()
        for (const relation of stopAreas)
            for (const m of relation.members) {
                if (m.role === "platform") platformRefs[m.type]?.add(m.ref)
                if (m.role === "stop" && m.type === "node") stopRefs.add(m.ref)
            }

        const missingWays = [...platformRefs.way].filter((ref) => !ways.has(ref))
        if (missingWays.length > 0) for (const [id, way] of await osm.fetchElements("ways", missingWays)) ways.set(id, way)

        const roads = [...roadIds]
            .sort(ascending)
            .map((id) => ways.get(id))
            .filter((way) => way && isRoad(way, routeType))
        // ways that are shown as a point: possible platforms and stop area members
        const pointWays = [...new Set([...candidateIds.way, ...platformRefs.way])]
            .sort(ascending)
            .map((id) => ways.get(id))
            .filter(Boolean)

        const nodes = await osm.fetchElements("nodes", [
            ...roads.flatMap((way) => way.nodes),
            ...pointWays.flatMap((way) => way.nodes ?? []),
            ...candidateIds.node,
            ...platformRefs.node,
            ...stopRefs,
        ])

        // relations shown as a point (multipolygon platforms); rare, so one call each
        const pointRelationIds = [...new Set([...candidateIds.relation, ...platformRefs.relation])].sort(ascending)
        const fulls = await gatherLimited(pointRelationIds.map((id) => () => osm.getRelationFull(id)))

        // 3. The same lists as the Overpass query produces.
        const points = new Map()
        for (const node of nodes.values()) points.set(`node/${node.id}`, point(node, node.lat, node.lon))
        for (const way of pointWays) {
            const c = center((way.nodes ?? []).map((n) => nodes.get(n)).filter(Boolean))
            if (c !== null) points.set(`way/${way.id}`, point(way, ...c))
        }
        for (const [i, relationId] of pointRelationIds.entries()) {
            const full = fulls[i] ?? []
            const relation = full.find((e) => e.type === "relation" && e.id === relationId)
            const c = center(full.filter((e) => e.type === "node"))
            if (relation && c !== null) points.set(`relation/${relationId}`, point(relation, ...c))
        }

        const roadElements = []
        const roadNodeIds = new Set()
        for (const way of roads) {
            if (way.nodes.some((n) => !nodes.has(n))) {
                // a node was deleted between the two downloads: the way has changed since
                this.log(`[POSTPASS] Way ${way.id} changed during the download, skipping`)
                continue
            }
            roadElements.push({ type: "way", id: way.id, nodes: way.nodes, tags: way.tags })
            for (const n of way.nodes) roadNodeIds.add(n)
        }

        const nodeElements = [...roadNodeIds].map((n) => ({ type: "node", id: n, lat: nodes.get(n).lat, lon: nodes.get(n).lon }))
        const turnInPlaceElements = [...roadNodeIds]
            .filter((n) => nodes.get(n).tags?.highway === "turning_circle" && contains(cellBbs, nodes.get(n)))
            .map((n) => ({ ...points.get(`node/${n}`) }))

        // Each list gets its own copies: the stop area tags are merged into them later.
        const typeOrder = ["node", "relation", "way"] // by name, for a stable order
        const stopElements = typeOrder
            .flatMap((type) => [...candidateIds[type]].sort(ascending).map((id) => points.get(`${type}/${id}`)))
            .filter((p) => p && isStop(p, routeType) && (p.type !== "node" || contains(cellBbsExpanded, p)))
            .map((p) => ({ ...p }))
        const stopAreaPlatformElements = typeOrder
            .flatMap((type) => [...platformRefs[type]].sort(ascending).map((ref) => points.get(`${type}/${ref}`)))
            .filter(Boolean)
            .map((p) => ({ ...p }))
        const stopAreaStopElements = [...stopRefs]
            .sort(ascending)
            .map((ref) => points.get(`node/${ref}`))
            .filter(Boolean)
            .map((p) => ({ ...p }))

        return [roadElements, nodeElements, turnInPlaceElements, stopElements, stopAreas, stopAreaPlatformElements, stopAreaStopElements]
    }

    // The route relations in a box (see routesInBox.js), found through their ways.
    // The tags are those of the index, a few minutes old: enough for a list to
    // pick from. A relation that is opened is read from OpenStreetMap again.
    async queryRoutesInBox(bb) {
        const routes = (await this._sql(buildRoutesInBoxSql(bb))).map((row) => ({ id: row.id, tags: row.tags ?? {} }))
        const masters = routes.length === 0 ? [] : await this._sql(buildRouteMastersSql(routes.map((route) => route.id)))
        return {
            routes,
            masters: masters.map((row) => ({ id: row.id, tags: row.tags ?? {}, routeIds: row.routes ?? [] })),
            truncated: routes.length >= ROUTES_LIMIT,
        }
    }

    // Relations of the given ways, and the ways next to them in those relations.
    //
    // These relations are about to be edited, so this does not go through
    // Postpass at all: the OSM API lists the relations of a way directly.
    async _queryParents(wayIds) {
        const osm = this.osm
        const sortedIds = [...wayIds].sort(ascending)
        const wayIdSet = new Set(wayIds)

        const texts = await gatherLimited(sortedIds.map((id) => () => osm.getWayRelationsXmlText(id)))
        const relations = new Map()
        for (const text of texts)
            for (const relation of parseParentsXml(text).osm.relation ?? []) {
                delete relation["@visible"]
                relations.set(relation["@id"], relation)
            }

        const parents = collectParents([...relations.values()], [], wayIdSet)

        // Only the neighbours are looked at (to orient the split parts), so only they are fetched.
        const neighbourIds = new Set()
        for (const relation of relations.values()) {
            const members = relation.member
            if (members.length <= 1) continue
            for (const [i, member] of members.entries()) {
                if (member["@type"] !== "way" || !wayIdSet.has(member["@ref"])) continue
                for (const j of [i - 1, i + 1]) if (j >= 0 && j < members.length && members[j]["@type"] === "way") neighbourIds.add(members[j]["@ref"])
            }
        }

        const neighbourBatches = batches([...neighbourIds].sort(ascending))
        for (const text of await gatherLimited(neighbourBatches.map((batch) => () => osm.getWaysXmlText(batch)))) {
            if (text === null) continue
            for (const way of parseParentsXml(text).osm.way ?? []) parents.ways.set(way["@id"], way)
        }

        return parents
    }
}

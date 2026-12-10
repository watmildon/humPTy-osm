// A tiny made-up map, served by a fake Overpass and a fake OpenStreetMap API,
// so that the engine can be tested from query to osmChange without real data.
//
//   const world = makeWorld({
//       nodes: { 1: [47.605, -122.335], ... },            // id: [lat, lon]
//       nodeTags: { 2: { public_transport: "stop_position", name: "A" } },
//       ways: { 10: { nodes: [1, 2, 3], tags: { highway: "residential" } } },
//       relations: { 1: { tags: {...}, members: [["way", 10, ""], ["node", 2, "stop"]] } },
//   })
//
// Ways are at version 2 and relations at version 3, unless they say another
// (`version`). What was passed
// in is read on every request, so a test can change the map after the engine
// has downloaded it.
//   const engine = createEngine({ transport: world.transport })
import { buildXml } from "../../static/js/engine/xml.js"

const OSM = "https://api.openstreetmap.org/api"

export const ROUTE_TAGS = { type: "route", route: "bus", "public_transport:version": "2", name: "Bus 1", ref: "1" }

const inBox = ([lat, lon], [minlat, minlon, maxlat, maxlon]) => minlat <= lat && lat <= maxlat && minlon <= lon && lon <= maxlon

export const makeWorld = ({ nodes, nodeTags = {}, ways, relations }) => {
    const requests = []

    const relationJson = (id) => ({
        type: "relation",
        id: Number(id),
        version: relations[id].version ?? 3,
        members: relations[id].members.map(([type, ref, role]) => ({ type, ref, role })),
        tags: relations[id].tags,
    })

    const relationXml = (id) => ({
        "@id": String(id),
        "@visible": "true",
        "@version": String(relations[id].version ?? 3),
        "@changeset": "5",
        "@timestamp": "2026-01-01T00:00:00Z",
        "@user": "u",
        "@uid": "7",
        member: relations[id].members.map(([type, ref, role]) => ({ "@type": type, "@ref": String(ref), "@role": role })),
        tag: Object.entries(relations[id].tags).map(([k, v]) => ({ "@k": k, "@v": v })),
    })

    const wayXml = (id, skeleton = false) => ({
        "@id": String(id),
        ...(skeleton ? {} : { "@visible": "true", "@version": String(ways[id].version ?? 2), "@changeset": "4", "@timestamp": "2026-01-01T00:00:00Z", "@user": "u", "@uid": "7" }),
        nd: ways[id].nodes.map((n) => ({ "@ref": String(n) })),
        ...(skeleton ? {} : { tag: Object.entries(ways[id].tags).map(([k, v]) => ({ "@k": k, "@v": v })) }),
    })

    const boxesOf = (query, statement) =>
        [...query.matchAll(new RegExp(`${statement.replace(/[[\]]/g, "\\$&")}\\(([-\\d.,]+)\\)`, "g"))].map((m) => m[1].split(",").map(Number))

    const overpass = (query) => {
        // the bounds of the relation's ways
        const bounds = query.match(/^\[out:json\]\[timeout:\d+\];rel\((\d+)\);way\(r\);out ids bb qt;$/)
        if (bounds) {
            const elements = relations[bounds[1]].members
                .filter(([type]) => type === "way")
                .map(([, ref]) => {
                    const points = ways[ref].nodes.map((n) => nodes[n])
                    return {
                        type: "way",
                        id: ref,
                        bounds: {
                            minlat: Math.min(...points.map((p) => p[0])),
                            minlon: Math.min(...points.map((p) => p[1])),
                            maxlat: Math.max(...points.map((p) => p[0])),
                            maxlon: Math.max(...points.map((p) => p[1])),
                        },
                    }
                })
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the routes with a way in a box, and their route masters
        const routesIn = query.match(/^\[out:json\]\[timeout:\d+\];rel\["public_transport:version"="2"\]\[type~"[^"]+"\]\(([-\d.,]+)\)->\.r;/)
        if (routesIn) {
            const box = routesIn[1].split(",").map(Number)
            const ids = Object.keys(relations).map(Number)
            const routeIds = ids.filter((id) => {
                const { tags, members } = relations[id]
                if (tags["public_transport:version"] !== "2" || !/^(disused:|was:)?route$/.test(tags.type ?? "")) return false
                return members.some(([type, ref]) => type === "way" && ways[ref].nodes.some((n) => inBox(nodes[n], box)))
            })
            const masterIds = ids.filter(
                (id) => relations[id].tags.type === "route_master" && relations[id].members.some(([type, ref]) => type === "relation" && routeIds.includes(ref)),
            )
            const elements = [
                ...routeIds.map((id) => ({ type: "relation", id, tags: relations[id].tags })),
                ...masterIds.map((id) => ({ ...relationJson(id), version: undefined })),
            ]
            return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
        }

        // the relations of ways that are split
        if (query.startsWith("[out:xml]")) {
            const wayIds = [...query.matchAll(/way\((\d+)\);\(rel\(bw\)/g)].map((m) => Number(m[1]))
            const parentIds = Object.keys(relations).filter((id) => relations[id].members.some(([type, ref]) => type === "way" && wayIds.includes(ref)))
            const memberWays = new Set(parentIds.flatMap((id) => relations[id].members.filter(([type]) => type === "way").map(([, ref]) => ref)))
            return buildXml({ osm: { "@version": "0.6", relation: parentIds.map(relationXml), way: [...memberWays].map((id) => wayXml(id, true)) } })
        }

        // the map in the given boxes
        const roadBoxes = boxesOf(query, "way[highway][!footway]")
        const count = { type: "count" }
        const foundWays = Object.entries(ways)
            .filter(([, way]) => way.tags.highway && way.nodes.some((n) => roadBoxes.some((box) => inBox(nodes[n], box))))
            .map(([id, way]) => ({ type: "way", id: Number(id), nodes: way.nodes, tags: way.tags }))
        const wayNodes = [...new Set(foundWays.flatMap((way) => way.nodes))].map((n) => ({ type: "node", id: n, lat: nodes[n][0], lon: nodes[n][1] }))
        const tagged = Object.entries(nodeTags).map(([id, tags]) => ({ type: "node", id: Number(id), lat: nodes[id][0], lon: nodes[id][1], tags }))
        const turningCircles = tagged.filter((n) => n.tags.highway === "turning_circle" && roadBoxes.some((box) => inBox([n.lat, n.lon], box)))
        const stops = tagged.filter((n) => n.tags.public_transport && n.tags.name)
        const elements = [...foundWays, count, ...wayNodes, count, ...turningCircles, count, ...stops, count, count, count, count]
        return JSON.stringify({ osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" }, elements })
    }

    const transport = async (method, url, body, headers) => {
        requests.push({ method, url, body, headers })

        if (!url.startsWith(OSM)) return { status: 200, text: overpass(new URLSearchParams(body).get("data")) }

        const parsed = new URL(url)
        const path = parsed.pathname.replace(/^\/api/, "")
        if (path === "/0.6/relations.json") {
            const id = parsed.searchParams.get("relations")
            return id in relations ? { status: 200, text: JSON.stringify({ elements: [relationJson(id)] }) } : { status: 404, text: "" }
        }
        if (path === "/0.6/relations") return { status: 200, text: buildXml({ osm: { "@version": "0.6", relation: [relationXml(parsed.searchParams.get("relations"))] } }) }
        if (path === "/0.6/ways") {
            const ids = parsed.searchParams.get("ways").split(",")
            return { status: 200, text: buildXml({ osm: { "@version": "0.6", way: ids.map((id) => wayXml(id)) } }) }
        }
        return { status: 404, text: "Not found" }
    }

    return { transport, requests }
}

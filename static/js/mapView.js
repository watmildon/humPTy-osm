// Everything that is drawn on the map, and the clicks on it. The modules that
// hold the data (waysLayer.js, busStopsLayer.js, waysEndpoint.js) say what to
// show; nothing here decides anything about the route.
import { map, mapReady, openPopup, toLngLat } from "./map.js"

const MEMBER_WIDTH = 7
const OTHER_WIDTH = 5
const HOVER_EXTRA_WIDTH = 2

// How far from a way a click still counts, beyond the line itself (pixels). A
// way within NEAR wins over any way that is only within FAR, and among those
// equally close a member of the route wins.
const NEAR = 4.5
const FAR = 9

const collection = (features = []) => ({ type: "FeatureCollection", features })

// What the sources hold; set before the map has loaded, it is drawn once it has.
const data = { ways: collection(), stops: collection(), endpoints: collection(), route: collection() }
let ready = false

const push = (name) => {
    if (ready) map.getSource(name).setData(data[name])
}

// --- what to show ---

let shownWays = new Map() // id -> way
let shownStops = [] // as given to showStops

// ways: [{ id, latLngs, member, oneway }]
export const showWays = (ways) => {
    shownWays = new Map(ways.map((way) => [way.id, way]))
    setHoveredWay(null)
    data.ways = collection(
        ways.map((way) => ({
            type: "Feature",
            properties: { id: way.id, member: way.member, oneway: Boolean(way.oneway) },
            geometry: { type: "LineString", coordinates: way.latLngs.map(toLngLat) },
        })),
    )
    push("ways")
}

// stops: [{ index, latLng, member, name }]; name is HTML, shown on hover.
export const showStops = (stops) => {
    shownStops = stops
    hideTooltip()
    data.stops = collection(
        stops.map((stop, position) => ({
            type: "Feature",
            properties: { position, member: stop.member },
            geometry: { type: "Point", coordinates: toLngLat(stop.latLng) },
        })),
    )
    push("stops")
}

// The first and the last way of the route: positions, or null.
export const showEndpoints = (start, stop) => {
    data.endpoints = collection(
        [
            [start, "start"],
            [stop, "finish"],
        ]
            .filter(([latLng]) => latLng)
            .map(([latLng, icon]) => ({ type: "Feature", properties: { icon }, geometry: { type: "Point", coordinates: toLngLat(latLng) } })),
    )
    push("endpoints")
}

// The calculated route, drawn as a line of dashes moving along it; null for none.
export const showRoute = (latLngs) => {
    data.route = collection(
        latLngs?.length > 1 ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: latLngs.map(toLngLat) } }] : [],
    )
    push("route")
    animateRoute(data.route.features.length > 0)
}

// For tests: how much is on the map.
export const shownCounts = () => ({ ways: shownWays.size, stops: shownStops.length, endpoints: data.endpoints.features.length, ready })

// --- clicks ---

// { wayClick(id), wayContextMenu(id, latLng), stopClick(index), stopContextMenu(index, latLng) }
const handlers = {}
export const setMapHandlers = (more) => Object.assign(handlers, more)

const distanceToSegment = (p, a, b) => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared))
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

const distanceToWay = (point, way) => {
    const pixels = way.latLngs.map((latLng) => map.project(toLngLat(latLng)))
    let best = Number.POSITIVE_INFINITY
    for (let i = 0; i + 1 < pixels.length; i++) best = Math.min(best, distanceToSegment(point, pixels[i], pixels[i + 1]))
    return best
}

// What is under a point of the map: { stop } (as given to showStops), { way } or null.
const pick = (point) => {
    if (!ready) return null

    const stops = map.queryRenderedFeatures(point, { layers: ["stops-on", "stops-off"] })
    if (stops.length > 0) return { stop: shownStops[stops[0].properties.position] }

    const reach = MEMBER_WIDTH / 2 + FAR
    const nearby = map.queryRenderedFeatures(
        [
            [point.x - reach, point.y - reach],
            [point.x + reach, point.y + reach],
        ],
        { layers: ["ways-member", "ways-other"] },
    )

    let best = null
    for (const id of new Set(nearby.map((feature) => feature.properties.id))) {
        const way = shownWays.get(id)
        if (!way) continue
        const distance = distanceToWay(point, way) - (way.member ? MEMBER_WIDTH : OTHER_WIDTH) / 2
        const tier = distance <= 0 ? 0 : distance <= NEAR ? 1 : distance <= FAR ? 2 : null
        if (tier === null) continue
        const rank = [tier, way.member ? 0 : 1, distance]
        if (best === null || lessThan(rank, best.rank)) best = { way, rank }
    }
    return best && { way: best.way }
}

let hoveredWayId = null
const setHoveredWay = (id) => {
    if (id === hoveredWayId) return
    if (ready && hoveredWayId !== null) map.removeFeatureState({ source: "ways", id: hoveredWayId })
    hoveredWayId = id
    if (ready && id !== null) map.setFeatureState({ source: "ways", id }, { hover: true })
}

let tooltip = null
let tooltipStop = null
const hideTooltip = () => {
    tooltip?.remove()
    tooltip = null
    tooltipStop = null
}
const showTooltip = (stop) => {
    if (stop === tooltipStop) return
    hideTooltip()
    tooltipStop = stop
    tooltip = openPopup(stop.latLng, stop.name, { className: "map-tooltip", closeOnClick: false, offset: 14, anchor: "bottom" })
}

const latLngOf = (e) => [e.lngLat.lat, e.lngLat.lng]

map.on("mousemove", (e) => {
    const target = pick(e.point)
    setHoveredWay(target?.way ? target.way.id : null)
    if (target?.stop) showTooltip(target.stop)
    else hideTooltip()
    map.getCanvas().style.cursor = target ? "pointer" : ""
})

map.on("mouseout", () => {
    setHoveredWay(null)
    hideTooltip()
})

map.on("click", (e) => {
    const target = pick(e.point)
    if (target?.stop) handlers.stopClick?.(target.stop.index)
    else if (target?.way) handlers.wayClick?.(target.way.id)
})

map.on("contextmenu", (e) => {
    const target = pick(e.point)
    if (target?.stop) handlers.stopContextMenu?.(target.stop.index, latLngOf(e))
    else if (target?.way?.member) handlers.wayContextMenu?.(target.way.id, latLngOf(e))
})

// Rank arrays compare element by element.
// (JavaScript compares arrays as strings, so this is done by hand.)
const lessThan = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]
    return false
}

// --- the moving dashes of the route ---

const ROUTE_WIDTH = 4
const DASH = 22 / ROUTE_WIDTH // in line widths
const GAP = 20 / ROUTE_WIDTH
const DASH_STEPS = 28
const DASH_INTERVAL = 50 // ms

// The dashes, moved forward by a part (0..1) of their period.
const dashArray = (part) => {
    const offset = part * (DASH + GAP)
    return offset <= GAP ? [0, offset, DASH, GAP - offset] : [offset - GAP, GAP, DASH - (offset - GAP)]
}

let dashTimer = null
let dashStep = 0
const animateRoute = (on) => {
    if (!on) {
        clearInterval(dashTimer)
        dashTimer = null
    } else if (dashTimer === null)
        dashTimer = setInterval(() => {
            if (!ready || document.hidden) return
            dashStep = (dashStep + 1) % DASH_STEPS
            map.setPaintProperty("route", "line-dasharray", dashArray(dashStep / DASH_STEPS))
        }, DASH_INTERVAL)
}

// --- images and layers ---

// An arrowhead pointing right (along the line), size pixels long.
const arrowImage = (color, size = 12) => {
    const scale = 2
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = size * scale
    const context = canvas.getContext("2d")
    context.scale(scale, scale)
    context.fillStyle = color
    context.beginPath()
    context.moveTo(size, size / 2)
    context.lineTo(size * 0.15, size * 0.08)
    context.lineTo(size * 0.15, size * 0.92)
    context.closePath()
    context.fill()
    return [context.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: scale }]
}

// An image file, drawn size pixels wide.
const addImageFile = async (name, url, size) => {
    const image = await map.loadImage(url)
    map.addImage(name, image.data, { pixelRatio: image.data.width / size })
}

const hover = ["boolean", ["feature-state", "hover"], false]
const isMember = ["boolean", ["get", "member"], false]

mapReady.then(async () => {
    map.addImage("arrow-member", ...arrowImage("darkred"))
    map.addImage("arrow-other", ...arrowImage("#000"))
    await Promise.all([
        addImageFile("stop-on", "static/img/bus_stop_on.webp", 24),
        addImageFile("stop-off", "static/img/bus_stop_off.webp", 20),
        addImageFile("start", "static/img/start.webp", 24),
        addImageFile("finish", "static/img/finish.webp", 24),
    ])

    map.addSource("ways", { type: "geojson", data: data.ways, promoteId: "id" })
    map.addSource("route", { type: "geojson", data: data.route })
    map.addSource("stops", { type: "geojson", data: data.stops })
    map.addSource("endpoints", { type: "geojson", data: data.endpoints })

    const line = { "line-cap": "round", "line-join": "round" }
    const icon = { "icon-allow-overlap": true, "icon-ignore-placement": true }

    map.addLayer({
        id: "ways-other",
        type: "line",
        source: "ways",
        filter: ["!", isMember],
        layout: line,
        paint: {
            "line-color": ["case", hover, "#000", "#444"],
            "line-width": ["case", hover, OTHER_WIDTH + HOVER_EXTRA_WIDTH, OTHER_WIDTH],
            "line-opacity": 0.55,
        },
    })
    map.addLayer({
        id: "ways-member",
        type: "line",
        source: "ways",
        filter: isMember,
        layout: line,
        paint: {
            "line-color": ["case", hover, "darkred", "orangered"],
            "line-width": ["case", hover, MEMBER_WIDTH + HOVER_EXTRA_WIDTH, MEMBER_WIDTH],
        },
    })
    map.addLayer({
        id: "ways-arrows",
        type: "symbol",
        source: "ways",
        filter: ["boolean", ["get", "oneway"], false],
        layout: {
            ...icon,
            "symbol-placement": "line",
            "symbol-spacing": 70,
            "icon-image": ["case", isMember, "arrow-member", "arrow-other"],
            "icon-padding": 0,
        },
        paint: { "icon-opacity": ["case", isMember, 1, 0.55] },
    })
    map.addLayer({
        id: "route",
        type: "line",
        source: "route",
        paint: { "line-color": "#fff", "line-width": ROUTE_WIDTH, "line-opacity": 0.75, "line-dasharray": dashArray(0) },
    })
    map.addLayer({
        id: "stops-off",
        type: "symbol",
        source: "stops",
        filter: ["!", isMember],
        layout: { ...icon, "icon-image": "stop-off" },
        paint: { "icon-opacity": 0.8 },
    })
    map.addLayer({ id: "stops-on", type: "symbol", source: "stops", filter: isMember, layout: { ...icon, "icon-image": "stop-on" } })
    map.addLayer({ id: "endpoints", type: "symbol", source: "endpoints", layout: { ...icon, "icon-image": ["get", "icon"] } })

    ready = true
})

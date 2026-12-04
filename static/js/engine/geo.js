// Coordinates are [lat, lon] arrays in degrees unless a name says otherwise.
import { DOWNLOAD_RELATION_GRID_SIZE } from "./config.js"

export const EARTH_RADIUS = 6_371_000

export const radians = (x) => x * (Math.PI / 180)
export const degrees = (x) => x * (180 / Math.PI)
export const radiansPair = (latLng) => [radians(latLng[0]), radians(latLng[1])]

export const sameLatLng = (a, b) => a[0] === b[0] && a[1] === b[1]
export const latLngKey = (latLng) => `${latLng[0]},${latLng[1]}`

// distance in meters
export const haversineDistance = (latLng1, latLng2, unitRadians = false) => {
    const lat1 = unitRadians ? latLng1[0] : radians(latLng1[0])
    const lon1 = unitRadians ? latLng1[1] : radians(latLng1[1])
    const lat2 = unitRadians ? latLng2[0] : radians(latLng2[0])
    const lon2 = unitRadians ? latLng2[1] : radians(latLng2[1])

    const sinLat = Math.sin((lat2 - lat1) / 2)
    const sinLon = Math.sin((lon2 - lon1) / 2)
    const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * (sinLon * sinLon)
    return 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * EARTH_RADIUS
}

// floor(a / b) on the exact quotient. Plain division rounds first, which puts
// values such as 0.07 / 0.01 in the wrong grid cell.
export const floorDiv = (a, b) => {
    let mod = a % b
    let div = (a - mod) / b
    if (mod !== 0 && b < 0 !== mod < 0) {
        mod += b
        div -= 1
    }
    if (div === 0) return 0
    let floor = Math.floor(div)
    if (div - floor > 0.5) floor += 1
    return floor
}

// --- bounding boxes: { minlat, minlon, maxlat, maxlon } ---

export const bboxString = (bb, digits = 6) =>
    `${bb.minlat.toFixed(digits)},${bb.minlon.toFixed(digits)},${bb.maxlat.toFixed(digits)},${bb.maxlon.toFixed(digits)}`

export const extendBboxMeters = (bb, meters) => {
    const latDelta = degrees(meters / EARTH_RADIUS)
    const lonDelta = degrees(meters / (EARTH_RADIUS * Math.cos(radians(bb.minlat))))
    return {
        minlat: bb.minlat - latDelta,
        minlon: bb.minlon - lonDelta,
        maxlat: bb.maxlat + latDelta,
        maxlon: bb.maxlon + lonDelta,
    }
}

export const extendBboxDegrees = (bb, delta) => ({
    minlat: bb.minlat - delta,
    minlon: bb.minlon - delta,
    maxlat: bb.maxlat + delta,
    maxlon: bb.maxlon + delta,
})

export const bboxContains = (bb, latLng) =>
    bb.minlat <= latLng[0] && latLng[0] <= bb.maxlat && bb.minlon <= latLng[1] && latLng[1] <= bb.maxlon

// --- download grid: cells are { x, y } ---

export const cellKey = (cell) => `${cell.x},${cell.y}`

// The grid cells a bounding box touches, plus `expand` cells around them.
export const gridCells = (bb, expand = 0) => {
    const minX = floorDiv(bb.minlon, DOWNLOAD_RELATION_GRID_SIZE)
    const minY = floorDiv(bb.minlat, DOWNLOAD_RELATION_GRID_SIZE)
    const maxX = floorDiv(bb.maxlon, DOWNLOAD_RELATION_GRID_SIZE)
    const maxY = floorDiv(bb.maxlat, DOWNLOAD_RELATION_GRID_SIZE)

    const cells = []
    for (let x = minX - expand; x <= maxX + expand; x++) for (let y = minY - expand; y <= maxY + expand; y++) cells.push({ x, y })
    return cells
}

export const bboxFromGridCells = (x, y, xMax = x, yMax = y) => ({
    minlat: y * DOWNLOAD_RELATION_GRID_SIZE,
    minlon: x * DOWNLOAD_RELATION_GRID_SIZE,
    maxlat: (yMax + 1) * DOWNLOAD_RELATION_GRID_SIZE,
    maxlon: (xMax + 1) * DOWNLOAD_RELATION_GRID_SIZE,
})

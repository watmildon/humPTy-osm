// The view that the address hash asks for: map=zoom/lat/lng, as on
// openstreetmap.org. The numbers come from a link someone shared, so they
// are checked here: MapLibre throws on a latitude outside +-90 and on a
// longitude outside +-180, and that throw stops every module that imports
// the map.

export const DEFAULT_VIEW = [52.232, 21.0068, 6]

const HASH_PATTERN = /map=(\d+)\/(-?\d+\.\d+)\/(-?\d+\.\d+)/

const inRange = (value, limit) => Number.isFinite(value) && Math.abs(value) <= limit

/** Read lat, lng, zoom from the address hash; an unusable view gives the default one. */
export function readMapView(hash) {
    const match = HASH_PATTERN.exec(hash)
    if (!match) return DEFAULT_VIEW

    const [, zoom, lat, lng] = match
    const view = [Number.parseFloat(lat), Number.parseFloat(lng), Number.parseInt(zoom, 10)]

    return inRange(view[0], 90) && inRange(view[1], 180) ? view : DEFAULT_VIEW
}

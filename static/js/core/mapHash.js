// The place an openstreetmap-like address hash asks for. No DOM.
//
// hash: the part of the address after #, as location.hash.
// -> { lat, lng, zoom } when the hash names a place on the globe, else null.
//
// A coordinate off the globe is refused here rather than passed on: MapLibre
// throws on it, and the page then shows nothing at all.
export const DEFAULT_VIEW = { lat: 52.232, lng: 21.0068, zoom: 6 }

const HASH_PATTERN = /map=(\d+)\/(-?\d+\.\d+)\/(-?\d+\.\d+)/

const ON_THE_GLOBE = (lat, lng) => Math.abs(lat) <= 90 && Math.abs(lng) <= 180
const ZOOM_RANGE = (zoom) => zoom >= 0 && zoom <= 22

export const readMapHash = (hash) => {
    const match = HASH_PATTERN.exec(hash ?? "")
    if (match === null) return null

    const zoom = Number.parseInt(match[1], 10)
    const lat = Number.parseFloat(match[2])
    const lng = Number.parseFloat(match[3])
    if (!ON_THE_GLOBE(lat, lng) || !ZOOM_RANGE(zoom)) return null

    return { lat, lng, zoom }
}

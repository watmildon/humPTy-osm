// The address hash (#map=<zoom>/<lat>/<lng>) as [lat, lng, zoom], or null
// when it names no usable view. Coordinates outside their ranges would make
// MapLibre throw on load, taking the whole page with it, so they read as
// no hash at all.
export const parseMapHash = (hash) => {
    const match = /map=(\d+)\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(hash)
    if (!match) return null

    const zoom = Number.parseInt(match[1], 10)
    const lat = Number.parseFloat(match[2])
    const lng = Number.parseFloat(match[3])
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null

    return [lat, lng, zoom]
}

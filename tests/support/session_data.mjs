// Made-up results of the engine's query, for the tests of the page's session
// and its queues.

export const latLngOf = (node) => [47.6 + node * 0.001, -122.4]
export const piece = (id, nodes, member = false) => ({ id, nodes, latLngs: nodes.map(latLngOf), midpoint: latLngOf(nodes[0]), member, connectedTo: [] })
export const platform = (id, member) => ({ platform: { type: "node", id, member, latLng: latLngOf(id), name: `Stop ${id}` }, stop: null })

// A result of the engine's query. Ways 1 to 3 and stops 101 and 102 are on
// the route as it is on OpenStreetMap; way 4 and stop 103 are not. Way 3 has
// a short first segment (nodes 3 to 4) and a long second one (4 to 6).
export const result = ({ pieces, stops, start = "1", stop = "3", ...more } = {}) => {
    pieces ??= [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])]
    const ways = Object.fromEntries(pieces.map((p) => [p.id, p]))
    return {
        ways,
        busStops: stops ?? [platform(101, true), platform(102, true), platform(103, false)],
        startWay: ways[start],
        stopWay: ways[stop],
        tags: { type: "route", route: "bus" },
        nameOrRef: "Line 5",
        relationVersion: 7,
        downloadHistory: { session: "a", history: [[1]] },
        downloadTriggers: { 4: ["cell"] },
        bounds: {},
        ...more,
    }
}

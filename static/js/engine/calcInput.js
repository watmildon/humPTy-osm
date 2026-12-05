// Builds the input of calc_route from what query returned and what the user
// chose since. The page, the tests and scripts all use this one function.

// The base way of a piece id ("123_2_5" -> "123"), or null for a way that was
// not cut into pieces.
const pieceBase = (id) => {
    const index = id.indexOf("_")
    return index > 0 ? id.substring(0, index) : null
}

// ways: every loaded way, { id: way }, with `member` set for those on the route.
// busStops: every loaded stop collection, with `member` set likewise.
// startWay, stopWay: ids of the first and the last way of the route.
//
// The calculation gets the ways on the route, and with them the other pieces
// of every way that is on the route in part: the change has to split such a
// way, which takes all of its pieces. The first and the last way are included
// even when they are not marked as on the route.
export const buildCalcInput = ({ relationId, ways, busStops, startWay, stopWay, tags }) => {
    const selected = {}
    const memberBases = new Set()

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        selected[way.id] = way

        const base = pieceBase(way.id)
        if (base !== null) memberBases.add(base)
    }

    for (const way of Object.values(ways)) {
        if (way.member) continue

        const base = pieceBase(way.id)
        if (base !== null && memberBases.has(base)) selected[way.id] = way
    }

    for (const id of [startWay, stopWay]) if (!selected[id]) selected[id] = ways[id]

    return {
        relationId: relationId,
        startWay: startWay,
        stopWay: stopWay,
        ways: selected,
        busStops: busStops.filter((collection) => collection.platform?.member || collection.stop?.member),
        tags: tags,
    }
}

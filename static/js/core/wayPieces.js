// Ways are cut into pieces wherever they meet another loaded way, and a piece's
// ID ("123_2_5": piece 2 of 5 of OSM way 123) depends on where the cuts are.
// Downloading more map adds cuts, so the pieces the user selected can come
// back with new IDs. Membership is therefore carried over by position: segment
// by segment (pairs of consecutive nodes), which do not depend on the cuts.
import { haversineDistance } from "../engine/geo.js"

export const baseWayId = (id) => id.split("_")[0]

const segmentKey = (base, a, b) => (a < b ? `${base}:${a}-${b}` : `${base}:${b}-${a}`)

const segmentKeys = (piece) => {
    const base = baseWayId(piece.id)
    const keys = []
    for (let i = 0; i + 1 < piece.nodes.length; i++) keys.push(segmentKey(base, piece.nodes[i], piece.nodes[i + 1]))
    return keys
}

// zero-length segments (repeated nodes) still count a little
const segmentLength = (piece, i) => Math.max(haversineDistance(piece.latLngs[i], piece.latLngs[i + 1]), 0.01)

// Sets way.member on every piece in ways (as loaded: { id: piece }) from the
// previous pieces ([{ id, member, nodes? }]). A piece is a member when most of
// its length was in member pieces. A piece with no known segments, or when the
// previous pieces have no nodes, keeps the membership of the same ID.
export const carryOverMembership = (previous, ways) => {
    const byId = new Map()
    const bySegment = new Map()

    for (const piece of previous) {
        byId.set(piece.id, piece.member)
        if (!piece.nodes) continue
        for (const key of segmentKeys(piece)) bySegment.set(key, piece.member)
    }

    for (const way of Object.values(ways)) {
        const keys = segmentKeys(way)
        let knownLength = 0
        let memberLength = 0

        for (const [i, key] of keys.entries()) {
            const member = bySegment.get(key)
            if (member === undefined) continue
            const length = segmentLength(way, i)
            knownLength += length
            if (member) memberLength += length
        }

        way.member = knownLength > 0 ? memberLength > knownLength / 2 : (byId.get(way.id) ?? false)
    }
}

// The piece in ways that covers most of previous ({ id, nodes? }), as for the
// start and end of the route; the piece with the same ID when nothing overlaps.
export const findPiece = (previous, ways) => {
    if (previous.nodes) {
        const wanted = new Set(segmentKeys(previous))
        const base = baseWayId(previous.id)
        let best = null
        let bestLength = 0

        for (const way of Object.values(ways)) {
            if (baseWayId(way.id) !== base) continue

            let length = 0
            for (const [i, key] of segmentKeys(way).entries()) if (wanted.has(key)) length += segmentLength(way, i)

            if (length > bestLength) {
                best = way
                bestLength = length
            }
        }

        if (best) return best
    }

    return ways[previous.id] ?? null
}

// What a draft keeps of the pieces: membership by ID, and the nodes of every
// piece of an OSM way that is (partly) a member or holds an endpoint, so the
// draft can be restored even if the cuts have changed by then.
export const piecesForDraft = (ways, endpointIds) => {
    const pieces = Object.values(ways ?? {})
    const keepBases = new Set(endpointIds.filter((id) => id != null).map(baseWayId))
    for (const piece of pieces) if (piece.member) keepBases.add(baseWayId(piece.id))

    const members = {}
    const nodes = {}
    for (const piece of pieces) {
        members[piece.id] = piece.member
        if (keepBases.has(baseWayId(piece.id))) nodes[piece.id] = piece.nodes
    }
    return { ways: members, nodes }
}

// The previous pieces stored in a draft (see piecesForDraft); drafts saved
// before nodes were kept have none, and are restored by ID.
export const piecesFromDraft = (draft) =>
    Object.entries(draft.ways).map(([id, member]) => ({ id, member, nodes: draft.nodes?.[id] }))

// Every piece in ways that lies mostly within previous ({ id, nodes? }): what
// has become of a piece after the cuts changed. The piece with the same ID
// when previous has no nodes or nothing overlaps.
export const findPieces = (previous, ways) => {
    if (previous.nodes) {
        const wanted = new Set(segmentKeys(previous))
        const base = baseWayId(previous.id)
        const found = []

        for (const way of Object.values(ways)) {
            if (baseWayId(way.id) !== base) continue

            let total = 0
            let inside = 0
            for (const [i, key] of segmentKeys(way).entries()) {
                const length = segmentLength(way, i)
                total += length
                if (wanted.has(key)) inside += length
            }

            if (inside > total / 2) found.push(way)
        }

        if (found.length > 0) return found
    }

    return ways[previous.id] ? [ways[previous.id]] : []
}

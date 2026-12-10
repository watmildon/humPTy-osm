// From a calculated route to the relation's member list, and to the osmChange
// document that updates the relation (and splits ways where the route uses
// only part of one).
import { ERROR_RELATION_CONFLICT, ERROR_WAY_CONFLICT } from "./codes.js"
import { CHANGESET_ID_PLACEHOLDER, CREATED_BY } from "./config.js"
import { elementId, splitElementId } from "./elementId.js"
import { ApiError, AssertionError } from "./errors.js"
import { buildXml } from "./xml.js"

// Route pieces "1_1_3", "1_2_3", "1_3_3" in a row are the whole way "1".
const unsplitWayIds = (wayIds) => {
    const parts = wayIds.map(splitElementId)
    const whitelist = new Set()
    const blacklist = []

    // pass 1: which ways are used whole, and in one go?
    for (let i = 0; i < parts.length; ) {
        const part = parts[i]

        // not a piece
        if (part.extraNum === null) {
            i += 1
            continue
        }

        const iEnd = i + part.maxNum - 1
        const startsInTheMiddle = part.extraNum > 1 && part.extraNum < part.maxNum
        const outOfBounds = iEnd >= wayIds.length
        const nonLinear = () => !parts.slice(i + 1, iEnd + 1).every((other) => other.id === part.id)

        if (startsInTheMiddle || outOfBounds || nonLinear()) {
            blacklist.push(part.id)
            i += 1
            continue
        }

        whitelist.add(part.id)
        i += part.maxNum
    }

    for (const id of blacklist) whitelist.delete(id)

    // pass 2
    const result = []
    for (let i = 0; i < parts.length; ) {
        const part = parts[i]
        if (!whitelist.has(part.id)) {
            result.push(wayIds[i])
            i += 1
        } else {
            result.push(elementId(part.id))
            i += part.maxNum
        }
    }
    return result
}

// members: [{ id, type, role }]
export const getRelationMembers = (relation) => relation.members.map((m) => ({ id: elementId(m.ref), type: m.type, role: m.role }))

export const isRoundtrip = (route) => (route.tags.roundtrip ?? "no") === "yes"

// The route's members in PTv2 order: stops and platforms, then ways. Existing
// roles are kept where they still fit.
export const buildMembers = (route, relationMembers) => {
    const existing = new Map(relationMembers.map((m) => [m.id, m]))
    const roundtrip = isRoundtrip(route)

    const members = []
    let lastStopMember = null
    let lastPlatformMember = null

    const stopMember = (stop, kind, suffix) => {
        let role = kind + suffix
        const member = existing.get(stop.id)
        if (member?.role.startsWith(role)) role = member.role
        if (roundtrip && (role === `${kind}_entry_only` || role === `${kind}_exit_only`)) role = kind
        return { id: stop.id, type: stop.type, role: role }
    }

    for (const [i, collection] of route.busStops.entries()) {
        lastStopMember = null
        lastPlatformMember = null
        const suffix = i === 0 ? "_entry_only" : i === route.busStops.length - 1 ? "_exit_only" : ""

        if (collection.stop) members.push((lastStopMember = stopMember(collection.stop, "stop", suffix)))
        if (collection.platform) members.push((lastPlatformMember = stopMember(collection.platform, "platform", suffix)))
    }

    // a roundtrip also starts with its last stop; order: stop, platform
    if (roundtrip && members.length > 0) {
        if (lastPlatformMember) members.unshift(lastPlatformMember)
        if (lastStopMember) members.unshift(lastStopMember)
    }

    for (const wayId of unsplitWayIds(route.ways.map((routeWay) => routeWay.way.id))) {
        const member = existing.get(wayId)
        const role = member && !["route", "forward", "backward"].includes(member.role) ? member.role : ""
        members.push({ id: wayId, type: "way", role: role })
    }

    return members
}

const stripMetadata = (element, includeChangesetId) => {
    delete element["@timestamp"]
    delete element["@user"]
    delete element["@uid"]
    if (includeChangesetId) element["@changeset"] = CHANGESET_ID_PLACEHOLDER
    else delete element["@changeset"]
}

const hasEndNode = (way, nodeId) => way.nd[0]["@ref"] === nodeId || way.nd[way.nd.length - 1]["@ref"] === nodeId

// Replaces each split way in the other relations it belongs to by its pieces,
// in the order that fits the neighbouring members. Changes the relations of
// `parents`, and returns the changed ones.
// TODO: support restriction-type relations
const updateRelationsAfterSplit = (ignoreRelationId, splitWays, parents, piecesByWay, wayById, uniqueIds, nativeIds) => {
    const result = new Map()

    for (const wayId of splitWays) {
        const pieces = [...piecesByWay.get(wayId)].sort((a, b) => a[0] - b[0]).map(([, id]) => id)

        for (const relation of parents.relations.get(wayId) ?? []) {
            if (relation["@id"] === ignoreRelationId) continue

            result.set(relation["@id"], relation)
            const members = relation.member

            // a neighbouring member, if it is a way with known nodes
            const neighbourWay = (index) => {
                const entry = members[index]
                if (!entry || entry["@type"] !== "way") return null
                const way = parents.ways.get(nativeIds.get(entry["@ref"]) ?? entry["@ref"])
                return way?.nd?.length ? way : null
            }

            for (let memberIndex = 0; memberIndex < members.length; ) {
                const member = members[memberIndex]
                if (!(member["@ref"] === wayId && member["@type"] === "way")) {
                    memberIndex += 1
                    continue
                }

                const role = member["@role"]
                const ordered = [...pieces]
                let firstNode = wayById.get(ordered[0]).nodes[0]
                let lastNode = wayById.get(ordered[ordered.length - 1]).nodes.at(-1)
                let reversed = false

                const beforeWay = neighbourWay(memberIndex - 1)
                const afterWay = neighbourWay(memberIndex + 1)

                // reverse is only valid for non-circular ways, e.g. not for roundabouts
                if (firstNode !== lastNode) {
                    if (beforeWay ? hasEndNode(beforeWay, lastNode) : afterWay && hasEndNode(afterWay, firstNode)) {
                        ordered.reverse()
                        ;[firstNode, lastNode] = [lastNode, firstNode]
                        reversed = true
                    }
                }

                // replace the original way in the member list with the pieces
                members.splice(memberIndex, 1)
                const insert = (pieceId) => {
                    members.splice(memberIndex, 0, { "@type": "way", "@ref": uniqueIds.get(pieceId) ?? pieceId, "@role": role })
                    memberIndex += 1
                }

                // A circular way may be entered at any of its pieces: start at
                // the piece that touches the member before, going around once.
                let safeToInsert = beforeWay === null
                let insertCount = 0

                for (let k = 0; k < ordered.length * 2; k++) {
                    const piece = wayById.get(ordered[k % ordered.length])
                    const firstPieceNode = reversed ? piece.nodes.at(-1) : piece.nodes[0]
                    const lastPieceNode = reversed ? piece.nodes[0] : piece.nodes.at(-1)

                    if (!safeToInsert) safeToInsert = hasEndNode(beforeWay, firstPieceNode)
                    if (!safeToInsert) continue

                    insert(piece.id)
                    insertCount += 1

                    // all pieces are in
                    if (insertCount === ordered.length) break
                    // the next member follows from here
                    if (afterWay && hasEndNode(afterWay, lastPieceNode)) break
                }

                // no piece touches the member before: insert them in order
                if (insertCount === 0) for (const pieceId of ordered) insert(pieceId)
            }
        }
    }

    return [...result.values()]
}

// The nodes of a way from those of its pieces, which share their end nodes.
const joinedNodes = (pieces) => pieces.flatMap((piece, i) => (i === 0 ? piece.nodes : piece.nodes.slice(1)))

// Builds the osmChange document for a route with members (see api.js).
// source: Overpass or Postpass, for the relations of ways that are split.
// baseVersion: the version of the relation that the route was made from, or
// null to take the relation as it is now.
//
// The change is built on what was downloaded, and replaces what is on
// OpenStreetMap now. Where the two differ, someone else's work would be lost,
// so the change is refused: for the relation, and for each way that is split.
export const buildOsmChange = async (relationId, route, includeChangesetId, source, osm, baseVersion = null) => {
    const splitWays = new Set() // OSM ids of the ways that are split
    const piecesByWay = new Map() // OSM way id -> Map of piece number -> piece id
    const uniqueIds = new Map() // piece id -> the OSM id it gets: the way's own for piece 1, a new (negative) one otherwise
    const nativeIds = new Map() // new (negative) id -> OSM way id
    let nextUniqueId = -1

    // which route members and leftover pieces are pieces of a split way?
    for (const item of [...route.members, ...route.extraWaysToUpdate]) {
        const parts = splitElementId(item.id)
        if (parts.extraNum === null) continue

        splitWays.add(parts.id)
        if (!piecesByWay.has(parts.id)) piecesByWay.set(parts.id, new Map())
        piecesByWay.get(parts.id).set(parts.extraNum, item.id)

        if (uniqueIds.has(item.id)) continue
        if (parts.extraNum === 1) uniqueIds.set(item.id, parts.id)
        else {
            uniqueIds.set(item.id, nextUniqueId)
            nativeIds.set(nextUniqueId, parts.id)
            nextUniqueId -= 1
        }
    }

    for (const group of piecesByWay.values()) {
        if (!group.has(1) || group.size !== splitElementId(group.get(1)).maxNum)
            throw new AssertionError(`Split ways are not complete: ${[...group].map(([k, v]) => `${k}=${v}`).join(", ")}`)
    }

    const relationPromise = osm.getRelationXml(relationId)
    relationPromise.catch(() => {}) // awaited at the end

    const change = {
        osmChange: {
            "@version": "0.6",
            "@generator": CREATED_BY,
            create: { way: [] },
            modify: { way: [], relation: [] },
        },
    }

    if (splitWays.size > 0) {
        // sorted: it decides the order of the result
        const splitWayIds = [...splitWays].sort((a, b) => a - b)
        const parentsPromise = source.queryParents(splitWayIds)
        parentsPromise.catch(() => {})
        const ways = await osm.getWaysXml(splitWayIds)

        const wayById = new Map([...route.ways.map((routeWay) => routeWay.way), ...route.extraWaysToUpdate].map((way) => [way.id, way]))

        // the split ways as they are on OpenStreetMap now
        for (const wayData of ways) {
            const wayId = Number(wayData["@id"])
            stripMetadata(wayData, includeChangesetId)

            // The pieces are of the way as it was downloaded. They replace
            // its nodes, so it must still have those nodes, in that order.
            const numbered = piecesByWay.get(wayId)
            const downloaded = joinedNodes([...numbered.keys()].sort((a, b) => a - b).map((extraNum) => wayById.get(numbered.get(extraNum))))
            const current = [wayData.nd ?? []].flat().map((nd) => Number(nd["@ref"]))
            if (current.length !== downloaded.length || current.some((nodeId, i) => nodeId !== downloaded[i]))
                throw new ApiError(409, `Conflict: Way ${wayId} was modified on OpenStreetMap after it was downloaded.`, ERROR_WAY_CONFLICT, { type: "way", id: wayId })

            for (const [extraNum, pieceId] of numbered) {
                const piece = wayById.get(pieceId)
                const newData = { ...wayData, nd: piece.nodes.map((nodeId) => ({ "@ref": nodeId })) }

                if (extraNum === 1) {
                    // the first piece keeps the way's id
                    change.osmChange.modify.way.push(newData)
                } else {
                    newData["@id"] = uniqueIds.get(pieceId)
                    delete newData["@version"]
                    change.osmChange.create.way.push(newData)
                }
            }
        }

        // the other relations these ways are members of
        const parents = structuredClone(await parentsPromise)
        for (const parent of updateRelationsAfterSplit(relationId, splitWayIds, parents, piecesByWay, wayById, uniqueIds, nativeIds)) {
            stripMetadata(parent, includeChangesetId)
            change.osmChange.modify.relation.push(parent)
        }
    }

    const relationData = await relationPromise
    const currentVersion = Number(relationData["@version"])
    if (baseVersion != null && currentVersion !== Number(baseVersion))
        throw new ApiError(
            409,
            `Conflict: Relation ${relationId} was modified on OpenStreetMap after it was loaded (version ${baseVersion}, now ${currentVersion}).`,
            ERROR_RELATION_CONFLICT,
            { type: "relation", id: Number(relationId) },
        )
    stripMetadata(relationData, includeChangesetId)
    relationData.member = route.members.map((member) => ({
        "@type": member.type,
        "@ref": uniqueIds.get(member.id) ?? member.id,
        "@role": member.role,
    }))
    // members before tags, as OpenStreetMap writes them
    if ("tag" in relationData) {
        const tag = relationData.tag
        delete relationData.tag
        relationData.tag = tag
    }
    change.osmChange.modify.relation.push(relationData)

    return buildXml(change, { pretty: !includeChangesetId })
}

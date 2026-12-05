// Stops and platforms, and grouping them into "collections": one platform
// and/or one stop position that belong together.
//
// A stop is { id, type, member, latLng, tags, name, groupName, highway, public_transport };
// a collection is { platform, stop }, either of which may be null.
import { linearSumAssignment } from "./assignment.js"
import { BUS_COLLECTION_SEARCH_AREA } from "./config.js"
import { elementId } from "./elementId.js"
import { extract, tokenRatio } from "./fuzz.js"
import { haversineDistance, radians, radiansPair } from "./geo.js"
import { extractNumbers, normalizeName } from "./names.js"
import { HaversineIndex, connectedComponents } from "./spatial.js"

export const PLATFORM = "platform"
export const STOP_POSITION = "stop_position"

export const bestOf = (collection) => collection.platform ?? collection.stop
export const typedId = (stop) => `${stop.type}/${stop.id}`

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// data: an element with lat, lon and tags, as Overpass returns it
export const stopFromData = (data) => {
    const tags = data.tags

    let name = (tags.name ?? "").trim()
    let localRef = (tags.local_ref ?? "").trim()

    // "ref" and "ref:*" tags, as "(123;operator:45)"
    const refTags = Object.entries(tags)
        .filter(([k]) => k === "ref" || k.startsWith("ref:"))
        .map(([k, v]) => [k.slice(4), v])
        .sort((a, b) => compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]))
    const refParts = new Set()
    for (const [k, v] of refTags) for (const part of v.split(";")) refParts.add(`${k}${k ? ":" : ""}${part.trim()}`)
    let ref = [...refParts].join(";")

    // ignore local_ref if it's already part of the name
    if (name && localRef && name.endsWith(localRef)) localRef = ""

    if (ref) ref = `(${ref})`

    name = normalizeName(`${name} ${localRef} ${ref}`, { whitespace: true })
    const groupName = normalizeName(name, { lower: true, special: true, number: true })

    if (tags.public_transport !== PLATFORM && tags.public_transport !== STOP_POSITION)
        throw new Error(`Unknown public transport type: ${tags.public_transport}`)

    return {
        id: elementId(data.id),
        type: data.type,
        member: null,
        latLng: [data.lat, data.lon],
        tags: tags,
        name: name,
        groupName: groupName,
        highway: tags.highway ?? null,
        public_transport: tags.public_transport,
    }
}

const isSubset = (a, b) => {
    for (const item of a) if (!b.has(item)) return false
    return true
}

// For each primary element, the element that goes with it (or null).
const assign = (primary, elements, allowElementReuse) => {
    const none = () => primary.map(() => null)

    if (elements.length >= 2) {
        if (elements.length < primary.length) {
            if (!allowElementReuse) return none()
            // the closest element to each primary
            const tree = new HaversineIndex(elements.map((e) => radiansPair(e.latLng)))
            return primary.map((p) => elements[tree.nearest(radiansPair(p.latLng))[1]])
        }

        // minimize the total distance between each primary and its element
        const distances = primary.map((p) => elements.map((e) => haversineDistance(p.latLng, e.latLng)))
        const [, columns] = linearSumAssignment(distances)
        return columns.map((j) => elements[j])
    }

    if (elements.length === 1) {
        if (!allowElementReuse && primary.length > 1) return none()
        return primary.map(() => elements[0])
    }

    return none()
}

// 1. group by area
// 2. group by name in area
// 3. discard unnamed if in area with named
// 4. for each named group, pick best platform and best stop
export const buildStopCollections = (stops) => {
    if (stops.length === 0) return []

    const searchRad = radians(BUS_COLLECTION_SEARCH_AREA / 111_111)
    const coordinates = stops.map((stop) => radiansPair(stop.latLng))
    const tree = new HaversineIndex(coordinates, { cellMeters: BUS_COLLECTION_SEARCH_AREA })

    const collections = []

    for (const component of connectedComponents(
        stops.length,
        coordinates.map((c) => tree.within(c, searchRad)),
    )) {
        // group by name in area
        const nameGroups = new Map()
        for (const index of component) {
            const stop = stops[index]
            const group = nameGroups.get(stop.groupName)
            if (group) group.push(stop)
            else nameGroups.set(stop.groupName, [stop])
        }

        // discard unnamed if in area with named; never discard platforms
        if (nameGroups.size > 1 && nameGroups.has("")) {
            const unnamed = nameGroups.get("").filter((s) => s.public_transport === PLATFORM)
            if (unnamed.length > 0) nameGroups.set("", unnamed)
            else nameGroups.delete("")
        }

        // expand short-name groups to long-name groups if possible
        if (nameGroups.size > 1) {
            const keys = [...nameGroups.keys()]
            const expandData = keys.map((key) => [key, extract(key, keys, { scorer: tokenRatio, scoreCutoff: 89 })])
            const totalScore = (targets) => targets.reduce((sum, t) => sum + t[1], 0)
            // highest total score first, then the shortest name
            expandData.sort((a, b) => totalScore(b[1]) - totalScore(a[1]) || Array.from(a[0]).length - Array.from(b[0]).length)

            for (const [expandKey, targetData] of expandData) {
                const expandNumbers = extractNumbers(expandKey)
                const expandGroup = nameGroups.get(expandKey)
                const expandKinds = new Set(expandGroup.map((s) => s.public_transport))
                let expanded = false

                for (const [targetKey] of targetData) {
                    if (targetKey === expandKey) continue

                    // expand non-numeric to numeric, or numeric to numeric when equal
                    if (!isSubset(expandNumbers, extractNumbers(targetKey))) continue

                    // skip if the target group was expanded itself
                    const targetGroup = nameGroups.get(targetKey)
                    if (!targetGroup || targetGroup.length === 0) continue

                    // expand only if the target doesn't share any public_transport types
                    if (targetGroup.some((s) => expandKinds.has(s.public_transport))) continue

                    targetGroup.push(...expandGroup)
                    expanded = true
                }

                if (expanded) nameGroups.delete(expandKey)
            }
        }

        // for each named group, pick best platform and best stop
        for (const group of nameGroups.values()) {
            // sorted for deterministic results
            const platforms = group.filter((s) => s.public_transport === PLATFORM).sort((a, b) => compareStrings(a.id, b.id))
            const stopPositions = group.filter((s) => s.public_transport === STOP_POSITION).sort((a, b) => compareStrings(a.id, b.id))

            const platformsExplicit = platforms.filter((e) => e.highway === "bus_stop")
            const platformsImplicit = platforms.filter((e) => e.highway !== "bus_stop")
            const stopsExplicit = stopPositions.filter((e) => e.highway === "bus_stop")
            const stopsImplicit = stopPositions.filter((e) => e.highway !== "bus_stop")

            if (platformsExplicit.length > 0) {
                const assigned = assign(platformsExplicit, stopPositions, true)
                for (const [i, platform] of platformsExplicit.entries()) collections.push({ platform, stop: assigned[i] })
            } else if (stopsExplicit.length > 0) {
                const assigned = assign(stopsExplicit, platforms, false)
                for (const [i, stop] of stopsExplicit.entries()) collections.push({ platform: assigned[i], stop })
            } else if (platformsImplicit.length > 0 && stopsImplicit.length > 0) {
                const assigned = assign(platformsImplicit, stopPositions, true)
                for (const [i, platform] of platformsImplicit.entries()) collections.push({ platform, stop: assigned[i] })
            } else if (platformsImplicit.length > 0) {
                for (const platform of platformsImplicit) collections.push({ platform, stop: null })
            } else {
                for (const stop of stopsImplicit) collections.push({ platform: null, stop })
            }
        }
    }

    return collections
}

// Marks the collections whose platform or stop is a member of the relation
// (member: true). Returns new collections.
export const assignMembers = (collections, relation) => {
    const platformUse = new Map()
    const stopUse = new Map()
    const result = [...collections]

    const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1)
    for (const collection of result) {
        if (collection.platform) count(platformUse, typedId(collection.platform))
        if (collection.stop) count(stopUse, typedId(collection.stop))
    }

    const memberKey = (member) => `${member.type}/${elementId(member.ref)}`

    const memberKeys = new Set(relation.members.map(memberKey))

    // 1 pass: assign platform as a member for any platform
    for (const member of relation.members) {
        const key = memberKey(member)
        const uses = platformUse.get(key) ?? 0
        if (uses === 0) continue

        let i
        if (uses === 1) i = result.findIndex((c) => c.platform && typedId(c.platform) === key)
        else {
            // The platform is in several collections, one for each stop
            // position it is paired with (a platform between two tracks). The
            // relation says which one it means when it has that stop position
            // as a member too. When it does not, there is no telling.
            const meant = result.flatMap((c, j) => (c.platform && typedId(c.platform) === key && c.stop && memberKeys.has(typedId(c.stop)) ? [j] : []))
            if (meant.length !== 1) continue
            i = meant[0]
        }

        if (i !== -1) {
            const collection = result[i]
            result[i] = {
                platform: { ...collection.platform, member: true },
                stop: collection.stop ? { ...collection.stop, member: true } : null,
            }
        }
    }

    // 2 pass: assign stop as a member for stop w/o platform
    // reason: platform and stop may be miss-matched and belong to different collections
    for (const member of relation.members) {
        const key = memberKey(member)

        // collections may share the same stop; it's safe to use the stop as a
        // member indicator only if it's used by a single collection
        if (stopUse.get(key) !== 1) continue

        const i = result.findIndex((c) => !c.platform && c.stop && typedId(c.stop) === key)
        if (i !== -1) result[i] = { platform: null, stop: { ...result[i].stop, member: true } }
    }

    return result
}

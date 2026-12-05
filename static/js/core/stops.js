// Stops as the page holds them: a list of collections { platform, stop }, each
// a stop position, a platform, or a pair of the two that belong together. A
// collection is on the route or not as a whole, and is known by the platform,
// or by the stop position when there is no platform. No DOM.

// The element a collection is known by.
export const stopElement = (collection) => collection.platform ?? collection.stop ?? null

// "type,id" of that element: what drafts and the undo history keep.
export const stopKey = (collection) => {
    const element = stopElement(collection)
    return element ? `${element.type},${element.id}` : null
}

export const isStopMember = (collection) => stopElement(collection)?.member === true

// The keys of the collections on the route.
export const stopMemberKeys = (stops) => (stops ?? []).filter(isStopMember).map(stopKey)

// Makes exactly the collections with the given keys members, platform and stop
// position alike.
export const setStopMembers = (stops, memberKeys) => {
    const keys = new Set(memberKeys)

    for (const collection of stops) {
        if (!stopElement(collection)) continue

        const member = keys.has(stopKey(collection))
        if (collection.platform) collection.platform.member = member
        if (collection.stop) collection.stop.member = member
    }
}

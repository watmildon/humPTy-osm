// Stops as the page holds them: a list of collections { platform, stop }, each
// a stop position, a platform, or a pair of the two that belong together. A
// collection is on the route or not as a whole, and is known by the platform,
// or by the stop position when there is no platform. No DOM.
//
// Which platform goes with which stop position is worked out anew from every
// download, so a collection can come back in another grouping: most often, a
// stop position that stood alone at the edge of the map gets the platform that
// was just downloaded. What is remembered of a stop on the route (in a draft,
// across a download) is the key of the element it is known by, and a
// collection counts as remembered when either of its elements has that key.
//
// The stop position's key is not remembered for a pair: several platforms can
// be served from one stop position, and each of them is a collection with
// that same stop position. Only the platform tells them apart.

// The element a collection is known by.
export const stopElement = (collection) => collection.platform ?? collection.stop ?? null

// "type,id" of that element: what drafts and the undo history keep.
export const stopKey = (collection) => {
    const element = stopElement(collection)
    return element ? `${element.type},${element.id}` : null
}

// The keys of all elements of a collection: the platform's, the stop position's.
export const stopKeys = (collection) => [collection.platform, collection.stop].filter(Boolean).map((element) => `${element.type},${element.id}`)

export const isStopMember = (collection) => stopElement(collection)?.member === true

// The keys of the collections on the route.
export const stopMemberKeys = (stops) => (stops ?? []).filter(isStopMember).map(stopKey)

// Makes exactly the collections with an element among the given keys members,
// platform and stop position alike.
export const setStopMembers = (stops, memberKeys) => {
    const keys = new Set(memberKeys)

    for (const collection of stops) {
        if (!stopElement(collection)) continue

        const member = stopKeys(collection).some((key) => keys.has(key))
        if (collection.platform) collection.platform.member = member
        if (collection.stop) collection.stop.member = member
    }
}

// Stops as the page holds them: a list of collections { platform, stop }, each
// a stop position, a platform, or a pair of the two that belong together. A
// collection is on the route or not as a whole, and is known by the platform,
// or by the stop position when there is no platform. No DOM.
//
// An element can be in several collections. Platforms served from the same
// stop position each form a collection with it; a platform between two tracks
// forms one with the stop position on each. So what tells collections apart
// is the pair, and that is what is remembered of a stop on the route (in a
// draft, in the undo history, across a download): the key of the collection,
// which names both elements.
//
// Which platform goes with which stop position is worked out anew from every
// download, so a collection can come back in another grouping: most often, a
// stop position that stood alone at the edge of the map gets the platform that
// was just downloaded. A remembered collection that is no longer there as it
// was is therefore looked for by one element: its platform, or its stop
// position when it had no platform. Keys saved before pairs were remembered
// (a platform's key for a pair) are found the same way.

// The element a collection is known by.
export const stopElement = (collection) => collection.platform ?? collection.stop ?? null

// "type,id" of that element: what drafts and the undo history keep.
export const stopKey = (collection) => {
    const element = stopElement(collection)
    return element ? `${element.type},${element.id}` : null
}

// The keys of all elements of a collection: the platform's, the stop position's.
export const stopKeys = (collection) => [collection.platform, collection.stop].filter(Boolean).map((element) => `${element.type},${element.id}`)

// The key of a collection: of both elements for a pair ("way,1+node,2"),
// otherwise of the one there is. null for an empty collection.
export const collectionKey = (collection) => stopKeys(collection).join("+") || null

// The element by which a collection with the given key is looked for when it
// is no longer there as it was.
const looseElement = (key) => key.split("+")[0]

// The index of the collection that a remembered key stands for, or -1.
export const findCollection = (stops, key) => {
    const exact = stops.findIndex((collection) => collectionKey(collection) === key)
    return exact !== -1 ? exact : stops.findIndex((collection) => stopKeys(collection).includes(looseElement(key)))
}

export const isStopMember = (collection) => stopElement(collection)?.member === true

// The keys of the collections on the route.
export const stopMemberKeys = (stops) => (stops ?? []).filter(isStopMember).map(collectionKey)

// Makes exactly the collections that the given keys stand for members,
// platform and stop position alike.
export const setStopMembers = (stops, memberKeys) => {
    const remembered = new Set(memberKeys)
    const present = new Set(stops.map(collectionKey))

    // what is remembered but not there as it was is looked for by one element
    const loose = new Set([...remembered].filter((key) => !present.has(key)).map(looseElement))

    for (const collection of stops) {
        if (!stopElement(collection)) continue

        const member = remembered.has(collectionKey(collection)) || stopKeys(collection).some((key) => loose.has(key))
        if (collection.platform) collection.platform.member = member
        if (collection.stop) collection.stop.member = member
    }
}

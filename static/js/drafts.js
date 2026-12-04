// Unsaved changes, kept in localStorage with one draft per relation, so that
// they survive a login redirect, a page reload, a crash or a power cut. A
// draft is removed when its changes are uploaded or the user discards them.
//
// A draft holds only what the user decided, not the map data: that is fetched
// again on restore (from the same map cells) and the decisions are put back on.
//
// {
//   format: 1,
//   relationId: 123,
//   nameOrRef: "Line 5",
//   savedAt: "2026-12-03T10:00:00.000Z",
//   relationVersion: 42,             // the relation version the changes started from
//   downloadHistory: {...},          // which map cells were downloaded
//   ways: { "123": true, ... },      // membership of every loaded way
//   nodes: { "123": [1, 2, 3], ... },  // nodes of the pieces of ways in use (see wayPieces.js);
//                                    // absent in drafts saved before it was added
//   stops: ["node,456", ...],        // member stops, keyed as in busStopsLayer.js
//   startWay: "123", stopWay: "789",
// }

const KEY_PREFIX = "relatify.draft."
const FORMAT = 1
const MAX_DRAFTS = 20

const keyFor = (relationId) => `${KEY_PREFIX}${relationId}`

const parse = (text) => {
    try {
        const draft = JSON.parse(text)
        if (draft?.format !== FORMAT || !Number.isInteger(draft.relationId)) return null
        if (typeof draft.ways !== "object" || draft.ways === null || !Array.isArray(draft.stops)) return null
        if (typeof draft.savedAt !== "string") return null
        return draft
    } catch {
        return null
    }
}

const allKeys = () => {
    const keys = []
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(KEY_PREFIX)) keys.push(key)
    }
    return keys
}

// Every readable draft, newest first. Unreadable ones are removed.
const allDrafts = () => {
    const drafts = []
    for (const key of allKeys()) {
        const draft = parse(localStorage.getItem(key))
        if (draft && key === keyFor(draft.relationId)) drafts.push(draft)
        else localStorage.removeItem(key)
    }
    return drafts.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
}

export const loadDraft = (relationId) => {
    const text = localStorage.getItem(keyFor(relationId))
    if (text === null) return null

    const draft = parse(text)
    if (draft?.relationId !== relationId) {
        console.warn(`Ignoring an unreadable draft for relation ${relationId}`)
        localStorage.removeItem(keyFor(relationId))
        return null
    }
    return draft
}

export const listDrafts = () =>
    allDrafts().map(({ relationId, nameOrRef, savedAt }) => ({ relationId, nameOrRef, savedAt }))

export const removeDraft = (relationId) => localStorage.removeItem(keyFor(relationId))

// Removes the oldest draft other than the given relation's; false if none.
const removeOldestOther = (relationId) => {
    const oldest = allDrafts()
        .filter((d) => d.relationId !== relationId)
        .pop()
    if (!oldest) return false
    removeDraft(oldest.relationId)
    return true
}

// Returns false if the draft could not be stored.
export const saveDraft = (draft) => {
    const key = keyFor(draft.relationId)
    const text = JSON.stringify({ ...draft, format: FORMAT, savedAt: new Date().toISOString() })

    // older drafts make room for a new one
    if (localStorage.getItem(key) === null)
        while (allKeys().length >= MAX_DRAFTS && removeOldestOther(draft.relationId));

    for (;;) {
        try {
            localStorage.setItem(key, text)
            return true
        } catch (error) {
            // storage is full
            if (!removeOldestOther(draft.relationId)) {
                console.error(error)
                return false
            }
        }
    }
}

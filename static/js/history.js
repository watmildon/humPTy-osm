// Undo and redo for the editor: a stack of the changes the user made, and what
// each of them means for the data that is loaded now. Nothing here touches the
// page; edits.js applies the result.
//
// An entry holds, for everything the change touched, its value before and after:
//
// {
//   label: "Remove way",
//   ways: [{ id: "123_2_5", nodes: [1, 2, 3], before: true, after: false }],
//   stops: [{ key: "node,456", before: false, after: true }],
//   start: { before: { id, nodes }, after: { id, nodes } },   // the first way of the route
//   stop: { before: { id, nodes }, after: { id, nodes } },    // the last way
// }
//
// Ways are kept with their nodes, as the pieces of a way can be cut differently
// by the time the entry is undone (see wayPieces.js).
import { findPiece, findPieces } from "./wayPieces.js"

export const HISTORY_LIMIT = 100

// As in busStopsLayer.js: "type,id" of the platform, or of the stop when
// there is no platform.
export const stopKey = (collection) => {
    const element = collection.platform ?? collection.stop
    return element ? `${element.type},${element.id}` : null
}

const isMember = (collection) => (collection.platform ?? collection.stop)?.member === true

const pieceRef = (way) => (way ? { id: way.id, nodes: way.nodes } : null)

// --- entries ---

// The given pieces become members, or stop being members.
export const waysEntry = (label, pieces, member) => ({
    label,
    ways: pieces.filter((p) => p.member !== member).map((p) => ({ id: p.id, nodes: p.nodes, before: p.member, after: member })),
})

export const stopEntry = (label, collection, member) => ({
    label,
    stops: isMember(collection) === member ? [] : [{ key: stopKey(collection), before: !member, after: member }],
})

// which: "start" or "stop"
export const endpointEntry = (label, which, before, after) =>
    before?.id === after?.id ? { label } : { label, [which]: { before: pieceRef(before), after: pieceRef(after) } }

export const isEmptyEntry = (entry) => !(entry.ways?.length || entry.stops?.length || entry.start || entry.stop)

// --- what an entry means for the loaded data ---

// state: { ways: { id: piece }, stops: [collection], startWay, stopWay }
// direction: "undo" or "redo" (also for doing it the first time)
// -> {
//   ways: [[id, member]], stops: [[index, member]],   only those that change
//   start, stop: the piece to move to, when it changes
//   points: [latLng] of everything that changes
// }
export const resolveEntry = (entry, direction, state) => {
    const side = direction === "undo" ? "before" : "after"
    const result = { ways: [], stops: [], points: [] }

    for (const which of ["start", "stop"]) {
        const ref = entry[which]?.[side]
        if (!ref) continue
        const piece = findPiece(ref, state.ways)
        const current = which === "start" ? state.startWay : state.stopWay
        if (!piece || piece.id === current?.id) continue
        result[which] = piece
        result.points.push(piece.midpoint ?? piece.latLngs[0])
    }

    // the first and the last way of the route stay members
    const endpointIds = new Set([(result.start ?? state.startWay)?.id, (result.stop ?? state.stopWay)?.id])

    const members = new Map()
    for (const item of entry.ways ?? []) for (const piece of findPieces(item, state.ways)) members.set(piece.id, item[side])
    for (const [id, member] of members) {
        const piece = state.ways[id]
        if (piece.member === member || (!member && endpointIds.has(id))) continue
        result.ways.push([id, member])
        result.points.push(...piece.latLngs)
    }

    for (const item of entry.stops ?? []) {
        const index = state.stops.findIndex((collection) => stopKey(collection) === item.key)
        if (index === -1 || isMember(state.stops[index]) === item[side]) continue
        result.stops.push([index, item[side]])
        result.points.push((state.stops[index].platform ?? state.stops[index].stop).latLng)
    }

    return result
}

// --- the stack ---

const isRef = (ref) => ref === null || (typeof ref?.id === "string" && (ref.nodes === undefined || Array.isArray(ref.nodes)))
const isChange = (change) => change === undefined || (isRef(change?.before) && isRef(change?.after))

const isEntry = (entry) =>
    typeof entry?.label === "string" &&
    (entry.ways ?? []).every?.((w) => isRef(w) && w !== null && typeof w.before === "boolean" && typeof w.after === "boolean") &&
    (entry.stops ?? []).every?.((s) => typeof s?.key === "string" && typeof s.before === "boolean" && typeof s.after === "boolean") &&
    isChange(entry.start) &&
    isChange(entry.stop)

// onChange is called whenever what can be undone or redone changes.
export const createHistory = ({ limit = HISTORY_LIMIT, onChange = () => {} } = {}) => {
    let undoStack = []
    let redoStack = []

    const move = (from, to) => {
        const entry = from.pop() ?? null
        if (entry) {
            to.push(entry)
            onChange()
        }
        return entry
    }

    return {
        // A new change: what was undone before it can no longer be redone.
        push(entry) {
            undoStack.push(entry)
            if (undoStack.length > limit) undoStack.splice(0, undoStack.length - limit)
            redoStack = []
            onChange()
        },
        // -> the entry to undo (or redo), or null
        undo: () => move(undoStack, redoStack),
        redo: () => move(redoStack, undoStack),
        get undoLabel() {
            return undoStack.at(-1)?.label ?? null
        },
        get redoLabel() {
            return redoStack.at(-1)?.label ?? null
        },
        clear() {
            undoStack = []
            redoStack = []
            onChange()
        },
        // for a draft
        save: () => ({ undo: undoStack, redo: redoStack }),
        // Replaces the stacks with saved ones, or with nothing if those cannot be read.
        load(saved) {
            const readable = [saved?.undo, saved?.redo].every((entries) => Array.isArray(entries) && entries.every(isEntry))
            undoStack = readable ? saved.undo.slice(-limit) : []
            redoStack = readable ? saved.redo.slice(-limit) : []
            onChange()
        },
    }
}

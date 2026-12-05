// Unsaved changes (see core/drafts.js). Once the user changes something, every
// change is saved as a draft until it is uploaded or discarded. There is one
// draft: changing another relation replaces it.
import { saveDraft } from "./core/drafts.js"
import { session } from "./session.js"

let saveFailed = false
const failureListeners = []

// listener(): called when saving stops working (not for every failed save after that).
export const onDraftSaveFailure = (listener) => failureListeners.push(listener)

export const saveCurrentDraft = () => {
    const content = session.toDraft()
    if (!content) return

    // when there is no room for the undo history, the changes go without it
    const saved = saveDraft({ ...content.draft, history: content.history }) || saveDraft(content.draft)

    if (!saved && !saveFailed) for (const listener of failureListeners) listener()
    saveFailed = !saved
}

// Every change the user makes is saved straight away.
session.on("edit", saveCurrentDraft)

session.on("clear", () => {
    saveFailed = false
})

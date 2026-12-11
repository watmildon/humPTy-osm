// The undo and redo buttons and their keys. The changes themselves, and what
// can be undone, are in the session.
import { isAnyInView, moveToShow } from "./map.js"
import { session } from "./session.js"

const editView = document.getElementById("view-edit")
const undoBtn = editView.querySelector(".btn-undo")
const redoBtn = editView.querySelector(".btn-redo")

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

// What a button says on hover (see .edit-toolbar in style.css), and to screen readers.
const describe = (button, text) => {
    button.dataset.tip = text
    button.setAttribute("aria-label", text)
}

const updateButtons = () => {
    const { undoLabel, redoLabel } = session
    undoBtn.disabled = undoLabel === null
    redoBtn.disabled = redoLabel === null
    describe(undoBtn, undoLabel === null ? "Nothing to undo" : `Undo: ${undoLabel} (${isMac ? "⌘Z" : "Ctrl+Z"})`)
    describe(redoBtn, redoLabel === null ? "Nothing to redo" : `Redo: ${redoLabel} (${isMac ? "⇧⌘Z" : "Ctrl+Y"})`)
}

session.on("history", updateButtons)
updateButtons()

// Moves the map to a change (as returned by the session) when none of it is in view.
const showChange = (changes) => {
    if (changes && changes.points.length > 0 && !isAnyInView(changes.points)) moveToShow(changes.points)
}

const undo = () => showChange(session.undo())
const redo = () => showChange(session.redo())

undoBtn.onclick = undo
redoBtn.onclick = redo

document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    if (editView.classList.contains("d-none") || document.querySelector(".modal.show")) return
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return

    const key = e.key.toLowerCase()
    if (key === "z" && !e.shiftKey) undo()
    else if ((key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey)) redo()
    else return

    e.preventDefault()
})

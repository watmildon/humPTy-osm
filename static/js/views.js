// The panel over the map shows one of three views: load (pick a relation),
// edit (the editor's notices and warnings) and submit (the summary and the
// upload). Which one is shown is kept here; what is in them is in loadView.js,
// editView.js and submitView.js.
import { session } from "./session.js"

const relationIdElements = document.querySelectorAll(".view .relation-id")
const relationUrlElements = document.querySelectorAll(".view .relation-url")

let activeView = "load"

export const currentView = () => activeView

export const switchView = (name) => {
    const className = `view-${name}`

    for (const view of document.querySelectorAll(".view")) {
        if (view.id === className) view.classList.remove("d-none")
        else view.classList.add("d-none")
    }

    activeView = name
}

// the headings of the edit and the submit view name the relation
session.on("load", () => {
    for (const element of relationIdElements) element.innerText = `${session.relationId}`
    for (const element of relationUrlElements) element.href = `https://www.openstreetmap.org/relation/${session.relationId}`
})

// a relation that is closed leaves the load view
session.on("clear", () => switchView("load"))

// After signing in to upload, the page comes back and goes straight on to the
// summary, once there is a route that can be finished. The wish is made when
// the page loads and is used up by the first route (see editView.js).
let submitWanted = false

export const wantSubmit = (wanted) => {
    submitWanted = wanted
}

export const takeSubmitWish = () => {
    const wanted = submitWanted
    submitWanted = false
    return wanted
}

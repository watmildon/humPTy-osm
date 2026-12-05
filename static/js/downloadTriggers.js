// Downloads more map around the ways the user adds to the route, and the same
// map again on request (see core/downloadQueue.js).
import { call } from "./api.js"
import { createDownloadQueue } from "./core/downloadQueue.js"
import { hideDownloadBar, showDownloadBar } from "./map.js"
import { session } from "./session.js"

const downloads = createDownloadQueue({
    session,
    call,
    onBusy: (busy) => (busy ? showDownloadBar() : hideDownloadBar()),
    onError: (error) => console.error(error),
})

// Downloads the loaded map again and keeps the user's changes. Resolves to
// false when the relation was closed in the meantime; rejects when it failed.
export const refreshMapData = () => downloads.refresh()

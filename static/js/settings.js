import { config } from "../../config.js"
import { call } from "./api.js"

const STORAGE_KEY = "relatify.overpassUrls"

const parseUrls = (text) =>
    text
        .split(/\s+/)
        .map((url) => url.trim())
        .filter((url) => url.length > 0)

export const getCustomOverpassUrls = () => {
    try {
        return parseUrls(localStorage.getItem(STORAGE_KEY) ?? "")
    } catch {
        return []
    }
}

export const getOverpassUrls = () => {
    const custom = getCustomOverpassUrls()
    return custom.length > 0 ? custom : config.defaultOverpassUrls
}

const validate = (urls) => {
    for (const url of urls) {
        let parsed
        try {
            parsed = new URL(url)
        } catch {
            return `Not a valid URL: ${url}`
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return `URL must start with https:// or http://: ${url}`
        const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
        if (window.location.protocol === "https:" && parsed.protocol === "http:" && !isLocal)
            return `This page is served over https, so the browser will block ${parsed.protocol}// endpoints. Use an https:// URL.`
    }
    return null
}

// Sends the current settings to the Python core.
export const applySettings = () =>
    call("configure", {
        overpassUrls: getOverpassUrls(),
        website: window.location.origin + window.location.pathname,
    })

const modalElement = document.getElementById("settings-modal")
const form = document.getElementById("settings-form")
const textarea = form.querySelector("textarea[name=overpass-urls]")
const errorElement = form.querySelector(".settings-error")
const defaultsElement = form.querySelector(".settings-defaults")

modalElement.addEventListener("show.bs.modal", () => {
    textarea.value = getCustomOverpassUrls().join("\n")
    errorElement.classList.add("d-none")
    defaultsElement.innerText = config.defaultOverpassUrls.join("\n")
})

form.addEventListener("submit", async (e) => {
    e.preventDefault()

    const urls = parseUrls(textarea.value)
    const problem = validate(urls)
    if (problem) {
        errorElement.innerText = problem
        errorElement.classList.remove("d-none")
        return
    }

    if (urls.length > 0) localStorage.setItem(STORAGE_KEY, urls.join("\n"))
    else localStorage.removeItem(STORAGE_KEY)

    try {
        await applySettings()
        bootstrap.Modal.getInstance(modalElement).hide()
    } catch (error) {
        errorElement.innerText = error.detail ?? String(error)
        errorElement.classList.remove("d-none")
    }
})

form.querySelector(".btn-reset").addEventListener("click", () => {
    textarea.value = ""
})

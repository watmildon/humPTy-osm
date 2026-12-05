// Helpers that need the page. Text helpers that do not are in core/text.js.

export const createElementFromHTML = (html) => {
    let body = undefined

    html = html.trim()

    if (html.startsWith("<tr")) body = document.createElement("tbody")
    else body = document.createElement("div")

    body.innerHTML = html
    return body.firstChild
}

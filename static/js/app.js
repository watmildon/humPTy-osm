// Page entry point.
import { config } from "../../config.js"
import { completeLogin, fetchUser, loginAvailable, logout } from "./auth.js"
import { showMessage } from "./messageBox.js"
import { applySettings } from "./settings.js"
import { escapeHtml } from "./utils.js"

// Finish a login first: it restores the address (including ?relation=) that
// the menu reads when it loads.
const loginError = await completeLogin()

applySettings().catch((error) => console.error(error))

const { loginAndReturn, updateUploadButton } = await import("./menu.js")

if (loginError) showMessage("danger", "❌ Login failed", escapeHtml(loginError))

// links to the source code of this deployment
for (const item of document.querySelectorAll("[data-repository-link]")) {
    if (!config.repositoryUrl) continue
    item.querySelector("a").href = config.repositoryUrl.replace(/\/$/, "") + item.dataset.repositoryLink
    item.classList.remove("d-none")
}

const userBox = document.getElementById("user-box")

const renderUser = (user) => {
    userBox.innerHTML = ""

    if (!user) {
        if (!loginAvailable()) return

        const button = document.createElement("button")
        button.className = "btn btn-sm btn-light"
        button.innerText = "Login with OpenStreetMap"
        button.onclick = () => loginAndReturn()
        userBox.appendChild(button)
        return
    }

    if (user.img?.href) {
        const img = document.createElement("img")
        img.className = "me-1 rounded"
        img.src = user.img.href
        img.width = 28
        img.height = 28
        img.alt = "Profile picture"
        userBox.appendChild(img)
    }

    const name = document.createElement("a")
    name.className = "me-2 link-dark link-offset-1 link-underline-opacity-0 link-underline-opacity-50-hover"
    name.href = `https://www.openstreetmap.org/user/${encodeURIComponent(user.display_name)}`
    name.target = "_blank"
    name.rel = "noopener"
    name.innerText = user.display_name
    userBox.appendChild(name)

    const button = document.createElement("button")
    button.className = "btn btn-sm btn-light"
    button.innerText = "Logout"
    button.onclick = () => {
        logout()
        renderUser(null)
        updateUploadButton()
    }
    userBox.appendChild(button)
}

renderUser(await fetchUser())
// fetchUser clears a token that OpenStreetMap no longer accepts
updateUploadButton()

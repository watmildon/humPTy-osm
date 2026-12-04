const messageModalSelector = document.getElementById("message-modal")
const messageModal = new bootstrap.Modal(messageModalSelector, {})
const messageModalHeader = messageModalSelector.querySelector(".modal-header")
const messageModalTitle = messageModalSelector.querySelector(".modal-title")
const messageModalBody = messageModalSelector.querySelector(".modal-body")

// The symbol in front of the title, by colour.
const ICONS = { danger: "x", success: "checkmark" }

// color: a Bootstrap colour name. title and body are HTML.
export const showMessage = (color, title, body) => {
    for (const className of messageModalHeader.classList) {
        if (className.startsWith("bg-")) {
            messageModalHeader.classList.remove(className)
        }
    }

    messageModalHeader.classList.add(`bg-${color}`)
    const icon = ICONS[color] ? `<span class="ph ph-${ICONS[color]}" aria-hidden="true"></span> ` : ""
    messageModalTitle.innerHTML = icon + title
    messageModalBody.innerHTML = body
    messageModal.show()
}

window.showMessage = showMessage

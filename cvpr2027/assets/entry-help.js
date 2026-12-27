// Help is local to the form. It never submits, reads or changes a prediction.
(() => {
    const form = document.getElementById("prediction-form");
    let active = null;
    let pinned = false;
    let dismissTimer;

    function close() {
        clearTimeout(dismissTimer);
        if (!active) return;
        active.button.setAttribute("aria-expanded", "false");
        active.panel.hidden = true;
        active = null;
        pinned = false;
    }

    function place() {
        if (!active) return;
        const { wrap, panel } = active;
        const rect = wrap.parentElement.getBoundingClientRect();
        const above = rect.top - 12;
        const below = window.innerHeight - rect.bottom - 12;
        // Prefer the space above so the input remains visible while reading.
        const up = above >= panel.scrollHeight + 4 || above >= below;
        wrap.classList.toggle("opens-up", up);
        panel.style.maxHeight = Math.max(100, up ? above : below) + "px";
    }

    function open(item, pin = false) {
        if (pinned && !pin) return;
        close();
        active = item;
        pinned = pin;
        item.panel.hidden = false;
        item.panel.scrollTop = 0;
        item.button.setAttribute("aria-expanded", "true");
        place();
    }

    for (const wrap of form.querySelectorAll(".entry-help")) {
        const panel = wrap.querySelector('[role="tooltip"]');
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "?";
        button.setAttribute("aria-label", "Help for " + wrap.previousElementSibling.textContent);
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-controls", panel.id);
        button.setAttribute("aria-describedby", panel.id);
        wrap.prepend(button);
        const item = { wrap, button, panel };

        wrap.addEventListener("pointerenter", event => {
            if (event.pointerType === "touch") return;
            if (active === item) clearTimeout(dismissTimer);
            else open(item);
        });
        wrap.addEventListener("pointerleave", () => {
            if (active === item && !pinned) dismissTimer = setTimeout(close, 150);
        });
        button.addEventListener("focus", () => {
            if (button.matches(":focus-visible")) open(item);
        });
        button.addEventListener("click", () => {
            if (active === item && pinned) close();
            else open(item, true);
        });
    }

    document.addEventListener("click", event => {
        if (active && !active.wrap.contains(event.target)) close();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" || event.key === "Tab") close();
        if (active && event.target === active.button && ["ArrowUp", "ArrowDown"].includes(event.key)) {
            const panel = active.panel;
            if (panel.scrollHeight > panel.clientHeight) {
                event.preventDefault();
                panel.scrollTop += event.key === "ArrowUp" ? -48 : 48;
            }
        }
    });
    window.addEventListener("resize", place);
    // Tabbing can focus the next button before the browser scrolls it into view.
    window.addEventListener("scroll", place, { passive: true });
    form.addEventListener("reset", close);
})();

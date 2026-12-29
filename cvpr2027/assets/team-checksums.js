const files = ["predictions.zip", "reproduction.zip"];
const digest = /^[0-9a-f]{64}$/i;
const invalid = "Paste a complete 64-character SHA-256, its matching checksum line, or both lines of SHA256SUMS.";

// Only discard the informational footer printed after submit.py's two hashes.
// Unknown text and additional digests must never select a hash by accident.
function isFooter(line) {
    return !/[0-9a-f]{64}/i.test(line) && (
        /^Checksums saved to .+[\\/]SHA256SUMS\. Keep this file locally\.$/.test(line) ||
        /^Review both ZIPs in .+ before sharing\. Nothing has been uploaded\.$/.test(line) ||
        line === "Share both privately with the organizer. Submit both links and checksums in one entry." ||
        line === "https://l2s-workshop.github.io/cvpr2027/team-registration.html?mode=login"
    );
}

function parseChecksums(text, target) {
    if (text.length > 8192) return { error: invalid };
    const lines = text.trim().split(/\r\n?|\n/).map(line => line.trim());
    const includesFooter = isFooter(lines.at(-1));
    while (lines.length && isFooter(lines.at(-1))) lines.pop();
    const words = lines.join(" ").trim().split(/\s+/);
    const values = new Map();
    while (words.length && values.size < 2) {
        if (/^SHA-?256:?$/i.test(words[0])) words.shift();
        const hash = words.shift();
        if (!digest.test(hash)) return { error: invalid };
        // A bare digest belongs to the field where it was pasted. For a pair,
        // require both filenames, even if the order happens to match the form.
        const label = words.shift();
        if (label && /[0-9a-f]{64}/i.test(label)) return { error: invalid };
        const file = !label && !values.size ? target
            : label?.replace(/^\*/, "").split(/[\\/]/).pop().toLowerCase();
        if (!files.includes(file) || values.has(file)) return { error: invalid };
        values.set(file, hash.toLowerCase());
    }
    if (words.length || (includesFooter && values.size !== 2)) return { error: invalid };
    if (!values.has(target)) return { error: "That line is for " + [...values.keys()][0] + ". Paste the line for " + target + " here." };
    if (values.size === 2 && new Set(values.values()).size !== 2) {
        return { error: "The two ZIPs must have different checksums. Check your files and try again." };
    }
    return { values };
}

export function bindChecksums(form, signal) {
    const fields = new Map([
        [files[0], form.elements.namedItem("sha256")],
        [files[1], form.elements.namedItem("reproductionSha256")]
    ]);

    function feedback(field, error = "", message = "") {
        const note = document.getElementById(field.id + "-note");
        field.setCustomValidity(error);
        if (error) field.setAttribute("aria-invalid", "true");
        else field.removeAttribute("aria-invalid");
        note.textContent = error || message;
        note.dataset.state = error ? "error" : "";
        note.hidden = !note.textContent;
    }

    function apply(file, field, text) {
        clearConfirmation();
        const { values, error } = parseChecksums(text, file);
        if (error) return feedback(field, error);
        if (values.size === 2) {
            for (const [name, input] of fields) {
                const old = input.value.trim().toLowerCase();
                if (old && old !== values.get(name)) {
                    return feedback(field, "The pair differs from the current checksums. Clear both fields before pasting a new pair.");
                }
            }
        }
        for (const [name, hash] of values) {
            const input = fields.get(name);
            input.value = hash;
            feedback(input);
        }
        if (values.size === 2) feedback(field, "", "Both checksums filled by filename.");
    }

    function clearConfirmation() {
        for (const field of fields.values()) {
            if (!field.validity.customError) feedback(field);
        }
    }

    for (const [file, field] of fields) {
        // A single-line input strips line breaks before the input event.
        field.addEventListener("paste", event => {
            if (!event.clipboardData) return;
            event.preventDefault();
            apply(file, field, event.clipboardData.getData("text/plain"));
        }, { signal });
        field.addEventListener("input", event => {
            if (event.isComposing) return;
            if (/^[0-9a-f]{0,63}$/i.test(field.value)) {
                clearConfirmation();
                feedback(field);
            } else apply(file, field, field.value);
        }, { signal });
    }
    const clear = () => fields.forEach(field => feedback(field));
    form.addEventListener("reset", clear, { signal });
    signal.addEventListener("abort", clear, { once: true });
}

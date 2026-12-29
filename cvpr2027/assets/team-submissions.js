import {
    collection, doc, getDocFromServer, getDocsFromServer, query, serverTimestamp,
    runTransaction, setDoc, where
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { getToken } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app-check.js";
import { appCheck, auth, db } from "./firebase-services.js";
import { bindChecksums } from "./team-checksums.js";
import { isValidEmail } from "./team-validation.js";

const byId = id => document.getElementById(id);
const drivePattern = /^[a-zA-Z0-9_-]{10,150}$/;
const checksumPattern = /^[0-9a-f]{64}$/;
const windowMs = 30 * 24 * 60 * 60 * 1000;
const receiptTimes = state => state ? [...state.priorTimes, state.createdAt] : [];
const labels = {
    queued: "Queued", scoring: "Scoring", scored: "Scored",
    rejected: "Rejected", review: "Under organizer review"
};
const received = "Entry received. Refresh your entries to check scoring progress.";
const settingsChanged = "Submission settings changed. Refresh your entries and check the sharing address before submitting.";
const denied = error => ["permission-denied", "unauthenticated"].includes(error.code);
const retryable = error => denied(error) ||
    ["unavailable", "deadline-exceeded", "aborted", "unknown", "internal"].includes(error.code);

class EntryError extends Error {}

function describe(error) {
    if (error instanceof EntryError) return error.message;
    if (denied(error) || /^(auth|appCheck)\//.test(error.code)) {
        return "We could not verify access. Allow reCAPTCHA and select Refresh entries. If this continues, save your draft, sign out and sign in again.";
    }
    return "We could not confirm the request. Check your connection and select Refresh entries before trying again.";
}

function fileId(raw) {
    if (drivePattern.test(raw)) return raw;
    let url;
    try { url = new URL(raw); } catch { return null; }
    if (url.origin !== "https://drive.google.com" || url.username || url.password) return null;
    const id = url.pathname === "/open" ? url.searchParams.get("id")
        : url.pathname.match(/^\/file\/d\/([^/]+)(?:\/(?:view|preview|edit))?\/?$/)?.[1];
    return id && drivePattern.test(id) ? id : null;
}

function status(message, state = "") {
    const field = byId("entry-status");
    field.dataset.state = state;
    field.setAttribute("role", state === "error" ? "alert" : "status");
    field.textContent = message;
    if (state === "error" || state === "success") field.scrollIntoView({ block: "nearest" });
}

export function showEntries(uid, revision, active) {
    const form = byId("entry-form");
    const history = byId("entry-history");
    const refresh = byId("refresh-entries");
    const policy = byId("entry-policy");
    const organizer = byId("entry-organizer");
    const quota = byId("entry-quota");
    const eventRef = doc(db, "challengeConfig", "rawdet7");
    const teamRef = doc(db, "teamProfiles", uid);
    const stateRef = doc(db, "submissionState", uid);
    const frozenRef = doc(db, "frozenTeams", uid);
    const entries = query(collection(db, "submissions"), where("uid", "==", uid));
    const listeners = new AbortController();
    bindChecksums(form, listeners.signal);
    const visible = () => !listeners.signal.aborted && active();
    let known = new Set();
    let latest;

    async function perform(task) {
        if (!visible() || refresh.disabled) return;
        refresh.disabled = true;
        const buttons = byId("submission-session").querySelectorAll('button:not(#refresh-entries)');
        buttons.forEach(button => { button.disabled = true; });
        try {
            await task();
        } catch (error) {
            if (visible()) status(describe(error), "error");
        } finally {
            if (visible()) {
                refresh.disabled = false;
                buttons.forEach(button => { button.disabled = false; });
            }
        }
    }

    async function recover(error) {
        if (!visible()) return;
        if (denied(error)) {
            // A long-running tab can outlive either credential. Preserve the
            // signed-in account and let the existing server rules decide access.
            await Promise.all([
                auth.currentUser.getIdToken(true),
                appCheck && getToken(appCheck, true)
            ]);
        }
        if (visible()) return load();
    }

    async function refreshHistory() {
        try {
            return await load();
        } catch (error) {
            if (!retryable(error)) throw error;
            return recover(error);
        }
    }

    function submissionsOpen(event) {
        return event?.open === true && event.protocol === "paired-v1"
            && event.opens.toMillis() <= Date.now() && Date.now() < event.closes.toMillis()
            && isValidEmail(event.organizerEmail);
    }

    async function load() {
        const [config, frozen, receipts, marker] = await Promise.all([
            getDocFromServer(eventRef),
            getDocFromServer(frozenRef),
            getDocsFromServer(entries),
            getDocFromServer(stateRef)
        ]);
        if (!visible()) return;
        const event = config.data();
        const final = frozen.data()?.sha256;
        latest = marker.data()?.sha256;
        const rows = receipts.docs.map(snapshot => snapshot.data())
            .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
        known = new Set(rows.map(row => row.sha256));
        const activeWindow = submissionsOpen(event);
        const waiting = rows.some(row => !["scored", "rejected"].includes(row.status));
        const used = receiptTimes(marker.data()).map(t => Math.ceil(t.toMillis() + windowMs))
            .filter(expiry => expiry > Date.now());
        const remaining = 5 - used.length;
        const nextSlot = used.length ? new Date(used[0]).toLocaleString(undefined, {
            year: "numeric", month: "short", day: "numeric", hour: "numeric",
            minute: "2-digit", second: "2-digit", timeZoneName: "short"
        }) : "";
        quota.textContent = final ? "" : [
            remaining + " of 5 submissions remaining in the rolling 30-day window.",
            !remaining ? "Next eligible time is " + nextSlot + ". Refresh entries then."
                : nextSlot ? "One more slot opens on " + nextSlot + "." : ""
        ].join(" ").trim();
        const allowed = activeWindow && !waiting && !final;
        form.hidden = !allowed || remaining === 0;
        organizer.textContent = form.hidden ? "" : event.organizerEmail;
        policy.textContent = final ? "Your final entry is frozen. No further submissions are possible."
            : !activeWindow ? "Submissions are closed. You can still manage your team."
            : waiting ? "Wait for the current entry to finish before submitting or freezing another entry."
            : rows.some(row => row.status === "scored")
                ? "Freeze one scored entry before the deadline. This choice is permanent."
                : !remaining ? "All five submission slots are in use."
                : "Submit both ZIP files together for all three bit depths.";
        history.replaceChildren();
        for (const row of rows) {
            const item = document.createElement("li");
            const title = document.createElement("strong");
            title.textContent = row.method;
            const score = row.status === "scored" && Number.isFinite(row.score)
                ? " · L2S " + row.score.toFixed(2) : "";
            const date = document.createElement("small");
            date.textContent = row.createdAt.toDate().toLocaleString();
            item.append(title, " · " + (labels[row.status] || "Pending") + score, date);
            for (const [file, hash] of [["predictions.zip", row.sha256], ["reproduction.zip", row.reproductionSha256]]) {
                if (!hash) continue;
                const checksum = document.createElement("small");
                checksum.textContent = file + " · SHA-256 " + hash;
                item.append(checksum);
            }
            if (row.reviewComment) {
                const comment = document.createElement("small");
                comment.className = "entry-review-comment";
                comment.textContent = "Private comment for organizers\n" + row.reviewComment;
                item.append(comment);
            }
            if (row.message) {
                const note = document.createElement("small");
                note.textContent = row.message;
                item.append(note);
            }
            if (final === row.sha256) item.append("Final entry");
            if (allowed && row.status === "scored") {
                const freeze = document.createElement("button");
                freeze.type = "button";
                freeze.className = "button secondary";
                freeze.textContent = "Freeze this entry";
                freeze.addEventListener("click", () => {
                    if (!window.confirm("Freeze " + row.method + " (predictions " + row.sha256.slice(0, 12)
                        + "…)? This permanently locks both files and ends submissions for your team.")) return;
                    perform(async () => {
                        status("Freezing your entry…");
                        try {
                            await setDoc(frozenRef, { sha256: row.sha256, createdAt: serverTimestamp() });
                        } catch (error) {
                            // Never replay an irreversible decision.
                            if (!retryable(error)) throw error;
                            const current = await recover(error);
                            if (!visible()) return;
                            if (current.final !== row.sha256) throw error;
                            status("Your final entry is frozen.", "success");
                            return;
                        }
                        await confirmed("Your final entry is frozen.");
                    });
                });
                item.append(freeze);
            }
            history.append(item);
        }
        return { rows, final };
    }

    // The write is durable even if the subsequent history read fails.
    async function confirmed(message, success = message) {
        if (!visible()) return;
        form.hidden = true;
        form.reset();
        history.querySelectorAll("button").forEach(button => button.remove());
        policy.textContent = "Refreshing entries…";
        try {
            await refreshHistory();
        } catch (error) {
            if (!visible()) return;
            policy.textContent = "The entry history is out of date.";
            const advice = denied(error) ? " Check your sign-in and allow reCAPTCHA." : "";
            status(message + " We could not refresh the list." + advice + " Select Refresh entries to see the result.", "success");
            return;
        }
        if (visible()) status(success, "success");
    }

    async function submitEntry(entry) {
        const address = organizer.textContent;
        const prior = latest;
        const receipt = doc(db, "submissions", uid + "_" + entry.sha256);
        // One explicit retry at most, always with the same receipt ID and draft.
        // Reconcile against server history before retrying an ambiguous write.
        for (let attempt = 0; attempt < 2 && visible(); attempt++) {
            try {
                await runTransaction(db, async tx => {
                    const team = await tx.get(teamRef);
                    if (team.data()?.revision !== revision) {
                        throw new EntryError("Your team details changed. Save your draft, reload the page and review the current roster before submitting.");
                    }
                    const config = await tx.get(eventRef);
                    if (!submissionsOpen(config.data()) || config.data().organizerEmail !== address) {
                        throw new EntryError(settingsChanged);
                    }
                    const state = await tx.get(stateRef);
                    const frozen = await tx.get(frozenRef);
                    if (!visible()) throw new EntryError("Session ended.");
                    if (frozen.exists() || state.data()?.sha256 !== prior) {
                        throw new EntryError("Your entry history changed. Select Refresh entries and check your latest receipt.");
                    }
                    const marker = { sha256: entry.sha256, createdAt: serverTimestamp() };
                    tx.set(stateRef, { ...marker, priorTimes: receiptTimes(state.data()).slice(-4) });
                    tx.set(receipt, { ...entry, ...marker, status: "queued" });
                }, { maxAttempts: 1 });
            } catch (error) {
                if (!visible() || !retryable(error)) throw error;
                status("Checking whether your entry was received…");
                const current = await (attempt === 0 ? recover(error) : load());
                if (!visible()) return;
                const saved = current.rows.find(row => row.sha256 === entry.sha256);
                if (saved) {
                    if (!Object.keys(entry).every(key => saved[key] === entry[key])
                        || saved.reviewComment !== entry.reviewComment) {
                        throw new EntryError("These predictions already have a receipt with different submission details. Check the existing entry above.");
                    }
                    form.reset();
                    status(received, "success");
                    return;
                }
                if (form.hidden || prior !== latest) throw new EntryError("Check your updated entry history and submission limits before trying again.");
                if (organizer.textContent !== address) throw new EntryError(settingsChanged);
                if (attempt === 1) throw error;
                status("No receipt found. Retrying once…");
                continue;
            }
            await confirmed("Entry received.", received);
            return;
        }
    }

    function sync() {
        perform(async () => {
            status("Refreshing entries…");
            await refreshHistory();
            if (visible()) status("");
        });
    }

    form.addEventListener("submit", event => {
        event.preventDefault();
        if (form.hidden || refresh.disabled || !visible()) return;
        const inputs = new FormData(form);
        const driveId = fileId(inputs.get("drive").trim());
        if (!driveId) return status("Enter the Google Drive file link or ID for predictions.zip.", "error");
        const sha256 = inputs.get("sha256").trim().toLowerCase();
        if (!checksumPattern.test(sha256)) return status("Enter the complete SHA-256 for predictions.zip.", "error");
        if (known.has(sha256)) return status("These predictions already have a receipt. Check their status above.", "error");
        const reproductionDriveId = fileId(inputs.get("reproductionDriveId").trim());
        if (!reproductionDriveId) return status("Enter the Google Drive file link or ID for reproduction.zip.", "error");
        const reproductionSha256 = inputs.get("reproductionSha256").trim().toLowerCase();
        if (!checksumPattern.test(reproductionSha256)) return status("Enter the complete SHA-256 for reproduction.zip.", "error");
        if (driveId === reproductionDriveId || sha256 === reproductionSha256) {
            return status("Use different Drive files and checksums for predictions.zip and reproduction.zip.", "error");
        }
        const metadata = {
            method: inputs.get("methodName").trim(), training_data: inputs.get("training_data").trim(),
            pretrained: inputs.get("pretrained").trim(), compute: inputs.get("compute").trim()
        };
        if (Object.values(metadata).some(value => !value || /[\u0000-\u001f\u007f-\u009f]/.test(value))) {
            return status("Complete each field using plain text.", "error");
        }
        const comment = (inputs.get("reviewComment") || "").replace(/\r\n?/g, "\n");
        if (comment.length > 1000 || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(comment)) {
            return status("Use up to 1,000 characters of plain text for the private comment. Line breaks are allowed.", "error");
        }
        const reviewComment = comment.trim();
        perform(async () => {
            status("Submitting your entry…");
            form.inert = true;
            try {
                await submitEntry({
                    uid, sha256, driveId, reproductionDriveId, reproductionSha256,
                    ...metadata, ...(reviewComment ? { reviewComment } : {}), revision
                });
            } finally {
                if (visible()) form.inert = false;
            }
        });
    }, { signal: listeners.signal });
    refresh.addEventListener("click", sync, { signal: listeners.signal });
    sync();
    return () => {
        listeners.abort();
        form.inert = false;
        form.reset();
        form.hidden = true;
        form.querySelector('button[type="submit"]').disabled = false;
        refresh.disabled = false;
        history.replaceChildren();
        organizer.textContent = "";
        quota.textContent = "";
        policy.textContent = "Loading your entries…";
        status("");
    };
}

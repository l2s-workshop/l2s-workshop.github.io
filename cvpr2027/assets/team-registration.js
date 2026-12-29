import {
    EmailAuthProvider,
    createUserWithEmailAndPassword,
    getIdTokenResult,
    onAuthStateChanged,
    reauthenticateWithCredential,
    reload,
    sendEmailVerification,
    sendPasswordResetEmail,
    signInWithEmailAndPassword,
    signOut,
    updatePassword
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { auth, authPersistenceReady } from "./firebase-services.js";
import { readTeam, saveTeam } from "./team-profile.js?rules=1";
import { RULES_VERSION, TRACKS, isValidEmail, normalizeEmail, validateTeamInput } from "./team-validation.js?rules=1";

const byId = id => document.getElementById(id);
const controls = byId("team-controls");
const panels = ["public-auth", "verification-panel", "registration-panel", "dashboard-panel", "account-error"];
const REGISTRATION_TEAM_ID_PATTERN = /^L2S-[1-9]\d*$/u;

const elements = {
    portal: document.getElementById("registration-portal"),
    portalLoading: document.getElementById("portal-loading"),
    publicAuth: document.getElementById("public-auth"),
    registerTab: document.getElementById("register-tab"),
    loginTab: document.getElementById("login-tab"),
    registerPanel: document.getElementById("register-tab-panel"),
    loginPanel: document.getElementById("login-tab-panel"),
    registrationForm: document.getElementById("registration-form"),
    registrationStatus: document.getElementById("registration-status"),
    registrationMembers: document.getElementById("registration-members"),
    registrationMemberCount: document.getElementById("registration-member-count"),
    addRegistrationMember: document.getElementById("add-registration-member"),
    registrationMembersAnnouncement: document.getElementById("registration-members-announcement"),
    loginForm: document.getElementById("login-form"),
    loginEmail: document.getElementById("login-email"),
    loginPassword: document.getElementById("login-password"),
    loginStatus: document.getElementById("login-status"),
    forgotPasswordButton: document.getElementById("forgot-password-button"),
    dashboardPanel: document.getElementById("dashboard-panel"),
    dashboardStatus: document.getElementById("dashboard-status"),
    dashboardView: document.getElementById("dashboard-view"),
    dashboardTeamId: document.getElementById("dashboard-team-id"),
    dashboardTeamName: document.getElementById("dashboard-team-name"),
    dashboardPrimaryEmail: document.getElementById("dashboard-primary-email"),
    dashboardCreatedAt: document.getElementById("dashboard-created-at"),
    dashboardUpdatedAt: document.getElementById("dashboard-updated-at"),
    dashboardRevision: document.getElementById("dashboard-revision"),
    dashboardTracks: document.getElementById("dashboard-tracks"),
    dashboardMembers: document.getElementById("dashboard-members"),
    editTeamButton: document.getElementById("edit-team-button"),
    editTeamForm: document.getElementById("edit-team-form"),
    editTeamStatus: document.getElementById("edit-team-status"),
    editMembers: document.getElementById("edit-members"),
    editMemberCount: document.getElementById("edit-member-count"),
    addEditMember: document.getElementById("add-edit-member"),
    editMembersAnnouncement: document.getElementById("edit-members-announcement"),
    editTeamName: document.getElementById("edit-team-name"),
    editPrimaryEmail: document.getElementById("edit-primary-email"),
    cancelEditButton: document.getElementById("cancel-edit-button"),
    changePasswordForm: document.getElementById("change-password-form"),
    changePasswordStatus: document.getElementById("change-password-status")
};

const INITIAL_MEMBER_SLOTS = 3;
const MEMBER_FIELDS = Object.freeze([
    Object.freeze({ key: "fullName", label: "Full name", type: "text", maximum: 120, autocomplete: "name" }),
    Object.freeze({ key: "email", label: "Contact email address", type: "email", maximum: 254, autocomplete: "email" }),
    Object.freeze({
        key: "affiliation",
        label: "Affiliation",
        type: "text",
        maximum: 300,
        autocomplete: "organization"
    })
]);

const entryPanel = byId("submission-session");
let closeEntries = null;

let currentTeam = null;
const registrationMemberEditor = {
    container: elements.registrationMembers,
    prefix: "register",
    form: elements.registrationForm,
    addButton: elements.addRegistrationMember,
    count: elements.registrationMemberCount,
    announcement: elements.registrationMembersAnnouncement
};
const editMemberEditor = {
    container: elements.editMembers,
    prefix: "edit",
    form: elements.editTeamForm,
    addButton: elements.addEditMember,
    count: elements.editMemberCount,
    announcement: elements.editMembersAnnouncement
};

// Keep only the validated roster in this tab while the primary contact verifies
// their address. The password fields are never part of the draft.
const DRAFT_KEY = "l2s2027.pendingRoster";
let pendingRoster = null;

let generation = 0;
let working = false;
let loading = true;
await authPersistenceReady;
initializeMemberEditor(registrationMemberEditor);
initializeMemberEditor(editMemberEditor);
initializeTabs();
byId("register-primary-email").addEventListener("input", syncPrimaryEmail);
elements.loginForm.addEventListener("submit", login);
elements.forgotPasswordButton.addEventListener("click", resetPassword);
byId("resend-verification").addEventListener("click", () => verifyAddress(true));
byId("check-verification").addEventListener("click", () => verifyAddress(false));
byId("retry-account").addEventListener("click", () => loadAccount(auth.currentUser));
document.querySelectorAll("[data-signout]").forEach(button => button.addEventListener("click", logout));
elements.registrationForm.addEventListener("submit", event => {
    if (auth.currentUser) submitTeam(event);
    else signup(event);
});
elements.editTeamForm.addEventListener("submit", submitTeam);
elements.editTeamButton.addEventListener("click", openEditForm);
elements.cancelEditButton.addEventListener("click", closeEditForm);
elements.changePasswordForm.addEventListener("submit", changePassword);
onAuthStateChanged(auth, loadAccount);
window.l2sTeamRegistrationReady = true;

function updateControls() {
    controls.disabled = working || loading;
    elements.portal.setAttribute("aria-busy", String(controls.disabled));
}

function show(name) {
    for (const id of panels) byId(id).hidden = name !== id;
    loading = false;
    elements.portalLoading.hidden = true;
    byId("registration-closed").hidden = true;
    window.l2sTeamRegistrationSettled = true;
    updateControls();
}

function storeRoster(user, data) {
    pendingRoster = data && { uid: user.uid, expires: Date.now() + 3600000, data };
    try {
        if (pendingRoster) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(pendingRoster));
        else sessionStorage.removeItem(DRAFT_KEY);
    } catch (error) {
        if (!["QuotaExceededError", "SecurityError"].includes(error.name)) throw error;
        // The current page still holds the draft when the browser blocks storage.
    }
}

function reviewRoster(user) {
    let draft = pendingRoster;
    if (!draft) {
        try {
            draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY));
        } catch (error) {
            if (!["SecurityError", "SyntaxError"].includes(error.name)) throw error;
        }
    }
    const result = validateTeamInput(draft?.data);
    if (draft?.uid !== user.uid || !(draft.expires > Date.now()) || !result.success
        || result.data.members[0].email !== user.email || result.data.primaryContactEmail !== user.email) {
        storeRoster(null, null);
        return null;
    }
    return result.data;
}

function syncPrimaryEmail() {
    byId("register-member-1-email").value = normalizeEmail(byId("register-primary-email").value);
}

function showTeamForm(user) {
    const reviewing = Boolean(user);
    const form = elements.registrationForm;
    const draft = reviewing ? reviewRoster(user) : null;
    (reviewing ? byId("review-form") : elements.registerPanel).append(form);
    byId("signup-passwords").hidden = reviewing;
    byId("signup-passwords").disabled = reviewing;
    byId("registration-action").textContent = reviewing ? "Register team" : "Create account";
    byId("register-primary-email").readOnly = reviewing;
    byId("register-primary-email").value = user?.email || "";
    byId("register-team-name").value = draft?.teamName || "";
    form.querySelector('input[name="tracks"]').checked = Boolean(draft);
    byId("submitter-is-member").checked = Boolean(draft);
    byId("accept-challenge-rules").checked = draft?.rulesAcceptedVersion === RULES_VERSION;
    resetMemberEditor(registrationMemberEditor, draft?.members || []);
    syncPrimaryEmail();
}

function clearPrivateState() {
    currentTeam = null;
    closeEntries?.();
    closeEntries = null;
    entryPanel.hidden = true;
    elements.dashboardView.hidden = true;
    elements.editTeamForm.hidden = true;
    elements.dashboardMembers.replaceChildren();
    elements.dashboardTracks.replaceChildren();
    elements.dashboardPanel.querySelectorAll("dd").forEach(field => { field.textContent = ""; });
    byId("verification-email").textContent = "";
    controls.querySelectorAll("form").forEach(form => {
        form.reset();
        clearFieldErrors(form);
    });
    controls.querySelectorAll(".form-status").forEach(status => setStatus(status, "", ""));
    resetMemberEditor(registrationMemberEditor);
    resetMemberEditor(editMemberEditor);
}

function captureAuthContext() {
    const user = auth.currentUser;
    return user && { user, generation };
}

function isCurrentAuthContext(context) {
    return context && context.generation === generation && auth.currentUser === context.user;
}

async function loadAccount(user) {
    const run = ++generation;
    clearPrivateState();
    if (!user) {
        storeRoster(null, null);
        showTeamForm(null);
        activateTab(new URLSearchParams(location.search).get("mode") === "login" ? "login" : "register");
        show("public-auth");
        return;
    }
    if (!user.emailVerified) {
        byId("verification-email").textContent = user.email;
        show("verification-panel");
        return;
    }
    loading = true;
    updateControls();
    for (const panel of panels) byId(panel).hidden = true;
    setStatus(elements.portalLoading, "Loading your team…", "loading");
    elements.portalLoading.hidden = false;
    const context = { user, generation: run };
    try {
        const token = await getIdTokenResult(user, true);
        if (!isCurrentAuthContext(context)) return;
        if (token.claims.email_verified !== true || token.signInProvider !== "password") {
            byId("verification-email").textContent = user.email;
            show("verification-panel");
            return;
        }
        const team = await readTeam(user);
        if (!isCurrentAuthContext(context)) return;
        if (team) {
            storeRoster(null, null);
            currentTeam = team;
            renderTeam(team);
            elements.dashboardView.hidden = false;
            show("dashboard-panel");
        } else {
            showTeamForm(user);
            show("registration-panel");
        }
    } catch (error) {
        if (isCurrentAuthContext(context)) {
            setStatus(byId("account-error-message"), describe(error), "error");
            show("account-error");
        }
    }
}

function describe(error) {
    switch (error?.code) {
        case "auth/email-already-in-use":
        case "auth/invalid-credential":
        case "auth/wrong-password":
        case "auth/user-not-found":
            return "Check your email and password. If you already have an account, sign in or reset your password.";
        case "auth/invalid-email":
            return "Enter a valid email address.";
        case "auth/weak-password":
        case "auth/password-does-not-meet-requirements":
            return "Choose a password with 12 to 128 characters.";
        case "auth/too-many-requests":
        case "auth/quota-exceeded":
        case "resource-exhausted":
            return "Too many requests. Please wait before trying again.";
        case "auth/network-request-failed":
        case "unavailable":
        case "deadline-exceeded":
            return "Check your connection and try again. Reload to check whether your last change was saved.";
        case "auth/requires-recent-login":
        case "unauthenticated":
            return "Sign out, then sign back in to continue.";
        case "permission-denied":
            return "We could not access your team. Check that you verified the primary contact email and that your browser allows reCAPTCHA. Try again or contact the organizers if the problem persists.";
        case "team/closed":
            return "New registrations are paused. Please check the challenge page for updates.";
        case "team/conflict":
        case "aborted":
            return "Your team changed in another tab. Reload this page before continuing.";
        default:
            return "We could not complete this request. Reload the page and try again or contact the organizers.";
    }
}

async function action(status, pending, operation) {
    if (working || loading) return;
    working = true;
    updateControls();
    const run = generation;
    setStatus(status, pending, "loading");
    try {
        await operation();
    } catch (error) {
        if (run === generation) setStatus(status, describe(error), "error");
    } finally {
        working = false;
        updateControls();
    }
}

function checkPassword(password, confirmation, status) {
    if (password.length < 12 || password.length > 128) {
        setStatus(status, "Use a password with 12 to 128 characters.", "error");
        return false;
    }
    if (password !== confirmation) {
        setStatus(status, "The two passwords do not match.", "error");
        return false;
    }
    return true;
}

function signup(event) {
    event.preventDefault();
    const form = elements.registrationForm;
    const status = elements.registrationStatus;
    clearFieldErrors(form);
    syncPrimaryEmail();
    const validation = validateTeamInput(readTeamForm(form, true), { requireSubmitterConfirmation: true });
    if (!validation.success) {
        showFieldErrors(form, validation.errors);
        setStatus(status, "Check the highlighted fields.", "error");
        return;
    }
    const email = validation.data.primaryContactEmail;
    const password = byId("signup-password").value;
    if (!checkPassword(password, byId("signup-confirm").value, status)) return;
    action(status, "Creating your account…", async () => {
        const { user } = await createUserWithEmailAndPassword(auth, email, password);
        if (user !== auth.currentUser) return;
        storeRoster(user, validation.data);
        byId("verification-panel").scrollIntoView({ block: "start" });
        // Only a new signup or an explicit resend generates verification mail.
        const verification = byId("verification-status");
        try {
            await sendEmailVerification(user);
            if (user === auth.currentUser) setStatus(verification, "Verification email sent.", "success");
        } catch (error) {
            if (user === auth.currentUser) {
                setStatus(verification, "Your account is ready, but we could not send the verification email. Select “Resend verification email” to try again. " + describe(error), "error");
            }
        }
    });
}

function verifyAddress(resend) {
    const status = byId("verification-status");
    const context = captureAuthContext();
    if (!context) return;
    action(status, "Checking email verification…", async () => {
        await reload(context.user);
        if (!isCurrentAuthContext(context)) return;
        if (context.user.emailVerified) {
            await loadAccount(context.user);
            if (!byId("registration-panel").hidden) byId("registration-panel").scrollIntoView({ block: "start" });
        } else if (resend) {
            await sendEmailVerification(context.user);
            if (isCurrentAuthContext(context)) setStatus(status, "Verification email sent.", "success");
        } else {
            setStatus(status, "We have not received confirmation yet. Follow the link in your verification email, then try again.", "warning");
        }
    });
}

function login(event) {
    event.preventDefault();
    const email = normalizeEmail(elements.loginEmail.value);
    const password = elements.loginPassword.value;
    if (!isValidEmail(email) || !password) {
        return setStatus(elements.loginStatus, "Enter your primary contact email and password.", "error");
    }
    action(elements.loginStatus, "Signing in…", async () => {
        await signInWithEmailAndPassword(auth, email, password);
    });
}

function resetPassword() {
    const email = normalizeEmail(elements.loginEmail.value);
    const status = elements.loginStatus;
    if (!isValidEmail(email)) return setStatus(status, "Enter your primary contact email first.", "error");
    action(status, "Requesting a reset…", async () => {
        await sendPasswordResetEmail(auth, email);
        setStatus(status, "If an account exists for this address, check your inbox for password reset instructions.", "success");
    });
}

function logout(event) {
    const status = event.currentTarget.closest("section").querySelector(".form-status");
    action(status, "Signing out…", async () => {
        await signOut(auth);
        activateTab("login");
    });
}

function changePassword(event) {
    event.preventDefault();
    const context = captureAuthContext();
    if (!context) return;
    const status = elements.changePasswordStatus;
    const previous = byId("current-password").value;
    const password = byId("new-password").value;
    if (!previous) return setStatus(status, "Enter your current password.", "error");
    if (!checkPassword(password, byId("confirm-new-password").value, status)) return;
    if (password === previous) return setStatus(status, "Choose a different password.", "error");
    action(status, "Changing your password…", async () => {
        const credential = EmailAuthProvider.credential(context.user.email, previous);
        await reauthenticateWithCredential(context.user, credential);
        if (!isCurrentAuthContext(context)) return;
        await updatePassword(context.user, password);
        if (!isCurrentAuthContext(context)) return;
        elements.changePasswordForm.reset();
        setStatus(status, "Your password has been changed.", "success");
    });
}

function submitTeam(event) {
    event.preventDefault();
    const context = captureAuthContext();
    const form = event.currentTarget;
    const creating = form === elements.registrationForm;
    const previous = creating ? null : currentTeam;
    if (!context || (!creating && !previous)) return;
    const status = creating ? elements.registrationStatus : elements.editTeamStatus;
    clearFieldErrors(form);
    const validation = validateTeamInput(readTeamForm(form, creating), { requireSubmitterConfirmation: creating });
    if (!validation.success) {
        showFieldErrors(form, validation.errors);
        setStatus(status, "Check the highlighted fields.", "error");
        return;
    }
    action(status, creating ? "Registering your team…" : "Saving your team…", async () => {
        await saveTeam(context.user, validation.data, previous);
        if (!isCurrentAuthContext(context)) return;
        await loadAccount(context.user);
        if (context.user === auth.currentUser && currentTeam) {
            setStatus(elements.dashboardStatus, creating ? "Team registered. Keep your team ID for the challenge." : "Team details updated.", "success");
            elements.dashboardPanel.scrollIntoView({ block: "start" });
        }
    });
}

function initializeMemberEditor(editor) {
    resetMemberEditor(editor);
    editor.addButton?.addEventListener("click", () => addMemberSlot(editor));
    editor.container.addEventListener("input", () => updateMemberEditorState(editor));
}

function resetMemberEditor(editor, members = []) {
    const safeMembers = Array.isArray(members) ? members : [];
    const slotCount = Math.max(INITIAL_MEMBER_SLOTS, safeMembers.length);
    const fragment = document.createDocumentFragment();

    for (let index = 0; index < slotCount; index += 1) {
        fragment.append(createMemberSlot(editor, index, safeMembers[index]));
    }

    editor.container.replaceChildren(fragment);
    renumberMemberSlots(editor);
    updateMemberEditorState(editor);
}

function createMemberSlot(editor, index, member = {}) {
    const fieldset = document.createElement("fieldset");
    const legend = document.createElement("legend");
    const number = document.createElement("span");
    const label = document.createElement("span");
    const requirement = document.createElement("span");
    const fields = document.createElement("div");

    fieldset.className = "member-slot";
    number.className = "member-number";
    label.className = "member-slot-label";
    requirement.className = "member-requirement";
    legend.append(number, label, requirement);

    fields.className = "form-grid member-fields";
    MEMBER_FIELDS.forEach(({ key, label: fieldLabel, type, maximum, autocomplete }) => {
        fields.append(createMemberField(editor.prefix, index, key, fieldLabel, type, maximum, autocomplete));
    });

    fieldset.append(legend, fields);

    if (index > 0) {
        const removeButton = document.createElement("button");
        removeButton.className = "text-button member-remove-button";
        removeButton.type = "button";
        removeButton.addEventListener("click", () => removeMemberSlot(editor, fieldset));
        fieldset.append(removeButton);
    }

    setMemberSlotValues(fieldset, member);
    return fieldset;
}

function addMemberSlot(editor) {
    const slotCount = editor.container.querySelectorAll(".member-slot").length;

    const slot = createMemberSlot(editor, slotCount);
    editor.container.append(slot);
    renumberMemberSlots(editor);
    updateMemberEditorState(editor);
    clearFieldErrors(editor.form);
    announceMemberEditor(editor, `Team member ${slotCount + 1} added.`);
    slot.querySelector('[data-member-field="fullName"]')?.focus();
}

function removeMemberSlot(editor, slot) {
    const slots = [...editor.container.querySelectorAll(".member-slot")];
    const removedIndex = slots.indexOf(slot);

    if (removedIndex < 1) return;

    if (removedIndex < INITIAL_MEMBER_SLOTS) {
        slot.querySelectorAll("input").forEach((input) => {
            input.value = "";
        });
        clearFieldErrors(editor.form);
        updateMemberEditorState(editor);
        announceMemberEditor(editor, `Team member ${removedIndex + 1} cleared.`);
        slot.querySelector('[data-member-field="fullName"]')?.focus();
        return;
    }

    if (slots.length <= INITIAL_MEMBER_SLOTS) return;

    slot.remove();
    renumberMemberSlots(editor);
    updateMemberEditorState(editor);
    clearFieldErrors(editor.form);
    announceMemberEditor(editor, `Team member ${removedIndex + 1} removed.`);

    const remainingSlots = [...editor.container.querySelectorAll(".member-slot")];
    const focusTarget = remainingSlots[Math.min(removedIndex, remainingSlots.length - 1)]
        ?.querySelector('[data-member-field="fullName"]') ?? editor.addButton;
    focusTarget?.focus();
}

function renumberMemberSlots(editor) {
    const slots = [...editor.container.querySelectorAll(".member-slot")];

    slots.forEach((slot, index) => {
        const memberNumber = index + 1;
        const isRequired = index === 0;
        slot.dataset.memberIndex = String(index);
        slot.querySelector(".member-number").textContent = String(memberNumber).padStart(2, "0");
        slot.querySelector(".member-slot-label").textContent = `Team member ${memberNumber}`;

        const requirement = slot.querySelector(".member-requirement");
        requirement.className = isRequired
            ? "member-requirement required-member"
            : "member-requirement optional-marker";
        requirement.textContent = isRequired ? "Required" : "Optional";

        MEMBER_FIELDS.forEach(({ key, autocomplete }) => {
            const input = slot.querySelector(`[data-member-field="${key}"]`);
            const wrapper = input.closest(".form-field");
            const label = wrapper.querySelector("label");
            const error = wrapper.querySelector("[data-field-error]");
            const inputId = `${editor.prefix}-member-${memberNumber}-${key}`;
            const errorId = `${inputId}-error`;
            const fieldPath = `members.${index}.${key}`;

            label.htmlFor = inputId;
            input.id = inputId;
            input.required = isRequired;
            input.readOnly = isRequired && key === "email";
            input.autocomplete = `section-${editor.prefix}-member-${memberNumber} ${autocomplete}`;
            input.dataset.field = fieldPath;
            input.setAttribute("aria-describedby", errorId);
            error.id = errorId;
            error.dataset.fieldError = fieldPath;
        });

        const removeButton = slot.querySelector(".member-remove-button");
        if (removeButton) {
            const action = index < INITIAL_MEMBER_SLOTS ? "Clear" : "Remove";
            removeButton.textContent = `${action} member ${memberNumber}`;
            removeButton.setAttribute("aria-label", `${action} team member ${memberNumber}`);
        }
    });
}

function updateMemberEditorState(editor) {
    const slots = [...editor.container.querySelectorAll(".member-slot")];
    const slotCount = slots.length;
    const formIsBusy = editor.form.getAttribute("aria-busy") === "true";

    if (editor.count) {
        editor.count.textContent = `${slotCount} roster slots`;
    }

    if (editor.addButton) {
        editor.addButton.disabled = formIsBusy;
        editor.addButton.textContent = "+ Add team member";
        editor.addButton.setAttribute("aria-label", `Add team member ${slotCount + 1}`);
    }

    slots.forEach((slot, index) => {
        const removeButton = slot.querySelector(".member-remove-button");
        if (!removeButton) return;
        const starterSlotIsBlank = index < INITIAL_MEMBER_SLOTS
            && [...slot.querySelectorAll("input")].every((input) => input.value.trim() === "");
        removeButton.hidden = starterSlotIsBlank;
        removeButton.disabled = formIsBusy;
    });
}

function announceMemberEditor(editor, message) {
    if (editor.announcement) editor.announcement.textContent = message;
}

function setMemberSlotValues(slot, member = {}) {
    MEMBER_FIELDS.forEach(({ key }) => {
        const input = slot.querySelector(`[data-member-field="${key}"]`);
        input.value = typeof member?.[key] === "string" ? member[key] : "";
    });
}

function createMemberField(prefix, index, key, labelText, type, maximum, autocomplete) {
    const wrapper = document.createElement("div");
    const label = document.createElement("label");
    const input = document.createElement("input");
    const error = document.createElement("span");
    const memberNumber = index + 1;
    const inputId = `${prefix}-member-${memberNumber}-${key}`;
    const errorId = `${inputId}-error`;
    const fieldPath = `members.${index}.${key}`;

    wrapper.className = "form-field";
    label.htmlFor = inputId;
    label.textContent = labelText;
    input.id = inputId;
    input.type = type;
    input.maxLength = maximum;
    input.required = index === 0;
    input.autocomplete = `section-${prefix}-member-${memberNumber} ${autocomplete}`;
    input.dataset.memberField = key;
    input.dataset.field = fieldPath;
    input.setAttribute("aria-describedby", errorId);
    error.className = "field-error";
    error.id = errorId;
    error.dataset.fieldError = fieldPath;

    wrapper.append(label, input, error);
    return wrapper;
}

function initializeTabs() {
    const tabs = [elements.registerTab, elements.loginTab];
    const requestedMode = new URLSearchParams(window.location.search).get("mode");

    activateTab(requestedMode === "login" ? "login" : "register");

    elements.registerTab.addEventListener("click", () => activateTab("register"));
    elements.loginTab.addEventListener("click", () => activateTab("login"));

    tabs.forEach((tab, index) => {
        tab.addEventListener("keydown", (event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                return;
            }

            event.preventDefault();
            let nextIndex = index;

            if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
            if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
            if (event.key === "Home") nextIndex = 0;
            if (event.key === "End") nextIndex = tabs.length - 1;

            const nextMode = nextIndex === 0 ? "register" : "login";
            activateTab(nextMode);
            tabs[nextIndex].focus();
        });
    });
}

function activateTab(mode) {
    const showLogin = mode === "login";

    elements.registerTab.setAttribute("aria-selected", String(!showLogin));
    elements.registerTab.tabIndex = showLogin ? -1 : 0;
    elements.loginTab.setAttribute("aria-selected", String(showLogin));
    elements.loginTab.tabIndex = showLogin ? 0 : -1;
    elements.registerPanel.hidden = showLogin;
    elements.loginPanel.hidden = !showLogin;
}

function renderTeam(team) {
    if (window.l2sRegistration.SUBMISSIONS_ENABLED === true
        && REGISTRATION_TEAM_ID_PATTERN.test(team.teamId) && team.tracks.includes("rawdet7")) {
        const context = captureAuthContext();
        const active = () => isCurrentAuthContext(context) && currentTeam === team;
        entryPanel.hidden = false;
        import("./team-submissions.js?paired=4").then(({ showEntries }) => {
            if (active()) closeEntries = showEntries(context.user.uid, team.revision, active);
        }).catch(() => {
            if (active()) byId("entry-policy").textContent = "We could not load your entries. Reload the page to try again.";
        });
    }
    elements.dashboardTeamId.textContent = safeText(team.teamId);
    elements.dashboardTeamName.textContent = safeText(team.teamName);
    elements.dashboardPrimaryEmail.textContent = safeText(team.primaryContactEmail);
    elements.dashboardCreatedAt.textContent = formatDate(team.createdAt);
    elements.dashboardUpdatedAt.textContent = formatDate(team.updatedAt);
    elements.dashboardRevision.textContent = Number.isInteger(team.revision) ? String(team.revision) : "Not available";

    const trackItems = document.createDocumentFragment();
    const selectedTracks = Array.isArray(team.tracks) ? team.tracks : [];

    selectedTracks.forEach((trackId) => {
        const track = TRACKS.find((candidate) => candidate.id === trackId);

        if (track) {
            const item = document.createElement("li");
            item.textContent = track.label;
            trackItems.append(item);
        }
    });

    if (!trackItems.childNodes.length) {
        const item = document.createElement("li");
        item.textContent = "No tracks available";
        trackItems.append(item);
    }

    elements.dashboardTracks.replaceChildren(trackItems);

    const memberRows = document.createDocumentFragment();
    const members = Array.isArray(team.members) ? team.members : [];

    members.forEach((member) => {
        const row = document.createElement("tr");

        [member?.fullName, member?.email, member?.affiliation].forEach((value) => {
            const cell = document.createElement("td");
            cell.textContent = safeText(value);
            row.append(cell);
        });

        memberRows.append(row);
    });

    elements.dashboardMembers.replaceChildren(memberRows);
}

function openEditForm() {
    if (!currentTeam) return;

    populateEditForm(currentTeam);
    elements.dashboardView.hidden = true;
    elements.editTeamForm.hidden = false;
    setStatus(elements.editTeamStatus, "", "");
    elements.editTeamName.focus();
}

function closeEditForm() {
    clearFieldErrors(elements.editTeamForm);
    elements.editTeamForm.hidden = true;
    elements.dashboardView.hidden = false;
    setStatus(elements.editTeamStatus, "", "");
    elements.editTeamButton.focus();
}

function populateEditForm(team) {
    elements.editTeamName.value = typeof team.teamName === "string" ? team.teamName : "";
    elements.editPrimaryEmail.value = typeof team.primaryContactEmail === "string"
        ? team.primaryContactEmail
        : "";
    const selectedTracks = new Set(Array.isArray(team.tracks) ? team.tracks : []);

    elements.editTeamForm.querySelectorAll('input[name="tracks"]').forEach((checkbox) => {
        checkbox.checked = selectedTracks.has(checkbox.value);
    });

    resetMemberEditor(editMemberEditor, Array.isArray(team.members) ? team.members : []);
    clearFieldErrors(elements.editTeamForm);
}

function readTeamForm(form, includeConfirmation) {
    const members = [...form.querySelectorAll(".member-slot")].map((slot) => ({
        fullName: slot.querySelector('[data-member-field="fullName"]').value,
        email: slot.querySelector('[data-member-field="email"]').value,
        affiliation: slot.querySelector('[data-member-field="affiliation"]').value
    }));
    const primaryContactEmail = includeConfirmation
        ? form.elements.primaryContactEmail.value
        : elements.editPrimaryEmail.value;

    return {
        teamName: form.elements.teamName.value,
        primaryContactEmail,
        tracks: [...form.querySelectorAll('input[name="tracks"]:checked')].map((input) => input.value),
        members,
        submitterIsMember: includeConfirmation && form.elements.submitterIsMember.checked,
        rulesAcceptedVersion: includeConfirmation && form.elements.rulesAccepted.checked ? RULES_VERSION : null
    };
}

function clearFieldErrors(form) {
    form.querySelectorAll("[data-field-error]").forEach((error) => {
        error.textContent = "";
    });
    form.querySelectorAll('[aria-invalid="true"]').forEach((field) => {
        field.removeAttribute("aria-invalid");
    });
    form.querySelectorAll(".field-container-invalid").forEach((container) => {
        container.classList.remove("field-container-invalid");
    });
}

function showFieldErrors(form, errors) {
    const grouped = new Map();

    errors.forEach(({ field, message }) => {
        if (!grouped.has(field)) grouped.set(field, []);
        if (!grouped.get(field).includes(message)) grouped.get(field).push(message);
    });

    let firstFocusable = null;

    grouped.forEach((messages, field) => {
        const errorElement = [...form.querySelectorAll("[data-field-error]")]
            .find((candidate) => candidate.dataset.fieldError === field);
        const input = [...form.querySelectorAll("[data-field]")]
            .find((candidate) => candidate.dataset.field === field);
        const container = [...form.querySelectorAll("[data-field-container]")]
            .find((candidate) => candidate.dataset.fieldContainer === field);

        if (errorElement) errorElement.textContent = messages.join(" ");
        if (input) input.setAttribute("aria-invalid", "true");
        if (container) {
            container.classList.add("field-container-invalid");
            container.setAttribute("aria-invalid", "true");
        }

        if (!firstFocusable) {
            firstFocusable = input ?? container?.querySelector("input, button") ?? null;
        }
    });

    firstFocusable?.focus();
}

function setStatus(element, message, state) {
    element.textContent = message;

    if (state) {
        element.dataset.state = state;
    } else {
        delete element.dataset.state;
    }

    element.setAttribute("role", state === "error" ? "alert" : "status");
    element.setAttribute("aria-live", state === "error" ? "assertive" : "polite");
}

function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeText(value) {
    return typeof value === "string" && value.trim() ? value : "Not available";
}

function formatDate(value) {
    let date = null;

    if (typeof value === "string" || typeof value === "number") {
        date = new Date(value);
    } else if (isPlainObject(value)) {
        const seconds = value.seconds ?? value._seconds;
        if (typeof seconds === "number") date = new Date(seconds * 1000);
    }

    if (!date || Number.isNaN(date.getTime())) return "Not available";

    return new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short"
    }).format(date);
}

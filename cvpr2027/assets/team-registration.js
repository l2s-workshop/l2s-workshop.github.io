import {
    GoogleAuthProvider,
    getIdTokenResult,
    isSignInWithEmailLink,
    onAuthStateChanged,
    signInWithEmailLink,
    signInWithPopup,
    signOut
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { getToken as getAppCheckToken } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app-check.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-functions.js";
import { appCheck, auth, authPersistenceReady, functions } from "./firebase-services.js";
import { TRACKS, isValidEmail, normalizeEmail, validateTeamInput } from "./team-validation.js";

// The callable performs only Firebase Auth and Firestore work. Google side
// effects run asynchronously, so a multi-minute browser wait is never useful.
const REGISTER_TEAM_TIMEOUT_MS = 75000;
const APP_CHECK_TIMEOUT_MS = 20000;
const REGISTRATION_ATTEMPT_STORAGE_KEY = "l2s2027.registrationAttempt.v1";
const REGISTRATION_FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/u;
const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const REGISTRATION_TEAM_ID_PATTERN = /^L2S-[1-9]\d*$/u;
const REGISTRATION_EMAIL_STATUSES = new Set(["sent", "pending", "failed"]);

const callRegisterTeam = httpsCallable(functions, "registerTeam", {
    timeout: REGISTER_TEAM_TIMEOUT_MS
});
const callGetMyTeam = httpsCallable(functions, "getMyTeam", { timeout: 60000 });
const callUpdateMyTeam = httpsCallable(functions, "updateMyTeam", { timeout: 75000 });
const callRequestSignInLink = httpsCallable(functions, "requestSignInLink", { timeout: 60000 });

const elements = {
    portal: document.getElementById("registration-portal"),
    portalLoading: document.getElementById("portal-loading"),
    publicAuth: document.getElementById("public-auth"),
    registerPanel: document.getElementById("registration-panel"),
    registerEmail: document.getElementById("register-primary-email"),
    registerSignout: document.getElementById("register-signout"),
    googleSignIn: document.getElementById("google-signin"),
    loginHeading: document.getElementById("login-heading"),
    loginIntro: document.getElementById("login-intro"),
    returningTeam: document.getElementById("returning-team"),
    emailAlternative: document.getElementById("email-alternative"),
    emailSubmit: document.getElementById("email-submit"),
    cancelLink: document.getElementById("cancel-link"),
    registrationForm: document.getElementById("registration-form"),
    registrationStatus: document.getElementById("registration-status"),
    registrationMembers: document.getElementById("registration-members"),
    registrationMemberCount: document.getElementById("registration-member-count"),
    addRegistrationMember: document.getElementById("add-registration-member"),
    registrationMembersAnnouncement: document.getElementById("registration-members-announcement"),
    loginForm: document.getElementById("login-form"),
    loginEmail: document.getElementById("login-email"),
    loginStatus: document.getElementById("login-status"),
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
    dashboardSyncStatus: document.getElementById("dashboard-sync-status"),
    signoutButton: document.getElementById("signout-button"),
    editTeamButton: document.getElementById("edit-team-button"),
    editTeamForm: document.getElementById("edit-team-form"),
    editTeamStatus: document.getElementById("edit-team-status"),
    editMembers: document.getElementById("edit-members"),
    editMemberCount: document.getElementById("edit-member-count"),
    addEditMember: document.getElementById("add-edit-member"),
    editMembersAnnouncement: document.getElementById("edit-members-announcement"),
    editTeamName: document.getElementById("edit-team-name"),
    editPrimaryEmail: document.getElementById("edit-primary-email"),
    cancelEditButton: document.getElementById("cancel-edit-button")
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

const session = {
    panel: document.getElementById("submission-session"),
    issue: document.getElementById("issue-token"),
    status: document.getElementById("session-status"),
    display: document.getElementById("session-display"),
    field: document.getElementById("session-token"),
    request: null,
    expiry: 0
};
const submissionsEnabled = window.l2sRegistration.SUBMISSIONS_ENABLED === true
    && location.origin === "https://l2s-workshop.github.io";

let currentTeam = null;
let signInLink = null;
let registrationOwner = null;
const signInHeading = elements.loginHeading.textContent;
const signInIntro = elements.loginIntro.textContent;
let registrationAttempt = readStoredRegistrationAttempt();
let authenticationSequence = 0;
let signedOutMessage = "";
let signedOutMessageState = "success";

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
const memberEditors = [registrationMemberEditor, editMemberEditor];

export async function startTeamRegistration(link) {
    await authPersistenceReady;
    initializeMemberEditor(registrationMemberEditor);
    initializeMemberEditor(editMemberEditor);
    initializeEventHandlers();
    if (link) {
        if (isSignInWithEmailLink(auth, link)
            && new URL(link).searchParams.get("apiKey") === auth.app.options.apiKey) {
            signInLink = link;
        } else {
            signedOutMessage = "This sign-in link is invalid. Request a new one below.";
            signedOutMessageState = "error";
        }
    }
    onAuthStateChanged(auth, handleAuthenticationState);
    window.l2sTeamRegistrationReady = true;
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
    registrationAttempt = null;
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
        registrationAttempt = null;
        announceMemberEditor(editor, `Team member ${removedIndex + 1} cleared.`);
        slot.querySelector('[data-member-field="fullName"]')?.focus();
        return;
    }

    if (slots.length <= INITIAL_MEMBER_SLOTS) return;

    slot.remove();
    renumberMemberSlots(editor);
    updateMemberEditorState(editor);
    clearFieldErrors(editor.form);
    registrationAttempt = null;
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

function showSignIn() {
    const confirming = Boolean(signInLink);
    elements.loginHeading.textContent = confirming ? "Confirm your email" : signInHeading;
    elements.loginIntro.textContent = confirming
        ? "Enter the same address you used to request this link. Only continue if you requested it yourself."
        : signInIntro;
    elements.returningTeam.hidden = confirming;
    elements.googleSignIn.hidden = confirming;
    elements.emailAlternative.hidden = confirming;
    elements.emailSubmit.textContent = confirming ? "Finish signing in" : "Email me a sign-in link";
    elements.cancelLink.hidden = !confirming;
    setPortalState("public");
    setStatus(elements.loginStatus, signedOutMessage, signedOutMessage ? signedOutMessageState : "");
    signedOutMessage = "";
    signedOutMessageState = "success";
    if (confirming) elements.loginEmail.focus();
}

function setLoginBusy(busy) {
    setFormBusy(elements.loginForm, busy);
    elements.googleSignIn.disabled = busy;
}

async function handleGoogleSignIn() {
    if (signInLink || elements.loginForm.getAttribute("aria-busy") === "true") return;
    const sequence = authenticationSequence;
    setLoginBusy(true);
    setStatus(elements.loginStatus, "Choose your Google account in the pop-up.", "loading");
    try {
        // Start the popup in the click handler. No organizer permissions are requested.
        await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (error) {
        if (sequence !== authenticationSequence) return;
        setStatus(elements.loginStatus, safeErrorMessage(error, "google"), "error");
    } finally {
        if (sequence === authenticationSequence) setLoginBusy(false);
    }
}

async function handleEmailSignIn(event) {
    event.preventDefault();
    if (elements.loginForm.getAttribute("aria-busy") === "true") return;
    const email = normalizeEmail(elements.loginEmail.value);
    if (!isValidEmail(email)) {
        setStatus(elements.loginStatus, "Enter a valid contact email address.", "error");
        elements.loginEmail.focus();
        return;
    }

    const sequence = authenticationSequence;
    setLoginBusy(true);
    setStatus(elements.loginStatus, signInLink ? "Checking your link…" : "Requesting a sign-in link…", "loading");
    try {
        if (signInLink) {
            const result = await signInWithEmailLink(auth, email, signInLink);
            signInLink = null;
            // Completing a link for an existing UID need not produce an auth state event.
            if (auth.currentUser?.uid === result.user.uid) await handleAuthenticationState(result.user);
            return;
        }
        await requireRegistrationAppCheckToken();
        if (sequence !== authenticationSequence) return;
        const result = await callRequestSignInLink({ email });
        if (sequence !== authenticationSequence) return;
        if (result.data?.accepted !== true) throw new Error("Missing sign-in request acknowledgement");
        elements.loginForm.reset();
        setStatus(elements.loginStatus,
            "Check your inbox and spam folder for a one-time link. Open it and enter the same email address to sign in.",
            "success");
    } catch (error) {
        if (sequence !== authenticationSequence) return;
        setStatus(elements.loginStatus, safeErrorMessage(error, signInLink ? "link" : "request-link"), "error");
    } finally {
        if (sequence === authenticationSequence) setLoginBusy(false);
    }
}

function initializeEventHandlers() {
    if (submissionsEnabled) {
        session.issue.addEventListener("click", requestSubmissionSession);
        document.getElementById("clear-token").addEventListener("click", clearSubmissionSession);
    }
    // A cached document can otherwise restore an old roster or sign-in link.
    window.addEventListener("pagehide", () => {
        ++authenticationSequence;
        signInLink = null;
        clearPrivateState();
        setPortalState("loading");
    });
    window.addEventListener("pageshow", event => {
        if (event.persisted) handleAuthenticationState(auth.currentUser);
    });
    elements.registrationForm.addEventListener("input", () => {
        registrationAttempt = null;
    });
    elements.registrationForm.addEventListener("submit", handleRegistration);
    elements.loginForm.addEventListener("submit", handleEmailSignIn);
    elements.googleSignIn.addEventListener("click", handleGoogleSignIn);
    elements.cancelLink.addEventListener("click", async () => {
        signInLink = null;
        if (auth.currentUser) await handleSignOut();
        else await handleAuthenticationState(null);
    });
    elements.editTeamForm.addEventListener("submit", handleTeamUpdate);
    elements.editTeamButton.addEventListener("click", openEditForm);
    elements.cancelEditButton.addEventListener("click", closeEditForm);
    elements.signoutButton.addEventListener("click", handleSignOut);
    elements.registerSignout.addEventListener("click", handleSignOut);
}

function verifiedEmail(identity) {
    // Firebase reports the email-link sign-in provider as "password".
    // The backend verifies the session again, including revocation and ownership.
    const email = normalizeEmail(identity.claims.email);
    if (!["google.com", "password"].includes(identity.signInProvider)
        || identity.claims.email_verified !== true || !isValidEmail(email)) {
        throw new Error("Unverified contact");
    }
    return email;
}

async function handleAuthenticationState(user) {
    if (signInLink) {
        // A tab opened from an email may have inherited a previous browser session.
        // Never show that session's team while the user is confirming a link.
        if (elements.loginForm.getAttribute("aria-busy") === "true") return;
        clearPrivateState();
        showSignIn();
        return;
    }

    const sequence = ++authenticationSequence;
    const context = user ? { sequence, uid: user.uid } : null;
    clearPrivateState();
    setPortalState("loading");
    if (!user) {
        showSignIn();
        return;
    }

    try {
        const identity = await getIdTokenResult(user, true);
        if (!isCurrentAuthContext(context)) return;
        const email = verifiedEmail(identity);
        await loadMyTeam(context, email);
    } catch (error) {
        if (!isCurrentAuthContext(context)) return;
        clearPrivateState();
        signedOutMessage = "We couldn’t verify your team account. Try signing in again or contact the organizers.";
        signedOutMessageState = "error";
        try {
            await signOut(auth);
        } catch {
            if (sequence === authenticationSequence) {
                setPortalState("blocked");
                elements.portalLoading.hidden = false;
                setStatus(elements.portalLoading, "Sign-out failed. Close this tab before leaving your device.", "error");
            }
        }
    }
}

function clearPrivateState() {
    clearSubmissionSession();
    session.panel.hidden = true;
    currentTeam = null;
    registrationOwner = null;
    elements.dashboardView.hidden = true;
    elements.editTeamForm.hidden = true;
    elements.loginForm.reset();
    elements.registrationForm.reset();
    elements.editTeamForm.reset();
    resetMemberEditor(registrationMemberEditor);
    resetMemberEditor(editMemberEditor);

    [
        elements.dashboardTeamId,
        elements.dashboardTeamName,
        elements.dashboardPrimaryEmail,
        elements.dashboardCreatedAt,
        elements.dashboardUpdatedAt,
        elements.dashboardRevision,
        elements.dashboardSyncStatus,
        elements.registrationMembersAnnouncement,
        elements.editMembersAnnouncement
    ].forEach((element) => {
        element.textContent = "";
        delete element.dataset.state;
    });

    elements.dashboardTracks.replaceChildren();
    elements.dashboardMembers.replaceChildren();
    clearFieldErrors(elements.registrationForm);
    clearFieldErrors(elements.editTeamForm);
    setStatus(elements.registrationStatus, "", "");
    setStatus(elements.dashboardStatus, "", "");
    setStatus(elements.editTeamStatus, "", "");
    setStatus(elements.loginStatus, "", "");
    setLoginBusy(false);
    setFormBusy(elements.registrationForm, false);
    setFormBusy(elements.editTeamForm, false);
}

function captureAuthContext() {
    const user = auth.currentUser;
    return user ? { sequence: authenticationSequence, uid: user.uid } : null;
}

function isCurrentAuthContext(context) {
    return Boolean(
        context
        && context.sequence === authenticationSequence
        && auth.currentUser?.uid === context.uid
    );
}

function setPortalState(state) {
    const isLoading = state === "loading";
    document.getElementById("team-controls").disabled = isLoading;

    if (!isLoading) {
        window.l2sTeamRegistrationSettled = true;
        document.getElementById("registration-closed").hidden = true;
    }

    elements.portal.setAttribute("aria-busy", String(isLoading));
    elements.portalLoading.hidden = !isLoading;
    elements.publicAuth.hidden = state !== "public";
    elements.registerPanel.hidden = state !== "register";
    elements.dashboardPanel.hidden = state !== "dashboard";
}

async function handleRegistration(event) {
    event.preventDefault();
    const context = registrationOwner;
    if (!isCurrentAuthContext(context) || elements.registerPanel.hidden
        || elements.registrationForm.getAttribute("aria-busy") === "true") return;
    elements.registerEmail.value = context.email;
    clearFieldErrors(elements.registrationForm);

    const input = readTeamForm(elements.registrationForm, true);
    const validation = validateTeamInput(input, { requireSubmitterConfirmation: true });

    if (!validation.success) {
        showFieldErrors(elements.registrationForm, validation.errors);
        setStatus(
            elements.registrationStatus,
            "Please correct the highlighted registration fields and try again.",
            "error"
        );
        return;
    }

    if (
        typeof crypto.randomUUID !== "function"
        || typeof crypto.subtle?.digest !== "function"
    ) {
        setStatus(
            elements.registrationStatus,
            "This browser cannot create a secure registration request. Please use an up-to-date browser.",
            "error"
        );
        return;
    }

    const requestPayload = {
        ...validation.data,
        registrantConfirmed: input.submitterIsMember === true
    };

    setFormBusy(elements.registrationForm, true);
    setStatus(
        elements.registrationStatus,
        "Completing security verification…",
        "loading"
    );

    try {
        // Obtain a real token before allocating a replay UUID or invoking the
        // callable. Firebase otherwise substitutes a dummy token when browser
        // attestation fails, which turns the useful client error into HTTP 401.
        await requireRegistrationAppCheckToken();
        if (!isCurrentAuthContext(context)) return;
        setStatus(elements.registrationStatus, "Registering your team…", "loading");
        const attempt = await getOrCreateRegistrationAttempt(requestPayload, context);
        if (!attempt || !isCurrentAuthContext(context)) return;
        const result = await callRegisterTeam({
            ...requestPayload,
            idempotencyKey: attempt.idempotencyKey
        });
        if (!isCurrentAuthContext(context)) return;
        const { teamId, emailStatus } = parseRegistrationResult(result.data);
        clearRegistrationAttempt();
        clearPrivateState();
        setPortalState("loading");
        try {
            await loadMyTeam(context, context.email, teamId);
            if (!isCurrentAuthContext(context)) return;
            const note = emailStatus === "pending" ? " Your confirmation email is queued."
                : emailStatus === "failed" ? " Contact the organizers about your confirmation email." : "";
            setStatus(elements.dashboardStatus, `Team ${teamId} is registered.${note}`,
                emailStatus === "failed" ? "warning" : "success");
        } catch {
            if (!isCurrentAuthContext(context)) return;
            setPortalState("dashboard");
            setStatus(elements.dashboardStatus,
                `Team ${teamId} was registered. Reload this page to open the dashboard.`, "warning");
        }
    } catch (error) {
        if (!isCurrentAuthContext(context)) return;
        if (["functions/already-exists", "functions/failed-precondition"].includes(errorCode(error))) {
            clearRegistrationAttempt();
        }
        setStatus(elements.registrationStatus, safeErrorMessage(error, "registration"), "error");
    } finally {
        if (isCurrentAuthContext(context)) setFormBusy(elements.registrationForm, false);
    }
}

async function requireRegistrationAppCheckToken() {
    let timeout;
    const timeoutError = new Error("Registration security verification timed out.");
    timeoutError.code = "registration/security-verification-timeout";

    try {
        const result = await Promise.race([
            getAppCheckToken(appCheck, false),
            new Promise((_resolve, reject) => {
                timeout = window.setTimeout(() => reject(timeoutError), APP_CHECK_TIMEOUT_MS);
            })
        ]);

        if (!isPlainObject(result) || typeof result.token !== "string" || result.token === "") {
            const error = new Error("Registration security verification returned no token.");
            error.code = "registration/security-verification-invalid";
            throw error;
        }
        return result.token;
    } finally {
        window.clearTimeout(timeout);
    }
}

function parseRegistrationResult(value) {
    const response = isPlainObject(value) ? value : null;
    const teamId = typeof response?.teamId === "string" ? response.teamId : "";
    const rawEmailStatus = response?.registrationEmailStatus ?? response?.emailStatus;
    const emailStatus = typeof rawEmailStatus === "string" ? rawEmailStatus : "";

    if (
        !REGISTRATION_TEAM_ID_PATTERN.test(teamId)
        || !REGISTRATION_EMAIL_STATUSES.has(emailStatus)
    ) {
        const error = new Error("The registration service returned an invalid response.");
        error.code = "registration/invalid-response";
        throw error;
    }

    return { teamId, emailStatus };
}

async function getOrCreateRegistrationAttempt(requestPayload, context) {
    const fingerprint = await sha256Fingerprint(JSON.stringify({ uid: context.uid, ...requestPayload }));
    if (!isCurrentAuthContext(context)) return null;
    const storedAttempt = registrationAttempt ?? readStoredRegistrationAttempt();

    if (storedAttempt?.fingerprint === fingerprint) {
        registrationAttempt = storedAttempt;
        return storedAttempt;
    }

    const idempotencyKey = crypto.randomUUID();
    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
        throw new Error("The browser generated an invalid registration request identifier.");
    }

    registrationAttempt = { fingerprint, idempotencyKey };
    persistRegistrationAttempt(registrationAttempt);
    return registrationAttempt;
}

async function sha256Fingerprint(value) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

function readStoredRegistrationAttempt() {
    try {
        const serializedAttempt = sessionStorage.getItem(REGISTRATION_ATTEMPT_STORAGE_KEY);
        if (!serializedAttempt) return null;

        const attempt = JSON.parse(serializedAttempt);
        const hasExactShape = isPlainObject(attempt)
            && Object.keys(attempt).length === 2
            && typeof attempt.fingerprint === "string"
            && REGISTRATION_FINGERPRINT_PATTERN.test(attempt.fingerprint)
            && typeof attempt.idempotencyKey === "string"
            && IDEMPOTENCY_KEY_PATTERN.test(attempt.idempotencyKey);

        if (!hasExactShape) {
            removeStoredRegistrationAttempt();
            return null;
        }

        return {
            fingerprint: attempt.fingerprint,
            idempotencyKey: attempt.idempotencyKey
        };
    } catch {
        removeStoredRegistrationAttempt();
        return null;
    }
}

function persistRegistrationAttempt(attempt) {
    try {
        sessionStorage.setItem(
            REGISTRATION_ATTEMPT_STORAGE_KEY,
            JSON.stringify({
                fingerprint: attempt.fingerprint,
                idempotencyKey: attempt.idempotencyKey
            })
        );
    } catch {
        // The in-memory attempt still protects retries made before a page reload.
    }
}

function removeStoredRegistrationAttempt() {
    try {
        sessionStorage.removeItem(REGISTRATION_ATTEMPT_STORAGE_KEY);
    } catch {
        // Storage can be unavailable in restrictive browser contexts.
    }
}

function clearRegistrationAttempt() {
    registrationAttempt = null;
    removeStoredRegistrationAttempt();
}

async function loadMyTeam(context, email, expectedTeamId = null) {
    let result;
    try {
        result = await callGetMyTeam({});
    } catch (error) {
        if (!isCurrentAuthContext(context)) return;
        // A missing HTTPS route can also produce a 404. Only the server's
        // explicit no-team result authorizes showing an editable roster.
        if (expectedTeamId || errorCode(error) !== "functions/not-found"
            || errorDetail(error, "reason") !== "no-team") throw error;
        registrationOwner = { ...context, email };
        elements.registerEmail.value = email;
        resetMemberEditor(registrationMemberEditor, [{ email }]);
        elements.registrationMembers.querySelector('[data-member-field="email"]').readOnly = true;
        setPortalState("register");
        elements.registrationForm.elements.teamName.focus();
        return;
    }

    if (!isCurrentAuthContext(context)) return;
    const team = extractTeam(result.data);
    if (!team || normalizeEmail(team.primaryContactEmail) !== email
        || (expectedTeamId && team.teamId !== expectedTeamId)) throw new Error("Invalid team response");
    clearRegistrationAttempt();
    currentTeam = team;
    renderTeam(team);
    setPortalState("dashboard");
    elements.dashboardView.hidden = false;
    setStatus(elements.dashboardStatus, "Team registration loaded.", "success");
}

function renderTeam(team) {
    clearSubmissionSession();
    session.panel.hidden = !submissionsEnabled || !REGISTRATION_TEAM_ID_PATTERN.test(team.teamId)
        || !Array.isArray(team.tracks) || !team.tracks.includes("rawdet7");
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
    renderSyncStatus(team.sheetSyncStatus, team.sheetLastSyncedRevision, team.revision);
}

function renderSyncStatus(statusValue, lastSyncedRevision, currentRevision) {
    const status = safeStatusValue(statusValue);
    let message = "Synchronization status is not currently available.";
    let state = "warning";

    if (status === "synced") {
        const revisionText = Number.isInteger(lastSyncedRevision)
            ? ` at revision ${lastSyncedRevision}`
            : Number.isInteger(currentRevision)
                ? ` at revision ${currentRevision}`
                : "";
        message = `Organizer spreadsheet synchronized${revisionText}.`;
        state = "success";
    } else if (status === "pending") {
        message = "Team data is saved. Organizer spreadsheet synchronization is pending.";
    } else if (status === "failed") {
        message = "Team data is saved. Organizer spreadsheet synchronization needs organizer attention.";
    }

    elements.dashboardSyncStatus.textContent = message;
    elements.dashboardSyncStatus.dataset.state = state;
}

function openEditForm() {
    if (!currentTeam) return;

    clearSubmissionSession();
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

async function handleTeamUpdate(event) {
    event.preventDefault();

    if (!currentTeam || !Number.isInteger(currentTeam.revision)) {
        setStatus(elements.editTeamStatus, "Reload the team before attempting an update.", "error");
        return;
    }

    const context = captureAuthContext();

    if (!context) {
        setStatus(elements.editTeamStatus, "Sign in again before updating the team.", "error");
        return;
    }

    clearFieldErrors(elements.editTeamForm);
    const input = readTeamForm(elements.editTeamForm, false);
    const validation = validateTeamInput(input);

    if (!validation.success) {
        showFieldErrors(elements.editTeamForm, validation.errors);
        setStatus(elements.editTeamStatus, "Please correct the highlighted team fields.", "error");
        return;
    }

    const expectedRevision = currentTeam.revision;
    setFormBusy(elements.editTeamForm, true);
    setStatus(elements.editTeamStatus, "Saving team details and synchronizing the organizer record…", "loading");

    try {
        const result = await callUpdateMyTeam({
            expectedRevision,
            teamName: validation.data.teamName,
            tracks: validation.data.tracks,
            members: validation.data.members
        });

        if (!isCurrentAuthContext(context)) return;

        const response = isPlainObject(result.data) ? result.data : {};
        let team = extractTeam(response);

        if (!team) {
            const refreshed = await callGetMyTeam({});

            if (!isCurrentAuthContext(context)) return;

            team = extractTeam(refreshed.data);
        }

        if (!team) {
            throw new Error("invalid-team-response");
        }

        currentTeam = team;
        renderTeam(team);
        elements.editTeamForm.hidden = true;
        elements.dashboardView.hidden = false;

        const syncStatus = safeStatusValue(
            response.synchronizationStatus
            ?? response.sheetSyncStatus
            ?? response.syncStatus
            ?? response.sheetSync?.status
            ?? team.sheetSyncStatus
        );

        if (syncStatus === "synced") {
            setStatus(elements.dashboardStatus, "Team details saved and organizer record synchronized.", "success");
        } else if (syncStatus === "failed") {
            setStatus(
                elements.dashboardStatus,
                "Team details were saved, but organizer-record synchronization needs organizer attention.",
                "warning"
            );
        } else {
            setStatus(
                elements.dashboardStatus,
                "Team details were saved, but organizer-record synchronization is pending and will be retried.",
                "warning"
            );
        }

        elements.editTeamButton.focus();
    } catch (error) {
        if (!isCurrentAuthContext(context)) return;

        if (isRevisionConflict(error)) {
            await reloadAfterConflict(context);
        } else {
            setStatus(elements.editTeamStatus, safeErrorMessage(error, "update-team"), "error");
        }
    } finally {
        if (isCurrentAuthContext(context)) {
            setFormBusy(elements.editTeamForm, false);
        }
    }
}

async function reloadAfterConflict(context) {
    if (!isCurrentAuthContext(context)) return;

    setStatus(
        elements.editTeamStatus,
        "Another update changed this team. Loading the latest revision without overwriting it…",
        "warning"
    );

    try {
        const refreshed = await callGetMyTeam({});

        if (!isCurrentAuthContext(context)) return;

        const team = extractTeam(refreshed.data);

        if (!team) throw new Error("invalid-team-response");

        currentTeam = team;
        renderTeam(team);
        populateEditForm(team);
        setStatus(
            elements.editTeamStatus,
            "The latest revision is now loaded. Review your changes and submit again.",
            "warning"
        );
    } catch (error) {
        if (!isCurrentAuthContext(context)) return;
        setStatus(elements.editTeamStatus, safeErrorMessage(error, "load-team"), "error");
    }
}

async function handleSignOut() {
    signInLink = null;
    ++authenticationSequence;
    clearPrivateState();
    clearRegistrationAttempt();
    setPortalState("loading");
    signedOutMessage = "Signed out.";
    signedOutMessageState = "success";
    try {
        await signOut(auth);
    } catch (error) {
        signedOutMessage = "";
        setPortalState("blocked");
        elements.portalLoading.hidden = false;
        setStatus(elements.portalLoading, safeErrorMessage(error, "signout"), "error");
    }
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
        submitterIsMember: includeConfirmation ? form.elements.submitterIsMember.checked : true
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

function setFormBusy(form, busy) {
    form.setAttribute("aria-busy", String(busy));
    form.querySelectorAll("button, input").forEach((control) => {
        control.disabled = busy;
    });
    memberEditors
        .filter((editor) => editor.form === form)
        .forEach((editor) => updateMemberEditorState(editor));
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

function extractTeam(response) {
    if (!isPlainObject(response)) return null;

    const candidate = isPlainObject(response.team) ? response.team : response;
    const teamId = typeof candidate.teamId === "string" ? candidate.teamId : "";
    const teamName = typeof candidate.teamName === "string" ? candidate.teamName : "";
    const primaryContactEmail = typeof candidate.primaryContactEmail === "string"
        ? candidate.primaryContactEmail
        : "";

    if (!REGISTRATION_TEAM_ID_PATTERN.test(teamId) || !teamName || !isValidEmail(primaryContactEmail)
        || candidate.status !== "active" || !Number.isInteger(candidate.revision) || candidate.revision < 1
        || !Array.isArray(candidate.members) || !candidate.members.some(member =>
            normalizeEmail(member?.email) === normalizeEmail(primaryContactEmail))
        || (currentTeam && (teamId !== currentTeam.teamId
            || normalizeEmail(primaryContactEmail) !== normalizeEmail(currentTeam.primaryContactEmail)))) {
        return null;
    }

    return candidate;
}

function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeText(value) {
    return typeof value === "string" && value.trim() ? value : "Not available";
}

function safeStatusValue(value) {
    if (typeof value === "string") return value.trim().toLowerCase();
    if (isPlainObject(value) && typeof value.status === "string") return value.status.trim().toLowerCase();
    return "";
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

function errorCode(error) {
    return typeof error?.code === "string" ? error.code : "";
}

function errorDetail(error, key) {
    return isPlainObject(error?.details) && typeof error.details[key] === "string"
        ? error.details[key].toLowerCase()
        : "";
}

function isRevisionConflict(error) {
    const code = errorCode(error);
    const category = errorDetail(error, "category") || errorDetail(error, "reason");
    return code === "functions/aborted" || category.includes("revision");
}

function safeErrorMessage(error, context) {
    const code = errorCode(error);

    if (context === "google") {
        if (code === "auth/popup-blocked") return "Allow a pop-up for this site or use an email link.";
        if (["auth/popup-closed-by-user", "auth/cancelled-popup-request"].includes(code)) {
            return "Google sign-in was cancelled. You can try again or request a link by email.";
        }
        return "Google sign-in couldn’t finish. Try again or request a link by email.";
    }

    if (context === "link") {
        return "This link couldn’t verify your address. Check the email you entered or request a fresh link.";
    }

    if (context === "request-link") {
        if (["functions/resource-exhausted", "auth/too-many-requests"].includes(code)) {
            return "Please wait before requesting another sign-in link.";
        }
        return "The sign-in link couldn’t be requested. Try again later or use Google.";
    }

    if (context === "registration") {
        if (code === "registration/invalid-response") {
            return "The registration service returned an incomplete response. Your form and saved request identifier have been kept. Retry with the same details to check the result without creating a duplicate team. If this continues, contact shashank.agnihotri@uni-mannheim.de.";
        }
        if (
            code.startsWith("appCheck/")
            || code.startsWith("registration/security-verification-")
            || ["functions/unauthenticated", "functions/permission-denied"].includes(code)
        ) {
            return "Security verification did not complete, so your form was not submitted. Allow the official reCAPTCHA service at www.recaptcha.net in your browser or privacy extension, then try again. If it still fails, contact shashank.agnihotri@uni-mannheim.de.";
        }
        if (["functions/already-exists", "functions/failed-precondition"].includes(code)) {
            return "Registration could not be completed. Reload the page to check for an existing team or contact the organizers.";
        }
        if (code === "functions/resource-exhausted") {
            return "Registration is temporarily limited. Please wait before trying again.";
        }
        if (code === "functions/invalid-argument") {
            return "The registration was rejected because one or more fields are invalid. Review the form and try again.";
        }
        if (code === "functions/aborted") {
            return "This registration is already being processed. Wait a moment, then retry with the same details. The saved request identifier will prevent a duplicate team.";
        }
        if (["functions/internal", "functions/not-found"].includes(code)) {
            return "The registration service is temporarily unavailable. Try again shortly. Repeating the same request will not create a duplicate team. If this continues, contact shashank.agnihotri@uni-mannheim.de.";
        }
    }

    if (context === "update-team" && code === "functions/invalid-argument") {
        return "The update contains invalid team information. Review every field and try again.";
    }

    if (["functions/unauthenticated", "auth/user-token-expired", "auth/user-disabled"].includes(code)) {
        return "The secure session has ended. Sign in again.";
    }

    if (["functions/permission-denied", "functions/failed-precondition"].includes(code)) {
        return "The account is not permitted to perform this action in its current state.";
    }

    if (["functions/unavailable", "functions/deadline-exceeded", "auth/network-request-failed"].includes(code)) {
        return context === "registration"
            ? "The service could not be reached. Check the connection and try again. A repeated registration request will not create a duplicate team."
            : "The service could not be reached. Check the connection and try again.";
    }

    if (context === "signout") {
        return "Sign-out could not be completed. Refresh the page and try again.";
    }

    return "The request could not be completed safely. Please try again or contact shashank.agnihotri@uni-mannheim.de.";
}

// Submission access is independent of registration and never replaces sign-in.
// This credential exists only in the read-only field while the team is present.
function clearSubmissionSession() {
    session.request?.abort();
    session.request = null;
    window.clearTimeout(session.expiry);
    session.field.value = "";
    session.display.hidden = true;
    session.issue.disabled = false;
    setStatus(session.status, "", "");
}

async function requestSubmissionSession() {
    const context = captureAuthContext();
    const teamId = currentTeam?.teamId;
    if (!submissionsEnabled || !context || !teamId || session.request || session.panel.hidden
        || elements.dashboardPanel.hidden || elements.dashboardView.hidden) return;

    clearSubmissionSession();
    const request = new AbortController();
    session.request = request;
    session.issue.disabled = true;
    const active = () => isCurrentAuthContext(context) && session.request === request
        && currentTeam?.teamId === teamId && !elements.dashboardView.hidden && !session.panel.hidden;
    const timeout = window.setTimeout(() => {
        if (!active()) return;
        clearSubmissionSession();
        setStatus(session.status, "The session request timed out. Try again to get a new token.", "error");
    }, 50000);
    setStatus(session.status, "Requesting a submission token…", "loading");
    try {
        const [identity, attestation] = await Promise.all([
            getIdTokenResult(auth.currentUser, true),
            requireRegistrationAppCheckToken()
        ]);
        if (!active()) return;
        if (verifiedEmail(identity) !== normalizeEmail(currentTeam.primaryContactEmail) || !identity.token || !attestation) {
            setStatus(session.status, "Sign in again with your team’s primary contact address.", "error");
            return;
        }
        const response = await fetch(window.l2sRegistration.submissionSessionEndpoint, {
            method: "POST",
            credentials: "omit",
            cache: "no-store",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: request.signal,
            headers: {
                Authorization: "Bearer " + identity.token,
                "X-Firebase-AppCheck": attestation
            }
        });
        if (!active()) return;
        if (response.status === 403) {
            setStatus(session.status, "Submissions are closed. Check the challenge page for the schedule.", "warning");
            return;
        }
        if (response.status === 401) {
            setStatus(session.status, "Sign in again before requesting a submission token.", "error");
            return;
        }
        if (!response.ok) throw new Error("Session request failed");
        const data = await response.json();
        if (!active()) return;
        const expiry = Date.parse(data?.expires);
        if (data?.team_id !== teamId || typeof data.token !== "string"
            || !/^[A-Za-z0-9_-]{43}$/u.test(data.token)
            || typeof data.expires !== "string" || !Number.isFinite(expiry) || expiry <= Date.now()) {
            throw new Error("Unexpected submission session");
        }
        session.field.value = data.token;
        session.display.hidden = false;
        session.expiry = window.setTimeout(clearSubmissionSession, Math.min(3600000, expiry - Date.now()));
        setStatus(session.status, "This token expires at " + new Date(expiry).toLocaleString() + ".", "success");
        session.field.focus();
        session.field.select();
    } catch {
        if (active()) {
            clearSubmissionSession();
            setStatus(session.status, "Couldn’t get a submission token. Check your connection and sign in again.", "error");
        }
    } finally {
        window.clearTimeout(timeout);
        if (session.request === request) {
            session.request = null;
            session.issue.disabled = false;
        }
    }
}

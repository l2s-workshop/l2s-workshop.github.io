// Keep the preview inert when disabled. In particular, do not load reCAPTCHA,
// the Firebase SDK or authentication state until registration is configured.
window.l2sStartRegistration = function startRegistration(link) {
    "use strict";

    delete window.l2sStartRegistration;
    const config = window.l2sRegistration;
    if (config?.enabled !== true) return;

    const portal = document.getElementById("registration-portal");
    const loading = document.getElementById("portal-loading");
    const fb = config.firebaseConfig;
    const project = "l2s-registration-2027";
    const local = ["localhost", "127.0.0.1"].includes(location.hostname);
    const production = location.origin === "https://l2s-workshop.github.io"
        && location.pathname === "/cvpr2027/team-registration.html";

    function showStartupFailure() {
        if (window.l2sTeamRegistrationSettled === true) return;
        portal.setAttribute("aria-busy", "false");
        loading.hidden = false;
        loading.dataset.state = "error";
        loading.setAttribute("role", "alert");
        loading.setAttribute("aria-live", "assertive");
        loading.textContent = "Team services could not start. Reload the page or contact shashank.agnihotri@uni-mannheim.de.";
    }

    function validEndpoint(value) {
        if (typeof value !== "string" || !value.startsWith("https://")) return false;
        try {
            const url = new URL(value);
            const base = url.origin + (url.pathname === "/" ? "" : url.pathname);
            return !url.username && !url.password && base === value && !value.endsWith("/");
        } catch {
            return false;
        }
    }

    if ((!local && !production) || location.search || location.hash
        || (!local && !validEndpoint(config.registrationEndpoint))
        || (config.SUBMISSIONS_ENABLED && !validEndpoint(config.submissionSessionEndpoint))
        || fb?.projectId !== project || fb.messagingSenderId !== "953152005575"
        || fb.authDomain !== project + ".firebaseapp.com"
        || ![fb.apiKey, fb.messagingSenderId, fb.appId, config.recaptchaEnterpriseSiteKey]
            .every(value => typeof value === "string" && value.trim())
        || !fb.appId.startsWith("1:" + fb.messagingSenderId + ":web:")) {
        showStartupFailure();
        return;
    }

    portal.setAttribute("aria-busy", "true");
    document.getElementById("registration-closed").hidden = true;
    document.getElementById("public-auth").hidden = true;
    document.getElementById("region-notice").hidden = false;
    loading.hidden = false;
    window.setTimeout(showStartupFailure, 15000);

    // The recaptcha.net endpoint must load before Firebase App Check starts.
    const script = document.createElement("script");
    script.src = "https://www.recaptcha.net/recaptcha/enterprise.js?render=explicit";
    script.addEventListener("error", showStartupFailure);
    script.addEventListener("load", () => {
        import("./team-registration.js")
            .then(module => module.startTeamRegistration(link))
            .catch(showStartupFailure)
            .finally(() => { link = null; });
    });
    document.head.append(script);
};

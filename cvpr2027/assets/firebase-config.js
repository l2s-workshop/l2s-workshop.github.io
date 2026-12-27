// Only the public browser identifiers from the dedicated L2S Firebase project belong here.
// firebaseConfig must supply apiKey, authDomain, projectId, messagingSenderId and appId.
// Keep disabled until the organizer has verified the cloud services and opened registration.
window.l2sRegistration = Object.freeze({
    enabled: false,
    // HTTPS base without a trailing slash. The Firebase SDK appends each callable name.
    registrationEndpoint: "",
    SUBMISSIONS_ENABLED: false,
    // Complete HTTPS URL for the private one-hour submission token request.
    submissionSessionEndpoint: "",
    firebaseConfig: null,
    recaptchaEnterpriseSiteKey: ""
});

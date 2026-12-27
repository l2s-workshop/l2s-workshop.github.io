import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
    browserSessionPersistence,
    connectAuthEmulator,
    getAuth,
    setPersistence
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
    connectFirestoreEmulator,
    getFirestore
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import {
    initializeAppCheck,
    ReCaptchaEnterpriseProvider
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app-check.js";

const { firebaseConfig, recaptchaEnterpriseSiteKey } = window.l2sRegistration;
if (window.l2sRegistration.enabled !== true || firebaseConfig?.projectId !== "l2s-registration-2027") {
    throw new Error("Registration has not opened.");
}

const app = initializeApp(firebaseConfig);
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
// Local development uses only the Auth and Firestore emulators.
export const appCheck = local ? null : initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(recaptchaEnterpriseSiteKey),
    isTokenAutoRefreshEnabled: true
});
export const auth = getAuth(app);
export const db = getFirestore(app);
if (local) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

// Firestore keeps the roster in memory. Firebase manages the login in this tab.
export const authPersistenceReady = setPersistence(auth, browserSessionPersistence);

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app-check.js";
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const settings = window.l2sRegistration;
const local = ["127.0.0.1", "localhost"].includes(location.hostname);
if (settings.LIVE_LEADERBOARD_ENABLED !== true || settings.firebaseConfig.projectId !== "l2s-registration-2027"
    || (!local && location.origin !== "https://l2s-workshop.github.io")) {
    throw new Error("Leaderboard is not configured");
}
const app = initializeApp(settings.firebaseConfig, "publicBoard");
if (!local) {
    initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(settings.recaptchaEnterpriseSiteKey),
        isTokenAutoRefreshEnabled: true
    });
}
const db = getFirestore(app);
if (local) connectFirestoreEmulator(db, "127.0.0.1", 8080);

export async function publishedEntries() {
    const snapshot = await getDocFromServer(doc(db, "publishedLeaderboard", "rawdet7"));
    const rows = snapshot.data()?.entries;
    if (!Array.isArray(rows)) throw new Error("Invalid board");
    return rows;
}

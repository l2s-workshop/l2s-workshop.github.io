import {
    collection,
    doc,
    getDocFromServer,
    getDocsFromServer,
    runTransaction,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "./firebase-services.js";
import { validateTeamInput } from "./team-validation.js?rules=1";

// These document IDs match addressKey() in the workshop's Firestore rules.
function addressKey(email) {
    return email.replaceAll("%", "%25").replaceAll("/", "%2F");
}

function fail(code) {
    throw Object.assign(new Error(code), { code });
}

export async function readTeam({ uid, email }) {
    const profile = doc(db, "teamProfiles", uid);
    const snapshot = await getDocFromServer(profile);
    if (!snapshot.exists()) return null;

    // A roster edit and its profile revision are committed together. Recheck
    // the revision so a concurrent edit cannot show a mix of two rosters.
    const data = snapshot.data();
    const roster = await getDocsFromServer(collection(profile, "members"));
    if ((await getDocFromServer(profile)).get("revision") !== data.revision) {
        fail("team/conflict");
    }
    const members = [data.primary, ...roster.docs.map(row => {
        const member = row.data();
        if (row.id !== addressKey(member.email)) fail("team/invalid");
        return member;
    })];
    const validation = validateTeamInput({
        teamName: data.teamName, primaryContactEmail: email, tracks: data.tracks, members
    });
    if (!validation.success || validation.data.members.length !== members.length
        || data.primary.email !== email || !Number.isSafeInteger(data.number) || data.number < 1
        || !Number.isSafeInteger(data.revision) || data.revision < 1) {
        fail("team/invalid");
    }
    return {
        ...validation.data,
        teamId: "L2S-" + data.number,
        revision: data.revision,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt
    };
}

export async function saveTeam({ uid, email }, input, previous) {
    const [primary, ...members] = input.members;
    if (primary.email !== email || input.primaryContactEmail !== email) fail("team/invalid");
    const profile = doc(db, "teamProfiles", uid);
    const sequence = doc(db, "registrationState", "sequence");
    const earlier = new Map((previous?.members.slice(1) ?? []).map(m => [m.email, m]));
    const next = new Map(members.map(m => [m.email, m]));

    await runTransaction(db, async tx => {
        const stored = await tx.get(profile);
        if (previous) {
            if (!stored.exists() || stored.get("revision") !== previous.revision
                || previous.teamId !== "L2S-" + stored.get("number")) fail("team/conflict");
            tx.update(profile, {
                teamName: input.teamName, primary, tracks: input.tracks,
                updatedAt: serverTimestamp(), revision: previous.revision + 1
            });
        } else {
            // A retry or a second tab must never allocate another team.
            if (stored.exists()) fail("team/conflict");
            const state = await tx.get(sequence);
            if (!state.exists() || state.get("open") !== true) fail("team/closed");
            const number = state.get("last") + 1;
            if (!Number.isSafeInteger(number) || number < 1) fail("team/invalid");
            tx.update(sequence, { last: number });
            tx.set(doc(db, "registeredAddresses", addressKey(email)), { uid });
            tx.set(profile, {
                number, teamName: input.teamName, primary, tracks: input.tracks,
                rulesAcceptedVersion: input.rulesAcceptedVersion,
                createdAt: serverTimestamp(), updatedAt: serverTimestamp(), revision: 1
            });
        }
        // Only change the rows that actually differ. Security rules require
        // every member write to accompany the owner's new profile revision.
        for (const address of earlier.keys()) {
            if (!next.has(address)) tx.delete(doc(profile, "members", addressKey(address)));
        }
        for (const member of members) {
            const old = earlier.get(member.email);
            if (old?.fullName !== member.fullName || old?.affiliation !== member.affiliation) {
                tx.set(doc(profile, "members", addressKey(member.email)), member);
            }
        }
    });
}

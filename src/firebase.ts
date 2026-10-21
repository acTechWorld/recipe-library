import { getApp, getApps, initializeApp } from "firebase/app";
import {
  GoogleAuthProvider, getAuth, onAuthStateChanged, signInWithPopup, signOut,
  type User,
} from "firebase/auth";
import {
  collection, doc, getDocs, getFirestore, setDoc,
  type DocumentData,
} from "firebase/firestore";
import { deleteObject, getBlob, getStorage, ref, uploadBytes } from "firebase/storage";
import type { Recipe } from "./domain";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
export const firebaseConfigured = Object.values(firebaseConfig).every(Boolean);
const app = firebaseConfigured ? (getApps().length ? getApp() : initializeApp(firebaseConfig)) : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
export const storage = app ? getStorage(app) : null;
export type CloudUser = User;
export const currentCloudUser = () => auth?.currentUser ?? null;
export const watchCloudUser = (callback: (user: User | null) => void) =>
  auth ? onAuthStateChanged(auth, callback) : () => {};
export async function signInWithGoogle() {
  if (!auth) throw new Error("Cloud sign-in is not configured yet.");
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return (await signInWithPopup(auth, provider)).user;
}
export async function signOutGoogle() { if (auth) await signOut(auth); }
function recordsCollection(user: User, appId: string) {
  if (!db) throw new Error("Firebase is not configured.");
  return collection(db, "users", user.uid, "apps", appId, "records");
}
function revision(record: DocumentData) {
  const value = record.updatedAt ?? record.addedAt ?? record.createdAt ?? 0;
  return typeof value === "string" ? Date.parse(value) || 0 : Number(value);
}
function firestoreData(record: object) {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}
export async function syncRecords<T extends { id: string }>(
  user: User, appId: string, localRecords: T[], applyLocal: (records: T[]) => Promise<void>,
): Promise<T[]> {
  const records = recordsCollection(user, appId);
  const remote = await getDocs(records);
  const remoteById = new Map(remote.docs.map((snapshot) => [snapshot.id, snapshot.data()]));
  const merged = new Map<string, T>();
  for (const snapshot of remote.docs) if (snapshot.data().deleted !== true) {
    merged.set(snapshot.id, { ...snapshot.data(), id: snapshot.id } as T);
  }
  for (const local of localRecords) {
    const cloudRecord = remoteById.get(local.id);
    if (cloudRecord?.deleted === true && revision(cloudRecord) >= revision(local as DocumentData)) continue;
    if (!cloudRecord || revision(local as DocumentData) >= revision(cloudRecord)) merged.set(local.id, local);
  }
  const result = [...merged.values()];
  await Promise.all(result.map((record) => setDoc(doc(records, record.id), firestoreData({ ...record, deleted: false }))));
  await applyLocal(result);
  return result;
}
export async function saveCloudRecord(user: User | null, appId: string, id: string, data: object) {
  if (!user || !db) return;
  await setDoc(doc(db, "users", user.uid, "apps", appId, "records", id), firestoreData({ ...data, id, deleted: false }));
}
export async function deleteCloudRecord(user: User | null, appId: string, id: string) {
  if (!user || !db) return;
  if (appId === "recipe-library" && storage) {
    await deleteObject(ref(storage, recipeImagePath(user, id))).catch(() => {});
  }
  await setDoc(doc(db, "users", user.uid, "apps", appId, "records", id), { id, deleted: true, updatedAt: Date.now() });
}

const recipeImagePath = (user: User, id: string) => `users/${user.uid}/apps/recipe-library/records/${id}/background`;

async function writeRecipe(user: User, recipe: Recipe) {
  if (!db || !storage) throw new Error("Firebase is not configured.");
  const path = recipeImagePath(user, recipe.id);
  const { backgroundImage, ...metadata } = recipe;
  if (backgroundImage.startsWith("data:image/")) {
    const image = await fetch(backgroundImage).then((response) => response.blob());
    await uploadBytes(ref(storage, path), image, { contentType: image.type });
    await setDoc(doc(db, "users", user.uid, "apps", "recipe-library", "records", recipe.id), firestoreData({
      ...metadata, backgroundImagePath: path, deleted: false,
    }));
  } else {
    await setDoc(doc(db, "users", user.uid, "apps", "recipe-library", "records", recipe.id), firestoreData({
      ...metadata, backgroundImage: "", deleted: false,
    }));
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Could not read synced recipe image."));
    reader.readAsDataURL(blob);
  });
}

export async function saveCloudRecipe(user: User | null, recipe: Recipe) {
  if (!user) return;
  await writeRecipe(user, recipe);
}

export async function syncRecipeRecords(user: User, local: Recipe[], applyLocal: (records: Recipe[]) => Promise<void>) {
  if (!db || !storage) throw new Error("Firebase is not configured.");
  const records = recordsCollection(user, "recipe-library");
  const remote = await getDocs(records);
  const remoteById = new Map(remote.docs.map((snapshot) => [snapshot.id, snapshot.data()]));
  const merged = new Map<string, Recipe>();
  for (const snapshot of remote.docs) {
    const data = snapshot.data();
    if (data.deleted === true) continue;
    const path = typeof data.backgroundImagePath === "string" ? data.backgroundImagePath : "";
    const backgroundImage = path ? await blobToDataUrl(await getBlob(ref(storage, path))) : String(data.backgroundImage ?? "");
    const { backgroundImagePath: _path, deleted: _deleted, ...metadata } = data;
    merged.set(snapshot.id, { ...metadata, id: snapshot.id, backgroundImage } as Recipe);
  }
  for (const recipe of local) {
    const remoteRecord = remoteById.get(recipe.id);
    if (remoteRecord?.deleted === true && revision(remoteRecord) >= revision(recipe as DocumentData)) continue;
    if (!remoteRecord || revision(recipe as DocumentData) >= revision(remoteRecord)) {
      merged.set(recipe.id, recipe);
      await writeRecipe(user, recipe);
    }
  }
  const result = [...merged.values()];
  await applyLocal(result);
  return result;
}


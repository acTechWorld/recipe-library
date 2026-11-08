import type { Recipe } from "./domain";
import { currentCloudUser, deleteCloudRecord, saveCloudRecipe } from "./firebase";

const DB_NAME = "sunday-recipe-library";
const STORE = "recipes";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local recipe storage."));
  });
}

export async function getRecipes(): Promise<Recipe[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const request = tx.objectStore(STORE).getAll();
    request.onsuccess = () => resolve((request.result as Recipe[]).map((recipe) => ({
      ...recipe,
      tags: Array.isArray(recipe.tags) ? recipe.tags : [],
      category: recipe.category ?? "",
      cuisine: recipe.cuisine ?? "",
      imageUrl: recipe.imageUrl ?? "",
      backgroundImage: typeof recipe.backgroundImage === "string" ? recipe.backgroundImage : "",
      totalTime: recipe.totalTime ?? "",
      sourceName: recipe.sourceName ?? "",
      sourceAuthor: recipe.sourceAuthor ?? "",
      sourceProviderName: recipe.sourceProviderName ?? "",
      sourceProviderUrl: recipe.sourceProviderUrl ?? "",
      description: recipe.description ?? "",
      servings: recipe.servings ?? "",
      prepTime: recipe.prepTime ?? "",
      cookTime: recipe.cookTime ?? "",
      notes: recipe.notes ?? "",
      importedAt: recipe.importedAt ?? null,
      ingredients: Array.isArray(recipe.ingredients) ? recipe.ingredients : [],
      instructions: Array.isArray(recipe.instructions) ? recipe.instructions : [],
    })).sort((a, b) => b.updatedAt - a.updatedAt));
    request.onerror = () => reject(request.error ?? new Error("Could not read your recipes."));
    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error ?? new Error("Could not read your recipes."));
  });
}

export async function saveRecipe(recipe: Recipe): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(recipe);
    tx.oncomplete = () => {
      db.close();
      void saveCloudRecipe(currentCloudUser(), recipe).catch((error) => console.warn("Recipe cloud sync failed.", error));
      resolve();
    };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not save this recipe. Check device storage.")); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error("Could not save this recipe. Check device storage.")); };
  });
}

export async function deleteRecipe(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => {
      db.close();
      void deleteCloudRecord(currentCloudUser(), "recipe-library", id).catch((error) => console.warn("Recipe cloud sync failed.", error));
      resolve();
    };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not delete this recipe.")); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error("Could not delete this recipe.")); };
  });
}

export async function saveRecipes(recipes: Recipe[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    for (const recipe of recipes) store.put(recipe);
    tx.oncomplete = () => {
      db.close();
      const user = currentCloudUser();
      if (user) for (const recipe of recipes) {
        void saveCloudRecipe(user, recipe).catch((error) => console.warn("Recipe cloud sync failed.", error));
      }
      resolve();
    };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not restore your backup.")); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error("Could not restore your backup.")); };
  });
}

export async function replaceRecipes(recipes: Recipe[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    store.clear();
    for (const recipe of recipes) store.put(recipe);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error("Could not sync recipes locally.")); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error("Could not sync recipes locally.")); };
  });
}

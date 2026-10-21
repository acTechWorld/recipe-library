import { useEffect, useMemo, useRef, useState } from "react";
import {
  deleteRecipe, getRecipes, replaceRecipes, saveRecipe, saveRecipes,
} from "./storage";
import {
  emptyDraft, isReady, isSectionLine, normalizeUrl, recipeFromJsonLd, scaleIngredient, validatePublicWebUrl,
  type Recipe, type RecipeDraft,
} from "./domain";
import { firebaseConfigured, signInWithGoogle, signOutGoogle, syncRecipeRecords, watchCloudUser, type CloudUser } from "./firebase";

type View = "all" | "archived";
type Dialog = "import" | "catalog" | "edit" | "duplicate" | "compare" | "labels" | null;
type SortOrder = "recent" | "oldest" | "title";
type Theme = "light" | "dark";
const themeStorageKey = "sunday-recipe-library-theme";

function storedTheme(): Theme {
  try {
    const value = localStorage.getItem(themeStorageKey);
    if (value === "light" || value === "dark") return value;
  } catch { /* Fall back to this app's original light appearance. */ }
  return "light";
}

type MealDbRecord = {
  idMeal?: string;
  strMeal?: string;
  strMealThumb?: string | null;
  [field: string]: unknown;
};
type CatalogResult = { id: string; title: string; source: "themealdb" | "wikibooks" };

const sourceFields = [
  "title", "sourceUrl", "ingredients", "instructions", "servings", "prepTime", "cookTime",
  "totalTime", "description", "cuisine", "category", "imageUrl", "sourceName", "sourceAuthor",
] as const satisfies readonly (keyof RecipeDraft)[];

const sourceLabels: Record<(typeof sourceFields)[number], string> = {
  title: "Title",
  sourceUrl: "Source link",
  ingredients: "Ingredients",
  instructions: "Instructions",
  servings: "Servings",
  prepTime: "Prep time",
  cookTime: "Cook time",
  totalTime: "Total time",
  description: "Description",
  cuisine: "Cuisine",
  category: "Category",
  imageUrl: "Image reference",
  sourceName: "Source website",
  sourceAuthor: "Source author",
};

const localImagePattern = /^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/]+=*$/i;

function localImageBackground(value: string) {
  if (!localImagePattern.test(value)) return undefined;
  return {
    backgroundImage: `linear-gradient(180deg, #00000008, #00000038), url("${value}")`,
    backgroundPosition: "center" as const,
    backgroundSize: "cover" as const,
  };
}

function sourceImageUrl(value: string) {
  try { return validatePublicWebUrl(value).toString(); } catch { return ""; }
}

function parseServings(value: string) {
  const match = value.match(/(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)/);
  if (!match) return Number.NaN;
  const token = match[1].replace(",", ".");
  const fraction = token.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (fraction) return Number(fraction[1]) + Number(fraction[2]) / Number(fraction[3]);
  const simpleFraction = token.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (simpleFraction) return Number(simpleFraction[1]) / Number(simpleFraction[2]);
  return Number(token);
}

function newRecipe(draft: RecipeDraft, previous?: Recipe): Recipe {
  const now = Date.now();
  const snapshot = draft.sourceSnapshot;
  const userEdited = Boolean(previous?.userEdited || draft.backgroundImage || !snapshot ||
    sourceFields.some((key) => JSON.stringify(draft[key]) !== JSON.stringify(snapshot[key])) ||
    draft.tags.length > 0 ||
    draft.notes.trim());
  return {
    ...draft,
    id: previous?.id ?? crypto.randomUUID(),
    status: previous?.status === "archived" ? "archived" : isReady(draft) ? "saved" : "draft",
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    importedAt: draft.importedAt ?? previous?.importedAt ?? null,
    userEdited,
  };
}

function hostname(url: string) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function hasExtractedRecipeData(draft: RecipeDraft) {
  return Boolean(
    draft.title.trim() ||
    draft.ingredients.some((line) => line.trim() && !isSectionLine(line)) ||
    draft.instructions.some((line) => line.trim() && !isSectionLine(line)),
  );
}

function parseWikibooksExtract(extract: string) {
  const sections: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | undefined;
  for (const rawLine of extract.split(/\r?\n/)) {
    const heading = rawLine.trim().match(/^={2,}\s*(.*?)\s*={2,}$/);
    if (heading) {
      current = { title: heading[1].trim().toLowerCase(), lines: [] };
      sections.push(current);
    } else if (current && rawLine.trim()) {
      current.lines.push(rawLine.trim());
    }
  }
  const findSection = (names: RegExp) => sections.find((section) => names.test(section.title))?.lines ?? [];
  const ingredientLines = findSection(/ingredient|what you need/);
  const instructionLines = findSection(/procedure|method|direction|preparation|instruction|steps|how to/);
  const description = extract.split(/^={2,}\s*.*?\s*={2,}$/m)[0]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^template:/i.test(line))
    .join("\n");
  return { ingredientLines, instructionLines, description };
}

async function readHtmlLimited(response: Response, limit: number): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > limit) throw new Error("That webpage is too large to import.");
  if (!response.body) {
    const text = await response.text();
    if (new Blob([text]).size > limit) throw new Error("That webpage is too large to import.");
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("That webpage is too large to import.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(joined);
}

function App() {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [cloudUser, setCloudUser] = useState<CloudUser | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudError, setCloudError] = useState("");
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<SortOrder>("recent");
  const [selected, setSelected] = useState<string | null>(null);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [draft, setDraft] = useState<RecipeDraft>(emptyDraft());
  const [editing, setEditing] = useState<Recipe | undefined>();
  const [importUrl, setImportUrl] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogResults, setCatalogResults] = useState<CatalogResult[]>([]);
  const [catalogPreview, setCatalogPreview] = useState<RecipeDraft | null>(null);
  const [catalogActivity, setCatalogActivity] = useState<"search" | "preview" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [scaledServings, setScaledServings] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [draftBaseline, setDraftBaseline] = useState("");
  const [duplicateRecipe, setDuplicateRecipe] = useState<Recipe | null>(null);
  const [reimportCandidate, setReimportCandidate] = useState<RecipeDraft | null>(null);
  const [compareFields, setCompareFields] = useState<Set<(typeof sourceFields)[number]>>(new Set());
  const [allowDuplicateSource, setAllowDuplicateSource] = useState(false);
  const [possibleDuplicateTitle, setPossibleDuplicateTitle] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [labelDraft, setLabelDraft] = useState<{ kind: "tag" | "category"; value: string } | null>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  const selectedRecipe = recipes.find((recipe) => recipe.id === selected) ?? null;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#171318" : "#f8f2f4");
    try { localStorage.setItem(themeStorageKey, theme); } catch { /* Theme still applies for this session. */ }
  }, [theme]);

  useEffect(() => {
    void getRecipes().then(setRecipes).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load your local library."));
  }, []);

  useEffect(() => watchCloudUser((user) => {
    setCloudUser(user);
    if (!user) return;
    setCloudBusy(true);
    setCloudError("");
    void getRecipes()
      .then((local) => syncRecipeRecords(user, local, async (merged) => {
        await replaceRecipes(merged);
        setRecipes(merged);
      }))
      .catch((reason: unknown) => setCloudError(reason instanceof Error ? reason.message : "Could not sync recipes."))
      .finally(() => setCloudBusy(false));
  }), []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("share")) return;
    const shared = params.get("url") || params.get("text") || "";
    let sharedUrl = "";
    try {
      sharedUrl = validatePublicWebUrl(shared).toString();
    } catch {
      const match = shared.match(/https?:\/\/[^\s<>"']+/i)?.[0]?.replace(/[),.;!?]+$/, "");
      if (match) {
        try { sharedUrl = validatePublicWebUrl(match).toString(); } catch { /* Keep the share action open for manual correction. */ }
      }
    }
    setImportUrl(sharedUrl || shared);
    setError("");
    setDialog("import");
    window.history.replaceState({}, "", window.location.pathname);
  }, []);

  const tags = useMemo(() => [...new Set(recipes.flatMap((recipe) => recipe.tags))].sort((a, b) => a.localeCompare(b)), [recipes]);
  const categories = useMemo(() => [...new Set(recipes.map((recipe) => recipe.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [recipes]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return recipes.filter((recipe) => {
      if (view === "archived" ? recipe.status !== "archived" : recipe.status === "archived" && !includeArchived) return false;
      if (!needle) return true;
      return [
        recipe.title, ...recipe.ingredients, ...recipe.instructions, recipe.sourceName, recipe.sourceAuthor,
        recipe.category, recipe.cuisine, ...recipe.tags, recipe.notes, recipe.description,
      ].join(" ").toLowerCase().includes(needle);
    }).sort((left, right) => sortOrder === "title"
      ? left.title.localeCompare(right.title)
      : sortOrder === "oldest"
        ? left.createdAt - right.createdAt
        : right.updatedAt - left.updatedAt);
  }, [recipes, view, query, includeArchived, sortOrder]);

  useEffect(() => {
    setChecked(new Set());
    setScaledServings("");
  }, [selected]);

  function setDraftWithBaseline(next: RecipeDraft, baseline = JSON.stringify({ draft: next, importUrl: "" })) {
    setDraft(next);
    setDraftBaseline(baseline);
  }

  function closeRecipeDetail() {
    setSelected(null);
    setDetailExpanded(false);
  }

  function closeDialog() {
    const currentValue = JSON.stringify({ draft, importUrl });
    const hasUnsavedChanges =
      (dialog === "edit" && currentValue !== draftBaseline) ||
      ((dialog === "import" || dialog === "duplicate") && Boolean(importUrl.trim())) ||
      (dialog === "compare" && compareFields.size > 0);
    if (hasUnsavedChanges && !window.confirm("Discard your unsaved changes?")) return;
    setDialog(null);
    setError("");
    setPossibleDuplicateTitle("");
    setAllowDuplicateSource(false);
  }

  function sourceSnapshot(draftValue: RecipeDraft) {
    return {
      title: draftValue.title,
      sourceUrl: draftValue.sourceUrl,
      description: draftValue.description,
      ingredients: [...draftValue.ingredients],
      instructions: [...draftValue.instructions],
      servings: draftValue.servings,
      prepTime: draftValue.prepTime,
      cookTime: draftValue.cookTime,
      totalTime: draftValue.totalTime,
      cuisine: draftValue.cuisine,
      category: draftValue.category,
      imageUrl: draftValue.imageUrl,
      sourceName: draftValue.sourceName,
      sourceAuthor: draftValue.sourceAuthor,
    };
  }

  function makeDraftFromRecipe(recipe: Recipe): RecipeDraft {
    return {
      title: recipe.title, ingredients: [...recipe.ingredients], instructions: [...recipe.instructions],
      servings: recipe.servings, prepTime: recipe.prepTime, cookTime: recipe.cookTime,
      totalTime: recipe.totalTime, description: recipe.description, cuisine: recipe.cuisine,
      category: recipe.category, imageUrl: recipe.imageUrl, backgroundImage: recipe.backgroundImage ?? "", sourceUrl: recipe.sourceUrl,
      importedAt: recipe.importedAt,
      sourceName: recipe.sourceName, sourceAuthor: recipe.sourceAuthor,
      sourceProviderName: recipe.sourceProviderName ?? "", sourceProviderUrl: recipe.sourceProviderUrl ?? "",
      tags: [...recipe.tags], notes: recipe.notes,
      sourceSnapshot: recipe.sourceSnapshot ? structuredClone(recipe.sourceSnapshot) : undefined,
    };
  }

  function changedSourceFields(existing: Recipe, incoming: RecipeDraft) {
    return sourceFields.filter((key) => JSON.stringify(existing[key]) !== JSON.stringify(incoming[key]));
  }

  async function fetchRecipe(url: URL): Promise<RecipeDraft> {
    const response = await fetch(url, { credentials: "omit", cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`The website returned ${response.status}.`);
    if (!/text\/html|application\/xhtml\+xml/i.test(response.headers.get("content-type") ?? "")) {
      throw new Error("That link did not return a recipe webpage.");
    }
    const finalUrl = validatePublicWebUrl(response.url || url.toString());
    const html = await readHtmlLimited(response, 5_000_000);
    const found = recipeFromJsonLd(html, finalUrl);
    return found ? { ...found, sourceSnapshot: sourceSnapshot(found) } : {
      ...emptyDraft(), sourceUrl: url.toString(), sourceName: url.hostname.replace(/^www\./, ""),
    };
  }

  async function retryCurrentImport() {
    if (!draft.sourceUrl) return;
    if (JSON.stringify({ draft, importUrl }) !== draftBaseline && !window.confirm("Discard your unsaved edits and retry the source import?")) return;
    setBusy(true);
    setError("");
    try {
      const incoming = await fetchRecipe(validatePublicWebUrl(draft.sourceUrl));
      if (!hasExtractedRecipeData(incoming)) {
        setError("No supported recipe data was found. Your draft and source link were kept.");
        return;
      }
      setDraftWithBaseline(incoming, JSON.stringify({ draft: incoming, importUrl }));
      setPossibleDuplicateTitle("");
    } catch {
      setError("The source still cannot be read. Your draft and source link were kept.");
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    setRecipes(await getRecipes());
  }

  function startImport() {
    setError("");
    setImportUrl("");
    setCatalogQuery("");
    setCatalogResults([]);
    setAllowDuplicateSource(false);
    setTagInput("");
    setDraftWithBaseline(emptyDraft(), JSON.stringify({ draft: emptyDraft(), importUrl: "" }));
    setEditing(undefined);
    setDialog("catalog");
  }

  async function importFromUrl() {
    setError("");
    let url: URL;
    try {
      url = validatePublicWebUrl(importUrl);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That link is not valid.");
      return;
    }
    const normalized = normalizeUrl(url.toString());
    let library: Recipe[];
    try {
      library = await getRecipes();
      setRecipes(library);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not check your local library.");
      return;
    }
    const duplicate = library.find((recipe) => recipe.sourceUrl && normalizeUrl(recipe.sourceUrl) === normalized);
    if (duplicate) {
      setDuplicateRecipe(duplicate);
      setDialog("duplicate");
      return;
    }
    setBusy(true);
    try {
      const imported = await fetchRecipe(url);
      setDraftWithBaseline(imported, JSON.stringify({ draft: imported, importUrl }));
      setDialog("edit");
      if (!hasExtractedRecipeData(imported)) {
        setError("No supported recipe data was found. The link is preserved; enter the recipe details below.");
      }
      if (imported.title) {
        const possible = recipes.find((recipe) =>
          recipe.sourceUrl && normalizeUrl(recipe.sourceUrl) !== normalized &&
          recipe.title.trim().toLowerCase() === imported.title.trim().toLowerCase() &&
          recipe.ingredients.some((item) => imported.ingredients.includes(item)));
        setPossibleDuplicateTitle(possible?.title ?? "");
      }
    } catch {
      const failedImport = { ...emptyDraft(), sourceUrl: url.toString(), sourceName: url.hostname.replace(/^www\./, "") };
      setDraftWithBaseline(failedImport, JSON.stringify({ draft: failedImport, importUrl }));
      setDialog("edit");
      setError("This site could not be read from the browser (many sites block imports). Your link is saved in the draft; enter the recipe manually or try another site.");
    } finally {
      setBusy(false);
    }
  }

  function openCatalog() {
    setImportUrl("");
    setError("");
    setCatalogQuery("");
    setCatalogResults([]);
    setCatalogPreview(null);
    setDialog("catalog");
  }

  function closeCatalogPreview() {
    setCatalogPreview(null);
  }

  function editCatalogPreview() {
    if (!catalogPreview) return;
    setEditing(undefined);
    setDraftWithBaseline(catalogPreview);
    setCatalogPreview(null);
    setDialog("edit");
  }

  async function searchCatalog() {
    const search = catalogQuery.trim();
    if (!search) {
      setError("Enter a recipe name to search.");
      return;
    }
    setBusy(true);
    setCatalogActivity("search");
    setError("");
    setCatalogResults([]);
    const [mealDb, wikibooks] = await Promise.allSettled([
      (async (): Promise<CatalogResult[]> => {
        const response = await fetch(`https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(search)}`, {
          credentials: "omit",
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`TheMealDB returned ${response.status}.`);
        const payload = await response.json() as { meals?: unknown };
        return Array.isArray(payload.meals)
          ? payload.meals.flatMap((value): CatalogResult[] => {
              if (!value || typeof value !== "object") return [];
              const meal = value as MealDbRecord;
              if (typeof meal.idMeal !== "string" || typeof meal.strMeal !== "string") return [];
              return [{ id: meal.idMeal, title: meal.strMeal, source: "themealdb" }];
            })
          : [];
      })(),
      (async (): Promise<CatalogResult[]> => {
      const url = new URL("https://en.wikibooks.org/w/api.php");
      url.search = new URLSearchParams({
        action: "query",
        list: "search",
        srsearch: search,
        srnamespace: "102",
        srlimit: "10",
        format: "json",
        origin: "*",
      }).toString();
      const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`Wikibooks returned ${response.status}.`);
      const payload = await response.json() as { query?: { search?: unknown } };
      const results = Array.isArray(payload.query?.search)
        ? payload.query.search.flatMap((value): CatalogResult[] => {
            if (!value || typeof value !== "object") return [];
            const page = value as { pageid?: unknown; title?: unknown };
            if ((typeof page.pageid !== "number" && typeof page.pageid !== "string") || typeof page.title !== "string") return [];
            return [{ id: String(page.pageid), title: page.title.replace(/^Cookbook:/i, ""), source: "wikibooks" }];
          })
        : [];
      return results;
      })(),
    ]);
    const results = [
      ...(mealDb.status === "fulfilled" ? mealDb.value : []),
      ...(wikibooks.status === "fulfilled" ? wikibooks.value : []),
    ];
    setCatalogResults(results);
    if (!results.length && mealDb.status === "rejected" && wikibooks.status === "rejected") {
      setError("Neither recipe catalog could be reached. Check your connection or use a recipe link instead.");
    } else if (!results.length) {
      setError("No recipes found. Try another name or enter a recipe link instead.");
    } else if (mealDb.status === "rejected" || wikibooks.status === "rejected") {
      setError("Some results may be missing because one catalog could not be reached.");
    }
    setCatalogActivity(null);
    setBusy(false);
  }

  async function loadWikibooksRecipe(pageId: string) {
    setBusy(true);
    setCatalogActivity("preview");
    setError("");
    try {
      const url = new URL("https://en.wikibooks.org/w/api.php");
      url.search = new URLSearchParams({
        action: "query",
        prop: "extracts",
        explaintext: "1",
        format: "json",
        formatversion: "2",
        origin: "*",
        pageids: pageId,
      }).toString();
      const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`Wikibooks returned ${response.status}.`);
      const payload = await response.json() as { query?: { pages?: unknown } };
      const page = Array.isArray(payload.query?.pages) ? payload.query.pages[0] as { title?: unknown; extract?: unknown } | undefined : undefined;
      if (!page || typeof page.title !== "string" || typeof page.extract !== "string") throw new Error("The recipe page is unavailable.");
      const parsed = parseWikibooksExtract(page.extract);
      if (!parsed.ingredientLines.length && !parsed.instructionLines.length) throw new Error("No recipe sections were found.");
      const title = page.title.replace(/^Cookbook:/i, "");
      const sourceUrl = `https://en.wikibooks.org/wiki/${page.title.replaceAll(" ", "_")}`;
      const imported: RecipeDraft = {
        ...emptyDraft(),
        title,
        description: parsed.description,
        ingredients: parsed.ingredientLines.length ? parsed.ingredientLines : [""],
        instructions: parsed.instructionLines.length ? parsed.instructionLines : [""],
        sourceUrl,
        sourceName: "Wikibooks Cookbook",
        sourceProviderName: "Wikibooks",
        sourceProviderUrl: sourceUrl,
        importedAt: Date.now(),
      };
      imported.sourceSnapshot = sourceSnapshot(imported);
      setCatalogPreview(imported);
    } catch {
      setError("That Wikibooks page could not be parsed as a recipe. Try another result or use a recipe link instead.");
    } finally {
      setCatalogActivity(null);
      setBusy(false);
    }
  }

  async function loadCatalogRecipe(result: CatalogResult) {
    if (result.source === "themealdb") return loadTheMealDbRecipe(result.id);
    return loadWikibooksRecipe(result.id);
  }

  async function loadTheMealDbRecipe(id: string) {
    setBusy(true);
    setCatalogActivity("preview");
    setError("");
    try {
      const response = await fetch(`https://www.themealdb.com/api/json/v1/1/lookup.php?i=${encodeURIComponent(id)}`, {
        credentials: "omit",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`TheMealDB returned ${response.status}.`);
      const payload = await response.json() as { meals?: unknown };
      const value = Array.isArray(payload.meals) ? payload.meals[0] : undefined;
      if (!value || typeof value !== "object") throw new Error("The recipe is no longer available.");
      const meal = value as MealDbRecord;
      const title = typeof meal.strMeal === "string" ? meal.strMeal.trim() : "";
      if (!title || typeof meal.idMeal !== "string") throw new Error("The recipe record is incomplete.");

      const ingredients: string[] = [];
      for (let index = 1; index <= 20; index += 1) {
        const ingredient = typeof meal[`strIngredient${index}`] === "string"
          ? (meal[`strIngredient${index}`] as string).trim()
          : "";
        const measure = typeof meal[`strMeasure${index}`] === "string"
          ? (meal[`strMeasure${index}`] as string).trim()
          : "";
        if (ingredient) ingredients.push([measure, ingredient].filter(Boolean).join(" "));
      }
      const instructions = typeof meal.strInstructions === "string"
        ? meal.strInstructions.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean)
        : [];
      const providerUrl = `https://www.themealdb.com/meal/${encodeURIComponent(meal.idMeal)}`;
      let sourceUrl = providerUrl;
      let sourceName = "TheMealDB";
      if (typeof meal.strSource === "string" && meal.strSource.trim()) {
        try {
          sourceUrl = validatePublicWebUrl(meal.strSource).toString();
          sourceName = `${hostname(sourceUrl)} · TheMealDB`;
        } catch {
          // Fall back to TheMealDB's stable recipe page if the upstream source is not a public web URL.
        }
      }
      const imageUrl = typeof meal.strMealThumb === "string" ? meal.strMealThumb : "";
      const recipeTags = typeof meal.strTags === "string"
        ? meal.strTags.split(",").map((tag) => tag.trim()).filter(Boolean)
        : [];
      const imported: RecipeDraft = {
        ...emptyDraft(),
        title,
        ingredients: ingredients.length ? ingredients : [""],
        instructions: instructions.length ? instructions : [""],
        category: typeof meal.strCategory === "string" ? meal.strCategory : "",
        cuisine: typeof meal.strArea === "string" ? meal.strArea : "",
        imageUrl,
        sourceUrl,
        sourceName,
        sourceProviderName: "TheMealDB",
        sourceProviderUrl: providerUrl,
        tags: recipeTags,
        importedAt: Date.now(),
      };
      imported.sourceSnapshot = sourceSnapshot(imported);
      setCatalogPreview(imported);
    } catch {
      setError("That recipe could not be loaded from the catalog. Try another result or use a recipe link instead.");
    } finally {
      setCatalogActivity(null);
      setBusy(false);
    }
  }

  function openDuplicate() {
    if (!duplicateRecipe) return;
    setSelected(duplicateRecipe.id);
    setDuplicateRecipe(null);
    setDialog(null);
    setError("");
    setAllowDuplicateSource(false);
  }

  function startRefresh(recipe: Recipe) {
    if (!recipe.sourceUrl) return;
    setDuplicateRecipe(recipe);
    setReimportCandidate(null);
    setCompareFields(new Set());
    setImportUrl(recipe.sourceUrl);
    setError("");
    setDialog("duplicate");
  }

  function keepDuplicate() {
    setDuplicateRecipe(null);
    setDialog(null);
    setError("");
    setAllowDuplicateSource(false);
    setNotice("The saved recipe was left unchanged.");
  }

  async function fetchDuplicateForCompare() {
    if (!duplicateRecipe) return;
    setBusy(true);
    setError("");
    try {
      const incoming = await fetchRecipe(validatePublicWebUrl(duplicateRecipe.sourceUrl));
      if (!hasExtractedRecipeData(incoming)) {
        setError("No supported recipe data was found. Your saved recipe was not changed.");
        return;
      }
      setReimportCandidate(incoming);
      const changed = changedSourceFields(duplicateRecipe, incoming).filter((key) => {
        const value = incoming[key];
        return typeof value === "string" ? Boolean(value.trim()) : Array.isArray(value) ? value.some(Boolean) : false;
      });
      setCompareFields(duplicateRecipe.userEdited ? new Set() : new Set(changed));
      setDialog("compare");
    } catch {
      setError("The source could not be refreshed. Your saved recipe was not changed.");
    } finally {
      setBusy(false);
    }
  }

  function saveDuplicateCopy() {
    if (!duplicateRecipe) return;
    const copy = makeDraftFromRecipe(duplicateRecipe);
    copy.title = `${copy.title} (copy)`;
    setImportUrl("");
    setEditing(undefined);
    setAllowDuplicateSource(true);
    setDraftWithBaseline(copy);
    setDialog("edit");
    setDuplicateRecipe(null);
  }

  async function applySourceChanges() {
    if (!duplicateRecipe || !reimportCandidate || !compareFields.size) return;
    const updated = { ...duplicateRecipe } as Recipe;
    for (const key of compareFields) {
      (updated as unknown as Record<string, unknown>)[key] = reimportCandidate[key];
    }
    updated.sourceSnapshot = sourceSnapshot(reimportCandidate);
    updated.updatedAt = Date.now();
    updated.importedAt = Date.now();
    updated.userEdited = true;
    setBusy(true);
    try {
      await saveRecipe(updated);
      await refresh();
      setSelected(updated.id);
      setDialog(null);
      setDuplicateRecipe(null);
      setReimportCandidate(null);
      setNotice("Selected source fields were updated. Your notes and unselected edits were kept.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the selected source changes.");
    } finally {
      setBusy(false);
    }
  }

  async function commitDraft(draftToSave: RecipeDraft = draft) {
    setError("");
    const cleaned: RecipeDraft = {
      ...draftToSave,
      title: draftToSave.title.trim(),
      ingredients: draftToSave.ingredients.map((line) => line.trim()).filter(Boolean),
      instructions: draftToSave.instructions.map((line) => line.trim()).filter(Boolean),
      tags: [...new Set(draftToSave.tags.map((tag) => tag.trim()).filter(Boolean))],
      sourceUrl: draftToSave.sourceUrl.trim(),
      notes: draftToSave.notes.trim(),
    };
    if (cleaned.sourceUrl) {
      try {
        const validatedUrl = validatePublicWebUrl(cleaned.sourceUrl);
        cleaned.sourceUrl = validatedUrl.toString();
        if (!cleaned.sourceName) cleaned.sourceName = validatedUrl.hostname.replace(/^www\./, "");
      }
      catch (reason) { setError(reason instanceof Error ? reason.message : "Invalid source link."); return; }
      let library: Recipe[];
      try {
        library = await getRecipes();
        setRecipes(library);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not check your local library.");
        return;
      }
      const duplicate = !allowDuplicateSource && library.find((recipe) => recipe.id !== editing?.id && recipe.sourceUrl && normalizeUrl(recipe.sourceUrl) === normalizeUrl(cleaned.sourceUrl));
      if (duplicate) {
        setError("That source link is already saved. Open the existing recipe or remove its source link to save this separately.");
        return;
      }
    }
    if (!cleaned.title && !cleaned.ingredients.some((line) => !isSectionLine(line)) && !cleaned.instructions.some((line) => !isSectionLine(line)) && !cleaned.description.trim() && !cleaned.notes.trim()) {
      setError("Add some recipe content before saving. A URL alone is kept as an unsaved draft.");
      return;
    }
    const recipe = newRecipe(cleaned, editing);
    setBusy(true);
    try {
      await saveRecipe(recipe);
      await refresh();
      setSelected(recipe.id);
      setDialog(null);
      setCatalogPreview(null);
      setAllowDuplicateSource(false);
      setPossibleDuplicateTitle("");
      setNotice(isReady(cleaned) ? "Recipe saved on this device and ready offline." : "Draft saved on this device. Add ingredients and instructions when you’re ready.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save. Check available device storage.");
    } finally {
      setBusy(false);
    }
  }

  async function chooseBackgroundImage(file?: File) {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setError("Choose a PNG, JPEG, or WebP image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Choose an image smaller than 5 MB.");
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read that image."));
        reader.onerror = () => reject(new Error("Could not read that image."));
        reader.readAsDataURL(file);
      });
      if (!localImagePattern.test(dataUrl)) throw new Error("That image format is not supported.");
      updateDraft("backgroundImage", dataUrl);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load that image.");
    }
  }

  function editRecipe(recipe: Recipe) {
    setImportUrl("");
    setTagInput("");
    setChecked(new Set());
    setEditing(recipe);
    setDetailExpanded(false);
    const next = makeDraftFromRecipe(recipe);
    setDraftWithBaseline(next);
    setError("");
    setDialog("edit");
  }

  async function changeLabel(kind: "tag" | "category", from: string, to: string) {
    const target = to.trim();
    const matching = recipes.filter((recipe) => kind === "tag" ? recipe.tags.includes(from) : recipe.category === from);
    try {
      const changed = matching.map((recipe) => kind === "tag"
        ? { ...recipe, tags: target ? [...new Set(recipe.tags.map((tag) => tag === from ? target : tag))] : recipe.tags.filter((tag) => tag !== from) }
        : { ...recipe, category: target });
      await saveRecipes(changed.map((recipe) => ({ ...recipe, updatedAt: Date.now() })));
      await refresh();
      setLabelDraft(null);
      setNotice(target ? `Renamed ${kind} “${from}” to “${target}”.` : `Removed ${kind} “${from}” from recipes.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Could not update this ${kind}.`);
    }
  }

  async function toggleArchived(recipe: Recipe) {
    try {
      await saveRecipe({
        ...recipe,
        status: recipe.status === "archived" ? (isReady(recipe) ? "saved" : "draft") : "archived",
        updatedAt: Date.now(),
      });
      await refresh();
      closeRecipeDetail();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update this recipe."); }
  }

  async function remove(recipe: Recipe) {
    if (!window.confirm(`Delete “${recipe.title}” from this device? This cannot be undone.`)) return;
    try {
      await deleteRecipe(recipe.id);
      await refresh();
      closeRecipeDetail();
      setError("");
      setNotice("Recipe deleted.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not delete this recipe."); }
  }

  function exportLibrary() {
    const blob = new Blob([JSON.stringify({ format: "sunday-recipe-library", version: 1, exportedAt: new Date().toISOString(), recipes }, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "sunday-recipe-library-backup.json";
    link.click();
    URL.revokeObjectURL(link.href);
    setNotice("Your library backup has been exported.");
  }

  async function importBackup(file?: File) {
    if (!file) return;
    setError("");
    try {
      const data = JSON.parse(await file.text()) as { format?: string; recipes?: unknown };
      if (data.format !== "sunday-recipe-library" || !Array.isArray(data.recipes)) throw new Error("This does not look like a Sunday recipe backup.");
      const existing = await getRecipes();
      const existingUrls = new Set(existing.map((recipe) => recipe.sourceUrl ? normalizeUrl(recipe.sourceUrl) : ""));
      const incoming = (data.recipes as unknown[]).map((value): Recipe => {
        if (!value || typeof value !== "object") throw new Error("The backup contains an invalid recipe record.");
        const item = value as Partial<Recipe>;
        if (
          typeof item.id !== "string" || typeof item.title !== "string" ||
          !Array.isArray(item.ingredients) || !item.ingredients.every((line) => typeof line === "string") ||
          !Array.isArray(item.instructions) || !item.instructions.every((line) => typeof line === "string") ||
          !Array.isArray(item.tags) || !item.tags.every((tag) => typeof tag === "string") ||
          (item.status !== "draft" && item.status !== "saved" && item.status !== "archived")
        ) throw new Error("The backup contains an invalid recipe record.");
        const sourceUrl = typeof item.sourceUrl === "string" ? item.sourceUrl : "";
        if (sourceUrl) validatePublicWebUrl(sourceUrl);
        const snapshot = item.sourceSnapshot && typeof item.sourceSnapshot === "object" &&
          typeof item.sourceSnapshot.title === "string" &&
          Array.isArray(item.sourceSnapshot.ingredients) && item.sourceSnapshot.ingredients.every((line) => typeof line === "string") &&
          Array.isArray(item.sourceSnapshot.instructions) && item.sourceSnapshot.instructions.every((line) => typeof line === "string") &&
          typeof item.sourceSnapshot.servings === "string"
          ? item.sourceSnapshot
          : undefined;
        return {
          ...item,
          title: item.title,
          ingredients: item.ingredients,
          instructions: item.instructions,
          tags: item.tags,
          servings: typeof item.servings === "string" ? item.servings : "",
          prepTime: typeof item.prepTime === "string" ? item.prepTime : "",
          cookTime: typeof item.cookTime === "string" ? item.cookTime : "",
          totalTime: typeof item.totalTime === "string" ? item.totalTime : "",
          description: typeof item.description === "string" ? item.description : "",
          cuisine: typeof item.cuisine === "string" ? item.cuisine : "",
          category: typeof item.category === "string" ? item.category : "",
          imageUrl: typeof item.imageUrl === "string" ? item.imageUrl : "",
          backgroundImage: typeof item.backgroundImage === "string" && item.backgroundImage.length <= 7_000_000 && localImagePattern.test(item.backgroundImage) ? item.backgroundImage : "",
          sourceUrl,
          sourceName: typeof item.sourceName === "string" ? item.sourceName : "",
          sourceAuthor: typeof item.sourceAuthor === "string" ? item.sourceAuthor : "",
          sourceProviderName: typeof item.sourceProviderName === "string" ? item.sourceProviderName : "",
          sourceProviderUrl: typeof item.sourceProviderUrl === "string" ? validatePublicWebUrl(item.sourceProviderUrl).toString() : "",
          notes: typeof item.notes === "string" ? item.notes : "",
          createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
          updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
          importedAt: typeof item.importedAt === "number" ? item.importedAt : null,
          userEdited: Boolean(item.userEdited),
          sourceSnapshot: snapshot ? {
            ...snapshot,
            sourceUrl: typeof snapshot.sourceUrl === "string" ? snapshot.sourceUrl : sourceUrl,
            description: typeof snapshot.description === "string" ? snapshot.description : "",
            prepTime: typeof snapshot.prepTime === "string" ? snapshot.prepTime : "",
            cookTime: typeof snapshot.cookTime === "string" ? snapshot.cookTime : "",
            totalTime: typeof snapshot.totalTime === "string" ? snapshot.totalTime : "",
            cuisine: typeof snapshot.cuisine === "string" ? snapshot.cuisine : "",
            category: typeof snapshot.category === "string" ? snapshot.category : "",
            sourceName: typeof snapshot.sourceName === "string" ? snapshot.sourceName : "",
            sourceAuthor: typeof snapshot.sourceAuthor === "string" ? snapshot.sourceAuthor : "",
            imageUrl: typeof snapshot.imageUrl === "string" ? snapshot.imageUrl : "",
          } : undefined,
        } as Recipe;
      }).filter((item, index, all) => {
        const priorIncoming = all.slice(0, index);
        const duplicateId = existing.some((recipe) => recipe.id === item.id) || priorIncoming.some((recipe) => recipe.id === item.id);
        const source = item.sourceUrl ? normalizeUrl(item.sourceUrl) : "";
        const duplicateUrl = source && (existingUrls.has(source) || priorIncoming.some((recipe) => recipe.sourceUrl && normalizeUrl(recipe.sourceUrl) === source));
        return !duplicateId && !duplicateUrl;
      });
      if (!incoming.length) { setNotice("No new recipes to restore. Existing recipes were not overwritten."); return; }
      await saveRecipes(incoming);
      await refresh();
      setNotice(`${incoming.length} recipe${incoming.length === 1 ? "" : "s"} restored. Existing recipes were not overwritten.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not import this backup.");
    } finally {
      if (backupInput.current) backupInput.current.value = "";
    }
  }

  function updateDraft<K extends keyof RecipeDraft>(key: K, value: RecipeDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function updateLine(key: "ingredients" | "instructions", index: number, value: string) {
    setDraft((current) => ({ ...current, [key]: current[key].map((line, i) => i === index ? value : line) }));
  }

  function addLine(key: "ingredients" | "instructions") {
    setDraft((current) => ({ ...current, [key]: [...current[key], ""] }));
  }

  function addTag() {
    const tag = tagInput.trim();
    if (tag && !draft.tags.some((value) => value.toLowerCase() === tag.toLowerCase())) updateDraft("tags", [...draft.tags, tag]);
    setTagInput("");
  }

  const originalServings = parseServings(selectedRecipe?.servings ?? "");
  const targetServings = Number.parseFloat(scaledServings);
  const canScale = Number.isFinite(originalServings) && originalServings > 0 && Number.isFinite(targetServings) && targetServings > 0;
  const scaleFactor = canScale ? targetServings / originalServings : 1;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Sunday home"><span className="brand-icon">s</span><span><strong>sunday</strong><small>YOUR RECIPE LIBRARY</small></span></a>
        <button className="new-recipe" onClick={startImport}><span className="new-recipe-icon">+</span><span className="new-recipe-label">Import a recipe</span></button>
        <p className="nav-label">YOUR KITCHEN</p>
        <nav className="side-nav" aria-label="Recipe views">
          <button className={view === "all" ? "nav-link active" : "nav-link"} onClick={() => { setView("all"); setIncludeArchived(false); }}><span>▤</span> All recipes <small>{recipes.filter((recipe) => recipe.status !== "archived").length}</small></button>
          <button className={view === "archived" ? "nav-link active" : "nav-link"} onClick={() => { setView("archived"); setIncludeArchived(true); }}><span>▱</span> Archive <small>{recipes.filter((recipe) => recipe.status === "archived").length}</small></button>
        </nav>
        <div className="sidebar-tags">
          <p className="nav-label">YOUR TAGS</p>
          {tags.length ? tags.map((tag) => <button key={tag} onClick={() => { setView("all"); setQuery(tag); }} className="tag-nav"><span>·</span>{tag}</button>) : <p className="muted tiny">Tags you add will live here.</p>}
          <p className="nav-label labels-heading">CATEGORIES</p>
          {categories.map((category) => <button key={category} onClick={() => { setView("all"); setQuery(category); }} className="tag-nav"><span>◦</span>{category}</button>)}
          <button className="manage-labels" onClick={() => setDialog("labels")}>Manage labels</button>
        </div>
        <div className="sidebar-bottom">
          <div className="privacy-card"><span>◉</span><div><b>Just yours</b><small>Stored on this device. Clearing browser data can remove recipes—export a backup.</small></div></div>
          <button className="sidebar-action" onClick={exportLibrary}>↓ <span>Export library</span></button>
          <button className="sidebar-action" onClick={() => backupInput.current?.click()}>↑ <span>Restore from backup</span></button>
          <input ref={backupInput} hidden type="file" accept="application/json,.json" onChange={(event) => void importBackup(event.target.files?.[0])} />
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="breadcrumbs">MY KITCHEN <span>/</span> <b>{view === "archived" ? "ARCHIVE" : "RECIPES"}</b></div>
          {cloudUser ? <button className="cloud-account" title={cloudError || cloudUser.email || "Signed in with Google"} onClick={() => void signOutGoogle()}>{cloudBusy ? "SYNCING…" : cloudUser.displayName || cloudUser.email || "Google account"} · Sign out</button> : <button className="cloud-account" disabled={!firebaseConfigured} title={cloudError || (!firebaseConfigured ? "Add Firebase web configuration to enable Google sign-in" : "Sign in with Google to sync recipes")} onClick={() => void signInWithGoogle().catch((reason: unknown) => { const message = reason instanceof Error ? reason.message : "Google sign-in failed."; setCloudError(message); setError(message); })}>Sign in with Google</button>}
          <div className="topbar-right">
            <a className="android-link" href="./sunday-recipe-library.apk" download>Android app</a>
            <button className="labels-toolbar" onClick={() => setDialog("labels")}>Manage labels</button>
            <span className="local-status"><i /> {cloudUser ? cloudBusy ? "SYNCING" : cloudError ? "SYNC ERROR" : "SYNCED" : "STORED ON THIS DEVICE"}</span>
            <button className="theme-toggle" onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}>{theme === "dark" ? "☼" : "☾"}</button>
          </div>
        </header>
        <section className="content">
          <div className="heading-row">
            <div><p className="eyebrow">A LITTLE MORE ROOM TO COOK</p><h1>{view === "archived" ? "The archive" : "Your recipe box"}<span>.</span></h1><p className="subtitle">{view === "archived" ? "Recipes tucked away for another day." : "Good things, kept close."}</p></div>
            <button className="primary" onClick={startImport}>＋ <span>Import a recipe</span></button>
          </div>
          <div className="notice-row" aria-live="polite">
            {notice && <div className="notice">{notice}<button aria-label="Dismiss" onClick={() => setNotice("")}>×</button></div>}
            {error && !dialog && <div className="error-notice">{error}<button aria-label="Dismiss" onClick={() => setError("")}>×</button></div>}
          </div>
          <div className="toolbar">
            <span className="count"><b>{visible.length.toString().padStart(2, "0")}</b> {visible.length === 1 ? "RECIPE" : "RECIPES"}</span>
            <label className="search"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search recipes, ingredients, notes…" /><kbd>⌘ K</kbd>{query && <button aria-label="Clear search" onClick={() => setQuery("")}>×</button>}</label>
            <label className="sort-picker">Sort <select aria-label="Sort recipes" value={sortOrder} onChange={(event) => setSortOrder(event.target.value as SortOrder)}><option value="recent">Recently edited</option><option value="oldest">Oldest added</option><option value="title">Title A–Z</option></select></label>
            {view === "all" && recipes.some((recipe) => recipe.status === "archived") && <label className="archived-toggle"><input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} /> Include archived</label>}
          </div>
          {visible.length ? <div className="recipe-grid">
            {visible.map((recipe) => <article className="recipe-tile" key={recipe.id}>
              <button className="recipe-card" onClick={() => setSelected(recipe.id)}>
               <div className={`card-art${localImageBackground(recipe.backgroundImage) ? " has-custom-background" : sourceImageUrl(recipe.imageUrl) ? " has-source-image" : ""}`} style={localImageBackground(recipe.backgroundImage)}>{!localImageBackground(recipe.backgroundImage) && sourceImageUrl(recipe.imageUrl) && <img className="source-art-image" src={sourceImageUrl(recipe.imageUrl)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; event.currentTarget.parentElement?.classList.remove("has-source-image"); }} />}<span className="art-mark">{recipe.title.trim().charAt(0).toUpperCase() || "✳"}</span><span className="art-caption">{recipe.sourceName || "FROM YOUR KITCHEN"}</span></div>
               <div className="card-copy"><div className="card-meta"><span>{recipe.status === "archived" ? "ARCHIVED" : recipe.status === "draft" ? "DRAFT" : recipe.category.toUpperCase() || recipe.tags[0]?.toUpperCase() || "KEPT RECIPE"}</span><span>{recipe.totalTime || recipe.cookTime || recipe.prepTime || " "}</span></div><h2>{recipe.title || "Untitled recipe"}</h2><p>{recipe.description || `${recipe.ingredients.length} ingredients · ${recipe.instructions.length} steps`}</p><div className="card-tags">{[recipe.cuisine, ...recipe.tags].filter(Boolean).slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}</div></div>
              </button>
              <div className="recipe-card-actions" aria-label={`${recipe.title || "Recipe"} actions`}>
                <button className="tile-action" aria-label={recipe.status === "archived" ? "Restore recipe" : "Archive recipe"} title={recipe.status === "archived" ? "Restore recipe" : "Archive recipe"} data-tooltip={recipe.status === "archived" ? "Restore recipe" : "Archive recipe"} onClick={(event) => { event.stopPropagation(); void toggleArchived(recipe); }}>{recipe.status === "archived" ? "↥" : "▱"}</button>
                <button className="tile-action danger" aria-label="Delete recipe" title="Delete recipe" data-tooltip="Delete recipe" onClick={(event) => { event.stopPropagation(); void remove(recipe); }}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3" /></svg></button>
              </div>
            </article>)}
            <button className="add-card" onClick={startImport}><span>＋</span><b>Import a recipe</b><small>From a link or recipe catalog</small></button>
          </div> : <div className="empty-state"><div className="empty-stamp">✳</div><p className="eyebrow">{query ? "NOTHING MATCHED" : "A FRESH PAGE"}</p><h2>{query ? "No recipes found." : view === "archived" ? "Nothing in the archive yet." : "Your recipe box is ready."}</h2><p>{query ? "Try another title, ingredient, tag, or note." : view === "archived" ? "Archive recipes you want to keep out of the everyday mix." : "Import a recipe from a catalog or link, or write down the one you always make by heart."}</p>{!query && view === "all" && <button className="primary" onClick={startImport}>＋ <span>Import your first recipe</span></button>}</div>}
          <footer className="footer"><span>MADE FOR THE EVERYDAY TABLE</span><span>PRIVATE BY DEFAULT <i /></span></footer>
        </section>
      </main>

      {dialog && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) closeDialog(); }}>
        <section className="editor-modal" role="dialog" aria-modal="true" aria-labelledby="editor-title">
          <header className="modal-header"><div><p className="eyebrow">{dialog === "import" || dialog === "catalog" || dialog === "duplicate" ? "ADD TO YOUR RECIPE BOX" : dialog === "labels" ? "MAKE IT YOURS" : editing ? "MAKE IT YOURS" : "WRITE IT DOWN"}</p><h2 id="editor-title">{dialog === "import" ? "Bring a recipe home." : dialog === "catalog" ? "Find a recipe." : dialog === "duplicate" ? "This recipe is already here." : dialog === "compare" ? "Review source changes." : dialog === "labels" ? "Organize your recipes." : editing ? "Edit your recipe." : "A recipe from memory."}</h2></div><button className="close-button" onClick={closeDialog} disabled={busy} aria-label="Close">×</button></header>
          {dialog === "import" && <div className="import-intro"><p>Paste a recipe link. If the site shares structured recipe data, we’ll bring it in for you to review first.</p>{error && <div className="form-alert">{error}</div>}<label className="field-label" htmlFor="recipe-url">RECIPE LINK</label><div className="url-row"><input id="recipe-url" type="url" value={importUrl} onChange={(event) => setImportUrl(event.target.value)} placeholder="https://example.com/your-recipe" onKeyDown={(event) => { if (event.key === "Enter") void importFromUrl(); }} /><button className="primary" onClick={() => void importFromUrl()} disabled={busy || !importUrl.trim()}>{busy ? "Reading…" : "Continue"}</button></div><p className="helper">Import happens in your browser. Some websites block it; you can still keep the link and enter the recipe yourself.</p><div className="import-options"><button className="text-button" onClick={() => { setImportUrl(""); setDraftWithBaseline(emptyDraft()); setError(""); setDialog("edit"); }}>Write a recipe from scratch →</button><button className="secondary" onClick={openCatalog}>Browse recipe catalogs</button></div></div>}
          {dialog === "catalog" && <div className="import-intro catalog-view">
            <p>Search both recipe catalogs at once, then review and edit any result before saving locally.</p>
            <p className="helper">Your search goes to TheMealDB and Wikibooks. TheMealDB’s free API key is for personal/testing use. Wikibooks recipe page terms may vary; check the source before sharing.</p>
            {error && <div className="form-alert" role="status">{error}</div>}
            <label className="field-label" htmlFor="catalog-query">RECIPE NAME</label>
            <div className="url-row"><input id="catalog-query" value={catalogQuery} onChange={(event) => setCatalogQuery(event.target.value)} placeholder="Shakshuka, curry, pancakes…" onKeyDown={(event) => { if (event.key === "Enter") void searchCatalog(); }} /><button className="primary" disabled={busy || Boolean(catalogActivity) || !catalogQuery.trim()} onClick={() => void searchCatalog()}>{catalogActivity === "search" ? "Searching…" : catalogActivity === "preview" ? "Loading preview…" : "Search"}</button></div>
            {catalogResults.length > 0 && <div className="catalog-results" aria-label="Search results">{catalogResults.map((result) => <button className="catalog-result" key={`${result.source}-${result.id}`} aria-label={`Preview ${result.title}`} disabled={busy || Boolean(catalogActivity)} onClick={() => void loadCatalogRecipe(result)}><span>{result.title}</span><svg className="catalog-eye" aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg></button>)}</div>}
            <div className="catalog-footer"><button className="text-button" onClick={() => { setError(""); setDialog("import"); }}>Use a recipe link instead →</button><button className="text-button" onClick={() => { setEditing(undefined); setDraftWithBaseline(emptyDraft()); setError(""); setDialog("edit"); }}>Write from scratch →</button></div>
            <p className="catalog-credit">Search powered by <a href="https://www.themealdb.com/" target="_blank" rel="noreferrer">TheMealDB</a> and <a href="https://en.wikibooks.org/wiki/Cookbook:Table_of_Contents" target="_blank" rel="noreferrer">Wikibooks Cookbook</a>.</p>
          </div>}
          {dialog === "duplicate" && duplicateRecipe && <div className="import-intro">
            <p><b>{duplicateRecipe.title}</b> is already saved from this link. Your saved copy won’t be replaced without your confirmation.</p>
            <p className="duplicate-source">Source link: <a href={duplicateRecipe.sourceUrl} target="_blank" rel="noreferrer">{duplicateRecipe.sourceUrl}</a></p>
            {error && <div className="form-alert">{error}</div>}
            <div className="duplicate-actions"><button className="primary" onClick={openDuplicate}>Open saved recipe</button><button className="secondary" disabled={busy} onClick={() => void fetchDuplicateForCompare()}>{busy ? "Checking source…" : "Fetch latest and compare"}</button><button className="secondary" onClick={saveDuplicateCopy}>Save a separate copy</button><button className="text-button" onClick={keepDuplicate}>Keep existing unchanged</button></div>
          </div>}
          {dialog === "compare" && duplicateRecipe && reimportCandidate && <div className="editor-scroll compare-view">
            <p className="helper">Select only the source fields you want to update. Your personal notes, tags, and unchecked fields remain unchanged.</p>
            {sourceFields.map((key) => <label className="compare-field" key={key}><input type="checkbox" checked={compareFields.has(key)} onChange={() => setCompareFields((current) => { const next = new Set(current); next.has(key) ? next.delete(key) : next.add(key); return next; })} /><span><b>{sourceLabels[key]}</b><small>Saved: {Array.isArray(duplicateRecipe[key]) ? (duplicateRecipe[key] as string[]).join(" · ") || "—" : String(duplicateRecipe[key] || "—")}</small><small>Source: {Array.isArray(reimportCandidate[key]) ? (reimportCandidate[key] as string[]).join(" · ") || "—" : String(reimportCandidate[key] || "—")}</small></span></label>)}
            <footer className="modal-footer"><button className="secondary" onClick={() => setDialog("duplicate")}>Back</button><button className="primary" disabled={busy || !compareFields.size} onClick={() => void applySourceChanges()}>Apply selected fields</button></footer>
          </div>}
          {dialog === "labels" && <div className="import-intro label-manager">
            <p>Rename a label to update the recipes using it. Removing a label leaves the recipes and their other data intact.</p>
            <h3>Tags</h3>{tags.length ? tags.map((tag) => <div className="label-row" key={`tag-${tag}`}><span>{tag}</span><button onClick={() => setLabelDraft({ kind: "tag", value: tag })}>Rename</button><button className="danger-text" onClick={() => void changeLabel("tag", tag, "")}>Remove</button></div>) : <p className="muted">No tags yet.</p>}
            <h3>Categories</h3>{categories.length ? categories.map((category) => <div className="label-row" key={`category-${category}`}><span>{category}</span><button onClick={() => setLabelDraft({ kind: "category", value: category })}>Rename</button><button className="danger-text" onClick={() => void changeLabel("category", category, "")}>Remove</button></div>) : <p className="muted">Add a category from a recipe’s editor.</p>}
            {labelDraft && <div className="rename-label"><label className="field-label">NEW {labelDraft.kind.toUpperCase()} NAME <input autoFocus value={tagInput} onChange={(event) => setTagInput(event.target.value)} placeholder={labelDraft.value} /></label><button className="primary" onClick={() => { void changeLabel(labelDraft.kind, labelDraft.value, tagInput); setTagInput(""); }}>Save name</button><button className="text-button" onClick={() => { setLabelDraft(null); setTagInput(""); }}>Cancel</button></div>}
          </div>}
          {dialog === "edit" && <div className="editor-scroll">
            {error && <div className="form-alert">{error}{draft.sourceUrl && <button className="text-button" disabled={busy} onClick={() => void retryCurrentImport()}>{busy ? "Retrying…" : "Retry import"}</button>}</div>}
            {possibleDuplicateTitle && <div className="form-alert">This resembles “{possibleDuplicateTitle}”. You can review both recipes; nothing has been merged.</div>}
            {!isReady(draft) && <div className="form-alert" role="status">Incomplete recipe. Missing: {[!draft.title.trim() && "title", !draft.ingredients.some((line) => line.trim() && !isSectionLine(line)) && "at least one ingredient", !draft.instructions.some((line) => line.trim() && !isSectionLine(line)) && "at least one instruction"].filter(Boolean).join(", ")}. You can save it as a draft.</div>}
            <label className="field-label">TITLE <input autoFocus value={draft.title} onChange={(event) => updateDraft("title", event.target.value)} placeholder="Sunday tomato sauce" /></label>
            <label className="field-label">A SHORT NOTE <textarea value={draft.description} onChange={(event) => updateDraft("description", event.target.value)} placeholder="What makes this one worth keeping?" rows={2} /></label>
            <div className="field-pair"><label className="field-label">MAKES / SERVES <input value={draft.servings} onChange={(event) => updateDraft("servings", event.target.value)} placeholder="4 servings" /></label><label className="field-label">PREP TIME <input value={draft.prepTime} onChange={(event) => updateDraft("prepTime", event.target.value)} placeholder="15 min" /></label></div>
            <div className="field-pair"><label className="field-label">COOK TIME <input value={draft.cookTime} onChange={(event) => updateDraft("cookTime", event.target.value)} placeholder="30 min" /></label><label className="field-label">TOTAL TIME <input value={draft.totalTime} onChange={(event) => updateDraft("totalTime", event.target.value)} placeholder="45 min" /></label></div>
            <div className="section-heading"><span>01</span><h3>Ingredients</h3><button className="text-button" onClick={() => addLine("ingredients")}>＋ Add line</button></div>
            <div className="line-list">{draft.ingredients.map((line, index) => <div className="line-input" key={`ingredient-${index}`}><span>·</span><input aria-label={`Ingredient ${index + 1}`} value={line} onChange={(event) => updateLine("ingredients", index, event.target.value)} placeholder="1 cup flour" /><button aria-label="Remove ingredient" onClick={() => updateDraft("ingredients", draft.ingredients.filter((_, i) => i !== index))}>×</button></div>)}</div>
            <div className="section-heading"><span>02</span><h3>Method</h3><button className="text-button" onClick={() => addLine("instructions")}>＋ Add step</button></div>
            <div className="line-list steps">{draft.instructions.map((line, index) => <div className="line-input" key={`step-${index}`}><span>{index + 1}</span><textarea aria-label={`Step ${index + 1}`} value={line} onChange={(event) => updateLine("instructions", index, event.target.value)} placeholder="What happens next?" rows={2} /><button aria-label="Remove step" onClick={() => updateDraft("instructions", draft.instructions.filter((_, i) => i !== index))}>×</button></div>)}</div>
            <label className="field-label">PERSONAL NOTES <textarea value={draft.notes} onChange={(event) => updateDraft("notes", event.target.value)} placeholder="Your tweaks, substitutions, who loved it…" rows={3} /></label>
            <label className="field-label">BACKGROUND IMAGE (OPTIONAL) <input aria-label="Background image file" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { void chooseBackgroundImage(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
            <p className="helper background-image-help">Stored only on this device. Leave it empty to keep the default artwork.</p>
            {localImageBackground(draft.backgroundImage) && <div className="background-image-preview" role="img" aria-label="Background image preview" style={localImageBackground(draft.backgroundImage)}><button type="button" className="text-button" onClick={() => updateDraft("backgroundImage", "")}>Remove background image</button></div>}
            <div className="field-label">TAGS</div><div className="tag-editor">{draft.tags.map((tag) => <button type="button" key={tag} onClick={() => updateDraft("tags", draft.tags.filter((item) => item !== tag))}>{tag} ×</button>)}<input value={tagInput} onChange={(event) => setTagInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addTag(); } }} onBlur={addTag} placeholder="Add a tag, press enter" /></div>
            <div className="field-pair"><label className="field-label">CATEGORY <input list="recipe-categories" value={draft.category} onChange={(event) => updateDraft("category", event.target.value)} placeholder="Weeknight dinner" /><datalist id="recipe-categories">{categories.map((category) => <option key={category}>{category}</option>)}</datalist></label><label className="field-label">CUISINE <input value={draft.cuisine} onChange={(event) => updateDraft("cuisine", event.target.value)} placeholder="Italian" /></label></div>
            <label className="field-label">SOURCE LINK <input value={draft.sourceUrl} onChange={(event) => updateDraft("sourceUrl", event.target.value)} placeholder="https://…" /></label>
            <div className="field-pair"><label className="field-label">SOURCE WEBSITE <input value={draft.sourceName} onChange={(event) => updateDraft("sourceName", event.target.value)} placeholder="Website name" /></label><label className="field-label">SOURCE AUTHOR <input value={draft.sourceAuthor} onChange={(event) => updateDraft("sourceAuthor", event.target.value)} placeholder="Author name" /></label></div>
            {draft.imageUrl && <label className="field-label">IMAGE REFERENCE (NOT UPLOADED) <input value={draft.imageUrl} onChange={(event) => updateDraft("imageUrl", event.target.value)} placeholder="https://…" /></label>}
            {draft.sourceSnapshot && <details className="source-snapshot"><summary>Original recipe text as imported</summary><b>{draft.sourceSnapshot.title || "Untitled source recipe"}</b><p>{draft.sourceSnapshot.description}</p>{draft.sourceSnapshot.sourceUrl && <p>Original link: {draft.sourceSnapshot.sourceUrl}</p>}<p>{draft.sourceSnapshot.servings && `Makes ${draft.sourceSnapshot.servings}`}</p><p>{[draft.sourceSnapshot.prepTime, draft.sourceSnapshot.cookTime, draft.sourceSnapshot.totalTime].filter(Boolean).join(" · ")}</p><p>{[draft.sourceSnapshot.category, draft.sourceSnapshot.cuisine].filter(Boolean).join(" · ")}</p><ul>{draft.sourceSnapshot.ingredients.filter(Boolean).map((line, index) => <li key={`original-ingredient-${index}`}>{line}</li>)}</ul><ol>{draft.sourceSnapshot.instructions.filter(Boolean).map((line, index) => <li key={`original-step-${index}`}>{line}</li>)}</ol></details>}
            {draft.sourceUrl && <p className="helper">Source text is retained separately above. Opening the source link never changes this saved copy.</p>}
          </div>}
          {dialog === "edit" && <footer className="modal-footer"><button className="secondary" onClick={closeDialog}>Cancel</button><button className="primary" disabled={busy} onClick={() => void commitDraft()}>{busy ? "Saving…" : "Save to my recipes"}</button></footer>}
        </section>
      </div>}

      {dialog === "catalog" && catalogPreview && <div className="catalog-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeCatalogPreview(); }}>
        <section className="catalog-preview-modal" role="dialog" aria-modal="true" aria-labelledby="catalog-preview-title">
          <header className="modal-header"><div><p className="eyebrow">RECIPE PREVIEW</p><h2 id="catalog-preview-title">{catalogPreview.title}</h2></div><button className="close-button" onClick={closeCatalogPreview} aria-label="Close preview">×</button></header>
          <div className="catalog-preview-content">
            {error && <div className="form-alert" role="status">{error}</div>}
            {catalogPreview.imageUrl && <img className="catalog-preview-image" src={catalogPreview.imageUrl} alt="" referrerPolicy="no-referrer" />}
            {catalogPreview.description && <p className="catalog-preview-description">{catalogPreview.description}</p>}
            <div className="catalog-preview-meta">{[catalogPreview.servings, catalogPreview.totalTime || catalogPreview.cookTime || catalogPreview.prepTime, catalogPreview.category, catalogPreview.cuisine].filter(Boolean).map((item) => <span key={item}>{item}</span>)}</div>
            <section><h3>Ingredients</h3>{catalogPreview.ingredients.some((line) => line.trim()) ? <ul>{catalogPreview.ingredients.filter((line) => line.trim()).map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ul> : <p className="muted">No ingredients listed.</p>}</section>
            <section><h3>Method</h3>{catalogPreview.instructions.some((line) => line.trim()) ? <ol>{catalogPreview.instructions.filter((line) => line.trim()).map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ol> : <p className="muted">No instructions listed.</p>}</section>
            <p className="catalog-preview-source">{catalogPreview.sourceName} · <a href={catalogPreview.sourceUrl} target="_blank" rel="noreferrer">Open source ↗</a></p>
            {catalogPreview.sourceProviderUrl && catalogPreview.sourceProviderUrl !== catalogPreview.sourceUrl && <p className="catalog-preview-source">Recipe data by <a href={catalogPreview.sourceProviderUrl} target="_blank" rel="noreferrer">{catalogPreview.sourceProviderName || "source provider"} ↗</a></p>}
          </div>
          <footer className="modal-footer catalog-preview-footer"><button className="secondary" onClick={closeCatalogPreview}>Back to results</button><button className="secondary" disabled={busy} onClick={editCatalogPreview}>Review and edit recipe</button><button className="primary" disabled={busy} onClick={() => void commitDraft(catalogPreview)}>Import recipe</button></footer>
        </section>
      </div>}

      {selectedRecipe && !dialog && <div className={`detail-backdrop${detailExpanded ? " expanded" : ""}`} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeRecipeDetail(); }}>
        <article className={`detail-panel${detailExpanded ? " expanded" : ""}`} aria-label={selectedRecipe.title}>
          <header className="detail-top"><button className="text-button" onClick={closeRecipeDetail} title="Back to recipes">← <span>Back to recipes</span></button><div><button className="text-button" onClick={() => editRecipe(selectedRecipe)} title="Edit recipe" data-tooltip="Edit recipe">Edit</button><button className="icon-only detail-expand" onClick={() => setDetailExpanded((current) => !current)} aria-label={detailExpanded ? "Return to side panel" : "Open full-page view"} title={detailExpanded ? "Return to side panel" : "Open full-page view"} data-tooltip={detailExpanded ? "Return to side panel" : "Open full-page view"}><svg aria-hidden="true" viewBox="0 0 24 24">{detailExpanded ? <path d="M8 3v5H3M16 3v5h5M3 16h5v5m13-5h-5v5" /> : <path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3" />}</svg></button><button className="icon-only archive-action" onClick={() => void toggleArchived(selectedRecipe)} aria-label={selectedRecipe.status === "archived" ? "Restore recipe" : "Archive recipe"} title={selectedRecipe.status === "archived" ? "Restore recipe" : "Archive recipe"} data-tooltip={selectedRecipe.status === "archived" ? "Restore recipe" : "Archive recipe"}>{selectedRecipe.status === "archived" ? "↥" : "▱"}</button><button className="icon-only danger" onClick={() => void remove(selectedRecipe)} aria-label="Delete recipe" title="Delete recipe" data-tooltip="Delete recipe"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3" /></svg></button></div></header>
          <div className="detail-content"><div className={`detail-art${localImageBackground(selectedRecipe.backgroundImage) ? " has-custom-background" : sourceImageUrl(selectedRecipe.imageUrl) ? " has-source-image" : ""}`} style={localImageBackground(selectedRecipe.backgroundImage)}>{!localImageBackground(selectedRecipe.backgroundImage) && sourceImageUrl(selectedRecipe.imageUrl) && <img className="source-art-image" src={sourceImageUrl(selectedRecipe.imageUrl)} alt="" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; event.currentTarget.parentElement?.classList.remove("has-source-image"); }} />}<span>{selectedRecipe.title.charAt(0).toUpperCase() || "✳"}</span><small>{selectedRecipe.sourceName || "KEPT IN YOUR KITCHEN"}</small></div>
            <p className="eyebrow">{selectedRecipe.tags.join(" · ").toUpperCase() || "A RECIPE TO KEEP"}</p><h1>{selectedRecipe.title}</h1>{selectedRecipe.description && <p className="detail-description">{selectedRecipe.description}</p>}
            <div className="detail-meta"><span>{selectedRecipe.servings || "Servings not specified"}</span><span>{[selectedRecipe.prepTime && `Prep ${selectedRecipe.prepTime}`, selectedRecipe.cookTime && `Cook ${selectedRecipe.cookTime}`, selectedRecipe.totalTime && `Total ${selectedRecipe.totalTime}`].filter(Boolean).join(" · ")}</span><span>{[selectedRecipe.category, selectedRecipe.cuisine].filter(Boolean).join(" · ")}</span></div>
            {!isReady(selectedRecipe) && <div className="draft-warning">This is an incomplete draft. Edit it to add ingredients and steps.</div>}
            <section className="recipe-section"><div className="section-heading"><span>01</span><h2>Ingredients</h2><label className="scale-control">Scale to <input type="number" min="0.1" step="any" disabled={!Number.isFinite(originalServings) || originalServings <= 0} value={scaledServings} placeholder={selectedRecipe.servings || "—"} onChange={(event) => setScaledServings(event.target.value)} /> servings</label></div>
              {selectedRecipe.ingredients.length ? <ul className="ingredient-list">{selectedRecipe.ingredients.map((line, index) => {
                if (isSectionLine(line)) return <li className="recipe-section-label" key={`ingredient-section-${index}`}>{line.slice(3)}</li>;
                const result = canScale ? scaleIngredient(line, scaleFactor) : { value: line, scaled: false };
                return <li key={`${index}-${line}`}><label><input type="checkbox" checked={checked.has(`i${index}`)} onChange={() => setChecked((current) => { const next = new Set(current); next.has(`i${index}`) ? next.delete(`i${index}`) : next.add(`i${index}`); return next; })} /><span className={checked.has(`i${index}`) ? "crossed" : ""}>{result.value}</span></label>{canScale && !result.scaled && <small className="unscaled">not scaled</small>}</li>;
              })}</ul> : <p className="muted">No ingredients added yet.</p>}
              {canScale && <p className="helper">Quantities scaled from {selectedRecipe.servings}. Original recipe stays unchanged.</p>}
            </section>
            <section className="recipe-section"><div className="section-heading"><span>02</span><h2>Method</h2><button className="text-button" onClick={() => setChecked(new Set())}>Reset checkmarks</button></div>
              {selectedRecipe.instructions.length ? <ol className="instruction-list">{selectedRecipe.instructions.map((line, index) => {
                if (isSectionLine(line)) return <li className="recipe-section-label" key={`instruction-section-${index}`}>{line.slice(3)}</li>;
                return <li key={`${index}-${line}`}><label><input type="checkbox" checked={checked.has(`s${index}`)} onChange={() => setChecked((current) => { const next = new Set(current); next.has(`s${index}`) ? next.delete(`s${index}`) : next.add(`s${index}`); return next; })} /><span className={checked.has(`s${index}`) ? "crossed" : ""}>{line}</span></label></li>;
              })}</ol> : <p className="muted">No method added yet.</p>}
            </section>
            {selectedRecipe.notes && <section className="notes-block"><p className="eyebrow">YOUR NOTES</p><p>{selectedRecipe.notes}</p></section>}
            {(selectedRecipe.sourceUrl || selectedRecipe.sourceAuthor || selectedRecipe.sourceName || selectedRecipe.sourceProviderUrl) && <section className="source-block"><p className="eyebrow">SOURCE</p>{selectedRecipe.sourceName && <span>{selectedRecipe.sourceName}</span>}{selectedRecipe.sourceAuthor && <span>{selectedRecipe.sourceAuthor}</span>}{selectedRecipe.sourceUrl && <a href={selectedRecipe.sourceUrl} target="_blank" rel="noreferrer">{hostname(selectedRecipe.sourceUrl)} ↗</a>}{selectedRecipe.sourceProviderUrl && selectedRecipe.sourceProviderUrl !== selectedRecipe.sourceUrl && <a href={selectedRecipe.sourceProviderUrl} target="_blank" rel="noreferrer">Recipe data by {selectedRecipe.sourceProviderName || "TheMealDB"} ↗</a>}{selectedRecipe.sourceUrl && <button className="text-button refresh-source" onClick={() => startRefresh(selectedRecipe)}>Refresh from source</button>}</section>}
            <button className="primary cook-button" onClick={() => { setChecked(new Set()); setScaledServings(""); window.print(); }}>Print this recipe <span>↗</span></button>
          </div>
        </article>
      </div>}
    </div>
  );
}

export default App;

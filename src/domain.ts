export type Recipe = {
  id: string;
  title: string;
  ingredients: string[];
  instructions: string[];
  servings: string;
  prepTime: string;
  cookTime: string;
  totalTime: string;
  description: string;
  cuisine: string;
  category: string;
  imageUrl: string;
  backgroundImage: string;
  sourceUrl: string;
  sourceName: string;
  sourceAuthor: string;
  sourceProviderName: string;
  sourceProviderUrl: string;
  tags: string[];
  notes: string;
  status: "draft" | "saved" | "archived";
  createdAt: number;
  updatedAt: number;
  importedAt: number | null;
  userEdited: boolean;
  sourceSnapshot?: {
    title: string;
    sourceUrl: string;
    description: string;
    ingredients: string[];
    instructions: string[];
    servings: string;
    prepTime: string;
    cookTime: string;
    totalTime: string;
    cuisine: string;
    category: string;
    imageUrl: string;
    sourceName: string;
    sourceAuthor: string;
  };
};

export type RecipeDraft = Omit<Recipe, "id" | "createdAt" | "updatedAt" | "status" | "userEdited">;

export const emptyDraft = (): RecipeDraft => ({
  title: "",
  ingredients: [""],
  instructions: [""],
  servings: "",
  prepTime: "",
  cookTime: "",
  totalTime: "",
  description: "",
  cuisine: "",
  category: "",
  imageUrl: "",
  backgroundImage: "",
  sourceUrl: "",
  sourceName: "",
  sourceAuthor: "",
  sourceProviderName: "",
  sourceProviderUrl: "",
  tags: [],
  notes: "",
  importedAt: null,
});

export function isSectionLine(line: string): boolean {
  return line.startsWith("## ");
}

export function normalizeUrl(input: string): string {
  const url = new URL(input);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|_ga|_gl|vero_id|oly_anon_id)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

export function validatePublicWebUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter a complete recipe link starting with https:// or http://.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Only public http:// and https:// recipe links are supported.");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    /^::ffff:(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(host) ||
    /^(?:fc|fd|fe[89ab]|::|::ffff:(?:7f|a|c0a8|ac1[0-9a-f]|a9fe))/i.test(host) ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "0.0.0.0"
  ) {
    throw new Error("That address is local or private. Use a public recipe website.");
  }
  return url;
}

function textValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(", ");
  if (value && typeof value === "object" && "@value" in value) return textValue((value as { "@value": unknown })["@value"]);
  return "";
}

function values(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function findRecipe(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findRecipe(entry);
      if (found) return found;
    }
    return undefined;
  }
  const object = value as Record<string, unknown>;
  const type = values(object["@type"]).map(textValue);
  if (type.some((entry) => entry === "Recipe" || entry.endsWith("/Recipe") || entry.endsWith("#Recipe"))) return object;
  return findRecipe(object["@graph"]) ?? findRecipe(object.mainEntity) ?? findRecipe(object.mainEntityOfPage);
}

function personName(value: unknown): string {
  if (Array.isArray(value)) return value.map(personName).filter(Boolean).join(", ");
  if (value && typeof value === "object") return textValue((value as Record<string, unknown>).name);
  return textValue(value);
}

function flattenInstruction(value: unknown): string[] {
  return values(value).flatMap((entry) => {
    if (typeof entry === "string") return entry.trim() ? [entry.trim()] : [];
    if (!entry || typeof entry !== "object") return [];
    const object = entry as Record<string, unknown>;
    const type = values(object["@type"]).map(textValue);
    if (type.includes("HowToSection")) {
      const heading = textValue(object.name);
      const children = flattenInstruction(object.itemListElement);
      return [...(heading ? [`## ${heading}`] : []), ...children];
    }
    const instruction = textValue(object.text) || textValue(object.name);
    return instruction ? [instruction] : [];
  });
}

function flattenIngredient(value: unknown): string[] {
  return values(value).flatMap((entry) => {
    if (typeof entry === "string" || typeof entry === "number") return textValue(entry) ? [textValue(entry)] : [];
    if (!entry || typeof entry !== "object") return [];
    const object = entry as Record<string, unknown>;
    const type = values(object["@type"]).map(textValue);
    if (type.includes("HowToSection")) {
      const heading = textValue(object.name);
      const children = flattenIngredient(object.itemListElement ?? object.recipeIngredient);
      return [...(heading ? [`## ${heading}`] : []), ...children];
    }
    const line = textValue(object.text) || textValue(object.name);
    return line ? [line] : [];
  });
}

export function recipeFromJsonLd(html: string, url: URL): RecipeDraft | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const scripts = [...doc.querySelectorAll('script[type="application/ld+json"]')];
  for (const script of scripts) {
    try {
      const recipe = findRecipe(JSON.parse(script.textContent || ""));
      if (!recipe) continue;
      const author = personName(recipe.author);
      const publisher = personName(recipe.publisher);
      const ingredients = flattenIngredient(recipe.recipeIngredient);
      const instructions = flattenInstruction(recipe.recipeInstructions);
      const prep = textValue(recipe.prepTime).replace(/^PT/i, "").replace(/H/i, "h ").replace(/M/i, "m").trim();
      const cook = textValue(recipe.cookTime).replace(/^PT/i, "").replace(/H/i, "h ").replace(/M/i, "m").trim();
      const total = textValue(recipe.totalTime).replace(/^PT/i, "").replace(/H/i, "h ").replace(/M/i, "m").trim();
      const cuisine = textValue(recipe.recipeCuisine);
      const category = textValue(recipe.recipeCategory);
      return {
        ...emptyDraft(),
        importedAt: Date.now(),
        title: textValue(recipe.name) || "",
        ingredients: ingredients.length ? ingredients : [""],
        instructions: instructions.length ? instructions : [""],
        servings: textValue(recipe.recipeYield),
        prepTime: prep,
        cookTime: cook,
        totalTime: total,
        description: textValue(recipe.description),
        cuisine,
        category,
        imageUrl: imageUrl(recipe.image, url),
        sourceUrl: url.toString(),
        sourceName: url.hostname.replace(/^www\./, ""),
        sourceAuthor: author || publisher,
        tags: [],
      };
    } catch {
      // A malformed JSON-LD block should not prevent trying other blocks.
    }
  }
  const microdata = doc.querySelector<HTMLElement>('[itemtype*="schema.org/Recipe"], [itemtype*="schema.org/recipe"]');
  if (microdata) {
    const prop = (name: string) => {
      const element = microdata.querySelector<HTMLElement>(`[itemprop="${name}"]`);
      if (!element) return "";
      return element.getAttribute("content") || element.getAttribute("datetime") || element.getAttribute("src") || element.textContent?.trim() || "";
    };
    const many = (name: string) => [...microdata.querySelectorAll<HTMLElement>(`[itemprop="${name}"]`)]
      .map((element) => element.getAttribute("content") || element.getAttribute("datetime") || element.textContent?.trim() || "")
      .filter(Boolean);
    const ingredients = many("recipeIngredient");
    const nestedInstructions = [...microdata.querySelectorAll<HTMLElement>('[itemprop="recipeInstructions"]')]
      .flatMap((element) => [...element.querySelectorAll<HTMLElement>('[itemprop="text"], [itemprop="name"]')].map((step) => step.textContent?.trim() || "").filter(Boolean))
      .filter((line, index, all) => all.indexOf(line) === index);
    const instructions = nestedInstructions.length ? nestedInstructions : many("recipeInstructions");
    const author = microdata.querySelector<HTMLElement>('[itemprop="author"] [itemprop="name"], [itemprop="author"]');
    const publisher = microdata.querySelector<HTMLElement>('[itemprop="publisher"] [itemprop="name"], [itemprop="publisher"]');
    const authorName = author?.getAttribute("content") || author?.textContent?.trim() || "";
    const publisherName = publisher?.getAttribute("content") || publisher?.textContent?.trim() || "";
    const title = prop("name");
    if (title || ingredients.length || instructions.length) {
      return {
        ...emptyDraft(),
        importedAt: Date.now(),
        title,
        ingredients: ingredients.length ? ingredients : [""],
        instructions: instructions.length ? instructions : [""],
        servings: prop("recipeYield"),
        prepTime: prop("prepTime").replace(/^PT/i, "").replace(/H/i, "h ").replace(/M/i, "m").trim(),
        cookTime: prop("cookTime").replace(/^PT/i, "").replace(/H/i, "h ").replace(/M/i, "m").trim(),
        totalTime: prop("totalTime").replace(/^PT/i, "").replace(/H/i, "h ").replace(/M/i, "m").trim(),
        description: prop("description"),
        cuisine: prop("recipeCuisine"),
        category: prop("recipeCategory"),
        imageUrl: "",
        sourceUrl: url.toString(),
        sourceName: url.hostname.replace(/^www\./, ""),
        sourceAuthor: authorName || publisherName,
        tags: [],
      };
    }
  }
  return null;
}

function imageUrl(value: unknown, base: URL): string {
  const first = Array.isArray(value) ? value[0] : value;
  const candidate = typeof first === "string"
    ? first
    : first && typeof first === "object"
      ? textValue((first as Record<string, unknown>).url) || textValue((first as Record<string, unknown>).contentUrl)
      : "";
  try {
    const url = new URL(candidate, base);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

export function scaleIngredient(line: string, factor: number): { value: string; scaled: boolean } {
  if (!Number.isFinite(factor) || factor <= 0 || !line.trim()) return { value: line, scaled: false };
  const qualitative = /\b(to taste|as needed|a pinch|pinch of|as desired|optional)\b/i;
  const quantity = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|\d+[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])`;
  const match = line.match(new RegExp(String.raw`^(\s*)(${quantity})(?:\s*(?:-|–|—|to)\s*(${quantity}))?(?=\s|$)(.*)$`, "i"));
  if (!match || qualitative.test(match[0])) return { value: line, scaled: false };
  const parse = (raw: string) => {
    const glyphs: Record<string, number> = {
      "¼": 1 / 4, "½": 1 / 2, "¾": 3 / 4, "⅐": 1 / 7, "⅑": 1 / 9,
      "⅒": 1 / 10, "⅓": 1 / 3, "⅔": 2 / 3, "⅕": 1 / 5, "⅖": 2 / 5,
      "⅗": 3 / 5, "⅘": 4 / 5, "⅙": 1 / 6, "⅚": 5 / 6, "⅛": 1 / 8,
      "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8,
    };
    const parts = raw.trim().split(/\s+/);
    const glyph = raw.trim().match(/^(\d+)?([¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])$/);
    if (glyph) return Number(glyph[1] || 0) + glyphs[glyph[2]];
    if (parts.length === 2 && parts[1].includes("/")) {
      const [n, d] = parts[1].split("/").map(Number);
      return Number(parts[0]) + n / d;
    }
    if (raw.includes("/")) {
      const [n, d] = raw.split("/").map(Number);
      return n / d;
    }
    return Number(raw);
  };
  const format = (number: number) => {
    const rounded = Math.round(number * 100) / 100;
    const whole = Math.floor(rounded);
    const fraction = rounded - whole;
    const common = [
      [1 / 8, "⅛"], [1 / 6, "⅙"], [1 / 4, "¼"], [1 / 3, "⅓"],
      [3 / 8, "⅜"], [1 / 2, "½"], [5 / 8, "⅝"], [2 / 3, "⅔"],
      [3 / 4, "¾"], [5 / 6, "⅚"], [7 / 8, "⅞"],
    ] as const;
    const nearest = common.find(([value]) => Math.abs(value - fraction) < 0.035);
    if (nearest) return whole ? `${whole}${nearest[1]}` : nearest[1];
    if (whole && fraction < 0.03) return String(whole);
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
  };
  const first = format(parse(match[2]) * factor);
  const range = match[3] ? `–${format(parse(match[3]) * factor)}` : "";
  return { value: `${match[1]}${first}${range}${match[4]}`, scaled: true };
}

export function isReady(recipe: Pick<RecipeDraft, "title" | "ingredients" | "instructions">): boolean {
  return Boolean(
    recipe.title.trim() &&
    recipe.ingredients.some((item) => item.trim() && !isSectionLine(item)) &&
    recipe.instructions.some((item) => item.trim() && !isSectionLine(item)),
  );
}

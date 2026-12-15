import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const sourceUrl = "https://recipes.example.test/sunday-soup?campaign=original";
const schemaRecipe = {
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Sunday tomato soup",
  description: "A slow, bright soup.",
  recipeYield: "4 servings",
  prepTime: "PT15M",
  cookTime: "PT30M",
  totalTime: "PT45M",
  recipeCuisine: "Italian",
  recipeCategory: "Soup",
  author: { "@type": "Person", name: "Ada Cook" },
  image: "https://recipes.example.test/soup.jpg",
  recipeIngredient: ["1–2 cups tomatoes", "½ teaspoon salt", "salt to taste"],
  recipeInstructions: [
    { "@type": "HowToSection", name: "Prepare", itemListElement: [{ "@type": "HowToStep", text: "Wash the tomatoes." }] },
    { "@type": "HowToStep", text: "Simmer for 30 minutes." },
  ],
};

async function startManual(page: Page) {
  await page.getByRole("button", { name: /Import a recipe/ }).click();
  await page.getByRole("button", { name: /write from scratch/i }).click();
}

async function createRecipe(page: Page, options: {
  title?: string;
  source?: string;
  ingredients?: string[];
  instructions?: string[];
  servings?: string;
  notes?: string;
  tags?: string[];
  category?: string;
} = {}) {
  await startManual(page);
  await page.getByLabel("TITLE").fill(options.title ?? "Tomato soup");
  await page.getByLabel("Ingredient 1").fill((options.ingredients ?? ["1 cup tomatoes"])[0]);
  for (const [index, line] of (options.ingredients ?? ["1 cup tomatoes"]).slice(1).entries()) {
    await page.getByRole("button", { name: /Add line/ }).click();
    await page.getByLabel(`Ingredient ${index + 2}`).fill(line);
  }
  await page.getByLabel("Step 1").fill((options.instructions ?? ["Simmer gently."])[0]);
  for (const [index, line] of (options.instructions ?? ["Simmer gently."]).slice(1).entries()) {
    await page.getByRole("button", { name: /Add step/ }).click();
    await page.getByLabel(`Step ${index + 2}`).fill(line);
  }
  if (options.servings) await page.getByLabel("MAKES / SERVES").fill(options.servings);
  if (options.notes) await page.getByLabel("PERSONAL NOTES").fill(options.notes);
  if (options.category) await page.getByLabel("CATEGORY").fill(options.category);
  if (options.source) await page.getByLabel("SOURCE LINK").fill(options.source);
  for (const tag of options.tags ?? []) {
    const input = page.getByPlaceholder("Add a tag, press enter");
    await input.fill(tag);
    await input.press("Enter");
  }
  await page.getByRole("button", { name: "Save to my recipes" }).click();
  await expect(page.getByRole("article", { name: options.title ?? "Tomato soup" })).toBeVisible();
}

async function beginImport(page: Page, url: string) {
  await page.getByRole("button", { name: /Import a recipe/ }).click();
  await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
  await page.getByLabel("RECIPE LINK").fill(url);
  await page.getByRole("button", { name: "Continue" }).click();
}

async function recipeRecords(page: Page) {
  return page.evaluate(() => new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const request = indexedDB.open("sunday-recipe-library");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const get = db.transaction("recipes", "readonly").objectStore("recipes").getAll();
      get.onsuccess = () => { db.close(); resolve(get.result); };
      get.onerror = () => reject(get.error);
    };
  }));
}

async function mockRecipePage(page: Page, url = "https://recipes.example.test/**") {
  await page.route(url, (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    headers: { "access-control-allow-origin": "*" },
    body: `<html><body><script type="application/ld+json">${JSON.stringify(schemaRecipe)}</script><script>window.publisherScriptExecuted=true</script><p>Publisher article text is not rendered as app UI.</p></body></html>`,
  }));
}

test.describe("business-rule integration coverage", () => {
  test("BR-1/2/3/4/5/6/7: device share target shows the submitted link before any fetch", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith("https://shared.example.test/")) requests.push(request.url());
    });
    await page.goto("/?share=recipe&title=Sunday%20soup&url=https%3A%2F%2Fshared.example.test%2Fsoup");
    await expect(page.getByLabel("RECIPE LINK")).toHaveValue("https://shared.example.test/soup");
    expect(requests).toEqual([]);
    expect(await recipeRecords(page)).toHaveLength(0);
  });

  test("TheMealDB catalog search loads a complete editable preview, maps measures in order, and preserves attribution", async ({ page }) => {
    await page.route("https://en.wikibooks.org/w/api.php?**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ query: { search: [] } }),
    }));
    await page.route("https://www.themealdb.com/api/json/v1/1/search.php**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ meals: [{
        idMeal: "99999",
        strMeal: "Test tomato pasta",
        strMealThumb: "https://www.themealdb.com/images/media/meals/test.jpg",
      }] }),
    }));
    await page.route("https://www.themealdb.com/api/json/v1/1/lookup.php**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ meals: [{
        idMeal: "99999",
        strMeal: "Test tomato pasta",
        strMealThumb: "https://www.themealdb.com/images/media/meals/test.jpg",
        strSource: "https://publisher.example.test/tomato-pasta",
        strCategory: "Pasta",
        strArea: "Italian",
        strTags: "Quick, Vegetarian",
        strIngredient1: "tomatoes",
        strMeasure1: "2 cups",
        strIngredient2: "basil",
        strMeasure2: "to taste",
        strIngredient3: "",
        strMeasure3: "",
        strInstructions: "Boil water.\r\nCook pasta.\r\nStir in the sauce.",
      }] }),
    }));
    await page.goto("/");
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByLabel("RECIPE NAME").fill("tomato pasta");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("button", { name: "Preview Test tomato pasta" }).click();
    await expect(page.getByRole("dialog", { name: "Test tomato pasta" })).toBeVisible();
    await page.getByRole("button", { name: "Close preview" }).click();
    await expect(page.getByLabel("RECIPE NAME")).toHaveValue("tomato pasta");
    await expect(page.getByRole("button", { name: "Preview Test tomato pasta" })).toBeVisible();
    await page.getByRole("button", { name: "Preview Test tomato pasta" }).click();
    await page.getByRole("button", { name: "Review and edit recipe" }).click();
    await expect(page.getByLabel("TITLE")).toHaveValue("Test tomato pasta");
    await expect(page.getByLabel("Ingredient 1")).toHaveValue("2 cups tomatoes");
    await expect(page.getByLabel("Ingredient 2")).toHaveValue("to taste basil");
    await expect(page.getByLabel("Step 3")).toHaveValue("Stir in the sauce.");
    expect(await recipeRecords(page)).toHaveLength(0);
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    const [record] = await recipeRecords(page);
    expect(record).toMatchObject({
      sourceName: "publisher.example.test · TheMealDB",
      sourceUrl: "https://publisher.example.test/tomato-pasta",
      sourceProviderName: "TheMealDB",
      sourceProviderUrl: "https://www.themealdb.com/meal/99999",
      ingredients: ["2 cups tomatoes", "to taste basil"],
      instructions: ["Boil water.", "Cook pasta.", "Stir in the sauce."],
    });
    await expect(page.getByRole("link", { name: "Recipe data by TheMealDB ↗" })).toHaveAttribute("href", "https://www.themealdb.com/meal/99999");
    await expect(page.locator(".detail-art img")).toHaveAttribute("src", "https://www.themealdb.com/images/media/meals/test.jpg");
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await expect(page.locator(".card-art img")).toHaveAttribute("src", "https://www.themealdb.com/images/media/meals/test.jpg");
  });

  test("A catalog preview can be saved directly without opening the editor", async ({ page }) => {
    await page.route("https://en.wikibooks.org/w/api.php?**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ query: { search: [] } }),
    }));
    await page.route("https://www.themealdb.com/api/json/v1/1/search.php**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ meals: [{ idMeal: "88888", strMeal: "Quick beans" }] }),
    }));
    await page.route("https://www.themealdb.com/api/json/v1/1/lookup.php**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ meals: [{
        idMeal: "88888",
        strMeal: "Quick beans",
        strIngredient1: "beans",
        strMeasure1: "1 cup",
        strInstructions: "Warm the beans.",
      }] }),
    }));
    await page.goto("/");
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByLabel("RECIPE NAME").fill("beans");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("button", { name: "Preview Quick beans" }).click();
    await page.getByRole("button", { name: "Import recipe" }).click();
    await expect(page.getByRole("article", { name: "Quick beans" })).toBeVisible();
    expect(await recipeRecords(page)).toMatchObject([{
      title: "Quick beans",
      ingredients: ["1 cup beans"],
      instructions: ["Warm the beans."],
      sourceProviderName: "TheMealDB",
    }]);
  });

  test("Recipe details can expand into a centered desktop view and return to the side panel", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Expandable recipe" });
    await expect(page.locator(".detail-backdrop")).not.toHaveClass(/expanded/);
    await page.getByRole("button", { name: "Open full-page view" }).click();
    await expect(page.locator(".detail-backdrop")).toHaveClass(/expanded/);
    await expect(page.locator(".detail-panel")).toHaveClass(/expanded/);
    await page.getByRole("button", { name: "Return to side panel" }).click();
    await expect(page.locator(".detail-backdrop")).not.toHaveClass(/expanded/);
  });

  test("Recipe cards reveal archive and delete actions on hover", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Quick archive" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    const card = page.locator(".recipe-tile");
    await card.hover();
    await expect(card.getByRole("button", { name: "Archive recipe" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Delete recipe" })).toBeVisible();
    await card.getByRole("button", { name: "Archive recipe" }).click();
    await expect(page.getByRole("button", { name: /Archive\s+1/ })).toBeVisible();
  });

  test("Unified catalog search includes Wikibooks results and parses recipe sections with attribution", async ({ page }) => {
    await page.route("https://www.themealdb.com/api/json/v1/1/search.php**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ meals: null }),
    }));
    await page.route("https://en.wikibooks.org/w/api.php?**", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("list") === "search") {
        await route.fulfill({
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify({ query: { search: [{ pageid: 451100, title: "Cookbook:Shakshuka" }] } }),
        });
        return;
      }
      await route.fulfill({
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ query: { pages: [{
          title: "Cookbook:Shakshuka",
          extract: "Template:Cookbook recipe\nShakshuka is a one-pan dish.\n\n== Ingredients ==\n2 eggs\n1 cup tomatoes\n\n== Procedure ==\nHeat the pan.\nAdd eggs and cook.\n\n== Notes ==\nServe warm.",
        }] } }),
      });
    });
    await page.goto("/");
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByLabel("RECIPE NAME").fill("Shakshuka");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("button", { name: "Preview Shakshuka" }).click();
    await expect(page.getByRole("dialog", { name: "Shakshuka" })).toBeVisible();
    await page.getByRole("button", { name: "Review and edit recipe" }).click();
    await expect(page.getByLabel("TITLE")).toHaveValue("Shakshuka");
    await expect(page.getByLabel("A SHORT NOTE")).toHaveValue("Shakshuka is a one-pan dish.");
    await expect(page.getByLabel("Ingredient 1")).toHaveValue("2 eggs");
    await expect(page.getByLabel("Step 2")).toHaveValue("Add eggs and cook.");
    expect(await recipeRecords(page)).toHaveLength(0);
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    const [record] = await recipeRecords(page);
    expect(record).toMatchObject({
      sourceName: "Wikibooks Cookbook",
      sourceProviderName: "Wikibooks",
      sourceProviderUrl: "https://en.wikibooks.org/wiki/Cookbook:Shakshuka",
    });
    await expect(page.getByRole("link", { name: "Recipe data by Wikibooks ↗" })).toHaveAttribute("href", "https://en.wikibooks.org/wiki/Cookbook:Shakshuka");
  });

  test("BR-1/2/3/4/5/6/7: imports JSON-LD as an editable preview, retains source text, and saves only after confirmation", async ({ page }) => {
    await mockRecipePage(page);
    await page.goto("/");
    await beginImport(page, sourceUrl);
    await expect(page.getByLabel("TITLE")).toHaveValue("Sunday tomato soup");
    await expect(page.getByLabel("Ingredient 1")).toHaveValue("1–2 cups tomatoes");
    await expect(page.getByLabel("CATEGORY")).toHaveValue("Soup");
    await expect(page.getByText("Original recipe text as imported")).toBeVisible();
    await expect(page.getByLabel("TOTAL TIME")).toHaveValue("45m");
    await expect(page.getByLabel("CUISINE")).toHaveValue("Italian");
    await expect(page.getByLabel(/IMAGE REFERENCE/)).toHaveValue("https://recipes.example.test/soup.jpg");
    await expect(page.locator("img")).toHaveCount(0);
    await expect.poll(async () => (await recipeRecords(page)).length).toBe(0);
    expect(await page.evaluate(() => (window as Window & { publisherScriptExecuted?: boolean }).publisherScriptExecuted)).toBeUndefined();
    await page.getByLabel("TITLE").fill("My edited soup");
    await page.getByLabel("PERSONAL NOTES").fill("Add basil from the garden.");
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    const records = await recipeRecords(page);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      title: "My edited soup",
      status: "saved",
      notes: "Add basil from the garden.",
      importedAt: expect.any(Number),
      sourceUrl: "https://recipes.example.test/sunday-soup?campaign=original",
      sourceSnapshot: {
        title: "Sunday tomato soup",
        ingredients: ["1–2 cups tomatoes", "½ teaspoon salt", "salt to taste"],
        instructions: ["## Prepare", "Wash the tomatoes.", "Simmer for 30 minutes."],
      },
    });
  });

  test("BR-2/5/7: add and edit can set or remove an optional local background image while the default remains available", async ({ page }) => {
    await page.goto("/");
    await startManual(page);
    await page.getByLabel("TITLE").fill("Picture recipe");
    await page.getByLabel("Ingredient 1").fill("1 cup flour");
    await page.getByLabel("Step 1").fill("Mix and bake.");
    await expect(page.getByRole("img", { name: "Background image preview" })).toHaveCount(0);
    const onePixelPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN7sAAAAASUVORK5CYII=", "base64");
    await page.getByLabel("Background image file").setInputFiles({
      name: "recipe.png", mimeType: "image/png", buffer: onePixelPng,
    });
    await expect(page.getByRole("img", { name: "Background image preview" })).toBeVisible();
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    let [record] = await recipeRecords(page);
    expect(record.backgroundImage).toMatch(/^data:image\/png;base64,/);
    expect(record.userEdited).toBe(true);
    await expect(page.locator(".detail-art")).toHaveClass(/has-custom-background/);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Remove background image" }).click();
    await expect(page.getByRole("img", { name: "Background image preview" })).toHaveCount(0);
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    [record] = await recipeRecords(page);
    expect(record.backgroundImage).toBe("");
    await expect(page.locator(".detail-art")).not.toHaveClass(/has-custom-background/);
  });

  test("BR-8: extracts microdata as a preview and keeps field order", async ({ page }) => {
    await page.route("https://microdata.example.test/**", (route) => route.fulfill({
      contentType: "text/html",
      headers: { "access-control-allow-origin": "*" },
      body: `<article itemscope itemtype="https://schema.org/Recipe"><h1 itemprop="name">Microdata toast</h1><span itemprop="recipeIngredient">2 slices bread</span><span itemprop="recipeIngredient">1 tbsp oil</span><div itemprop="recipeInstructions"><p itemprop="text">Toast bread.</p><p itemprop="text">Drizzle oil.</p></div></article>`,
    }));
    await page.goto("/");
    await beginImport(page, "https://microdata.example.test/toast");
    await expect(page.getByLabel("TITLE")).toHaveValue("Microdata toast");
    await expect(page.getByLabel("Ingredient 1")).toHaveValue("2 slices bread");
    await expect(page.getByLabel("Ingredient 2")).toHaveValue("1 tbsp oil");
    await expect(page.getByLabel("Step 2")).toHaveValue("Drizzle oil.");
  });

  test("BR-9/10/11: incomplete manual records are drafts, content-free failed imports cannot be saved, and completing a draft keeps its ID", async ({ page }) => {
    await page.goto("/");
    await startManual(page);
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    await expect(page.getByText(/Add some recipe content before saving/)).toBeVisible();
    expect(await recipeRecords(page)).toHaveLength(0);
    await page.getByLabel("TITLE").fill("A title without a method");
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    let [record] = await recipeRecords(page);
    expect(record.status).toBe("draft");
    const id = record.id;
    const createdAt = record.createdAt;
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Ingredient 1").fill("1 cup oats");
    await page.getByLabel("Step 1").fill("Cook until soft.");
    await page.waitForTimeout(10);
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    [record] = await recipeRecords(page);
    expect(record).toMatchObject({ id, createdAt, status: "saved" });
    expect(Number(record.updatedAt)).toBeGreaterThanOrEqual(Number(createdAt));
  });

  test("BR-12/13: malformed and non-HTML import responses preserve the URL without creating records", async ({ page }) => {
    await page.route("https://binary.example.test/**", (route) => route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ recipe: "not an HTML page" }),
    }));
    await page.goto("/");
    await beginImport(page, "not a URL");
    await expect(page.getByText(/complete recipe link/)).toBeVisible();
    await page.getByLabel("RECIPE LINK").fill("https://binary.example.test/recipe");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("SOURCE LINK")).toHaveValue("https://binary.example.test/recipe");
    await expect(page.getByText(/could not be read from the browser/)).toBeVisible();
    expect(await recipeRecords(page)).toHaveLength(0);
  });

  test("BR-9/10/11/12: unsupported structure stays an honest editable draft; malformed, unsafe, and non-HTML URLs are rejected", async ({ page }) => {
    await page.route("https://plain.example.test/**", (route) => route.fulfill({
      contentType: "text/html",
      headers: { "access-control-allow-origin": "*" },
      body: "<html><body>No structured recipe here.</body></html>",
    }));
    await page.goto("/");
    await beginImport(page, "https://plain.example.test/post");
    await expect(page.getByText(/No supported recipe data was found/)).toBeVisible();
    await expect(page.getByLabel("SOURCE LINK")).toHaveValue("https://plain.example.test/post");
    await expect(page.getByText(/Missing: title, at least one ingredient, at least one instruction/)).toBeVisible();
    await expect.poll(async () => (await recipeRecords(page)).length).toBe(0);
    await page.getByRole("button", { name: "Close" }).click();
    await beginImport(page, "javascript:alert(1)");
    await expect(page.getByText(/Only public http:\/\/ and https:\/\//)).toBeVisible();
    await page.getByLabel("RECIPE LINK").fill("http://127.0.0.1/secret");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(/local or private/i)).toBeVisible();
  });

  test("BR-13: rejected network import keeps existing recipes untouched and preserves the failed URL for manual entry", async ({ page }) => {
    let failOnce = true;
    await page.goto("/");
    await createRecipe(page, { title: "Existing recipe", notes: "Keep this." });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.route("https://offline.example.test/**", (route) => {
      if (failOnce) {
        failOnce = false;
        return route.abort();
      }
      return route.fulfill({
        contentType: "text/html",
        headers: { "access-control-allow-origin": "*" },
        body: `<script type="application/ld+json">${JSON.stringify(schemaRecipe)}</script>`,
      });
    });
    await beginImport(page, "https://offline.example.test/meal");
    await expect(page.getByText(/could not be read from the browser/)).toBeVisible();
    await expect(page.getByLabel("SOURCE LINK")).toHaveValue("https://offline.example.test/meal");
    expect(await recipeRecords(page)).toHaveLength(1);
    await page.getByRole("button", { name: "Retry import" }).click();
    await expect(page.getByLabel("TITLE")).toHaveValue("Sunday tomato soup");
    expect(await recipeRecords(page)).toHaveLength(1);
    await page.getByRole("button", { name: "Close" }).click();
  });

  test("BR-14/15: normalized duplicates are detected while meaningful query parameters remain distinct", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Same URL", source: "https://recipes.example.test/a?meal=2&utm_source=old#top" });
    expect((await recipeRecords(page))[0].sourceUrl).toBe("https://recipes.example.test/a?meal=2&utm_source=old#top");
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
    await page.getByLabel("RECIPE LINK").fill("https://recipes.example.test/a?meal=2&utm_campaign=new#bottom");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("This recipe is already here.")).toBeVisible();
    await expect(page.getByText(/Your saved copy won’t be replaced/)).toBeVisible();
    await page.getByRole("button", { name: "Open saved recipe" }).click();
    await expect(page.getByRole("article", { name: "Same URL" })).toBeVisible();
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
    await page.getByLabel("RECIPE LINK").fill("https://recipes.example.test/a?meal=2&utm_campaign=new#bottom");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Keep existing unchanged" }).click();
    expect(await recipeRecords(page)).toHaveLength(1);
    await mockRecipePage(page);
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
    await page.getByLabel("RECIPE LINK").fill("https://recipes.example.test/a?meal=3");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("TITLE")).toHaveValue("Sunday tomato soup");
    expect(await recipeRecords(page)).toHaveLength(1);
  });

  test("BR-16/17: re-import compares source fields, preserves notes and tags, and applies only selected fields", async ({ page }) => {
    await mockRecipePage(page);
    await page.goto("/");
    await createRecipe(page, {
      title: "Sunday tomato soup",
      source: "https://recipes.example.test/sunday-soup?campaign=original",
      ingredients: ["4 cups tomatoes"],
      instructions: ["Old method."],
      servings: "4 servings",
      notes: "Family note",
      tags: ["Family"],
    });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
    await page.getByLabel("RECIPE LINK").fill(sourceUrl);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Fetch latest and compare" }).click();
    await expect(page.getByRole("heading", { name: "Review source changes." })).toBeVisible();
    await expect(page.getByText("Your personal notes, tags, and unchecked fields remain unchanged.")).toBeVisible();
    await page.locator(".compare-field").filter({ hasText: "Ingredients" }).locator("input").check();
    await page.getByRole("button", { name: "Apply selected fields" }).click();
    const saved = (await recipeRecords(page))[0];
    expect(saved).toMatchObject({ title: "Sunday tomato soup", ingredients: ["1–2 cups tomatoes", "½ teaspoon salt", "salt to taste"], notes: "Family note", tags: ["Family"], instructions: ["Old method."] });
  });

  test("BR-16/17: an untouched import offers the changed source fields for confirmed replacement", async ({ page }) => {
    let refreshed = false;
    await page.route("https://recipes.example.test/**", (route) => {
      const recipe = { ...schemaRecipe, name: refreshed ? "Newly updated source title" : schemaRecipe.name };
      refreshed = true;
      return route.fulfill({
        contentType: "text/html",
        headers: { "access-control-allow-origin": "*" },
        body: `<script type="application/ld+json">${JSON.stringify(recipe)}</script>`,
      });
    });
    await page.goto("/");
    await beginImport(page, sourceUrl);
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    expect((await recipeRecords(page))[0].userEdited).toBe(false);
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
    await page.getByLabel("RECIPE LINK").fill(sourceUrl);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Fetch latest and compare" }).click();
    const titleChange = page.locator(".compare-field").filter({ hasText: "Title" }).locator("input");
    await expect(titleChange).toBeChecked();
    await page.getByRole("button", { name: "Apply selected fields" }).click();
    expect((await recipeRecords(page))[0].title).toBe("Newly updated source title");
  });

  test("BR-17/18: explicitly saving a separate duplicate creates a distinct private record without merging", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "My family soup", source: sourceUrl });
    const first = (await recipeRecords(page))[0];
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await page.getByRole("button", { name: /Use a recipe link instead/ }).click();
    await page.getByLabel("RECIPE LINK").fill(sourceUrl);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Save a separate copy" }).click();
    await expect(page.getByLabel("TITLE")).toHaveValue("My family soup (copy)");
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    const records = await recipeRecords(page);
    expect(records).toHaveLength(2);
    expect(new Set(records.map((record) => record.id)).size).toBe(2);
    expect(records.some((record) => record.id === first.id)).toBe(true);
  });

  test("BR-18: a possible duplicate at another URL is suggested but never merged", async ({ page }) => {
    await mockRecipePage(page, "https://mirror.example.test/**");
    await page.goto("/");
    await createRecipe(page, { title: "Sunday tomato soup", source: "https://kitchen.example.test/soup", ingredients: ["1–2 cups tomatoes"] });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await beginImport(page, "https://mirror.example.test/soup");
    await expect(page.getByText(/resembles “Sunday tomato soup”/)).toBeVisible();
    expect(await recipeRecords(page)).toHaveLength(1);
  });

  test("BR-19: deleting a recipe confirms the action; a later import can create it again", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Delete then restore", source: "https://recipes.example.test/deleted" });
    const originalId = (await recipeRecords(page))[0].id;
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete recipe" }).click();
    await expect(page.getByText("Your recipe box is ready.")).toBeVisible();
    await page.route("https://recipes.example.test/deleted", (route) => route.fulfill({
      contentType: "text/html", headers: { "access-control-allow-origin": "*" },
      body: `<script type="application/ld+json">${JSON.stringify(schemaRecipe)}</script>`,
    }));
    await beginImport(page, "https://recipes.example.test/deleted");
    await expect(page.getByLabel("TITLE")).toHaveValue("Sunday tomato soup");
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    const replacement = (await recipeRecords(page))[0];
    expect(replacement.id).not.toBe(originalId);
    expect(replacement.sourceUrl).toBe("https://recipes.example.test/deleted");
  });

  test("BR-20/21: unsaved edits require confirmation; source links open separately without replacing saved data", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Untouched source", source: "https://publisher.example.test/recipe" });
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("TITLE").fill("Unsaved title");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("TITLE")).toHaveValue("Unsaved title");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Cancel" }).click();
    const source = page.getByRole("link", { name: /publisher.example.test/ });
    await expect(source).toHaveAttribute("target", "_blank");
    expect((await recipeRecords(page))[0].title).toBe("Untouched source");
  });

  test("BR-22/23/24/25/26: scaling handles fractions and ranges, leaves qualitative and unparseable text intact, and never changes stored units or steps", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, {
      title: "Scaling soup",
      servings: "4 servings",
      ingredients: ["1–2 cups tomatoes", "½ teaspoon salt", "salt to taste", "some chopped herbs"],
      instructions: ["Cook at 350°F for 20 minutes."],
    });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Scaling soup/ }).click();
    await page.getByLabel("Scale to").fill("8");
    await expect(page.getByText("2–4 cups tomatoes")).toBeVisible();
    await expect(page.getByText("1 teaspoon salt")).toBeVisible();
    await expect(page.getByText("salt to taste")).toBeVisible();
    await expect(page.getByText("some chopped herbs")).toBeVisible();
    await expect(page.getByText("not scaled").first()).toBeVisible();
    await expect(page.getByText("Cook at 350°F for 20 minutes.")).toBeVisible();
    expect((await recipeRecords(page))[0]).toMatchObject({
      servings: "4 servings",
      ingredients: ["1–2 cups tomatoes", "½ teaspoon salt", "salt to taste", "some chopped herbs"],
      instructions: ["Cook at 350°F for 20 minutes."],
    });
  });

  test("BR-27: scaling is unavailable without a numeric positive original yield", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "No yield" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /No yield/ }).click();
    await expect(page.getByLabel("Scale to")).toBeDisabled();
  });

  test("BR-27/28: serving controls accept only positive targets and reset to the original yield without mutating data", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Serving control", servings: "Serves 4 people", ingredients: ["1 1/2 cups flour"] });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /Serving control/ }).click();
    const scale = page.getByLabel("Scale to");
    await scale.fill("-2");
    await expect(page.getByText("1 1/2 cups flour")).toBeVisible();
    await scale.fill("8");
    await expect(page.getByText("3 cups flour")).toBeVisible();
    await scale.fill("");
    await expect(page.getByText("1 1/2 cups flour")).toBeVisible();
    expect((await recipeRecords(page))[0].ingredients).toEqual(["1 1/2 cups flour"]);
  });

  test("BR-28/29/30: search covers edited fields and source metadata; labels can be renamed or removed without deleting recipes", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, {
      title: "Family pasta",
      source: "https://family.example.test/pasta",
      notes: "Grandma's Sunday version",
      tags: ["family"],
      category: "Dinner",
    });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    const search = page.getByPlaceholder(/Search recipes/);
    await search.fill("Grandma");
    await expect(page.getByRole("button", { name: /Family pasta/ })).toBeVisible();
    await search.fill("family.example.test");
    await expect(page.getByRole("button", { name: /Family pasta/ })).toBeVisible();
    await search.fill("1 cup tomatoes");
    await expect(page.getByRole("button", { name: /Family pasta/ })).toBeVisible();
    await search.fill("Simmer gently");
    await expect(page.getByRole("button", { name: /Family pasta/ })).toBeVisible();
    await search.fill("family");
    await expect(page.getByRole("button", { name: /Family pasta/ })).toBeVisible();
    await search.fill("Dinner");
    await expect(page.getByRole("button", { name: /Family pasta/ })).toBeVisible();
    await search.fill("");
    await page.getByRole("button", { name: "Manage labels" }).first().click();
    await page.getByRole("button", { name: "Rename", exact: true }).first().click();
    await page.getByLabel(/NEW TAG NAME/).fill("heirloom");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("heirloom")).toBeVisible();
    await page.getByRole("button", { name: "Remove", exact: true }).first().click();
    expect(await recipeRecords(page)).toHaveLength(1);
  });

  test("BR-30: category labels can be renamed and removed without deleting recipe data", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Category pasta", category: "Dinner" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: "Manage labels" }).first().click();
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByLabel(/NEW CATEGORY NAME/).fill("Weeknight");
    await page.getByRole("button", { name: "Save name" }).click();
    expect((await recipeRecords(page))[0].category).toBe("Weeknight");
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    expect((await recipeRecords(page))[0]).toMatchObject({ title: "Category pasta", category: "" });
  });

  test("BR-31/32: sorting and archive filters do not mutate recipes; archived recipes remain searchable and can be restored", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Zucchini" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await createRecipe(page, { title: "Apple" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    const before = await recipeRecords(page);
    await page.getByLabel("Sort recipes").selectOption("title");
    const buttons = page.locator(".recipe-card h2");
    await expect(buttons.first()).toHaveText("Apple");
    await expect(buttons.nth(1)).toHaveText("Zucchini");
    expect(await recipeRecords(page)).toEqual(before);
    await page.getByRole("button", { name: /Zucchini/ }).click();
    await page.getByRole("button", { name: "Archive recipe" }).click();
    await page.getByRole("button", { name: /Archive/ }).click();
    await expect(page.getByRole("button", { name: /Zucchini/ })).toBeVisible();
    await page.getByRole("button", { name: /All recipes/ }).click();
    await page.getByLabel(/Include archived/).check();
    await page.getByPlaceholder(/Search recipes/).fill("Zucchini");
    await expect(page.getByRole("button", { name: /Zucchini/ })).toBeVisible();
    await page.getByPlaceholder(/Search recipes/).fill("");
    await page.getByRole("button", { name: /Zucchini/ }).click();
    await page.getByRole("button", { name: "Restore recipe" }).click();
    await page.getByRole("button", { name: /All recipes/ }).click();
    await expect(page.getByRole("button", { name: /Zucchini/ })).toBeVisible();
  });

  test("BR-33/34/35: cooking checkmarks are session-only and print contains recipe/source while hiding app UI", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "First dish", source: "https://source.example.test/first", ingredients: ["2 cups rice"] });
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await createRecipe(page, { title: "Second dish" });
    await expect(page.getByRole("checkbox").first()).not.toBeChecked();
    const stored = await recipeRecords(page);
    expect(stored.every((recipe) => !("checked" in recipe))).toBe(true);
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: /First dish/ }).click();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("heading", { name: "First dish" })).toBeVisible();
    await expect(page.getByText("2 cups rice")).toBeVisible();
    await expect(page.getByText("Simmer gently.")).toBeVisible();
    await expect(page.getByRole("link", { name: /source.example.test/ })).toBeVisible();
    await expect(page.locator(".sidebar")).toHaveCSS("display", "none");
    await expect(page.locator(".topbar")).toHaveCSS("display", "none");
    await expect(page.locator(".refresh-source")).toHaveCSS("display", "none");
  });

  test("BR-36/37: persisted recipes stay available after network loss and the app makes local retention explicit", async ({ page, context }) => {
    await page.goto("/");
    await page.evaluate(async () => { await navigator.serviceWorker?.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true);
    await createRecipe(page, { title: "Offline soup", notes: "Works offline.", source: "https://offline-source.example.test/soup" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("button", { name: /Offline soup/ })).toBeVisible();
    await expect(page.getByText(/Clearing browser data can remove recipes/)).toBeVisible();
    await page.getByRole("button", { name: /Offline soup/ }).click();
    await expect(page.getByText("Works offline.")).toBeVisible();
    await expect(page.getByRole("link", { name: /offline-source.example.test/ })).toBeVisible();
  });

  test("BR-38/39/40: no account, ads, analytics, or automatic public sharing are introduced", async ({ page }) => {
    const externalRequests: string[] = [];
    page.on("request", (request) => {
      if (!request.url().startsWith("http://127.0.0.1:4173")) externalRequests.push(request.url());
    });
    await page.goto("/");
    await expect(page.getByText("STORED ON THIS DEVICE")).toBeVisible();
    await expect(page.getByText(/No account, no ads/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Publish|Share publicly|Sign in|Create account|Meal plan|Grocery/ })).toHaveCount(0);
    expect(externalRequests).toEqual([]);
  });

  test("BR-41/42: deletion needs confirmation and backup export/restore is portable and duplicate-safe", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Backup soup", source: "https://backup.example.test/soup", notes: "Saved note", tags: ["portable"] });
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export library" }).click();
    const download = await downloadPromise;
    const path = await download.path();
    expect(path).toBeTruthy();
    const backup = JSON.parse(await readFile(path!, "utf8"));
    expect(backup.format).toBe("sunday-recipe-library");
    expect(backup.recipes[0]).toMatchObject({ title: "Backup soup", notes: "Saved note", tags: ["portable"], sourceUrl: "https://backup.example.test/soup" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete recipe" }).click();
    await expect(page.getByText("Your recipe box is ready.")).toBeVisible();
    await page.getByRole("button", { name: "Restore from backup" }).click();
    await page.locator('input[type="file"][accept="application/json,.json"]').setInputFiles({
      name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
    });
    await expect(page.getByRole("button", { name: /Backup soup/ })).toBeVisible();
    expect(await recipeRecords(page)).toHaveLength(1);
    await page.getByRole("button", { name: /Backup soup/ }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("TITLE").fill("Edited after restore");
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: "Restore from backup" }).click();
    await page.locator('input[type="file"][accept="application/json,.json"]').setInputFiles({
      name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
    });
    expect(await recipeRecords(page)).toHaveLength(1);
    expect((await recipeRecords(page))[0].title).toBe("Edited after restore");
  });

  test("BR-43: malformed or unsafe backups are rejected without replacing local records", async ({ page }) => {
    await page.goto("/");
    await createRecipe(page, { title: "Keep me" });
    await page.getByRole("button", { name: /Back to recipes/ }).click();
    await page.getByRole("button", { name: "Restore from backup" }).click();
    await page.locator('input[type="file"][accept="application/json,.json"]').setInputFiles({
      name: "unsafe.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ format: "sunday-recipe-library", recipes: [{
        id: "attack", title: "Unsafe", ingredients: [], instructions: [], tags: [],
        status: "saved", sourceUrl: "javascript:alert(1)",
      }] })),
    });
    await expect(page.getByText(/Only public http:\/\/ and https:\/\//)).toBeVisible();
    expect((await recipeRecords(page))[0]).toMatchObject({ title: "Keep me" });
  });

  test("BR-44/45: storage failures are reported and the UI does not falsely claim a save", async ({ page }) => {
    await page.addInitScript(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function () {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      };
      Object.defineProperty(window, "__restoreIdbPut", { value: () => { IDBObjectStore.prototype.put = original; } });
    });
    await page.goto("/");
    await startManual(page);
    await page.getByLabel("TITLE").fill("Storage failure");
    await page.getByRole("button", { name: "Save to my recipes" }).click();
    await expect(page.getByText(/Quota exceeded|Could not save/)).toBeVisible();
    expect(await recipeRecords(page)).toHaveLength(0);
    await expect(page.getByText(/ready offline/)).toHaveCount(0);
  });

  test("BR-46/47: import claims remain qualified and no health, safety, rights, or monetization claims are made", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText(/works on every website|allergen-free|medically safe|nutrition verified|professionally reviewed/i)).toHaveCount(0);
    await page.getByRole("button", { name: /Import a recipe/ }).click();
    await expect(page.getByRole("button", { name: /Use a recipe link instead/ })).toBeVisible();
    await expect(page.getByText(/free API key is for personal\/testing use/)).toBeVisible();
    await expect(page.getByText(/subscription|upgrade|sponsored recipe|paywall/i)).toHaveCount(0);
  });
});

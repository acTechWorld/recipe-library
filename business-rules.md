# Recipe Library — Business Rules

**Status:** Initial product specification  
**Working product:** An ad-free way to import recipes from the web, keep a personal recipe library, and use saved recipes without the original page clutter.

This document defines proposed MVP rules for product behavior. It is not a legal opinion or a technical architecture. Rules marked **Decision to validate** are product assumptions that should be tested before they become permanent commitments.

## 1. Product goals and boundaries

### Goals

- Get a cook from a recipe link to usable ingredients and instructions quickly.
- Preserve recipes in a personal library so they remain findable if the source page changes or disappears.
- Keep the cooking view readable, fast, and free of ads and unrelated promotional content.
- Make imported information reviewable and editable rather than silently “correcting” it.

### MVP scope

- Import a public recipe webpage from a URL or the device share flow.
- Show an import preview and let the user correct it before saving.
- Save, edit, search, organize, scale, print, and delete recipes.
- Keep saved recipes available offline on the device.
- Allow a manual recipe to be created when a webpage cannot be parsed.

### Not in MVP

- AI-generated or AI-rewritten recipes.
- Meal planning, grocery ordering, nutrition or health claims.
- Public recipe publishing, social feeds, comments, or family collaboration.
- Automatic cross-device sync or required user accounts.
- Guaranteeing support for every recipe website.
- Reproducing a publisher’s full article, comments, or media gallery.

## 2. Recipe record and ownership

Each saved recipe has:

- A stable internal ID.
- Title.
- Ingredients, in source order and grouped into sections when available.
- Instructions, in source order and grouped into sections when available.
- Original serving/yield value when available.
- Optional prep time, cook time, total time, description, cuisine, category, tags, and user notes.
- Source URL, source site name, and source author when available.
- Import and last-edited timestamps.
- An import state: `draft`, `saved`, or `archived`.

Rules:

1. A recipe belongs to the local user who created or imported it. Recipes are private by default.
2. A recipe is **ready to cook** when it has a title, at least one ingredient, and at least one instruction. Incomplete recipes may still be saved as drafts.
3. User edits and notes are user-owned data and must not be discarded by a later import or source refresh.
4. A source URL is retained for attribution and for opening the original page. It is not required for manually created recipes.
5. Original source text must be distinguishable from user-added notes and edits.

## 3. Import rules

### Accepted input

- Accept `http` and `https` recipe-page URLs.
- Ignore URL fragments and known analytics/tracking parameters when checking duplicates; do not remove query parameters that may identify the actual recipe.
- Reject unsupported schemes, malformed URLs, and URLs that resolve to local/private network addresses if a server-side fetcher is used.
- A share/import action must make the submitted URL visible to the user before it is fetched.

### Extraction order

1. Parse structured recipe data exposed by the page, such as Schema.org `Recipe` JSON-LD or microdata.
2. Use a known site-specific parser only when it has an explicit, tested mapping.
3. If extraction is incomplete or unsupported, show the fields that were found and offer manual entry. Do not invent missing ingredients, quantities, times, or instructions.

### Preview and confirmation

- Never silently add an imported recipe to the saved library.
- Before saving, show the extracted title, ingredients, instructions, serving count, source, and any missing required fields.
- Clearly identify incomplete or uncertain fields and let the user edit them.
- Fetch or parse failure must not create a blank or fabricated recipe. Preserve the URL so the user can retry or enter the recipe manually.
- A network failure must leave existing saved recipes unchanged.

### Import fidelity

- Preserve ingredient order, instruction order, section headings, source measurements, and wording as extracted.
- Do not silently convert units, remove ingredients, rewrite instructions, or infer dietary/allergen properties.
- If a source field is ambiguous or malformed, retain its text and mark it for review rather than guessing.
- Recipe images are optional. The MVP should retain an image reference or user-selected image only; it must not copy publisher images into a public library without rights.

## 4. Duplicates and re-imports

- A repeated import of the same normalized canonical URL must be detected before saving.
- If the existing recipe has no user edits, offer to open it or replace it with the newly extracted version.
- If the existing recipe has user edits, never overwrite them automatically. Offer to keep the existing recipe, save a separate copy, or compare the new import before applying selected fields.
- Different URLs that appear to contain the same recipe may be suggested as possible duplicates based on title and ingredients, but must not be merged automatically.
- Deleting a recipe and importing its URL again creates a new recipe record.

## 5. Editing and source refresh

- Users can edit all recipe fields, including ingredients, steps, servings, tags, and notes.
- Edits are saved explicitly or through a clearly indicated autosave; the interface must indicate unsaved changes.
- Opening the source page must not replace the saved copy.
- A future “refresh from source” feature must preview differences and require confirmation. It may update only fields the user chooses.
- If the original source is unavailable, the saved copy remains usable and the source URL remains visible.

## 6. Ingredient scaling

- Scaling is available only when the original serving/yield value is numeric and positive.
- The scale factor is `requested servings / original servings`.
- Scale numeric ingredient quantities and both endpoints of numeric ranges.
- Leave qualitative quantities such as “to taste,” “a pinch,” or “as needed” unchanged.
- Preserve the original unit. Do not automatically convert between volume, weight, or regional measurement systems in the MVP.
- Do not scale ingredient names, instructions, oven temperatures, or cooking times.
- If a quantity cannot be parsed safely, leave it unchanged and indicate that it was not scaled.
- The user can return to the original serving count at any time. Scaling must not overwrite the stored original quantities.

## 7. Search and organization

- Users can search title, ingredients, instructions, source name, tags, and personal notes.
- Search must include user-edited content and must not depend on the source website being online.
- Users can create, rename, and remove their own tags or categories.
- Removing a tag must not delete recipes carrying that tag.
- Sorting and filters must not change recipe data.
- Archived recipes remain searchable when the user includes archived items; archiving is reversible.

## 8. Cooking, printing, and offline behavior

- The cooking view prioritizes ingredients and instructions, with minimal navigation and no ads.
- A user can check off ingredients and steps for the current cooking session. Session checkmarks do not alter the saved recipe.
- Print output contains the recipe title, source attribution, serving count, ingredients, and instructions; it omits app navigation and unrelated UI.
- Once saved, recipe text and user notes are available offline. Importing or refreshing a URL requires network access.
- The app must not imply that a recipe is offline-ready until the required content has been stored successfully.

## 9. Privacy, security, and content handling

- MVP data is stored on the user’s device; no account is required.
- Do not send saved recipes, notes, or browsing history to analytics or advertising services.
- Any future analytics must be optional, disclosed, and avoid collecting recipe contents or source URLs unless strictly needed and separately consented to.
- If a server fetches URLs, block localhost and private-network destinations, validate every redirect, limit response size and time, and accept only supported content types.
- Do not execute scripts from imported pages or render their HTML as trusted application UI.
- Recipes are not automatically public. Sharing/export is a user-initiated action.
- Do not assume extracted recipe content, descriptions, or images are free of rights. Keep attribution and source links; do not republish another publisher’s full page or image gallery.
- Before enabling public sharing or monetization, review applicable copyright, site terms, privacy, and consumer-protection requirements.

## 10. Deletion, export, and recovery

- Deleting a recipe requires a clear user action and confirmation when deletion is irreversible.
- The user can export their library in a documented portable format. Export must include recipe text, user edits, notes, tags, and source attribution.
- Importing a backup must detect duplicates and must not silently overwrite user-edited recipes.
- Storage errors must be reported without claiming a recipe was saved when the transaction failed.
- MVP retention is local to the device; uninstalling or clearing browser/app data may remove recipes. Make this limitation clear and encourage export before device changes.

## 11. Monetization and product trust

- No ads, sponsored recipe placements, or injected promotional content in the MVP.
- Do not claim an import will work on every website.
- Do not claim recipes are medically safe, allergen-free, nutritionally verified, or professionally reviewed.
- Subscription, one-time purchase, or cloud-sync pricing is undecided and requires validation. Do not put imported recipes behind an unexpected paywall.

## 12. Acceptance criteria

The MVP is ready for user testing when:

1. A supported recipe URL produces a reviewable preview with source attribution.
2. Missing or unsupported recipe data is reported honestly; no content is fabricated.
3. The user can correct the import and save it as a private recipe.
4. A duplicate URL is detected without overwriting an edited recipe.
5. Saved recipes can be searched and opened with the source website offline.
6. Scaling changes supported quantities while preserving originals and unparseable text.
7. Print output contains the usable recipe and attribution without app clutter.
8. Users can edit, archive, delete, and export their own recipes.
9. Import, storage, and network failures leave existing recipes intact and provide a clear recovery path.

## 13. Assumptions to validate

- Users want a saved personal library in addition to a clean one-time recipe view.
- Reliable URL import matters more than AI rewriting or recommendations.
- Offline access, saved notes, and search are meaningful differentiators from browser print view.
- Users will trust an ad-free tool more if imported content remains private and editable.
- The app can earn adoption despite existing cleaners, browser extensions, and recipe managers.

# Sunday Recipe Library

A local-first recipe library PWA: import supported recipe metadata from a link, review and edit it, and keep the saved copy searchable and available offline.

## Run locally

Requires Node.js 20+ and npm.

```sh
npm install
npm run dev
```

Create a production build with `npm run build`, then serve it with `npm run preview`.

## Tailscale

On the configured Mac mini, run `npm run serve:tailscale`. This builds the app,
adds a Tailscale Serve route at
[`https://mac-mini-de-antoine.tail6086c9.ts.net/recipes/`](https://mac-mini-de-antoine.tail6086c9.ts.net/recipes/),
and starts the production preview on `127.0.0.1:5175`. Keep the command running
while using the app. The URL is tailnet-only; devices must be connected to the
same Tailscale network. This adds the `/recipes` route without replacing the
existing root or `/inbox` routes.

## Android app

Sunday is wrapped as a Trusted Web Activity. On Android, connect to the same
Tailscale network, then [download and install the Sunday APK](https://mac-mini-de-antoine.tail6086c9.ts.net/recipes/sunday-recipe-library.apk).
The app page also has an **Android app** download link.

Build a fresh private debug APK with `npm run android:debug`; it needs JDK 17
and the Android SDK. This debug-signed package is for private testing, not the
Play Store.

## Integration tests

Install Playwright’s Chromium runtime once with `npx playwright install chromium`, then run:

```sh
npm run test:e2e
```

The command type-checks the integration tests, builds the PWA, and runs the browser suite against the production preview. See [`tests/TRACEABILITY.md`](./tests/TRACEABILITY.md) for the business-rule-to-test map.

## MVP features

- Recipe import preview from a pasted link or device share target, using Schema.org JSON-LD or microdata when the source allows browser access.
- User-initiated search of TheMealDB and Wikibooks Cookbook, with editable previews, local save, and provider/source attribution.
- Manual recipe entry and editing, including source attribution, notes, tags, servings, times, and an optional locally stored background image.
- Local IndexedDB storage by default; optional Google sign-in enables private
  Firebase sync across your devices.
- Search across titles, ingredients, instructions, sources, tags, descriptions, and notes.
- Archive/restore, duplicate URL checks, serving scaling, cooking checkmarks, print view, and JSON backup/restore.
- App-shell caching for offline reopening; saved recipe text remains in IndexedDB on the device.
- Light and dark themes, with the choice saved locally on this device.

## Import and data limitations

The app fetches links directly from the browser and does not run a server-side proxy. Many sites block browser imports with CORS, and some sites do not publish structured recipe metadata. In either case, Sunday preserves the entered source link and offers manual entry; it does not invent recipe fields. This is not a guarantee that every website can be imported.

Catalog search is the default recipe-add flow; one search checks both TheMealDB and Wikibooks Cookbook. Select a result to preview it, then explicitly save it as-is or review and edit it first. Source attribution is retained with each saved recipe. Pasted links and manual entry remain available. Catalogs are contacted only after the user starts a search. TheMealDB's free key is for personal/testing projects; check [its current API terms](https://www.themealdb.com/terms_of_use.php) before public distribution. Wikibooks Cookbook content is generally CC BY-SA, but page licensing can vary; the app links back to each page so users can review its terms and attribution.

When signed out, recipes and backups stay local unless the user explicitly
exports a backup. When Google sign-in and Firebase are configured, saved recipes
and optional background images sync to the owner's Firebase account. Browser
storage can still be cleared, so export a backup before clearing site data.

Backups are UTF-8 JSON with a top-level `format: "sunday-recipe-library"`, `version: 1`, `exportedAt` timestamp, and a `recipes` array. Each recipe record includes its ID/status/timestamps, recipe fields, notes/tags, attribution, optional local background image, and (when available) the original imported source snapshot. Restore validates records and source URLs, skips duplicate IDs/normalized URLs, and never overwrites records already in the local library.

There is no server-side fetcher, public recipe publishing, or monetization in this MVP. Browser imports may fail due to site CORS rules. Review source-site terms, copyright, privacy, and consumer-protection requirements before adding public sharing, republishing content, or monetization.

## Product rules

See [`business-rules.md`](./business-rules.md) for the product behavior and acceptance criteria.

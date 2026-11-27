# Business-rule integration test traceability

Run `npm run test:e2e` (requires Node.js 20+, npm, and Playwright Chromium). The suite builds the production PWA, serves it locally, and exercises the real React UI, browser IndexedDB, service worker, import flow, and print styles. Source pages are intercepted locally in the browser tests.

| Business-rule area | Integration coverage |
| --- | --- |
| Product goals, URL/share review workflow, local/private ownership, stable recipe records, readiness/drafts, source snapshots | BR-1/2/3/4/5/6/7 |
| Structured extraction and manual fallback | BR-8/9/10 |
| URL validation and honest failures | BR-9/10/11/12/13 |
| Confirm-before-save, attribution, no script execution, source fidelity | BR-1/2/3/4/5/6/7 |
| URL normalization and meaningful query identity | BR-14/15 |
| Default catalog discovery, TheMealDB and Wikibooks search/import, field mapping, preview-before-save, and attribution | Catalog integration tests |
| Duplicate open/keep/compare/selected updates/separate-copy design and user-data preservation | BR-16/17 |
| Similar-title suggestion without automatic merge | BR-18 |
| Delete confirmation and re-import after deletion | BR-19 |
| Unsaved-change warning and source link non-destructive behavior | BR-20/21 |
| Source refresh preview and selected-field updates | BR-16/17 |
| Scaling eligibility, fractions/ranges/qualitative values, original preservation | BR-22/23/24/25/26/27 |
| Search across saved fields, tags/categories, rename/removal, sorting | BR-28/29/30/31 |
| Archive search/filter/reversibility | BR-32 |
| Session-only checkmarks and print output | BR-33/34/35 |
| Offline app and local-data retention disclosure | BR-36/37 |
| No account, ads, telemetry, or automatic publishing | BR-38/39/40 |
| Confirmed deletion, portable export, duplicate-safe restore, malicious backup rejection | BR-41/42/43 |
| Storage error reporting without false save state | BR-44/45 |
| Qualified product claims and no medical/monetization claims | BR-46/47 |

The future-only items in “Not in MVP” (AI rewriting, meal planning, grocery ordering, public publishing/social features, accounts/sync, and full-page/article/media reproduction) are covered by a negative surface-area check in BR-38/39/40 and BR-46/47 rather than being implemented.


# Cadence

Cadence is a browser based planner for daily plans, completed work, notes, and project progress. This public source export contains the application code and one fabricated schema-v11 import example. The example uses synthetic IDs, dates, and text; it contains no user records or workspace bindings.

## Local development

Use Node.js 20 or newer:

```powershell
node scripts/dev.mjs
```

Open http://127.0.0.1:8138/. The app stores local records in this browser's IndexedDB. It does not seed sample records. Local development is isolated from WorkBuddy cloud data.

## Build

Build an offline, local only single file:

```powershell
node scripts/build.mjs --local
```

The result is `dist/local.html`; `dist/` is ignored. It embeds the app assets and forces local storage mode.

## WorkBuddy cloud adapter

The source retains a generic WorkBuddy database adapter. It has no account or database bindings. To build a cloud candidate for your own workspace:

1. Copy `workbuddy.local.example.json` to `workbuddy.local.json`.
2. Replace each placeholder with a database ID from your own WorkBuddy workspace.
3. Run `node scripts/build.mjs --cloud` in the supported WorkBuddy build environment.

`workbuddy.local.json` and all `dist/` outputs are ignored. Do not commit them: they may contain private workspace identifiers. The cloud build embeds those IDs in a local candidate; review platform requirements and test only with your own workspace before deployment. Schema compatibility is checked by the adapter at runtime through the WorkBuddy SDK.

## Public contents

The repository allowlist contains the app shell, source modules, generic build/dev scripts, placeholder cloud configuration, and `data/example-schema-v11.json`. It excludes workspace configuration, exports, logs, screenshots, diagnostics, tests, and project history. Unlisted paths remain ignored by default.

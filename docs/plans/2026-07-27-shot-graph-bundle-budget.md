# Shot-graph bundle budget, and whether a lighter chart library is worth it

Closes the third acceptance criterion of #38 ("follow-up decision recorded on
whether a lighter chart lib is worth it"). The budget guard itself ships in
`scripts/bundle-size.ts`.

## What the bundle weighs

Measured 2026-07-27 on `packages/shot-graph/dist/app.html` at recharts 3.10.1,
`@modelcontextprotocol/ext-apps` 1.7.5, React 19.2.8:

| | Raw | Gzip |
| --- | --- | --- |
| `app.html` (single file, everything inlined) | 1,047,652 B | 279,233 B |

The weight is dependencies, not build settings — the app already builds
production React, minified, with tree-shaken named recharts imports.

(That headline is the figure the decision below was made on, and it is no longer
current — see **Re-measured 2026-08-09**.)

To find out where it goes, three throwaway entry points were bundled in
isolation (`bun build --minify --define process.env.NODE_ENV="production"`),
each importing exactly what the app imports:

| Isolated entry | Raw | Gzip |
| --- | --- | --- |
| `react` + `react-dom/client` | 185,336 B | 59,010 B |
| the 10 recharts components `ShotGraph.tsx` uses (incl. React) | 432,699 B | 127,192 B |
| `@modelcontextprotocol/ext-apps/react` (incl. React) | 429,982 B | 103,283 B |

Subtracting the shared React floor gives a rough split:

- **recharts — ~247 KB raw / ~68 KB gzip.** It drags `@reduxjs/toolkit`,
  `react-redux`, `reselect`, `immer`, `es-toolkit`, `victory-vendor` (the d3
  scale/shape family), `decimal.js-light` and `eventemitter3`.
- **ext-apps and the MCP SDK — ~245 KB raw / ~44 KB gzip**, and it pulls **zod**
  in at runtime. The app's only direct SDK import is `import { type
  CallToolResult }`, a type-only import that erases at build time; zod arrives
  underneath `@modelcontextprotocol/ext-apps/react`, not from anything this repo
  writes.
- **React itself — ~185 KB raw / ~59 KB gzip.** Not negotiable.

Treat the isolated figures as order-of-magnitude: they come from bun's bundler
rather than the vite/rollup pipeline that builds the real artifact, and
single-file inlining inflates the raw total further. The ranking is what matters
and the ranking is stable.

## Re-measured 2026-08-09

| | Raw | Gzip |
| --- | --- | --- |
| `app.html`, before the pressure-against-flow view | 984,769 B | 262,059 B |
| `app.html`, with it | 988,997 B | 263,225 B |

Still recharts 3.10.1, so the ~63 kB the bundle lost since July came from
dependency patches under it and not from anything decided here. The split above
is left as measured on the day rather than restated, because it is what the
decision was made on; what changed is the headline, and the guard's comment now
carries the new number.

The **+4,228 B raw / +1,166 B gzip** in the second row is the whole cost of
`PressureFlowPlot.tsx` (#144), which is the argument for it being a `Line` on a
numeric axis rather than a `Scatter`: `ComposedChart`, `Line`, `XAxis` and
`YAxis` are already in the bundle, where adding `Scatter` measured +12.4 kB raw
/ +3.0 kB gzip — three times the entire feature, for a chart type that would
also have discarded the time ordering the plot exists to show.

## Re-measured 2026-12-01: zod trimmed (#255)

| | Raw | Gzip |
| --- | --- | --- |
| `app.html`, before | 1,127,462 B | 302,801 B |
| `app.html`, with `extAppsZodShim` | 835,796 B | 238,308 B |

Gzip is the budget script's own `Bun.gzipSync`. The drop is −25.9% raw and
−21.3% gzip, with no change to what the app does.

The split comes from a sourcemap of the minified JavaScript. The app was built
with the same plugins, but without single-file inlining, so the map survives:

| Package | Before | After |
| --- | --- | --- |
| zod | 335,813 B (165,925 B of it locales) | 92,342 B |
| recharts (the package alone) | 263,896 B | 263,798 B |
| All JavaScript | 1,070,084 B | 807,788 B |

zod was the largest package in the bundle, ahead of recharts. One line in
ext-apps 1.7.5 caused it. To list a tool the app registers, when the tool's
schema cannot convert itself, ext-apps runs `await import("zod/v4")` and calls
`toJSONSchema`. This app registers no tools, so the line never runs. But a
dynamic import needs the whole module namespace, and the single-file build
inlines it, so nothing in zod could be tree-shaken.
`extAppsZodShim` in `packages/vite-config/mcp-app.ts` sends that one import to a
module that exports `toJSONSchema` alone. The rest of zod tree-shakes as usual.
Its test builds the real ext-apps, checks that the conversion still works, and
fails when ext-apps stops importing zod dynamically.

Condition 2 below did not happen as written. ext-apps still loads zod at run
time: 92,342 B of it stays, for the message schemas that ext-apps and the MCP
SDK build. Its effect did happen: recharts is now the largest package in the
bundle. #255 kept recharts on purpose and did not re-open the decision. Whether
that effect alone should re-open it is an open question. Until then the
decision below stands as made on the July split, including its "~44 KB of
zod". Read it as the record of that day, not as the current split. The budget
moved down with the bundle, to 920,000 / 262,000 B, so condition 1 is still a
live tripwire.

## Decision: keep recharts, hold the budget

**Not worth it now.** The premise behind "evaluate a lighter chart layer" was
that recharts dominates the bundle. It does not — it is roughly one third of it,
and the MCP transport layer costs about the same. A chart-library swap is a full
rewrite of `ShotGraph.tsx`, `ChartTooltip.tsx`, `ChartLegend.tsx` and
`annotations.tsx` (composed chart, dual axes, reference lines, responsive
container, custom tooltip and legend), and it would buy back at most ~68 KB
gzip while the app still shipped ~44 KB of zod it never calls.

That trade is not worth a rewrite of the only user-facing UI in the project,
especially while the budget has ~10% headroom and nothing is regressing.

## What would change the decision

Revisit if any of these becomes true:

1. **recharts crosses the budget on its own.** `scripts/bundle-size.ts` is the
   tripwire; a breach is a review conversation, not a silent bump.
2. **ext-apps drops its runtime zod dependency.** That removes the largest
   non-chart chunk and makes recharts genuinely dominant, which is the world the
   original issue assumed.
3. **Render latency becomes a real complaint.** The resource body is re-sent on
   every render, so bundle size is a per-render cost, not a one-off download —
   if a host makes that visible, the calculus changes.

Cheaper things to try before a library swap, in order: check whether ext-apps
exposes a slimmer entry point than `/react`; check whether recharts 3.x ships an
ESM-only build that drops `victory-vendor`; and confirm nothing re-introduces a
namespace `import * as` from recharts, which would defeat tree-shaking outright.

## Budget policy

`scripts/bundle-size.ts` asserts both raw and gzip ceilings, set with ~10%
headroom over the measured size — loose enough that dependency patches do not
trip it, tight enough that a new transitive chart or state library does. CI runs
it with `--strict` after explicitly building shot-graph, and prints the table
into the job summary.

Raising a budget is a deliberate one-line diff with a note saying why. That is
the entire mechanism, and it is the point.

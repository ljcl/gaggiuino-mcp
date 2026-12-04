# Design tokens and theming

These are the rules for `packages/design-system/`. A story in
`packages/shot-graph` measures the chart palette, and `SERIES_DASH` in that
package is half of the contract below.

`packages/design-system/src/tokens.css` is the **single source of truth** for token
values. Nothing restates them: `src/tokens.ts` parses the stylesheet (`?raw`) into
`DESIGN_TOKENS` / `TOKEN_GROUPS`, and the Colors and Token Reference stories render
from that, so the docs cannot drift from what ships. There is deliberately no
`COLORS`/`CHART_COLORS` constant object — that would be a hand-synced third
copy. `shot-graph/src/constants.ts` references the tokens as `var(--chart-*)`
strings, which is the one indirection that stays.

Dark mode is keyed on **`[data-theme="dark"]`**, the attribute
`@modelcontextprotocol/ext-apps` sets on `documentElement` (`applyDocumentTheme`,
called by `useHostStyles` with `hostContext.theme`). It is not a `.dark` class —
nothing in the stack applies one, so a `.dark`-keyed palette is dead code in
every real host.

`hostContext.theme` is optional, so a second copy of the dark block lives under
`@media (prefers-color-scheme: dark)` on `:root:not([data-theme="light"])` for hosts
that never send a theme. CSS cannot share one block between a selector and a media
query, so those two blocks are hand-duplicated — `assertDarkRulesAgree()` fails the
Token Reference story if they drift, naming the offending token.

Two gates run as Storybook `play` functions in `bun run test:stories`, because what they
assert is what the *browser* resolves a token to — design-system's own `vitest run` covers
the palette maths and nothing that needs a DOM (see "Test coverage" in the root
`AGENTS.md`):

- **Token Reference** asserts the dark blocks agree, that every dark override exists
  in `:root`, and that the table renders a row per token.
- **Colors** (`Light` and `Dark`) asserts the *browser* resolves every token to the
  value the stylesheet declares for that theme. This is the regression test for the
  dead-selector bug: point the dark block at anything the host does not set and the
  `Dark` story fails with the computed light value.

The Storybook decorator in `apps/storybook/.storybook/preview.tsx` sets `data-theme`
and `color-scheme` on `documentElement`, mirroring `applyDocumentTheme`. Do not
reintroduce a wrapper element — a hand-applied class makes dark stories pass while
every real host renders light.

`packages/design-system`'s `tsconfig.json` includes `stories` as well as `src` — the parser in
`tokens.ts` and the stories that consume it are both type-checked in CI. It also has a
`test` script (`color.test.ts`), but no `test:coverage`.

## The chart palette contract

`--chart-*` carries an accessibility contract that a plain colour edit can silently
break, so it is measured rather than asserted in a comment. `packages/design-system/src/color.ts`
provides the maths (WCAG contrast, Machado 2009 CVD simulation, CIEDE2000) — itself asserted
against published reference values by `color.test.ts`, since a threshold check cannot tell a
correct number from a plausible wrong one — and the **Shot Graph/Chart accessibility** story
(`Light` and `Dark`) enforces two rules against what the *browser* resolves, so a host
overriding `--chart-*` is measured too:

1. Every stroke clears **3:1** against `--color-background-primary` (WCAG 1.4.11).
2. Every pair of strokes from *different* metrics is separable, either by colour under
   a protan **and** deutan simulation (≥17 ΔE00) or by a different dash pattern. Goal
   lines are exempt against their own metric — resembling it is the point.

**Colour alone cannot carry the series, and the second rule is not negotiable because
of it.** Under protan/deutan the palette collapses to roughly two hue poles plus
lightness; measured, `--chart-flow` and `--chart-weight-flow` land ~3 ΔE00 apart once
simulated, and a search over the full sRGB gamut only beats that by pushing one series
to a near-black navy. Pattern is what actually separates that pair, which makes
`SERIES_DASH` in `shot-graph/src/constants.ts` load-bearing rather than stylistic. That
file is the single home for the whole `strokeDasharray` vocabulary — series, goal lines,
comparison overlays, and chart furniture — because separate concerns kept laying claim
to it.

**The story's stroke list is derived from `SERIES`, not restated.** That matters most
for the comparison overlay: a comparison stroke carries its metric's colour, so the only
thing separating `weightFlowCmp` from `pumpFlowCmp` is the dash `comparisonDash` builds
for it — one long dash, then the metric's own rhythm. Deriving the pattern rather than
picking one flat comparison dash is what keeps the contract satisfiable; a single shared
pattern would put that pair back on the same dash *and* ~3 ΔE00 apart. Hand-listing the
strokes is how a new series ships unmeasured.

Two comparison strokes do share a dash — `pressureCmp` and `pumpFlowCmp`, both derived
from solid primaries. They are the pair whose colours are furthest apart, so rule 2 is
satisfied by colour. That is the contract working, not a gap in it.

Gating is on protan and deutan only. Tritanopia is ~0.01% of people and every blue/green
pairing collapses under it, so including it would reject any palette using both; the
story still renders the simulated swatches for review.

The legend draws each series' dash in its swatch. That is the encoding's key — drop it
and a viewer who cannot separate two series by hue has no way to read the chart.

## The ruler is asserted, not just the readings

`color.test.ts` checks the maths the chart palette gate depends on, because a gate that
compares numbers against a threshold cannot notice that the numbers are wrong. Two of its
groups are worth not weakening:

- **`deltaE2000Lab` is asserted against the Sharma, Wu & Dalal (2005) reference set.** That set
  is published as *Lab* pairs and reaches values no sRGB colour can produce, which is why
  `deltaE2000` was split into an sRGB entry point and the Lab formula underneath — the
  reference data cannot reach the branches any other way. Those branches are the point: dropping
  the mean-hue wraparound, flipping the `rT` sign, or dropping the `G` factor each leave the
  formula returning plausible numbers, and each is caught by a different subset of the pairs.
- **`simulateCvd` is pinned to where the three sRGB primaries land**, not only to grey
  invariance. A *transposed row* — the failure #81 names — permutes coefficients whose sum is
  unchanged, so greys still map to themselves and the swatch table still looks fine. Six
  expected triples pin all eighteen coefficients in their correct positions. The projection
  test (simulating an already-simulated colour is a no-op) is the principled statement of the
  same property, but it is a ΔE00 tolerance rather than an equality, because gamut clamping
  makes it inexact — it misses a transposed *blue* row that the primary pin catches.

Every assertion above was verified to fail for the right reason by mutating the implementation
before landing. If you change the palette maths and a reference value fails, the reference value
is not the thing to edit.

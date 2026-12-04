# MCP App (Shot Graph)

These are the rules for `packages/shot-graph/`. Read these files too:

- [`packages/ui/AGENTS.md`](../ui/AGENTS.md), for the app shell this app is
  built on. Its rules cover `ShotGraphApp.tsx` too: the error boundary, the
  focus hand-off, and a card that is never blank or stuck.
- [`packages/design-system/AGENTS.md`](../design-system/AGENTS.md) "The chart
  palette contract", before you change a series colour or dash (`SERIES_DASH`
  in `src/constants.ts`).
- [`.claude/rules/server/shot-analysis.md`](../../.claude/rules/server/shot-analysis.md),
  before you change `collapse.ts`, `pairing.ts`, `firstDrip.ts` or
  `scaling.ts`. The server runs them too, and the root "Docker" section says
  what each one may import.
- [`.claude/rules/storybook.md`](../../.claude/rules/storybook.md), before you
  change a story. It also says how the stories of this app run against a fake
  host.

https://modelcontextprotocol.io/docs/extensions/apps

The `view_shot_graph` tool renders an interactive Recharts chart in MCP-compatible hosts.

- Uses `@modelcontextprotocol/ext-apps` SDK with React hooks (`useApp`, `useHostStyles`)
- Bundled as single HTML file via `vite-plugin-singlefile` (~840 kB)
- Served as MCP resource at `ui://shot-graph/app.html`
- Calls `get_shot_raw_json` (app-only visibility) to fetch data after render
- The tool's text never claims the chart was rendered. The chart is a `ui://`
  resource the host may not display, and "rendered above" had the model point
  a user of a host without MCP Apps at a chart that was not there. The request
  envelope does carry the host's declared UI capability
  (`io.modelcontextprotocol/clientCapabilities` → `extensions`
  → `io.modelcontextprotocol/ui`), but gating the wording on it waits on
  evidence of which hosts declare it — a host that renders without declaring
  would be told nothing was drawn. `tools/list` never varies by client.
- Supports shot comparison overlay; "Compare previous" calls
  `get_previous_shot_json`, which resolves the real previous id server-side
  rather than subtracting one from the current one
- A comparison the host asked for (`compare_shot_id`) shows "Loading..." in the
  header while it loads, as "Compare previous" does. Dismissing it is not
  one-way: the header then offers "Compare #N", which shows it again without a
  fetch. If the user dismisses a comparison of their own while the host is
  still answering its context update, the app does not ask the model to compare.
- "Compare previous" then asks the model to compare the two shots, and the
  numbers reach the model only through the model context. A host may hold a
  context update until the next user message, and the compare message is that
  message. So the app sends the comparison's context with
  `useModelContextSync`'s `flush`, waits for the host to answer, and only then
  sends the message. The debounced sync cannot do this: its timer fires after
  the message has gone.
  `flush` records what it sent, so the sync does not send it again, and it
  never rejects, so a refused update does not stop the message.
  `CompareWaitsForContext` holds the host's answer and pins the order. The
  summary describes the view on screen when the shot arrives, not when the
  user clicked: the lookup can take seconds, and the user can switch the view
  meanwhile. `SwitchViewDuringCompare` pins it.
- Fits the window in fullscreen. `AppShell`'s card is then one viewport tall
  and a flex column, and both views take the height the header leaves. The
  chart's ratio is CSS `aspect-ratio`, not recharts' `aspect`: `aspect` sizes
  from the width alone, and at 1280×720 it put the legend, the only series
  toggles, below the window. The `InAppShellFullscreen` stories pin it.

## The series registry

`SERIES` in `shot-graph/src/constants.ts` describes every stroke the chart can draw
— data key, metric, label, unit, colour, dash, axis, and `isComparison` — and
`ShotGraph.tsx` renders from it rather than from ten hand-written `<Line>` blocks.

It exists so that nothing identifies a comparison series by parsing its *display
name* — the alternative is a `"(cmp)"` substring matched independently by the
tooltip (to filter them out), the chart (to fade them), and the legend (spelling
the suffix out four times over). The suffix is only ever a label; nothing parses
it, and `SERIES_BY_KEY` is how a recharts tooltip payload entry finds out what
it is.

Two consequences worth keeping:

- **Areas and goal lines declare `tooltipType="none"`.** That is what lets the tooltip
  key off `dataKey` instead of sniffing names for "Area"/"Goal" — they never reach the
  payload at all.
- **Series set `isAnimationActive={false}`.** Recharts animates a line by rewriting
  `stroke-dasharray` every frame, and when the line already carries a dash it tiles the
  pattern across the whole path to do it: a 1800px path dashed `"1 3"` becomes a
  ~900-entry attribute string, rebuilt per frame, per line. It also means the rendered
  attribute never equals the declared pattern, so the encoding the accessibility story
  measures would not be the one the browser is holding.

Phase regions come from `phases.ts`, which segments on target-series transitions and
lets `profile.phases.length` bound the count — the same rule `apps/server`'s
`extractPhaseSummary` uses, so the chart and `get_shot_data` name the same phases.
Deliberately not an inference that de-duplicates boundaries with a magic
`MIN_GAP` and then throws the phase *names* away.

**That sameness is asserted, not merely intended.** The two implementations
detect candidates identically, and it is the *bounding* that keeps them
agreeing: unbounded, a real two-phase shot reads as seven phases — five typed
`"UNKNOWN"`, three of zero duration — while the chart draws two, and a docblock
claiming the two files match does nothing to stop that. `analysis.test.ts`
runs both implementations over `londiniumShot33`/`32` and compares count and
boundaries. They are the shots `packages/shot-graph` already ships for its
stories, reachable from `apps/server` through the package's `./fixtures` export, and
they matter because the divergence is invisible at `mockShotData`'s five points at
ten-second spacing. Anything that re-forks the two rules fails there. Recharts hoists every `Label` into a shared
z-index layer at the SVG root, which is why the labels carry `PHASE_LABEL_CLASS`: they
do not stay inside their own `.recharts-reference-area` group.

Temperature is a fifth metric, off by default (`hiddenByDefault` in `METRICS`, surfaced
as `DEFAULT_HIDDEN_SERIES`), on its own degrees axis. That axis is hidden on mobile, and
when it *is* shown the chart's negative right margin has to give way — recharts stacks
it outboard of the weight axis, and at `-30` its tick labels lay out past the right edge
of the SVG and get clipped, leaving an axis that reserves width and shows nothing.

## The collapse bands

The time chart shades a band over each pressure collapse the server reports.
`view_shot_graph`'s text names each event, and the model tells the user about
it, so the chart has to show the same fall. `extractCollapses` in `normalize.ts`
runs the server's own detector, `@gaggiuino/shot-graph/collapse`. A second copy
of its four gates would drift, the way the first-drip rule did. Four things are
load-bearing:

- **The band is the measured fall.** It runs from `startSec` to `endSec`, the
  span the sentence gives as "in 0.7s from 11.1s". Both are sample times, which
  matters because the time axis is categorical: an edge that is not one of the
  chart's own times has no position, and recharts drops the band.
- **A band falls only in a PRESSURE phase.** A FLOW phase's pressure value is
  a ceiling, and pressure follows the flow down when the phase lowers it. So
  the detector reports a fall only where a PRESSURE phase held a target, on
  both sides. It takes the phases as a `PhaseLayout`. The chart builds it from
  `phaseStartIndexes` in `phases.ts`, the segmentation the phase regions use.
  A profile that names no phases has no PRESSURE phase, so it gets no band. A
  band the text never mentions is a fall the model cannot explain.
- **A fill, never a stroke.** The band is a `ReferenceArea` in the pressure
  colour at low opacity. The Chart accessibility story has no new stroke to
  measure. The bundle gains only the detector and its pairing, about 2.4 kB.
- **Only the primary shot is banded.** One band colour for two shots could not
  say which shot fell. Like the phases, a band marks a span of the shot, so it
  stays when the user hides a series.

The accessible description names each band in seconds. The model context names
each one in the tool text's own sentence, on the time view only, so the model
can match a band on screen to an event it has read. "Collapse bands agree with
the chart" in `analysis.test.ts` requires the chart's bands and the server's
events to read as the same sentences, over the captures, a synthetic collapse,
a fall in each of two PRESSURE phases, a fall in a FLOW phase, a commanded flow
step, and a profile with no phases. The `CollapseBand` story
finds the band's edges on the pressure line at 11.1 s and 11.8 s.

## The second view: pressure against flow

`PressureFlowPlot.tsx` plots the shot as a parametric loop — pressure on y, flow on
x, traced in time order — and `ShotGraphApp.tsx`'s `viewMode` toolbar button switches between
it and the time chart. The time chart shares one x axis across every series, which is
right and cannot show the relationship these two metrics have with *each other*.

**Named for its two metrics, not as a "phase plot"**, which is the usual term for a
parametric trace and is unusable here: `phases.ts`, `PhaseRegion`,
`derivePhaseRegions`, `extractPhaseSummary` and `phases[].events` all already mean a
*profile* phase, and this view draws none of them.

Six things about it are load-bearing, and the first is why it was cheap enough to
build at all.

- **It draws no new stroke.** Flow is an *axis* here, so the plot renders `pressure`
  and `pressureCmp` — the registry's own entries, same colour, same dash. There is
  nothing new for the Chart accessibility story to measure and no new `--chart-*`
  token: the contract holds by construction. `PressureFlowPlot.stories.tsx`'s
  `SingleShot` asserts every rendered (stroke, dash) pair is a `SERIES` entry rather
  than trusting that, and it was verified to fail on a hardcoded colour.
- **It is a `Line`, not a `Scatter`.** Recharts' `computeLinePoints` maps the data
  array in order with no sort, and on a non-category axis x comes from each entry's
  own `dataKey` value — so a `Line` over `<XAxis type="number" dataKey="pumpFlow" />`
  is a true parametric trace, backtracking included. `Scatter` would draw the same
  points, *lose* which of them are consecutive, and cost +12.4 kB raw where the whole
  feature costs 4.2 kB. Adjacency is not *direction*, though — a loop reads the same
  traversed either way — so each trace carries a `ReferenceDot` at its start, filled
  for the primary and hollow for the comparison.
- **The comparison gets its own hidden `XAxis` with a shared explicit domain.**
  Recharts takes x from a single axis `dataKey`, so a comparison line left on the
  primary axis is plotted against the *primary's* flow — pairing a pressure from one
  shot with a flow from another at every point, and looking entirely plausible while
  doing it. The second axis fixes that and introduces the opposite hazard, two
  independently-scaled axes overlaying two incomparable loops, which is what the
  shared `flowDomain` is for. Its *lower* bound is computed rather than pinned at 0
  for the same reason: `allowDataOverflow` is false, so recharts widens a user domain
  to fit the data per axis, and a negative reading on one shot alone would slide the
  two loops out of registration. The `Comparison` story pins both halves and was
  verified to fail with the axis removed.
- **A merge artefact is dropped; a one-sided sample is kept so the path breaks.**
  These are two different holes and the distinction is the whole rule.
  `toChartData` mints a bare `{ time }` row wherever only the *other* shot has a
  sample — 73 of 172 rows on the repo's own comparison fixtures — and those say
  nothing about this shot. A sample that recorded a pressure but no flow has no
  horizontal position at all, and **recharts only breaks a path where the point is
  still in the array with a null coordinate**, so filtering everything incomplete —
  the tidy-looking version — silently draws the
  invented chord it was meant to prevent. Both fixtures carry equal-length arrays, so
  no real capture exercises it; `IncompleteSamples` is the story that does, asserting
  two subpaths, and it was verified to fail with the predicate flipped back to `&&`.
- **Both axes are labelled, at every breakpoint.** `ShotGraph` labels none of its
  four — it does not need to, because its legend names every series. This view has no
  legend at all, so an unlabelled scale would leave nothing on screen saying the
  numbers are pressure. Both views take the pressure range from one constant,
  `PRESSURE_DOMAIN` (`[0, 12]`) in `constants.ts`, rather than auto, so toggling
  views does not rescale the same shot.
- **`accessibilityLayer` is switched off explicitly, and omitting it would not do
  it** — recharts 3 defaults the layer *on*, which is also why `ShotGraph`'s explicit
  flag has never changed anything. The layer's only behaviour is moving a `Tooltip`,
  and this plot has none, so left on it stamps a focusable `role="application"` on the
  surface that tells a screen reader to stop intercepting keystrokes and then answers
  none of them. The container is therefore an `img` — a graphic with no interactive
  descendants — where `ShotGraph` needs `group` because its legend's toggle buttons
  live inside the same container. There is no tooltip because the comparison sits on
  its own x axis, and recharts resolves a tooltip's active point per axis: a shared
  readout would report one shot's coordinates while the pointer is over the other's
  curve, which is the cross-pairing the second axis exists to prevent.

`describePressureFlowPlot` in `a11y.ts` is separate from `describeChart` for the same
reason, and it is the reason worth keeping: almost every sentence `describeChart`
produces is time-domain ("over N seconds", "at N seconds", phases "from X to Y
seconds"), so reusing it would narrate a plot with no time axis in terms of one —
confidently, and wrongly. It says outright that the horizontal position of the
pressure peak is a flow, and it reads its endpoints from the samples actually *on* the
plot rather than from everything it was handed — the obvious `?? 0` on that read
reports an absent coordinate as a measured zero. It deliberately makes **no claim
about the loop doubling back**, which is the reading a viewer is most likely to draw
from the shape and would need a threshold this server has not earned.

`buildShotContextSummary` takes a `view` and returns early for the same reason:
telling the model "series currently plotted: pressure, flow" while flow is the *axis*
has it answer about a chart nobody is looking at. `viewMode` is in that memo's
dependency list because `useModelContextSync` drops a summary identical to the last
one, so a switch that did not change the string would be silently suppressed.

`ShotGraph`'s `hidden` prop is optional and controlled-when-passed. A view switch
unmounts `ShotGraph`; with the set living only inside the component, that unmount
resets it to the default while `ShotGraphApp.tsx`'s mirror — the copy
`updateModelContext` reports — keeps the user's choices. The legend and the
chart always agree with each other, since both
read the same value; what diverges is **the model's picture of the screen**, with
nothing rendered or logged to say so. `ControlledVisibility` remounts the chart and
was verified to fail uncontrolled. Optional so the stories that render `ShotGraph`
directly are unaffected.

## Every document is checked where it is read

`readToolJson` takes a required `check`, and nothing else turns tool-result JSON
into a typed value. Before the check, a shot with no `duration` drew its time
as "NaNs" ("37.6g in NaNs"), and a shot with no `profile` threw inside render
and blanked the card.
Four things are load-bearing:

- **The checks are hand-written.** A schema library would do the same job, but
  its runtime would ship in a single-file bundle that the host loads on every
  render and that the bundle budget holds. `shape.ts` gives four small checks
  and a path helper, and `checkShotData` (`packages/shot-graph/src/shotData.ts`)
  builds the shot check from them.
- **`checkShotData` applies `ShotDataSchema`'s rule to each field.** `id`,
  `duration`, `datapoints` and `profile` are required. Every other declared
  field may be absent, but if it is present it must have its type. Keys the type
  does not declare are kept and not checked, so a new series from the server
  cannot stop the chart. A sample sent as a string is refused. Arithmetic
  coerces `"0"`, but `phases.ts` tests a flow target with `=== 0`, so a
  fill-to-extraction boundary would quietly disappear. `ShotData` declares
  `profile.name` and `profile.phases` optional, as the schema does, so the type
  promises only what the check proved. No test holds the check to the schema
  yet, so a change to one must be made to the other by hand.
- **The compiler holds the check to the type.** `SERIES` is a record keyed by
  every series `ShotDatapoints` names, so a series added to the type and not to
  the check fails `tsc`.
- **Only a `ShapeError` is a verdict on the document.** Any other error a check
  throws is a bug in the check, and `readToolJson` lets it through unchanged.
  Reporting it as a bad document would send the reader to the server for a
  fault in the app.

## Keyboard focus and narration keep up with the view

The axe gate checks the markup. It does not check what a keyboard or screen
reader user meets when the view changes. Four rules cover that, and stories
pin each one:

- In `ShotGraphApp.stories.tsx`, `KeyboardCompare`, `KeyboardCompareDesktop`,
  `KeyboardCompareFailsThenRetry`, `KeyboardNoOlderShot` and
  `KeyboardRestoreHostComparison` press keys with `userEvent.keyboard` and
  check focus after each step. `KeyboardRenderError` and
  `KeyboardRetryAfterRenderError` do the same across the error boundary.
  `HostComparisonLeavesFocusAlone` and `ClickAwayDuringCompare` put focus
  somewhere else first, and `ComparisonArrivesWhileAway` takes it out of the
  frame.
- In `ShotGraph.stories.tsx`, `KeyboardReadout`, `PointerLeavesReadoutEmpty`,
  `ClickedPlotLeavesReadoutEmpty`, `DescriptionFollowsMarkers` and
  `MobileMarkers` pin the readout and the description.

The rules:

- **Focus never falls to `<body>` in the compare flow, or across the error
  boundary.** Each step removes the button the user pressed. `useFocusHandoff`
  moves focus to the control that replaced it. That is "Dismiss comparison"
  when a comparison arrives, and the compare button after a dismissal or a
  banner Retry. When the compare fails, it is the banner's Retry, or the
  banner itself when the failure is final (`ErrorState` takes `tabIndex={-1}`
  for this). "Compare #N" and "Dismiss comparison" hand focus to each other
  the same way for a comparison the host asked for.
  - While the shot loads, the compare button is `aria-disabled`, not
    `disabled`, and ignores presses. A disabled button loses focus.
  - The hook moves focus only when the focused element left the page and focus
    is on `<body>`. So a comparison the host asked for cannot take focus from
    the user. An `autoFocus` on "Dismiss comparison" fails
    `HostComparisonLeavesFocusAlone`.
  - Focus the user moved to `<body>` stays there. A click on a part of the
    card that takes no focus does this, and fires `focusout` but no `focusin`.
    Chromium fires the same `focusout` when it removes the focused element. So
    the hook waits a microtask, and forgets the element only if it is still on
    the page.
  - The hook runs on every render of the chart's view, so a primary Retry also
    lands on the compare button when the chart arrives. A render error moves
    focus to the error view's Retry, and that Retry lands on the compare button
    the same way.
  - A control that goes while the frame has no focus is forgotten. The user is
    in another window or in the host page. A move on some later render, after
    they come back, would take focus from wherever they put it.
  - The two layouts build the header differently, so the flow runs in each.
    The story frame is narrower than the mobile breakpoint, and no host signal
    overrules a narrow window. So `KeyboardCompareDesktop` reports a wider
    `window.innerWidth` while it runs.
- **A comparison is said aloud.** A polite live region in `ShotGraphApp`
  announces each comparison (`describeComparisonShown`). It stays mounted
  across both views, so a view switch does not announce it again. A failure is
  the banner's `role="alert"` to announce.
- **The keyboard readout is spoken, and only for the keyboard.**
  `accessibilityLayer` makes the plot a focusable `role="application"`, and its
  arrow keys move the tooltip. The plot has a name ("Shot readings"), and its
  description says what the keys do. `ChartTooltip` reports its reading
  (`describeReading`) to a live region.
  - Focus does not show that the keyboard drives the tooltip. A click focuses
    the plot too, and then the pointer moves the same tooltip. A region that
    followed the pointer would announce each sample the pointer crossed, and
    re-render the chart for each one.
  - So the region speaks only after keyboard input. Focus on the plot turns it
    on when the last input on the page was a key (`useLastInput` in
    `ShotGraph.tsx`), and so does a key the plot handles. A pointer press or
    move on the chart, or focus that leaves the plot, turns it off. A window
    that gets focus back after a click says nothing. A modifier key alone is
    not keyboard input, because the Alt of Alt+Tab reaches the page before
    the window loses focus.
  - `ClickedPlotLeavesReadoutEmpty` records every text the region holds. A
    reading that one render put in and the next took out still fails it.
  - Recharts puts the legend before the plot in the page, so Tab reaches the
    legend buttons first.
- **The description names only the markers that are drawn.** `drawnMarkers`
  (`markers.ts`) decides which markers the chart draws. A marker goes with its
  series, and mobile drops "First drip". `ShotGraph` passes the one result to
  `renderAnnotations` and to `describeChart`, so the two cannot disagree. The
  description names each marker with its time, and names the compared shot's
  markers too. The peak's label on screen is its value alone ("9.3 bar"), and
  its place on the pressure curve says what it marks. So the description says
  "peak pressure 9.3 bar".

---
paths:
  - "apps/server/src/{analysis,tools,toolText}*.ts"
  - "packages/shot-graph/src/{collapse,pairing,firstDrip,scaling}*.ts"
---

# What the server measures in a shot

This is one of the server's topic files.
[`apps/server/AGENTS.md`](../../../apps/server/AGENTS.md) has the rules for
every server file and lists the other topic files.

## An event is a measurement, and its threshold is measured too

`packages/shot-graph/src/collapse.ts` (`@gaggiuino/shot-graph/collapse`) fills
the `events` array `get_shot_data` has always advertised and always returned
empty. It detects one thing so far — pressure falling faster than the profile
asked for — and everything about how it is written follows from two rules. The
chart imports the same module and shades each event as a band (see "The
collapse bands" in `packages/shot-graph/AGENTS.md`).

**Report what was measured, never what it means.** An event reads
`pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar`. It
does not say "channeling". The model calling this tool has
`get_dial_in_guidance` in context and is the thing qualified to draw that
conclusion; a threshold in a server is not, and a diagnostic that names a cause
it cannot know is one the user stops believing the first time it is wrong.

**The threshold is derived from real curves, not inherited.** The idea comes
from `mxkissnr/gaggiuino-local-profiler`, which flags a drop of more than 1.5
bar between two *adjacent* samples. That number is not portable: it has no
window, so its sensitivity moves with the sample interval, and upstream feeds
the same constant both ~10 Hz recorded shots and 1 Hz live-accumulated ones. On
this machine's ~0.15 s cadence it works out at ~10 bar/s — about twice what the
pump does when a shot *ends*, so it would essentially never fire. The shipped
rule is **2.5 bar/s sustained over at least 0.5 s**, which is ~3× the worst
target-steady fall measured across three real captures on two profiles
(0.67, 0.83 and 0.86 bar/s). The minimum window is doing as much work as the
rate: a single noisy sample pair on a Zer0 plateau reaches 2.58 bar/s on its
own, and half a second is at least three samples at this cadence.

Four gates decide whether a window counts, and **each was added because a
real capture failed without it**:

- `targetPressure` must be **commanded** at both ends. It is `0` where the
  profile sets no pressure at all, which is how Londinium spends its soak, from
  4.9 s to 14.7 s. Reading `0` as "a steady target of zero" would send the
  4.0 bar/s release at the start of the soak to the rate test as a fall against
  a held target. The end-below-target gate refuses it too today, because
  pressure never reads below zero.
- The target must not have **moved**. Zer0 steps its target 6 bar → 2.5 mid-shot
  and the pressure obediently follows.
- The fall must **begin** from a pressure that was tracking its target, which is
  what rejects the tail of that step: the decay takes ~2.5 s, runs at 2.2 bar/s
  — only 12% under the threshold — and can undershoot the new target on the way.
- The fall must **end** below the target.

They overlap deliberately, and the docblock says which regime each one is the
only defence for, because three of the four survive being deleted individually
against the current suite.

**A fall counts only in a PRESSURE phase.** A FLOW phase still sends a
`targetPressure`, and that value is its pressure limit (see
"`pressureDeviationBar` counts only PRESSURE phases" below). A steady limit
passes all four gates: it is commanded, it does not move, pressure under it
tracks it, and pressure ends below it. Only the rate is left. So when a FLOW
phase lowered its flow, pressure followed the flow down, and the detector
reported `pressure fell 4.0 bar in 1.0s from 10.0s while the target held at
9.0 bar`. `get_latest_shot_id` printed it under a headline that said no
PRESSURE phase had a target, and the dial-in policy then had the model discard
the shot as a puck failure. `pressureDrivenSamples` in
`@gaggiuino/shot-graph/pairing` now keeps a pressure target only in a PRESSURE
phase. A sample in any other phase has a `null` target, as the soak does. So
the commanded gate refuses a window that starts or ends there, and `fallOnset`
stops there. Both ends of every window that counts, and the reading an event
begins at, are in a PRESSURE phase. The detector takes the phases as a
`PhaseLayout`. Each side passes its own segmentation, and "Collapse bands agree
with the chart" in `analysis.test.ts` runs both over a FLOW-phase fall and a
flow step.

The cost is a fall in a FLOW phase while the flow target held. Under a flow
target, that is how a puck that gives way shows, and it is no longer reported.
Reporting it needs its own gates, on the flow target and not on the limit, and
its own words, because "the target held at 9.0 bar" would name the limit. No
capture has either shape: the Londinium fills only rise.

The series' **final sample is never a window end**. A shot finishing dumps
pressure at 5.8 bar/s, twice the threshold; that is the stop condition being
met, not the puck failing.

Overlapping windows **merge into one event**. A fall lasting a second trips
every window along the way, and a model handed nine events describes nine
problems.

**The windows detect the event. The samples measure it.** A window's edges sit
half a second apart wherever the samples fall. The first window starts on the
plateau before a sudden fall, or part way down a fall that builds up slowly.
The last one ends on the floor after it. A window's own drop covers only half
a second of the fall. The event used to report those numbers, and they were
wrong in two ways. A 5.0 bar fall read as 2.0 bar, the largest drop in any one
window. A fall from 11.1 s to 11.8 s read as 10.9 s to 12.0 s. So
`measureFall` reads the samples instead. The fall ends at the lowest reading,
the first one if several tie. It begins at the highest reading before that
which still tracked its target, the last one if several tie. That is the same
tracking test the detector puts on a window's start, so an event never begins
at a reading the detector would refuse. Detection did not change: the same
windows fire, and only the reported numbers moved.

The samples run from `fallOnset` to the merged window's end. `fallOnset`
walks back from the first window's start while each earlier reading is higher
than the one after it, which finds where a slow fall left the plateau. It stops
at a flat step, at a reading that did not track its target, at a target that
moved, and at the previous event's window, so two events never share a sample.
The walk has no lower limit on rate. A slow decline that runs into the fall
joins the event, pressure settling onto its target from above included, and
the event's time includes it. A floor on the step rate would also cut off the
slow start of a fall that builds up, which is what the walk is for.
Nothing after the merged window's end counts, so the release as the shot ends
is never part of an event. `collapse.test.ts` has a case for each limit, and each
case fails without its limit.

**Four tools print the events, and all four read them off the phase
breakdown.** `get_shot_data` and `view_shot_graph` list each event under its
phase. `get_latest_shot_id` and `list_recent_shots` print the same sentence
with its phase, through `shotEvents` in `analysis.ts`. `get_latest_shot_id`
says it is the only call needed for "how was my last shot", so a collapse has
to reach its answer. No tool runs the detector outside the breakdown. So a
profile that names no phases reports no events on any tool, and no tool sends
the model to a breakdown that cannot show the event it named. The detector
itself reports nothing for such a profile, because it has no PRESSURE phase, so
the chart draws no band for it either. The events are in the text
only. A structured `events` field would change the output schema of
`get_latest_shot_id` and `list_recent_shots` and re-key their permission
grants.

`SCALE_BY_10` and `normalizeValue` live in `@gaggiuino/shot-graph/scaling`,
which the chart imports too (see "Data Format").

`pairedSamples` lives in `@gaggiuino/shot-graph/pairing`, beside the detector,
because the detector needs it and the chart runs the detector too. It pairs a
measured series with its target series. This detector and the deviation metrics
below both read a shot through it, so the two cannot disagree about what a
sample is. `pressureDrivenSamples` is there too, so they also cannot disagree
about where the profile drove pressure. An instant is a sample only when its
time, reading and target all exist. A target of `0` or less comes back as
`null`. Each sample keeps its wire `index`, so a caller can still find the
phase that holds it. Before the extraction the deviation loop did not require a time. It counted
readings past the end of a short `timeInShot` series. Now it does not, which is
the rule the detector always used. A record with no `timeInShot` at all gives no
samples, so both deviations are `null`. Their descriptions read `null` as "no
target commanded" and do not name this case. They are a grant key and were left
alone, and every capture carries the series.

**There is deliberately no flow-based event**, and
`docs/plans/2026-08-08-flow-based-extraction-events.md` records why so the
question does not get re-asked from scratch. The short version is that the pump
hides it: in a pressure-targeted phase the machine answers falling puck
resistance by pushing more flow, so resistance only becomes visible once the
pump stops being able to compensate — and that is a pressure deviation, which
the collapse detector already reports. Measured against the same captures, a
`pressure / pumpFlow` resistance proxy falls 42%/s on a *good* shot and does not
agree in direction between two consecutive good ones, so there is no room to put
a threshold anywhere.

## A spread is not an accuracy

`tempStability` answers "did the boiler wobble" and nothing else, so a shot held
rock steady three degrees cold reads as `stable`. `tempDeviationC` and
`pressureDeviationBar` answer the question a dial-in conversation actually asks
— **did the machine hit what the profile asked for** — as a mean absolute
deviation from the machine's own target series. Both are `null` when no target
was commanded, never `0`: "asked for nothing" and "was perfect" are different
answers.

Two rules carried over from `collapse.ts`, for the same reasons:

- **A target of `0` means the profile sets no target there**, not that it
  asked for zero. Londinium's soak is there — 4.9 s to 14.7 s, 65 of its 191
  samples — and averaging them in reports a shot as off target for doing
  exactly what it was told.
- **The bands are the machine's, not a person's.** Upstream's equivalent falls
  back to a generic 90–96 °C window when a shot has no target. That fallback is
  deliberately *not* carried over: it encodes one person's taste as a machine
  reading, and this server reports measurements and lets
  `get_dial_in_guidance` supply the opinion.

**`pressureDeviationBar` counts only PRESSURE phases.** A phase drives one
quantity and limits the other. A FLOW phase still sends a `targetPressure`, and
that value is its pressure limit. Londinium's fill has a 4 bar limit, and
pressure climbs under it from 0.3 to 3.8 bar. Counted as a target, the fill was
70–74% of the old answer: 0.99 and 1.12 bar on the two captures, for a machine
that held its PRESSURE phase to 0.34 and 0.46. `phaseLayout` in `analysis.ts`
takes each phase's start from `phaseStartIndexes`, the same segmentation the
phase breakdown uses, and its type from the profile. `pressureDrivenSamples` in
`@gaggiuino/shot-graph/pairing` then keeps a sample's target only in a
`PRESSURE` phase, and the metric averages only the samples with a target. The
collapse detector reads pressure through the same function and the same layout,
so a fall in a FLOW phase is not an event either. The chart passes the detector
a layout from its own segmentation (see "The collapse bands" in
`packages/shot-graph/AGENTS.md`). The `> 0` rule still applies, because the segmentation puts the soak inside the
PRESSURE phase.

- **A profile that names no phases gets `null`.** There is no type to read, so
  no sample can be shown to be pressure-driven. A number that might include a
  fill's limit would be repeated as fact. The phase breakdown already reports
  "not available" for such a shot. The text says "no PRESSURE phase with a
  target was found", not that none set a target: `get_latest_shot_id` prints
  that line without the breakdown, and the server cannot tell.
- **The metric inherits the segmentation's labels, mistakes included.** A
  boundary in the wrong place, such as after a phase the machine skipped
  (#267), moves samples between phases. That changes this number and the
  events in all three tools, not only the breakdown, so a fix there must check
  both, and the chart's bands too.
- **The description did not change, and it still holds.** A limit is not a
  commanded target, and an all-FLOW profile reports `null`, as the description
  says. The schema and `tool-contract.json` did not move, so no grant was lost.
- **A `flowDeviationMlS` over FLOW phases is a separate decision.** It is the
  obvious pair, and a new field re-keys three grants.

Deliberately a plain mean over every commanded sample, transitions included. A
ramp is part of what the profile asks for, and a reading that lags it did not
hit the target. Excluding half a second either side of each target step was
measured on both captures. Over every commanded sample, it moved the answer from
0.99 to 0.88 bar and from 1.12 to 0.98, which was too little to justify the
extra rule. Over the PRESSURE-phase samples alone, with a step taken as more
than 1 bar, it moves 0.34 to 0.11 and 0.46 to 0.18. Most of the number is now
the lag on the ramp up out of the soak. The rule was rejected on the first
measurement, and the second has not been used to reopen it.

**`OutcomeMetricsSchema` is a permission-grant surface.** It is the advertised
output of three tools — `get_shot_data`, `get_latest_shot_id` and
`list_recent_shots` — so any field added to it re-keys all three grants. The
deviation fields are numeric rather than prose knowing that cost:
`list_recent_shots` returns an array of these records, and a trend across shots
is only readable if the values are numbers.

`ShotDatapointsSchema` includes `targetTemperature`: real machines send it —
verified on the firmware serving shot #347 — and `SCALE_BY_10` lists it, so the
parsed type carries the field the normalizer already knows about.

## First drip is the last time the scale rose

`timeToFirstDripSec` and the chart's "First drip" marker come from one function,
`findFirstDrip` in `@gaggiuino/shot-graph/firstDrip`. The model reads both, and
the chart's time reaches it through the model context. Two rules gave it two
answers for one shot: on the tare shape of shot #362 the server said 10.6 s and
the chart said 0.3 s.

The drip is the start of the final run of readings above 0.5 g, which is the
last upward crossing. The rule handles two shapes the scale produces:

- **A tare that has not settled.** A run that starts at the first reading has
  no upward crossing. So a scale that never reads 0.5 g or less reports `null`.
- **A blip during the fill.** `londiniumShot33` reads 0.6 g at 2.5 s, during
  the 0.5 bar fill, and 0 g at 2.8 s. The rise that stays crosses at 6.7 s.
  Coffee in the cup does not leave it, so a run that a later run replaces was
  not coffee. A final run is still dated when it ends, so a cup lifted before
  the recording stops keeps its drip.

The cost: the rule has no hysteresis, so anything that takes the reading to
0.5 g or less and back moves the drip late, to the last rise. A scale that drops
out mid-shot does it, so does a cup lifted and put back, and so does 0.1 g of
reading noise while a slow rise passes 0.5 g. No capture shows one at the
threshold, but both captures dip by 0.1 g higher up the rise. Weight alone also
cannot catch every false start. `londiniumShot32` steps to 5.0 g at 0.8 s, at
0.4 bar, and stays near 6 g, so its drip stays at 0.8 s.

"First drip agrees with the chart" in `analysis.test.ts` runs both sides over
the two captures and both tare shapes, and fails when either side stops calling
the shared function. The `timeToFirstDripSec` description still says the
scale "first read above 0.5 g". It is a grant key for three tools, so the
rewording waits for a release that re-keys them on purpose. `prompts.yaml` says
the rule as it runs: the weight "last rose above 0.5g". That edit moved the
skill digest, in a release that moved it already.

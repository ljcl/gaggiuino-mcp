import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  Legend as RechartsLegend,
  Tooltip as RechartsTooltip,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import { describeChart } from "./a11y";
import { renderAnnotations } from "./annotations";
import { ChartLegend } from "./ChartLegend";
import { ChartTooltip } from "./ChartTooltip";
import { type PressureCollapse } from "./collapse";
import {
  COLLAPSE_BAND_CLASS,
  COLORS,
  COMPARISON_SERIES,
  DEFAULT_HIDDEN_SERIES,
  FURNITURE_DASH,
  formatTime,
  PHASE_LABEL_CLASS,
  PRESSURE_DOMAIN,
  PRIMARY_SERIES,
  type SeriesConfig,
  TARGET_DASH,
} from "./constants";
import { drawnMarkers } from "./markers";
import styles from "./ShotGraph.module.css";
import { ShotHeader } from "./ShotHeader";
import {
  type Annotation,
  type ChartDataPoint,
  type PhaseRegion,
  type ShotMeta,
} from "./types";

interface ShotGraphProps {
  data: ChartDataPoint[];
  primaryMeta: ShotMeta;
  comparisonMeta?: ShotMeta;
  /** Labeled spans from the profile; see `derivePhaseRegions`. */
  phases?: PhaseRegion[];
  /** The primary shot's pressure falls; see `extractCollapses`. */
  collapses?: PressureCollapse[];
  annotations?: Annotation[];
  comparisonAnnotations?: Annotation[];
  onRequestCompare?: () => void;
  /** The compare button's text. See `ShotHeader`. */
  compareLabel?: string;
  onDismissCompare?: () => void;
  compareLoading?: boolean;
  mode?: "mobile" | "desktop";
  /**
   * Fired with the new set of hidden series keys whenever the user toggles the
   * legend. The chart still owns the state; this only lets the app tell the
   * model what is on screen.
   */
  onVisibilityChange?: (hidden: ReadonlySet<string>) => void;
  /**
   * Hidden series, when the parent owns them.
   *
   * Optional so every story that renders this component directly keeps working
   * uncontrolled. It exists because the app can unmount this chart
   * — switching to the pressure-vs-flow view — and an unmount would reset the
   * internal set to the default while the app's own copy, the one that tells the
   * model what is on screen, still held the user's choices. They would diverge
   * silently, with no error anywhere.
   */
  hidden?: ReadonlySet<string>;
}

/**
 * A phase label narrower than this fraction of the shot has nowhere to render
 * without colliding with its neighbour, so the boundary line carries the region
 * alone. The accessible description still names every phase.
 */
const MIN_LABELLED_PHASE_WIDTH = 0.08;

/** How strongly a collapse band tints the plot behind it. */
const COLLAPSE_BAND_OPACITY = 0.15;

/**
 * The keys recharts' `accessibilityLayer` handles on the plot. The arrows
 * move the tooltip one sample, and Enter shows or hides it.
 */
const TOOLTIP_KEYS: ReadonlySet<string> = new Set([
  "ArrowLeft",
  "ArrowRight",
  "Enter",
]);

export function ShotGraph({
  data,
  primaryMeta,
  comparisonMeta,
  phases,
  collapses,
  annotations,
  comparisonAnnotations,
  onRequestCompare,
  compareLabel,
  onDismissCompare,
  compareLoading,
  mode = "desktop",
  onVisibilityChange,
  hidden: controlledHidden,
}: ShotGraphProps) {
  const [uncontrolledHidden, setHidden] = useState<Set<string>>(
    () => new Set(DEFAULT_HIDDEN_SERIES),
  );
  const hidden = controlledHidden ?? uncontrolledHidden;

  // Takes a list rather than a single key so the mobile legend, which toggles
  // a metric and its comparison series together, lands both in one update.
  const toggle = (keys: readonly string[]) => {
    const next = new Set(hidden);
    for (const key of keys) {
      if (next.has(key)) next.delete(key);
      else next.add(key);
    }
    setHidden(next);
    onVisibilityChange?.(next);
  };

  const show = (key: string) => !hidden.has(key);

  const isMobile = mode === "mobile";
  const tokens = {
    aspect: isMobile ? 0.95 : 1.8,
    axisFont: isMobile ? 14 : 13,
    annotationFont: isMobile ? 14 : 11,
    annotationFontCmp: isMobile ? 13 : 10,
    chartMarginX: isMobile ? -20 : -30,
    chartMarginTop: isMobile ? 18 : 5,
    phaseFont: isMobile ? 11 : 10,
    strokeWidth: isMobile ? 2.25 : 2,
  };

  // The markers the chart draws. The plot and the description both read this
  // one value, so the description never names a marker that is not drawn.
  const markers = useMemo(
    () =>
      drawnMarkers({
        annotations,
        comparisonAnnotations: comparisonMeta
          ? comparisonAnnotations
          : undefined,
        hidden,
        mode,
      }),
    [annotations, comparisonAnnotations, comparisonMeta, hidden, mode],
  );

  // A screen reader gets nothing from the SVG itself, so the chart carries a
  // generated name and description instead. Both track the live state — hide a
  // series and the narration says so.
  const descriptionId = useId();
  const { desc, title } = useMemo(
    () =>
      describeChart({
        collapses,
        comparison: comparisonMeta,
        data,
        hidden,
        markers,
        phases,
        primary: primaryMeta,
      }),
    [collapses, comparisonMeta, data, hidden, markers, phases, primaryMeta],
  );

  /*
   * The keyboard readout. `accessibilityLayer` makes the plot a focusable
   * `role="application"`, and the arrow keys move the tooltip along the shot.
   * The tooltip is only drawn, so its reading also goes to a live region.
   *
   * The region speaks only while the keyboard drives the tooltip. Focus alone
   * does not show that: a click also focuses the plot, and then the pointer
   * moves the same tooltip. If the region followed the pointer, it would
   * announce each sample the pointer crossed, and re-render the chart for
   * each one. So:
   *
   * - Focus on the plot turns the readout on, unless the user last pressed a
   *   pointer rather than a key (`useLastInput`). A click that focuses the
   *   plot, or a window that gets focus back after one, says nothing. A
   *   modifier key alone, such as the Alt of Alt+Tab, is not a key press.
   * - A key the plot handles turns it on (`TOOLTIP_KEYS`).
   * - A pointer press or move anywhere on the chart turns it off.
   * - Focus that leaves the plot turns it off and clears the reading, so
   *   focus that comes back does not repeat an old reading.
   */
  const surfaceHintId = useId();
  const lastInput = useLastInput();
  const [keyboardReadout, setKeyboardReadout] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const stopReadout = () => {
    // Checked first, because a pointer move fires many times a second.
    if (!keyboardReadout) return;
    setKeyboardReadout(false);
    setReading(null);
  };
  const handleFocus = (event: FocusEvent) => {
    if (isPlotSurface(event.target) && lastInput.current === "keyboard") {
      setKeyboardReadout(true);
    }
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    // Other keys move nothing. Tab, for one, takes focus off the plot, and
    // turning the readout on first would announce a reading as focus leaves.
    if (isPlotSurface(event.target) && TOOLTIP_KEYS.has(event.key)) {
      setKeyboardReadout(true);
    }
  };
  const handleBlur = (event: FocusEvent) => {
    if (isPlotSurface(event.target)) stopReadout();
  };

  const showTemperature = show("temperature") || show("temperatureCmp");
  // Degrees need their own scale, but a third axis on a phone-sized card costs
  // more width than it explains — there the tooltip and the accessible
  // description carry the number instead.
  const showTemperatureAxis = showTemperature && !isMobile;
  const phaseSpan = phaseWidth(phases);

  /*
   * Entrance animation is off on every series below, and the dash vocabulary
   * is why. Recharts animates a line by rewriting `stroke-dasharray` each
   * frame, and when the line already *has* a dash it tiles the pattern across
   * the whole path to do it — a 1800px path dashed "1 3" becomes a ~900-entry
   * attribute string, rebuilt every frame, per line, on a chart that can carry
   * ten of them. It also means the attribute never equals what the chart
   * declared, so the encoding the accessibility story measures is not the one
   * the browser is holding.
   */

  /**
   * A comparison stroke stays thinner than its primary, and cumulative weight
   * stays thinner than the pressure/flow traces it crosses — it is a slowly
   * rising line whose job is context, not shape.
   */
  const strokeWidthFor = (series: SeriesConfig) => {
    if (series.isComparison) return 1;
    if (series.metric.key === "shotWeight") return isMobile ? 1.75 : 1.5;
    return tokens.strokeWidth;
  };

  /**
   * One `<Line>` per registry entry, so the dash vocabulary, the axis, and the
   * legend all read from the same record. Comparison strokes differ by dash
   * rather than by a fade, so a shot and its overlay are separable without
   * hovering.
   */
  const renderSeries = (series: SeriesConfig) =>
    show(series.key) && (
      <Line
        connectNulls
        dataKey={series.dataKey}
        dot={false}
        isAnimationActive={false}
        key={series.key}
        legendType="none"
        name={series.name}
        stroke={series.color}
        strokeDasharray={series.dash}
        strokeWidth={strokeWidthFor(series)}
        type="monotone"
        yAxisId={series.axis}
      />
    );

  return (
    <div className={styles.root}>
      <ShotHeader
        primary={primaryMeta}
        comparison={comparisonMeta}
        onRequestCompare={onRequestCompare}
        compareLabel={compareLabel}
        onDismissCompare={onDismissCompare}
        compareLoading={compareLoading}
        mode={mode}
      />
      <p className={styles.visuallyHidden} id={descriptionId}>
        {desc}
      </p>
      <p className={styles.visuallyHidden} id={surfaceHintId}>
        The left and right arrow keys step through the shot, and each reading is
        read out.
      </p>
      <p className={styles.visuallyHidden} role="status">
        {keyboardReadout ? reading : null}
      </p>
      {/*
        `group`, not `img`: the container holds the legend's toggle buttons,
        and `img` makes its whole subtree presentational — which both hides
        those buttons from assistive tech and trips axe's nested-interactive
        rule. `accessibilityLayer` below gives the plot itself keyboard
        traversal, so the chart is genuinely interactive, not a picture.

        The ratio is CSS, not recharts' `aspect`, so fullscreen can shrink the
        chart to fit. See `.plot` in ShotGraph.module.css.
      */}
      <ResponsiveContainer
        aria-describedby={descriptionId}
        aria-label={title}
        className={styles.plot}
        height="100%"
        onBlur={handleBlur}
        onFocus={handleFocus}
        onKeyDown={handleKeyDown}
        onPointerDown={stopReadout}
        onPointerMove={stopReadout}
        role="group"
        style={{ aspectRatio: tokens.aspect }}
        width="100%"
      >
        <ComposedChart
          accessibilityLayer
          aria-describedby={surfaceHintId}
          aria-label="Shot readings"
          data={data}
          margin={{
            top: tokens.chartMarginTop,
            /*
             * The negative side margins reclaim padding recharts reserves for
             * one axis per side. A second right-hand axis makes that reclaim
             * wrong: recharts stacks the degrees axis outboard of the weight
             * one, and at -30 its tick labels are laid out past the right edge
             * of the SVG and clipped away — the axis is there, reserving width,
             * showing nothing.
             */
            right: showTemperatureAxis ? 6 : tokens.chartMarginX,
            left: tokens.chartMarginX,
            bottom: 5,
          }}
        >
          <defs>
            <linearGradient id="gradPressure" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={COLORS.pressure}
                stopOpacity={0.12}
              />
              <stop offset="100%" stopColor={COLORS.pressure} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="gradFlow" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={COLORS.pumpFlow}
                stopOpacity={0.12}
              />
              <stop offset="100%" stopColor={COLORS.pumpFlow} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="gradWeightFlow" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={COLORS.weightFlow}
                stopOpacity={0.12}
              />
              <stop
                offset="100%"
                stopColor={COLORS.weightFlow}
                stopOpacity={0}
              />
            </linearGradient>
          </defs>
          <CartesianGrid
            horizontal={true}
            vertical={false}
            strokeDasharray={FURNITURE_DASH}
            stroke="var(--color-border-tertiary)"
          />
          <XAxis
            dataKey="time"
            tickFormatter={formatTime}
            stroke="var(--color-text-tertiary)"
            fontSize={tokens.axisFont}
            interval="preserveStartEnd"
            minTickGap={40}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            yAxisId="left"
            domain={PRESSURE_DOMAIN}
            stroke="var(--color-text-tertiary)"
            fontSize={tokens.axisFont}
            tickCount={5}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            yAxisId="right"
            orientation="right"
            domain={[0, "auto"]}
            stroke="var(--color-text-tertiary)"
            fontSize={tokens.axisFont}
            tickCount={5}
            axisLine={false}
            tickLine={false}
          />
          {/*
            Temperature reads in degrees, so it cannot share either scale.

            The window never closes tighter than 88–96 °C: an auto domain over a
            series that holds 93 °C all shot turns ±0.2° of sensor noise into a
            mountain range.
          */}
          <YAxis
            yAxisId="temperature"
            orientation="right"
            domain={temperatureDomain}
            hide={!showTemperatureAxis}
            stroke="var(--color-text-tertiary)"
            fontSize={tokens.axisFont}
            tickCount={4}
            axisLine={false}
            tickLine={false}
            width={38}
          />
          <RechartsTooltip
            content={
              <ChartTooltip
                onReading={keyboardReadout ? setReading : undefined}
              />
            }
            isAnimationActive={false}
            allowEscapeViewBox={{ x: false, y: false }}
            wrapperStyle={{ pointerEvents: "none", zIndex: 10 }}
          />
          {/*
            Recharts sizes the legend from the chart margins: as wide as the
            chart minus both margins, starting at the left margin. The margins
            are negative, so the legend ran 40 px wider than the chart on
            mobile and 60 px wider on desktop. `.root` cut off the ends of its
            outer entries on a 360 px card.
            Pinned to the chart's own box instead.
          */}
          <RechartsLegend
            content={
              <ChartLegend
                hidden={hidden}
                onToggle={toggle}
                hasComparison={!!comparisonMeta}
                mode={mode}
              />
            }
            wrapperStyle={{ left: 0, width: "100%" }}
          />

          {/*
            Profile phases: a boundary line where each one starts, and the
            phase's own name above it.
          */}
          {phases?.map((phase) => (
            <ReferenceArea
              fill="none"
              key={`phase-${phase.index}`}
              label={
                (phase.end - phase.start) / phaseSpan >=
                MIN_LABELLED_PHASE_WIDTH
                  ? {
                      className: PHASE_LABEL_CLASS,
                      fill: "var(--color-text-tertiary)",
                      fontSize: tokens.phaseFont,
                      position: "insideTop",
                      value: phase.label,
                    }
                  : undefined
              }
              stroke="none"
              x1={phase.start}
              x2={phase.end}
              yAxisId="left"
            />
          ))}
          {phases?.slice(1).map((phase) => (
            <ReferenceLine
              key={`phase-edge-${phase.index}`}
              stroke="var(--color-border-secondary)"
              strokeDasharray={FURNITURE_DASH}
              strokeWidth={0.5}
              x={phase.start}
              yAxisId="left"
            />
          ))}

          {/*
            Pressure collapses: a band over each fall the server reports. It
            has a fill and no stroke, so the Chart accessibility story has no
            new stroke to measure. Like the phases, it marks a span of the
            shot rather than a reading, so it stays when a series is hidden.
            Only the primary shot's falls are drawn: one band colour for two
            shots could not say which shot fell.
          */}
          {collapses?.map((collapse) => (
            <ReferenceArea
              className={COLLAPSE_BAND_CLASS}
              fill={COLORS.pressure}
              fillOpacity={COLLAPSE_BAND_OPACITY}
              key={`collapse-${collapse.startSec}`}
              stroke="none"
              x1={collapse.startSec}
              x2={collapse.endSec}
              yAxisId="left"
            />
          ))}

          {/*
            Area fills — subtle gradients under primary lines. `tooltipType`
            keeps them, and the goal lines below, out of the tooltip payload
            entirely, which is what lets the tooltip identify a series by its
            data key instead of sniffing its display name for "Area"/"Goal".
          */}
          {show("pressure") && (
            <Area
              yAxisId="left"
              type="monotone"
              dataKey="pressure"
              fill="url(#gradPressure)"
              isAnimationActive={false}
              stroke="none"
              connectNulls
              legendType="none"
              name="pressureArea"
              tooltipType="none"
            />
          )}
          {show("pumpFlow") && (
            <Area
              yAxisId="left"
              type="monotone"
              dataKey="pumpFlow"
              fill="url(#gradFlow)"
              isAnimationActive={false}
              stroke="none"
              connectNulls
              legendType="none"
              name="flowArea"
              tooltipType="none"
            />
          )}
          {show("weightFlow") && (
            <Area
              yAxisId="left"
              type="monotone"
              dataKey="weightFlow"
              fill="url(#gradWeightFlow)"
              isAnimationActive={false}
              stroke="none"
              connectNulls
              legendType="none"
              name="weightFlowArea"
              tooltipType="none"
            />
          )}

          {/* Target lines — subtle dashed */}
          {show("pressure") && (
            <Line
              yAxisId="left"
              type="monotone"
              dataKey="targetPressure"
              isAnimationActive={false}
              name="Pressure Goal"
              stroke={COLORS.targetPressure}
              dot={false}
              strokeWidth={1}
              strokeDasharray={TARGET_DASH}
              connectNulls
              legendType="none"
              tooltipType="none"
            />
          )}
          {show("pumpFlow") && (
            <Line
              yAxisId="left"
              type="monotone"
              dataKey="targetPumpFlow"
              isAnimationActive={false}
              name="Flow Goal"
              stroke={COLORS.targetPumpFlow}
              dot={false}
              strokeWidth={1}
              strokeDasharray={TARGET_DASH}
              connectNulls
              legendType="none"
              tooltipType="none"
            />
          )}

          {PRIMARY_SERIES.map(renderSeries)}
          {comparisonMeta && COMPARISON_SERIES.map(renderSeries)}

          {/* Metric annotations */}
          {renderAnnotations({
            markers,
            primaryFont: tokens.annotationFont,
            comparisonFont: tokens.annotationFontCmp,
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Whether a focus event is the plot's own surface, not a legend button. */
function isPlotSurface(target: EventTarget): boolean {
  return target instanceof Element && target.matches("svg.recharts-surface");
}

/**
 * Keys that only modify another key. Alt+Tab and Cmd+Tab send their Alt or
 * Meta keydown to the page before the window loses focus, so a mouse user who
 * switches windows from the keyboard presses one of these and nothing else.
 */
const MODIFIER_KEYS = new Set([
  "Alt",
  "AltGraph",
  "Control",
  "Meta",
  "OS",
  "Shift",
]);

/**
 * How the user last acted on the page: with a key or with a pointer. The plot
 * reads it when it takes focus, to tell focus from Tab apart from focus from a
 * click. It starts at "keyboard", so focus that no input caused, such as a
 * screen reader moving to the plot, turns the readout on.
 *
 * It listens on the whole page, in the capture phase, because the key or
 * press that moves focus to the plot can happen anywhere: Tab on a legend
 * button, or a tap on the plot itself. A modifier key on its own does not
 * count, so a window switch from the keyboard after a click says nothing.
 */
function useLastInput(): RefObject<"keyboard" | "pointer"> {
  const last = useRef<"keyboard" | "pointer">("keyboard");
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(event.key)) last.current = "keyboard";
    };
    const onPointer = () => {
      last.current = "pointer";
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  return last;
}

/** Total time the phase regions cover; 1 when there are none, to avoid /0. */
function phaseWidth(phases: PhaseRegion[] | undefined): number {
  if (!phases || phases.length === 0) return 1;
  const start = phases[0]?.start ?? 0;
  const end = phases.at(-1)?.end ?? 0;
  return end - start || 1;
}

function temperatureDomain([min, max]: readonly [number, number]): [
  number,
  number,
] {
  return [Math.min(min - 1, 88), Math.max(max + 1, 96)];
}

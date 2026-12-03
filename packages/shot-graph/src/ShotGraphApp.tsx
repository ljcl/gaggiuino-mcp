import {
  AppShell,
  type AppShellProps,
  CollapseIcon,
  callServerToolData,
  canDownloadFiles,
  type DisplayModeControl,
  DownloadIcon,
  describeRenderError,
  describeToolError,
  downloadTextFile,
  ErrorBoundary,
  ErrorState,
  ExpandIcon,
  type FocusTracker,
  isRetryable,
  type LayoutMode,
  PressureFlowIcon,
  readToolJson,
  type ShellHostContext,
  Skeleton,
  ToolbarButton,
  type ToolInputEnd,
  type UseHostRootOptions,
  useDisplayMode,
  useFocusHandoff,
  useFocusTracker,
  useHostRoot,
  useModelContextSync,
  useServerToolData,
} from "@gaggiuino/ui";
import { type App as McpApp } from "@modelcontextprotocol/ext-apps";
import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { describeComparisonShown } from "./a11y";
import { type PressureCollapse } from "./collapse";
import { DEFAULT_HIDDEN_SERIES } from "./constants";
import {
  buildRenderFailureSummary,
  buildShotContextSummary,
} from "./contextSummary";
import { shotCsv, shotCsvFilename } from "./csv";
import { HANDSHAKE } from "./handshake";
import {
  extractAnnotations,
  extractCollapses,
  extractMeta,
  toChartData,
} from "./normalize";
import { PressureFlowPlot } from "./PressureFlowPlot";
import { derivePhaseRegions } from "./phases";
import { ShotGraph } from "./ShotGraph";
import chartStyles from "./ShotGraph.module.css";
import { COMPARE_CONTROLS } from "./ShotHeader";
import { checkShotData } from "./shotData";
import { parseToolArgs, type ToolArgs } from "./toolArgs";
import { type Annotation, type ShotData, type ShotMeta } from "./types";

/** App-visibility tool that serves the raw shot JSON this chart plots. */
const RAW_JSON_TOOL = "get_shot_raw_json";

/**
 * App-visibility tool that resolves "the shot before this one" server-side:
 * shot ids have gaps, so `id - 1` is not the previous shot.
 */
const PREVIOUS_JSON_TOOL = "get_previous_shot_json";

function parseShot(result: CallToolResult, toolName: string): ShotData {
  return readToolJson(result, toolName, checkShotData);
}

type ViewMode = "timeline" | "pressureFlow";

/**
 * Where keyboard focus goes when the compare flow removes the control that
 * had it, in order. Each step of the flow removes the button the user just
 * pressed:
 *
 * - A comparison arrives, or comes back, and "Dismiss comparison" replaces
 *   the compare button.
 * - The comparison is dismissed, or a banner's Retry starts a new attempt,
 *   and the compare button comes back.
 * - The comparison fails, and the banner replaces the compare button. Focus
 *   goes to its Retry, or to the message when the failure is final.
 *
 * The same list serves a Retry that mounts the chart again, after a render
 * error or a failed load. Focus goes to the compare button when the chart
 * arrives, or to the Retry of an error that comes instead.
 */
const COMPARE_FOCUS_SUCCESSORS = [
  COMPARE_CONTROLS.dismiss,
  COMPARE_CONTROLS.request,
  '[role="alert"] button',
  '[role="alert"]',
] as const;

/**
 * Where keyboard focus goes when a render error replaces the chart: the
 * error view's Retry.
 */
const RENDER_FAILURE_FOCUS_SUCCESSORS = ['[role="alert"] button'] as const;

/** The parts of the view that the model is told about. */
interface SummarizedView {
  annotations: readonly Annotation[];
  collapses: readonly PressureCollapse[];
  comparisonAnnotations?: readonly Annotation[];
  comparisonMeta?: ShotMeta;
  primaryMeta: ShotMeta;
}

/**
 * The model context for a view. The render path and "Compare previous" both
 * use it. A comparison then gives the same string on both paths, so the
 * debounced sync skips the summary that the comparison already sent.
 */
function summarizeView(
  view: SummarizedView,
  hidden: ReadonlySet<string>,
  viewMode: ViewMode,
): string {
  return buildShotContextSummary({
    annotations: view.annotations,
    collapses: view.collapses,
    comparison: view.comparisonMeta,
    comparisonAnnotations: view.comparisonAnnotations,
    hidden,
    primary: view.primaryMeta,
    view: viewMode,
  });
}

/** The toolbar button that enters and leaves fullscreen. */
function FullscreenButton({
  display,
  mode,
}: {
  display: DisplayModeControl;
  mode: LayoutMode;
}) {
  return (
    <ToolbarButton
      label={display.isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
      mode={mode}
      onClick={display.toggleFullscreen}
      pressed={display.isFullscreen}
    >
      {display.isFullscreen ? <CollapseIcon /> : <ExpandIcon />}
    </ToolbarButton>
  );
}

interface AppContentProps {
  app: McpApp;
  toolArgs: ToolArgs;
  display: DisplayModeControl;
  /** The card's focus tracker. `ShotGraphApp` owns it, above the boundary. */
  focus: FocusTracker<HTMLDivElement>;
  hostContext: ShellHostContext;
  mode: LayoutMode;
  slowAfterMs?: number;
  contextDebounceMs?: number;
}

function AppContent({
  app,
  toolArgs,
  display,
  focus,
  hostContext,
  mode,
  slowAfterMs,
  contextDebounceMs,
}: AppContentProps) {
  const primary = useServerToolData<ShotData>({
    app,
    arguments: { shot_id: toolArgs.shot_id },
    parse: parseShot,
    slowAfterMs,
    toolName: RAW_JSON_TOOL,
  });

  // A comparison the host asked for up front, versus one the user asked for by
  // clicking "Compare previous". They are tracked apart so a failure in either
  // can name itself.
  const hostComparison = useServerToolData<ShotData>({
    app,
    arguments: toolArgs.compare_shot_id
      ? { shot_id: toolArgs.compare_shot_id }
      : null,
    parse: parseShot,
    slowAfterMs,
    toolName: RAW_JSON_TOOL,
  });

  const [userComparison, setUserComparison] = useState<ShotData | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<{
    message: string;
    retryable: boolean;
  } | null>(null);
  const [comparisonDismissed, setComparisonDismissed] = useState(false);
  // Counts "Compare previous" clicks and dismissals, and moves once more when
  // the chart unmounts. A compare that finds the count moved on while it
  // waited was overtaken, and tells the model nothing.
  const compareRequest = useRef(0);
  useEffect(
    () => () => {
      // New tool input or a render error replaced this chart. A compare still
      // in flight belongs to it, so it must not reach the model.
      compareRequest.current += 1;
    },
    [],
  );
  const [hiddenSeries, setHiddenSeries] = useState<ReadonlySet<string>>(
    DEFAULT_HIDDEN_SERIES,
  );
  const [viewMode, setViewMode] = useState<ViewMode>("timeline");
  // The view on screen now. "Compare previous" reads it when the shot
  // arrives, not when the user clicked. The lookup can take seconds, and the
  // user can switch the view or hide a series while it runs.
  const onScreen = useRef({ hiddenSeries, viewMode });
  onScreen.current = { hiddenSeries, viewMode };

  const primaryShot = primary.data;
  const comparisonShot = comparisonDismissed
    ? null
    : (userComparison ?? hostComparison.data);

  const view = useMemo(() => {
    if (!primaryShot) return null;
    return {
      annotations: extractAnnotations(primaryShot),
      chartData: toChartData(primaryShot, comparisonShot ?? undefined),
      collapses: extractCollapses(primaryShot),
      comparisonAnnotations: comparisonShot
        ? extractAnnotations(comparisonShot)
        : undefined,
      comparisonMeta: comparisonShot ? extractMeta(comparisonShot) : undefined,
      phases: derivePhaseRegions(primaryShot),
      primaryMeta: extractMeta(primaryShot),
    };
  }, [primaryShot, comparisonShot]);

  const contextSummary = useMemo(
    () => (view ? summarizeView(view, hiddenSeries, viewMode) : null),
    // `viewMode` is load-bearing in this list. `useModelContextSync` drops a
    // summary identical to the last one it sent, so a view switch that did not
    // change the string would be silently suppressed and the model would keep
    // describing the chart the user just navigated away from.
    [view, hiddenSeries, viewMode],
  );
  const { flush: flushContext } = useModelContextSync(
    app,
    contextSummary,
    contextDebounceMs,
  );

  useFocusHandoff(focus, COMPARE_FOCUS_SUCCESSORS);

  const handleRequestCompare = useCallback(async () => {
    if (!view) return;
    compareRequest.current += 1;
    const request = compareRequest.current;
    setCompareLoading(true);
    setCompareError(null);
    let shot: ShotData;
    try {
      shot = await callServerToolData(
        app,
        PREVIOUS_JSON_TOOL,
        { shot_id: view.primaryMeta.id },
        parseShot,
      );
    } catch (error) {
      setCompareError({
        message: describeToolError(error),
        retryable: isRetryable(error),
      });
      return;
    } finally {
      setCompareLoading(false);
    }
    // The chart this compare was for went while it waited. Its context and
    // its message would describe a view that is not on screen.
    if (request !== compareRequest.current) return;
    setComparisonDismissed(false);
    setUserComparison(shot);

    // The message asks the model about numbers that only the context carries.
    // A host may hold a context update until the next user message, and this
    // message is that message. So send the comparison first, without the
    // debounce, and wait for the host to answer. `flush` never rejects, so a
    // refused update does not stop the message.
    await flushContext(
      summarizeView(
        {
          ...view,
          comparisonAnnotations: extractAnnotations(shot),
          comparisonMeta: extractMeta(shot),
        },
        onScreen.current.hiddenSeries,
        onScreen.current.viewMode,
      ),
    );
    // The user dismissed the comparison, or the chart went, while the host
    // answered. There is no comparison left to ask about.
    if (request !== compareRequest.current) return;
    app
      .sendMessage({
        content: [
          {
            text: `I'm now comparing shot #${view.primaryMeta.id} with the previous shot #${shot.id}. Can you briefly analyze the differences between these two shots?`,
            type: "text",
          },
        ],
        role: "user",
      })
      .catch(() => {});
  }, [app, view, flushContext]);

  const handleDismissCompare = useCallback(() => {
    compareRequest.current += 1;
    setComparisonDismissed(true);
    setUserComparison(null);
    setCompareError(null);
  }, []);

  // A comparison the host asked for is not fetched again: its data is still
  // here, so showing it again only undoes the dismissal.
  const handleRestoreComparison = useCallback(() => {
    setComparisonDismissed(false);
  }, []);

  const handleExport = useCallback(() => {
    if (!view) return;
    // A declined or cancelled download is a normal outcome of the host's own
    // save dialog, so there is nothing to report back to the user.
    downloadTextFile(app, {
      filename: shotCsvFilename(view.primaryMeta, view.comparisonMeta),
      mimeType: "text/csv",
      text: shotCsv(view.chartData, view.comparisonMeta !== undefined),
    }).catch(() => {});
  }, [app, view]);

  const canExport = canDownloadFiles(app) && view !== null;
  const showPressureFlow = viewMode === "pressureFlow";
  const shell = {
    // `canExport` already implies `view !== null`, so the view toggle and
    // fullscreen are the only two independent reasons for a toolbar.
    actions:
      view !== null || display.canFullscreen ? (
        <>
          {view !== null && (
            <ToolbarButton
              label={
                showPressureFlow
                  ? "Show pressure and flow over time"
                  : "Show pressure against flow"
              }
              mode={mode}
              onClick={() =>
                setViewMode(showPressureFlow ? "timeline" : "pressureFlow")
              }
              pressed={showPressureFlow}
            >
              <PressureFlowIcon />
            </ToolbarButton>
          )}
          {canExport && (
            <ToolbarButton
              label="Export CSV"
              mode={mode}
              onClick={handleExport}
            >
              <DownloadIcon />
            </ToolbarButton>
          )}
          {display.canFullscreen && (
            <FullscreenButton display={display} mode={mode} />
          )}
        </>
      ) : undefined,
    displayMode: display.displayMode,
    mode,
    ref: focus.container,
    safeAreaInsets: hostContext.safeAreaInsets,
  };

  if (primary.status !== "ready" && primary.status !== "error") {
    return (
      <AppShell {...shell}>
        <Skeleton
          message={
            primary.status === "slow"
              ? "Still waiting on the machine…"
              : undefined
          }
        />
      </AppShell>
    );
  }

  if (!view) {
    return (
      <AppShell {...shell}>
        <ErrorState
          message={
            primary.error ?? "The machine returned no data for this shot."
          }
          mode={mode}
          onRetry={primary.retryable ? primary.retry : undefined}
          title="Couldn't load this shot"
        />
      </AppShell>
    );
  }

  // A failed comparison leaves the primary chart perfectly readable, so it is
  // reported in a banner rather than replacing the view. Retry shows only when
  // a retry could change the answer: "there is no shot older than #32" is
  // final.
  const comparisonFailure = compareError
    ? {
        message: compareError.message,
        onRetry: compareError.retryable ? handleRequestCompare : undefined,
      }
    : hostComparison.status === "error" && hostComparison.error
      ? {
          message: hostComparison.error,
          onRetry: hostComparison.retryable ? hostComparison.retry : undefined,
        }
      : null;

  // Host-initiated comparison: the user can dismiss it and bring it back, but
  // "compare previous" would fight the argument the tool was called with.
  const hostInitiatedCompare = toolArgs.compare_shot_id !== undefined;
  const hostComparisonPending =
    hostComparison.status === "loading" || hostComparison.status === "slow";
  const compare = hostInitiatedCompare
    ? {
        label: `Compare #${toolArgs.compare_shot_id}`,
        loading: hostComparisonPending,
        // While it loads, the button shows that it is loading. Once it is
        // dismissed, the button brings it back. A failure is the banner's.
        onRequest:
          hostComparisonPending ||
          (comparisonDismissed && hostComparison.data !== null)
            ? handleRestoreComparison
            : undefined,
      }
    : {
        label: undefined,
        loading: compareLoading,
        // While a failure shows, the button goes. A retryable failure's banner
        // owns the Retry, as on the host path, so there is no second button
        // that does the same thing. A final failure means there is no
        // previous shot to fetch, so neither is offered.
        onRequest: compareError ? undefined : handleRequestCompare,
      };

  return (
    <AppShell {...shell}>
      {comparisonFailure && (
        <ErrorState
          message={comparisonFailure.message}
          mode={mode}
          onRetry={comparisonFailure.onRetry}
          retrying={compareLoading}
          variant="banner"
        />
      )}
      {/*
        A sighted user sees the overlay arrive. A screen reader user hears it
        here. The region stays mounted across both views, so switching views
        does not announce the comparison again. A failure is the banner's to
        announce.
      */}
      <p className={chartStyles.visuallyHidden} role="status">
        {view.comparisonMeta
          ? describeComparisonShown(view.primaryMeta, view.comparisonMeta)
          : null}
      </p>
      {showPressureFlow ? (
        <PressureFlowPlot
          compareLabel={compare.label}
          compareLoading={compare.loading}
          comparisonMeta={view.comparisonMeta}
          data={view.chartData}
          mode={mode}
          onDismissCompare={comparisonShot ? handleDismissCompare : undefined}
          onRequestCompare={compare.onRequest}
          primaryMeta={view.primaryMeta}
        />
      ) : (
        <ShotGraph
          annotations={view.annotations}
          collapses={view.collapses}
          comparisonAnnotations={view.comparisonAnnotations}
          compareLabel={compare.label}
          compareLoading={compare.loading}
          comparisonMeta={view.comparisonMeta}
          data={view.chartData}
          hidden={hiddenSeries}
          mode={mode}
          onDismissCompare={comparisonShot ? handleDismissCompare : undefined}
          onRequestCompare={compare.onRequest}
          onVisibilityChange={setHiddenSeries}
          phases={view.phases}
          primaryMeta={view.primaryMeta}
        />
      )}
    </AppShell>
  );
}

interface RenderFailureProps {
  app: McpApp;
  contextDebounceMs?: number;
  error: Error;
  focus: FocusTracker<HTMLDivElement>;
  retry: () => void;
  shell: Omit<AppShellProps, "children">;
  shotId: string;
}

/**
 * What the card shows after the chart threw while it rendered: the error and
 * a Retry. It also tells the model that no chart is on screen. The chart's
 * own sync sends nothing when it unmounts, so without this the model keeps a
 * summary of a chart the user cannot see.
 *
 * The error removes the control that had focus, so focus moves to the Retry.
 */
function RenderFailure({
  app,
  contextDebounceMs,
  error,
  focus,
  retry,
  shell,
  shotId,
}: RenderFailureProps) {
  useFocusHandoff(focus, RENDER_FAILURE_FOCUS_SUCCESSORS);
  const message = describeRenderError(error);
  useModelContextSync(
    app,
    buildRenderFailureSummary(shotId, message),
    contextDebounceMs,
  );
  return (
    <AppShell {...shell}>
      <ErrorState
        message={message}
        mode={shell.mode}
        onRetry={retry}
        title="Couldn't draw this shot"
      />
    </AppShell>
  );
}

/**
 * The message for the states before the chart can exist at all: connecting,
 * a failed connection, waiting, and a cancelled call. It is a live region.
 * Each of those states renders it at the same place in one `AppShell`, so
 * React keeps the one node and changes only its text. A screen reader
 * announces that change. It does not reliably announce a live region that is
 * added with its text already in it, so a new node for the cancel could go
 * unheard.
 */
function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" style={{ color: "var(--color-text-secondary)" }}>
      {children}
    </div>
  );
}

/** The text of the `Notice` that stands in for the chart before it exists. */
function noticeText(
  connectError: Error | null,
  app: McpApp | null,
  end: ToolInputEnd | null,
): string {
  if (connectError) return `Connection error: ${connectError.message}`;
  if (!app) return "Connecting…";
  if (end?.kind !== "cancelled") return "Waiting for shot data…";
  const cancelled = "The tool call was cancelled, so there is no shot to show.";
  return end.reason
    ? `${cancelled} The host gave this reason: ${end.reason}`
    : cancelled;
}

export interface ShotGraphAppProps {
  /**
   * Test seam, passed through to `useHostRoot`. Stories pass a fake host's
   * hook. Production leaves it unset and connects to the real host frame.
   */
  useConnect?: UseHostRootOptions<ToolArgs>["useConnect"];
  /**
   * How long a shot load may run before the app says it is slow. Stories
   * shorten it. Production leaves it unset and gets `DEFAULT_SLOW_AFTER_MS`.
   */
  slowAfterMs?: number;
  /**
   * How long the view must hold still before the model is told about it.
   * Stories lengthen it, so two clicks land inside one window on a slow
   * machine. Production leaves it unset and gets
   * `DEFAULT_CONTEXT_DEBOUNCE_MS`.
   */
  contextDebounceMs?: number;
}

/**
 * The whole shot-graph app: connect to the host, wait for the tool's
 * arguments, then load and draw the shot. `main.tsx` mounts it. Stories render
 * it with a fake host (`@gaggiuino/ui/fake-app`).
 */
export function ShotGraphApp({
  useConnect,
  slowAfterMs,
  contextDebounceMs,
}: ShotGraphAppProps) {
  const { app, connectError, hostContext, mode, toolInput, toolInputEnd } =
    useHostRoot<ToolArgs>({
      ...HANDSHAKE,
      parseToolInput: parseToolArgs,
      useConnect,
    });
  // The display mode lives above the error boundary. A remount of the chart
  // then keeps the mode the host granted, and the error views below can
  // still leave fullscreen.
  const display = useDisplayMode(app, hostContext);
  // So does the focus tracker. A render error swaps the chart for the error
  // view, and Retry swaps it back. Each swap removes the control that had
  // focus, and the side that takes over must know which one it was.
  const cardRef = useRef<HTMLDivElement>(null);
  const focus = useFocusTracker(cardRef);

  // The card chrome for the states that have no chart. They keep the
  // fullscreen toggle: a fault that happens only in fullscreen would throw
  // again on Retry, and the user needs a way out of it.
  const shell = {
    actions: display.canFullscreen ? (
      <FullscreenButton display={display} mode={mode} />
    ) : undefined,
    displayMode: display.displayMode,
    mode,
    ref: cardRef,
    safeAreaInsets: hostContext.safeAreaInsets,
  };

  // Every state before the chart keeps the card and its fullscreen toggle.
  // Nothing here can be retried: with no shot id there is nothing to fetch.
  if (connectError || !app || !toolInput) {
    if (toolInputEnd?.kind === "invalid") {
      // `role="alert"` is announced when it is added, so this one can replace
      // the notice.
      return (
        <AppShell {...shell}>
          <ErrorState
            message="The tool's arguments have no usable shot_id, so there is no shot to show."
            title="Couldn't show a shot"
          />
        </AppShell>
      );
    }
    return (
      <AppShell {...shell}>
        <Notice>{noticeText(connectError, app, toolInputEnd)}</Notice>
      </AppShell>
    );
  }

  // The key is the input. New arguments from the host mount the chart from
  // the start, as a new tool call would: a caught render error, a final
  // compare failure, a dismissed comparison and a compare still in flight all
  // belonged to the old shot. The same arguments sent again keep the key, so
  // nothing starts over.
  return (
    <ErrorBoundary
      fallback={({ error, retry }) => (
        <RenderFailure
          app={app}
          contextDebounceMs={contextDebounceMs}
          error={error}
          focus={focus}
          retry={retry}
          shell={shell}
          shotId={toolInput.shot_id}
        />
      )}
      key={`${toolInput.shot_id}:${toolInput.compare_shot_id ?? ""}`}
    >
      <AppContent
        app={app}
        contextDebounceMs={contextDebounceMs}
        display={display}
        focus={focus}
        hostContext={hostContext}
        mode={mode}
        slowAfterMs={slowAfterMs}
        toolArgs={toolInput}
      />
    </ErrorBoundary>
  );
}

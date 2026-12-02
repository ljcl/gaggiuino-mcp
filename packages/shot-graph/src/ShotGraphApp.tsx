import {
  AppShell,
  CollapseIcon,
  callServerToolData,
  canDownloadFiles,
  DownloadIcon,
  describeToolError,
  downloadTextFile,
  ErrorState,
  ExpandIcon,
  type LayoutMode,
  PressureFlowIcon,
  readToolJson,
  type ShellHostContext,
  Skeleton,
  ToolbarButton,
  type UseHostRootOptions,
  useDisplayMode,
  useHostRoot,
  useModelContextSync,
  useServerToolData,
} from "@gaggiuino/ui";
import { type App as McpApp } from "@modelcontextprotocol/ext-apps";
import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useCallback, useMemo, useState } from "react";
import { type PressureCollapse } from "./collapse";
import { DEFAULT_HIDDEN_SERIES } from "./constants";
import { buildShotContextSummary } from "./contextSummary";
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

interface AppContentProps {
  app: McpApp;
  toolArgs: ToolArgs;
  hostContext: ShellHostContext;
  mode: LayoutMode;
  slowAfterMs?: number;
  contextDebounceMs?: number;
}

function AppContent({
  app,
  toolArgs,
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
  const [compareError, setCompareError] = useState<string | null>(null);
  const [comparisonDismissed, setComparisonDismissed] = useState(false);
  const [hiddenSeries, setHiddenSeries] = useState<ReadonlySet<string>>(
    DEFAULT_HIDDEN_SERIES,
  );
  const [viewMode, setViewMode] = useState<ViewMode>("timeline");

  const { canFullscreen, displayMode, isFullscreen, toggleFullscreen } =
    useDisplayMode(app, hostContext);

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

  const handleRequestCompare = useCallback(async () => {
    if (!view) return;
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
      setCompareError(describeToolError(error));
      return;
    } finally {
      setCompareLoading(false);
    }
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
        hiddenSeries,
        viewMode,
      ),
    );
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
  }, [app, view, hiddenSeries, viewMode, flushContext]);

  const handleDismissCompare = useCallback(() => {
    setComparisonDismissed(true);
    setUserComparison(null);
    setCompareError(null);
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
      view !== null || canFullscreen ? (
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
          {canFullscreen && (
            <ToolbarButton
              label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              mode={mode}
              onClick={toggleFullscreen}
              pressed={isFullscreen}
            >
              {isFullscreen ? <CollapseIcon /> : <ExpandIcon />}
            </ToolbarButton>
          )}
        </>
      ) : undefined,
    displayMode,
    mode,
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
          onRetry={primary.retry}
          title="Couldn't load this shot"
        />
      </AppShell>
    );
  }

  // A failed comparison leaves the primary chart perfectly readable, so it is
  // reported in a banner rather than replacing the view.
  const comparisonFailure = compareError
    ? { message: compareError, onRetry: handleRequestCompare }
    : hostComparison.status === "error" && hostComparison.error
      ? { message: hostComparison.error, onRetry: hostComparison.retry }
      : null;

  // Host-initiated comparison: the user can dismiss it, but "compare previous"
  // would fight the argument the tool was called with.
  const hostInitiatedCompare = toolArgs.compare_shot_id !== undefined;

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
      {showPressureFlow ? (
        <PressureFlowPlot
          comparisonMeta={view.comparisonMeta}
          compareLoading={compareLoading}
          data={view.chartData}
          mode={mode}
          onDismissCompare={comparisonShot ? handleDismissCompare : undefined}
          onRequestCompare={
            hostInitiatedCompare ? undefined : handleRequestCompare
          }
          primaryMeta={view.primaryMeta}
        />
      ) : (
        <ShotGraph
          annotations={view.annotations}
          collapses={view.collapses}
          comparisonAnnotations={view.comparisonAnnotations}
          comparisonMeta={view.comparisonMeta}
          compareLoading={compareLoading}
          data={view.chartData}
          hidden={hiddenSeries}
          mode={mode}
          onDismissCompare={comparisonShot ? handleDismissCompare : undefined}
          onRequestCompare={
            hostInitiatedCompare ? undefined : handleRequestCompare
          }
          onVisibilityChange={setHiddenSeries}
          phases={view.phases}
          primaryMeta={view.primaryMeta}
        />
      )}
    </AppShell>
  );
}

/** Full-bleed message for the states before the chart can exist at all. */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ color: "var(--color-text-secondary)", padding: "24px" }}>
      {children}
    </div>
  );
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
  const { app, connectError, hostContext, mode, toolInput } =
    useHostRoot<ToolArgs>({
      ...HANDSHAKE,
      parseToolInput: parseToolArgs,
      useConnect,
    });

  if (connectError)
    return <Notice>Connection error: {connectError.message}</Notice>;
  if (!app) return <Notice>Connecting…</Notice>;
  if (!toolInput) return <Notice>Waiting for shot data…</Notice>;

  return (
    <AppContent
      app={app}
      contextDebounceMs={contextDebounceMs}
      hostContext={hostContext}
      mode={mode}
      slowAfterMs={slowAfterMs}
      toolArgs={toolInput}
    />
  );
}

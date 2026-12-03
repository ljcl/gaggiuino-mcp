# packages/ui

These are the rules for `packages/ui/`. The shot graph is the one app on this
shell. Two sections of
[`packages/shot-graph/AGENTS.md`](../shot-graph/AGENTS.md) are about code
here: "Every document is checked where it is read" (`readToolJson` and
`shape.ts`) and "Keyboard focus and narration keep up with the view"
(`useFocusHandoff`). [`.claude/rules/storybook.md`](../../.claude/rules/storybook.md)
has the fake host in `src/__fixtures__/fakeApp.ts`.

## The app shell (`packages/ui`)

Host plumbing lives in `packages/ui/src/host/` so a second espresso view (steam
dashboard, shot trends) starts from the shell rather than a copy of the shot
graph. `ShotGraphApp.tsx` is composition: parse tool input, fetch, render.
`main.tsx` only mounts it, because a module that calls `createRoot` when it loads
cannot render in a story.

| Module | Responsibility |
| --- | --- |
| `useHostRoot` | `useApp` + `useHostStyles`, tool-input parsing, `toolInputEnd` when the input will not come, host-context tracking, mobile/desktop detection |
| `useServerToolData` | Fetch/slow/ready/error/retry state machine over `callServerTool`, with `retryable` for the error and a 60 s limit on every call |
| `useDisplayMode` | `requestDisplayMode`, gated on the host's `availableDisplayModes` |
| `useModelContextSync` | Debounced, deduplicated `updateModelContext`, plus `flush` to send one now |
| `toolResult.ts` | `readToolJson` / `describeToolError` / `isRetryable` — the only place a tool result is read |
| `shape.ts` | `checkObject`, `checkNumber` and the other checks a `readToolJson` caller builds its document check from, and `ShapeError` |
| `download.ts` | `canDownloadFiles`, `downloadTextFile`, `toCsv` |
| `layoutMode.ts` | Pure mobile-detection signals, unit-tested |

`ErrorBoundary` (`packages/ui/src/ErrorBoundary.tsx`) sits beside the
presentational components. It is the shell's one class component, because React
has no hook that catches a render error.

`useFocusHandoff` (`packages/ui/src/useFocusHandoff.ts`) sits there too,
because it reads the page and not the host. When a render removes the control
that has focus, it moves focus to the first successor that exists, so a
keyboard user does not land on `<body>`. `AppShell` takes a `ref` to its card,
which `useFocusTracker` takes as the container to watch. `ShotGraphApp` owns
the tracker above the error boundary, and the chart and the error view each
call `useFocusHandoff` with it. A render error swaps one for the other, and a
Retry swaps them back, so the side that takes over must know which control had
focus. "Keyboard focus and narration keep up with the view", in
`packages/shot-graph/AGENTS.md`, has the rules.

Four rules the shell exists to enforce:

- **Never invent an error message.** `readToolJson` throws `ServerToolError`
  carrying the server's own text, and `describeToolError` passes it through
  untouched. The server writes its diagnostics to be actionable ("the machine
  may be powered off"); replacing them with "Failed to load shot data" throws
  that away. The app words a message itself only where the server never saw
  the fault: a document the app cannot read, a render error, tool input that
  names no shot, and a call the host cancelled. Each says what the app saw and
  nothing more. An unreadable document names no content, not JSON, or the path
  that has the wrong shape. A render error gives the error's own message.
- **Every host capability is gated before it is offered.** Fullscreen renders
  only when `availableDisplayModes` includes it; export only when the host
  advertises `downloadFile`. A button that silently does nothing is worse than
  no button. The gate has a second half: the app declares each display mode it
  offers in the `capabilities` it passes to `useHostRoot`, which `ui/initialize`
  sends as `appCapabilities`. The spec lets a host decline a mode the app did
  not declare, and then the fullscreen button would do nothing. The shot graph
  declares its modes in `handshake.ts`, which `ShotGraphApp.tsx` passes to
  `useHostRoot`, and `handshake.test.ts` checks the list.
- **Components stay presentational.** `AppShell`, `ErrorState`, and
  `ToolbarButton` take props, not an `App`, so Storybook renders every state
  and the hooks stay the only thing that touches the host. That includes the
  layout: `ToolbarButton` and `ErrorState` take the layout `mode`, and `Legend`
  takes a `size`. On mobile each control clears the 44 px touch-target
  guideline. `ToolbarButton` is 44×44, and `ErrorState`'s retry and each touch
  `Legend` entry are at least 44 px tall. These stories assert the sizes:
  `ToolbarButton`'s `Touch`, `AppShell`'s `MobileWithActions`, `ErrorState`'s
  `MobileBanner` and `Legend`'s `Touch`. `ErrorState` defaults to the desktop
  size, so each caller must pass `mode`. `ShotGraphApp`'s `MobileRenderError`
  checks the render-failure Retry, which once had no `mode`.
- **Never leave the card blank or stuck.** Each state ends in something the
  user can read, and offers Retry only where a retry could change the answer.
  - `ShotGraphApp` wraps the chart in `ErrorBoundary`. A render error then
    shows `ErrorState` with the error's own message, not an empty card. Its
    Retry mounts the chart again, which fetches the shot again. The error view
    also tells the model that no chart is on screen. The chart's own sync sends
    nothing when it unmounts, so the model would keep describing a chart the
    user cannot see.
  - The error views keep the fullscreen toggle. A fault that happens only in
    fullscreen throws again on Retry, so the user needs a way out. The display
    mode is read above the boundary, so it survives a remount of the chart,
    and that read must not throw: a malformed `availableDisplayModes` means no
    fullscreen.
  - The boundary is keyed on the tool input. New arguments from the host mount
    the chart from the start, as a new tool call would. A caught render error,
    a final compare failure and a dismissed comparison belong to the old shot,
    and none of them outlives it. A "Compare previous" still in flight belongs
    to it too. The chart's unmount marks it overtaken, so it sends the model
    neither its context nor its message.
  - The wait for tool input ends when the host cancels the call or sends
    arguments `parseToolInput` refuses (`toolInputEnd`). Both end in a final
    notice with no Retry: with no shot id there is nothing to fetch. Both
    notices keep the card and its fullscreen toggle, like the error views.
    Input the app can render wins over a later cancel or bad payload.
  - Connecting, waiting and the cancel are one `role="status"` node, at one
    place in one `AppShell`. React changes only its text. A screen reader
    announces a change to a live region's text, but not reliably a region
    that is added with its text already in it, so a new node could hide the
    cancel. `ToolCancelled` checks that the node is the same one. Refused
    arguments show `ErrorState` instead, and its `role="alert"` is announced
    when it is added.
  - A server call the host never answers ends 60 s after it was sent. It lands
    in the error state with Retry, like any transport fault. ext-apps'
    `callServerTool` restarts its timeout on every progress notification, so
    `useServerToolData` and `callServerToolData` pass
    `resetTimeoutOnProgress: false`. Otherwise a host that relays progress
    could keep the skeleton up for good.
  - A failure the server marks final (`retryable: false`, read from the
    result's `_meta`) shows no Retry. "There is no shot older than #32" also
    withdraws "Compare previous", which would ask the same question again.
  - Only the server's verdict hides Retry, by design. Every other failure
    keeps it, even one that a retry is unlikely to change, such as a stored
    shot with the wrong shape. The app keeps Retry wherever it cannot be
    sure. A Retry that fails again costs a click. A missing Retry on a fault
    that would clear leaves the user stuck.
  - While a comparison's failure shows, the header offers no compare button.
    The banner owns the Retry, so there is never a second button that does
    the same thing. This holds for "Compare previous" and for a comparison the
    host asked for.

`useHostRoot` seeds host context from `app.getHostContext()` on connect as well
as from `host-context-changed`. This is load-bearing: hosts send
`availableDisplayModes` in the initialize result and may never send it again,
so an app that only listens for the notification never offers fullscreen.

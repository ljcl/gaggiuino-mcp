import { Component, type ReactNode } from "react";

/** What a fallback gets when a child throws while it renders. */
export interface RenderFailure {
  /** What was thrown. A value that is not an `Error` is wrapped in one. */
  error: Error;
  /**
   * Draw the children again. React unmounted them when they threw, so they
   * mount from the start: their state starts over, and an app whose data
   * hooks live inside fetches its data again.
   */
  retry: () => void;
}

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** What to draw in place of the children after one of them throws. */
  fallback: (failure: RenderFailure) => ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Keep a render error from blanking the card.
 *
 * Without a boundary, React unmounts the whole tree when a component throws
 * while it renders, and the user sees an empty card. This draws the fallback
 * instead, so the user sees what went wrong and a way to try again.
 *
 * It catches errors thrown while its children render, and in their lifecycle
 * methods and effects. It does not catch errors in event handlers or promises.
 * Those must still land in state, as `useServerToolData` does. React has no
 * hook for this, so it is a class.
 *
 * A caught error stays until Retry. Give the boundary a `key` made from the
 * input it draws, so new input starts it over. Otherwise the error for the
 * old input hides the new one.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  private readonly retry = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error) return this.props.fallback({ error, retry: this.retry });
    return this.props.children;
  }
}

/**
 * The text to show for a render error. The app found this fault itself, so it
 * says only what it saw: that drawing failed, and the error's own message.
 */
export function describeRenderError(error: Error): string {
  const prefix = "This view stopped with an error while drawing";
  return error.message ? `${prefix}: ${error.message}` : `${prefix}.`;
}

import styles from "./ShotHeader.module.css";
import { type ShotMeta } from "./types";

function MetaSummary({ meta }: { meta: ShotMeta }) {
  return (
    <div>
      <div className={styles.title}>{meta.profileName}</div>
      <div className={styles.subtitle}>
        {meta.weight.toFixed(1)}g in {meta.duration.toFixed(1)}s
      </div>
    </div>
  );
}

/**
 * Compact single-line meta summary for mobile comparison header. Uses a
 * bold profile name inline with the weight/duration to save vertical space.
 */
function InlineMetaSummary({
  meta,
  prefix,
}: {
  meta: ShotMeta;
  prefix?: string;
}) {
  return (
    <div className={styles.inlineSummary}>
      {prefix && <span className={styles.inlinePrefix}>{prefix}</span>}
      <span className={styles.inlineTitle}>{meta.profileName}</span>
      <span className={styles.inlineSubtitle}>
        {meta.weight.toFixed(1)}g in {meta.duration.toFixed(1)}s
      </span>
    </div>
  );
}

/**
 * Selectors for the header's two compare controls. The app hands keyboard
 * focus between them (`useFocusHandoff`), because each one replaces the
 * other: a comparison that arrives removes "Compare previous", and dismissing
 * it removes "Dismiss comparison".
 */
export const COMPARE_CONTROLS = {
  dismiss: '[data-compare-control="dismiss"]',
  request: '[data-compare-control="request"]',
} as const;

/**
 * The button that asks for a comparison.
 *
 * While the comparison loads, the button is `aria-disabled` and ignores
 * presses. It is not `disabled`: a disabled button loses focus, and the
 * keyboard user is dropped onto `<body>`.
 */
function CompareButton({
  className,
  label,
  loading,
  onRequest,
}: {
  className: string;
  label: string;
  loading?: boolean;
  onRequest: () => void;
}) {
  return (
    <button
      aria-disabled={loading || undefined}
      className={className}
      data-compare-control="request"
      data-loading={loading || undefined}
      onClick={loading ? undefined : onRequest}
      type="button"
    >
      {loading ? "Loading..." : label}
    </button>
  );
}

/** The button that removes the comparison. */
function DismissButton({
  className,
  onDismiss,
}: {
  className: string;
  onDismiss: () => void;
}) {
  return (
    <button
      aria-label="Dismiss comparison"
      className={className}
      data-compare-control="dismiss"
      onClick={onDismiss}
      type="button"
    >
      <span aria-hidden="true">✕</span>
    </button>
  );
}

interface ShotHeaderProps {
  primary: ShotMeta;
  comparison?: ShotMeta;
  onRequestCompare?: () => void;
  /**
   * The compare button's text. Defaults to "Compare previous". A comparison
   * the host asked for names its shot instead, because it need not be the
   * previous one.
   */
  compareLabel?: string;
  onDismissCompare?: () => void;
  compareLoading?: boolean;
  mode: "mobile" | "desktop";
}

export function ShotHeader({
  primary,
  comparison,
  onRequestCompare,
  compareLabel = "Compare previous",
  onDismissCompare,
  compareLoading,
  mode,
}: ShotHeaderProps) {
  if (mode === "mobile") {
    return (
      <div className={styles.mobileRoot}>
        {!comparison && <MetaSummary meta={primary} />}
        {!comparison && onRequestCompare && (
          <CompareButton
            className={`${styles.button} ${styles.mobileCompareButton}`}
            label={compareLabel}
            loading={compareLoading}
            onRequest={onRequestCompare}
          />
        )}
        {comparison && (
          <div className={styles.mobileComparisonStack}>
            <InlineMetaSummary meta={primary} />
            <div className={styles.mobileComparisonRow}>
              <InlineMetaSummary meta={comparison} prefix="vs" />
              {onDismissCompare && (
                <DismissButton
                  className={`${styles.button} ${styles.mobileDismissButton}`}
                  onDismiss={onDismissCompare}
                />
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={styles.desktopRoot}
      data-comparison={comparison ? true : undefined}
    >
      <div className={styles.desktopPrimary}>
        <MetaSummary meta={primary} />
        {!comparison && onRequestCompare && (
          <CompareButton
            className={`${styles.button} ${styles.desktopCompareButton}`}
            label={compareLabel}
            loading={compareLoading}
            onRequest={onRequestCompare}
          />
        )}
      </div>
      {comparison && (
        <div className={styles.desktopComparison}>
          <MetaSummary meta={comparison} />
          {onDismissCompare && (
            <DismissButton
              className={`${styles.button} ${styles.desktopDismissButton}`}
              onDismiss={onDismissCompare}
            />
          )}
        </div>
      )}
    </div>
  );
}

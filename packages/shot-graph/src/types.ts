export interface ShotDatapoints {
  timeInShot?: number[];
  pressure?: number[];
  temperature?: number[];
  shotWeight?: number[];
  weightFlow?: number[];
  waterPumped?: number[];
  pumpFlow?: number[];
  targetPressure?: number[];
  targetPumpFlow?: number[];
  /**
   * Any other key, such as `targetTemperature`. The app does not read it, so
   * nothing checks it, and a new key from the server cannot stop the chart.
   */
  [key: string]: unknown;
}

export interface ShotProfile {
  name?: string;
  waterTemperature?: number;
  globalStopConditions?: {
    weight?: number;
    time?: number;
  };
  phases?: Array<{
    type?: string;
    stopConditions?: Record<string, number>;
  }>;
}

/**
 * The shot the server sends as `get_shot_raw_json` and `get_previous_shot_json`.
 *
 * It declares what `apps/server`'s `ShotDataSchema` guarantees, and no more:
 * `profile.name` and `profile.phases` are optional there, so they are optional
 * here. `checkShotData` in `./shotData` checks every field these interfaces
 * declare. Add a field here, and add its check there.
 */
export interface ShotData {
  id: string;
  duration: number;
  datapoints: ShotDatapoints;
  profile: ShotProfile;
}

/** A single data point for Recharts, with time as X and all series as Y values */
export interface ChartDataPoint {
  time: number;
  pressure?: number;
  targetPressure?: number;
  pumpFlow?: number;
  targetPumpFlow?: number;
  weightFlow?: number;
  shotWeight?: number;
  temperature?: number;
  // Comparison shot series (suffixed with "Cmp")
  pressureCmp?: number;
  targetPressureCmp?: number;
  pumpFlowCmp?: number;
  targetPumpFlowCmp?: number;
  weightFlowCmp?: number;
  shotWeightCmp?: number;
  temperatureCmp?: number;
}

/**
 * A span of the shot belonging to one profile phase.
 *
 * The label comes from `profile.phases[].type`.
 */
export interface PhaseRegion {
  /** 0-based position in `profile.phases`. */
  index: number;
  /** Seconds into the shot. */
  start: number;
  end: number;
  /** Display label, e.g. "Flow" or "Pressure". */
  label: string;
}

/** A key-metric annotation rendered as a ReferenceDot on the chart */
export interface Annotation {
  time: number;
  value: number;
  yAxisId: "left" | "right";
  label: string;
  color: string;
  /** Used to pair primary/comparison annotations for the same metric */
  metric: string;
}

/** Metadata displayed in the header above the chart */
export interface ShotMeta {
  id: string;
  profileName: string;
  duration: number;
  weight: number;
}

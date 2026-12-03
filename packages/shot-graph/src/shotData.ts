import {
  checkArray,
  checkNumber,
  checkObject,
  checkString,
  childPath,
} from "@gaggiuino/ui";
import { type ShotData, type ShotDatapoints } from "./types";

type Check = (value: unknown, path: string) => unknown;

/** Check `object[key]` when it is present. An absent key passes. */
function optionalField(
  object: Record<string, unknown>,
  path: string,
  key: string,
  check: Check,
): void {
  const value = object[key];
  if (value !== undefined) check(value, childPath(path, key));
}

/** The keys a type names, without its index signature. */
type NamedKeys<T> = keyof {
  [K in keyof T as string extends K
    ? never
    : number extends K
      ? never
      : K]: T[K];
};

/**
 * Every series `ShotDatapoints` names. It is a record and not a list, so the
 * compiler fails here when the type gains a series that this check skips.
 */
const SERIES: Record<NamedKeys<ShotDatapoints>, true> = {
  pressure: true,
  pumpFlow: true,
  shotWeight: true,
  targetPressure: true,
  targetPumpFlow: true,
  temperature: true,
  timeInShot: true,
  waterPumped: true,
  weightFlow: true,
};

const checkNumberSeries: Check = (value, path) => {
  for (const [index, sample] of checkArray(value, path).entries()) {
    checkNumber(sample, childPath(path, index));
  }
};

const checkStopConditions: Check = (value, path) => {
  for (const [key, limit] of Object.entries(checkObject(value, path))) {
    checkNumber(limit, childPath(path, key));
  }
};

const checkGlobalStopConditions: Check = (value, path) => {
  const stop = checkObject(value, path);
  optionalField(stop, path, "time", checkNumber);
  optionalField(stop, path, "weight", checkNumber);
};

const checkPhase: Check = (value, path) => {
  const phase = checkObject(value, path);
  optionalField(phase, path, "stopConditions", checkStopConditions);
  optionalField(phase, path, "type", checkString);
};

const checkPhases: Check = (value, path) => {
  for (const [index, phase] of checkArray(value, path).entries()) {
    checkPhase(phase, childPath(path, index));
  }
};

const checkProfile: Check = (value, path) => {
  const profile = checkObject(value, path);
  optionalField(
    profile,
    path,
    "globalStopConditions",
    checkGlobalStopConditions,
  );
  optionalField(profile, path, "name", checkString);
  optionalField(profile, path, "phases", checkPhases);
  optionalField(profile, path, "waterTemperature", checkNumber);
};

function assertShotData(value: unknown): asserts value is ShotData {
  const shot = checkObject(value, "");
  checkString(shot.id, "id");
  checkNumber(shot.duration, "duration");
  const datapoints = checkObject(shot.datapoints, "datapoints");
  for (const key of Object.keys(SERIES)) {
    optionalField(datapoints, "datapoints", key, checkNumberSeries);
  }
  checkProfile(shot.profile, "profile");
}

/**
 * The check `readToolJson` runs on every shot the app loads. Return the
 * document as a `ShotData`, or throw `ShapeError` naming the first value that
 * is wrong. The document is returned as it is, not copied.
 *
 * It applies the same rule to each field that `apps/server`'s `ShotDataSchema`
 * applies, so every shot the server can send passes. `id`, `duration`,
 * `datapoints` and `profile` are required. Without `duration` the header
 * reads a time of "NaNs", such as "37.6g in NaNs". Without `datapoints` or
 * `profile`, render throws. Every other field may be absent, but a field that
 * is present must have the declared type. Keys the type does not declare are
 * kept and not checked.
 *
 * A sample that arrives as a string, such as "0", is refused. Most of the app
 * would coerce it and look fine. But `phases.ts` finds a flow target switching
 * off with `=== 0`, and `"0" === 0` is false, so a fill-to-extraction boundary
 * would quietly disappear from the chart.
 */
export function checkShotData(value: unknown): ShotData {
  assertShotData(value);
  return value;
}

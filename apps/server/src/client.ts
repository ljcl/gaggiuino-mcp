/**
 * The Gaggiuino machine's HTTP client.
 *
 * ## Protocol reference
 *
 * The machine's REST surface is documented by the upstream project and vendored
 * verbatim at `docs/upstream/rest-api.md` (retrieved 2026-08-04); the WebSocket
 * protocol is at `docs/upstream/websocket.md`. Line references below are into
 * those files.
 *
 * **The reference settles existence questions, not shape questions.** It is
 * hand-written and disagrees with itself about types — `lcdDarkMode` is the
 * string `"false"` at L283 and the boolean `false` at L118; `forcePredictive`
 * and `hwScalesEnabled` are strings at L330-331 and booleans at L117 — and six
 * of the ten endpoints this client calls have no response example at all. So
 * the loose schemas below are **policy, not drift**, and nothing in the
 * reference is evidence for narrowing one.
 *
 * ### What this client calls
 *
 * | Endpoint | Ref | Caching |
 * | --- | --- | --- |
 * | `GET /api/shots/latest` | §1 L15-17 | `LATEST_SHOT_TTL_MS` |
 * | `GET /api/shots/*` | §1 L19-22 | `SHOT_TTL_MS` |
 * | `GET /api/profiles/all` | §2 L32-34 | `MACHINE_CONFIG_TTL_MS`, `unwrap: false` |
 * | `GET /api/profile/*` | §2 L46-74 | `MACHINE_CONFIG_TTL_MS` |
 * | `GET /api/settings` | §4 L106-122 | `MACHINE_CONFIG_TTL_MS` |
 * | `GET /api/system/status` | §3 L100-102 | deliberately uncached and unshared |
 * | `GET /api/maintenance` | §5 L467-484 | `MACHINE_CONFIG_TTL_MS` |
 * | `POST /api/profile-select/*` | §2 L36-39 | none; id in the path, no body |
 * | `DELETE /api/profile-select/*` | §2 L41-44 | none; **never retried** |
 * | `POST /api/profile` | §2 L77-96 | none; body, and **never retried** |
 *
 * The reference spells ids as a wildcard `*` rather than `{id}`. Each id goes
 * into its path through `idSegment`, which encodes it and refuses `.` and `..`
 * before any request. A GET with a TTL is also shared: concurrent callers wait
 * for one request (`inFlight`). Every GET takes its caller's abort signal and
 * stops when the caller stops waiting. A write checks the signal once, before
 * it is sent, and is never stopped after that.
 *
 * ### What this client deliberately does not call
 *
 * Recorded so "why doesn't the server expose X" starts from a decision.
 *
 * - `POST /api/shots` (L10-13) — the machine writes its own shot records;
 *   nothing here has shot data to upload.
 * - `DELETE /api/shots/*` (L24-28) — destructive, needs an SD card, and no
 *   read-only story asks for it.
 * - ~~`DELETE /api/profile-select/*`~~ — **the one exception: it is called**,
 *   by `deleteProfileFromMachine`, and appears in the table above. It stays on
 *   this list because the warning that earned it a place here is still true —
 *   it shares its path with the profile *selector* and differs only by HTTP
 *   verb, so a model one token away from `select` must never reach it by
 *   accident. What makes reaching it deliberate is the tool in front of it: an
 *   exact-name echo, a refusal to touch the selected profile, and a permission
 *   prompt the host cannot suppress.
 * - Every `POST /api/settings/*` (L144, L203, L252, L296, L343, L396) —
 *   writing boiler setpoints from a chat window is a far heavier permission
 *   story than `select_profile`, and nobody has asked for it. That is the soft
 *   reason and still the primary one; the hard one below binds the moment
 *   somebody decides the permission story is acceptable.
 *
 *   **A category write is a whole-struct replace: fields omitted from the body
 *   are zeroed, not left alone.** The reference does say "All fields from GET
 *   response should be included in the request body" — on five of the six
 *   categories (L147, L206, L299, L346, L399; `theme` at L252-256 omits the
 *   sentence and is not thereby safer) — and Notes item 4 at L535 says settings
 *   are "updated atomically - the entire settings structure is updated and
 *   persisted as one operation". Together those mean `should` is `must` and the
 *   penalty is destructive rather than incomplete, which neither sentence says
 *   on its own. **That is an inference from the documentation, not an observed
 *   behaviour** — no hardware test here has confirmed it. A second
 *   implementation (mxkissnr/gaggiuino-local-profiler) reads
 *   it the same way, re-reading the whole `system` category and merging before
 *   it writes, but it cites this same sentence as its reason: a shared reading,
 *   not independent evidence. Treated as true anyway, because the cost of being
 *   wrong runs one way only.
 *
 *   So a write tool here must GET, merge, and POST the whole category. One that
 *   modelled only the fields it knew about would silently wipe the rest —
 *   including fields a firmware revision added after the tool was written. On
 *   `system` that plausibly means the user's MQTT credentials or their scale
 *   configuration, as a side effect of changing a boiler setpoint. It is the
 *   write-side face of the property that keeps `get_machine_settings`
 *   text-only: on a read, modelling the known fields costs you the one field
 *   the user was asking about; on a write it costs that field's value.
 *
 *   **There is also no try-it-and-revert step.** The REST write applies *and*
 *   commits to NVS in one call (Notes item 2, L533), so the first write is
 *   already permanent when it returns. The WebSocket path is the one that
 *   splits them — `c_upd_settings` applies in RAM, `c_save_settings` writes
 *   flash (websocket.md L289-294) — which is the opposite of the intuition that
 *   the documented REST surface is the more conservative one.
 * - `POST /api/firmware/update-all` and `GET /api/firmware/progress` (§6) —
 *   flashing an espresso machine from a conversation.
 * - `GET /api/health` (L518-526) — a real upstream liveness endpoint, and still
 *   not called. `recordUpstream` already observes liveness from the requests
 *   this server makes anyway, and a probe would put steady load on the one
 *   ESP32 the caching here exists to spare. (Note also L528: the firmware/OTA
 *   endpoints, `/api/health` among them, do *not* send
 *   `Access-Control-Allow-Origin`, contradicting Notes item 1 at L532 —
 *   irrelevant server-side, but it means the shot-graph app could never call it
 *   from the browser.)
 * - Every per-category `GET /api/settings/*` (boiler L125, system L172, theme
 *   L239, display L274, scales L322, led L370) and `GET /api/settings/versions`
 *   (L427-444) — each one's fields are already inside the `/api/settings`
 *   aggregate this client fetches, so calling it would be a second round trip
 *   for data already in hand.
 *
 * ### The machine this client deliberately does not reach
 *
 * Everything above is an endpoint. The other question people ask is about a
 * different *firmware* — GaggiMate — and the answer is a decision rather than an
 * omission: `docs/plans/2026-08-09-second-firmware-gaggimate.md`. Short version:
 * there is no shared transport to abstract, the normalisation target would be
 * this server's entire data model, and `GAGGIUINO_URL` being per-process means
 * two machines is already two containers.
 */

import { z } from "zod";
import { linkAbort } from "./abort";
import { createCache } from "./cache";
import { loadMachineUrl } from "./config";
import {
  MalformedUpstreamError,
  ReadAbortedError,
  UnusableIdError,
  UpstreamHttpError,
  UpstreamUnreachableError,
} from "./errors";

export interface ClientConfig {
  baseUrl: string;
  /** Live cache entries; one shot payload is hundreds of datapoints. */
  cacheMaxEntries?: number;
  initialDelayMs?: number;
  maxRetries?: number;
  /**
   * Injected for tests, and shared by the cache, the overall deadline and the
   * unreachable window.
   */
  now?: () => number;
  /** Ceiling on one logical request, retries and backoff included. */
  overallTimeoutMs?: number;
  /** Ceiling on a single attempt. */
  timeoutMs?: number;
}

/**
 * How long each resource may be served from cache.
 *
 * A completed shot is immutable — the machine writes the record once the shot
 * ends and never revises it — so the only reason to bound it at all is memory
 * and the small chance the id is reused across a firmware reflash.
 *
 * `/api/shots/latest` gets seconds rather than minutes. It exists to fold the
 * burst a single question produces (get the latest id, then summarize it, then
 * render it) without pinning a stale id across the ninety seconds it takes to
 * pull another shot and ask again.
 *
 * `/api/system/status` is deliberately absent. Every value it reports is
 * instantaneous and the tool's own description promises the caller a fresh
 * reading; a cache there would answer "is it up to temperature yet" with the
 * answer from before.
 */
export const SHOT_TTL_MS = 10 * 60_000;
export const LATEST_SHOT_TTL_MS = 5_000;

/**
 * Profiles and settings are edited on the machine itself, so they are cached
 * only long enough to fold the burst one question makes of them — list the
 * profiles, then describe one — not long enough to keep serving a profile the
 * user just deleted.
 */
export const MACHINE_CONFIG_TTL_MS = 30_000;

/**
 * How long an unreachable result changes the next call from the full retry
 * ladder to one attempt.
 *
 * The machine is switched off most of the day. A model that gets "could not
 * reach the machine" often calls the next tool anyway, and each call used to
 * pay the whole ladder again: three attempts and 4.5 s of backoff, inside the
 * 20 s deadline. So when an attempt fails within this window of the last
 * unreachable result, the call stops there: one attempt, no backoff. Each new
 * unreachable result starts the window again, and any HTTP answer from the
 * machine ends it. 5xx, 408 and 429 are HTTP answers, so they keep their
 * retries. A call in which any attempt got an HTTP answer does not start the
 * window, even when every body then broke off part-way.
 *
 * The call still makes one real attempt, and does not answer from memory. A
 * memo that refused without trying would report a machine as off after the
 * user switched it on, and `/health` would report a result nobody observed.
 * That is the mirror image of the rule that a cache hit never records the
 * machine as reachable.
 *
 * That one attempt keeps the full per-attempt timer. With a shorter one, a
 * machine that is on but slow would time out on every call, and each timeout
 * would start the window again.
 */
export const UNREACHABLE_WINDOW_MS = 60_000;

/**
 * Statuses worth trying again.
 *
 * 5xx is transient on this upstream — a webserver on a microcontroller answers
 * 503 while busy writing a shot to flash, the most common transient failure
 * here — and 408/429 ask to be retried. Every other status is a definitive
 * answer, true of a 404 and a 400 alike.
 *
 * 501 Not Implemented is the one 5xx that is definitive. The server says it
 * does not do this at all, so asking again gets the same answer. Retrying it
 * cost three requests and 4.5 seconds, and then the user was told the machine
 * had a fault.
 */
function isRetriableStatus(status: number): boolean {
  return (status >= 500 && status !== 501) || status === 408 || status === 429;
}

type HttpMethod = "DELETE" | "GET" | "POST";

/**
 * The cache key for one request: its method, then its path.
 *
 * The path alone is not enough. `/api/profile-select/*` already takes two
 * verbs: POST selects and DELETE deletes. Under a bare-path key, a cached read
 * on a path that a write also uses could answer with the write's entry. With
 * the method in the key, two verbs cannot share an entry.
 *
 * Today only `request` writes the cache, and it only sends GET. The method
 * stays in the key so that this stays safe if that changes.
 */
export function cacheKey(method: HttpMethod, path: string): string {
  return `${method}:${path}`;
}

/**
 * One id as one path segment, or an `UnusableIdError` before any request.
 *
 * `encodeURIComponent` keeps `/`, `?` and `#` inside the segment. Without it, a
 * shot id of `../settings` asked the machine for `/api/settings`. Its `system`
 * section carries the MQTT password and two service tokens (rest-api.md
 * L112-122, L178-197). The shot tools are read-only, so a host runs them
 * without a prompt, and only the shot schema stood between that body and the
 * caller.
 *
 * Encoding leaves `.` as it is, and a URL resolves a `.` or `..` segment. So
 * those two are refused. An empty id is refused too, because it names the
 * collection. `encodeURIComponent` throws on a string that is not well-formed
 * Unicode, and that is refused the same way.
 *
 * A shot id of `latest` is one segment, but `/api/shots/latest` is the
 * latest-id pointer, not a shot. So it is refused for a shot too. Sent, its
 * body failed the shot schema, and the caller was told the machine sent
 * something this server could not understand.
 *
 * Profile ids come from the machine's own list, and they go through here too.
 * A profile id of `..` would send a DELETE to `/api/`.
 */
function idSegment(kind: "profile" | "shot", id: string): string {
  if (
    id === "" ||
    id === "." ||
    id === ".." ||
    (kind === "shot" && id === "latest")
  ) {
    throw new UnusableIdError(kind, id);
  }
  try {
    return encodeURIComponent(id);
  } catch {
    throw new UnusableIdError(kind, id);
  }
}

/** `idSegment`, or `undefined` for an id it refuses. */
function segmentIfUsable(
  kind: "profile" | "shot",
  id: string,
): string | undefined {
  try {
    return idSegment(kind, id);
  } catch {
    return undefined;
  }
}

/**
 * Schemas for what the machine sends back. They are deliberately loose: only
 * the fields this server would crash without are required, unknown keys are
 * preserved, and everything else is optional so a firmware revision that adds
 * or drops a field does not take the server down. What they do buy us is that
 * a truncated body, an error page, or an empty array fails here — with the
 * offending path named — instead of surfacing as `Cannot read properties of
 * undefined` several modules later.
 */
const IdSchema = z.union([z.string(), z.number()]).transform(String);

/** The machine reports switch positions as the strings "true"/"false". */
const SwitchStateSchema = z.union([z.string(), z.boolean()]);

/**
 * `/api/system/status` reports every numeric field as a decimal *string*
 * ("temperature":"77.627335"), unlike the shot endpoints which send real
 * numbers. Accept either and normalize to a number, the same way IdSchema
 * and SwitchStateSchema already absorb this firmware's stringly-typed JSON.
 *
 * This is captured behaviour, not spec: the reference gives that endpoint one
 * sentence and no example (rest-api.md L100-102), so it neither confirms nor
 * contradicts it. The evidence is the captured fixture
 * `mockMachineStatusFromHardware` (`__fixtures__/api-responses.ts`).
 *
 * What the reference *does* corroborate is the habit. It prints the same field
 * with two types in two places — `forcePredictive`/`hwScalesEnabled` as
 * `"false"`/`"true"` under `GET /api/settings/scales` (L330-331) and as real
 * booleans in the aggregate (L117); `lcdDarkMode` as `"false"` at L283 and
 * `false` at L118 — and `brewDeltaState`, `dreamSteamState` (L138-139) and the
 * LED `state`/`disco` (L383-384) are strings throughout. A document that
 * disagrees with itself about a field's type inside one file is the strongest
 * argument available for keeping these unions.
 */
const NumericSchema = z
  .union([z.number(), z.string()])
  .transform((v) => (typeof v === "number" ? v : Number(v)))
  .refine(Number.isFinite, { message: "expected a number or numeric string" });

export const MachineStatusSchema = z.looseObject({
  brewSwitchState: SwitchStateSchema.optional(),
  pressure: NumericSchema,
  /**
   * Id of the profile the machine currently has selected.
   *
   * Undocumented upstream — `rest-api.md` gives `/api/system/status` one line
   * and no response example — but present in the captured fixture
   * `mockMachineStatusFromHardware`. Declaring it is what lets
   * `delete_profile` refuse to delete the profile the machine is actually
   * using.
   *
   * Deliberately **not** added to `MachineStatusOutput`. It is a safety input,
   * not something `get_status` was asked for, and the advertised output schema
   * is a permission-grant key — widening it would re-key every installation's
   * grant to publish a field nobody requested.
   */
  profileId: IdSchema.optional(),
  profileName: z.string().optional(),
  steamSwitchState: SwitchStateSchema.optional(),
  targetTemperature: NumericSchema.optional(),
  temperature: NumericSchema,
  upTime: NumericSchema.optional(),
  waterLevel: NumericSchema.optional(),
  weight: NumericSchema.optional(),
});

export type MachineStatus = z.output<typeof MachineStatusSchema>;

const LatestShotSchema = z.looseObject({
  lastShotId: IdSchema.optional(),
});

const MachineProfileSchema = z.looseObject({
  /**
   * The value `/api/profile-select/{id}` wants. Optional because a firmware
   * that only lists names is still a useful answer to "what is on the machine"
   * — it just cannot be selected from here.
   */
  id: IdSchema.optional(),
  name: z.string(),
});

export type MachineProfile = z.output<typeof MachineProfileSchema>;

/** An entry in the machine's profile list that `MachineProfileSchema` refused. */
export interface UnreadableProfile {
  /** Where it was in the list the machine sent, counting from 0. */
  index: number;
  /** Its `name`, when that is a string. Null when there is none to read. */
  name: string | null;
  /** What was wrong with it, for the log. */
  reason: string;
}

/** The machine's profile list: the entries that parsed, and the ones that did not. */
export interface MachineProfileList {
  profiles: MachineProfile[];
  unreadable: UnreadableProfile[];
}

function readableName(entry: unknown): string | null {
  return typeof entry === "object" &&
    entry !== null &&
    "name" in entry &&
    typeof entry.name === "string"
    ? entry.name
    : null;
}

/**
 * Firmware disagrees with itself about whether a collection is the response or
 * lives under a key, so both are accepted and normalized to the array. This is
 * the same tolerance `unwrapArray` applies to single objects, in the other
 * direction.
 *
 * The reference does not settle it and cannot be used to narrow this union: it
 * documents `GET /api/profiles/all` in one line with no response example
 * (rest-api.md L32-34).
 *
 * Each entry is parsed on its own. One entry that does not parse no longer
 * fails the whole list. It goes into `unreadable`, with its position and its
 * name when it has a string one, and every other profile is still read. Before
 * this, one odd entry made `list_profiles` fall back to the documentation and
 * hid every real profile. The list fails only when it has entries and none of
 * them parses: that is a firmware this server does not understand, and the
 * error names the first bad entries. An empty list is accepted, as it always
 * was.
 *
 * Leaving an entry out is safe for a read and not for a write. An entry this
 * server cannot read could be the profile a change is about, or a second
 * profile with its name. So `profileCatalog.ts` carries `unreadable` on, and
 * `select_profile`, `upload_profile` and `delete_profile` refuse while it is
 * not empty.
 */
const MachineProfilesSchema = z
  .union([
    z
      .array(z.unknown())
      .transform((entries) => ({ at: [] as string[], entries })),
    z
      .looseObject({ profiles: z.array(z.unknown()) })
      .transform((body) => ({ at: ["profiles"], entries: body.profiles })),
  ])
  .transform(({ at, entries }, ctx): MachineProfileList => {
    const profiles: MachineProfile[] = [];
    const failures: Array<{
      entry: unknown;
      error: z.ZodError;
      index: number;
    }> = [];
    entries.forEach((entry, index) => {
      const parsed = MachineProfileSchema.safeParse(entry);
      if (parsed.success) profiles.push(parsed.data);
      else failures.push({ entry, error: parsed.error, index });
    });
    if (profiles.length === 0 && failures.length > 0) {
      for (const { entry, error, index } of failures) {
        for (const issue of error.issues) {
          ctx.addIssue({
            code: "custom",
            input: entry,
            message: issue.message,
            path: [...at, index, ...issue.path],
          });
        }
      }
      return z.NEVER;
    }
    return {
      profiles,
      unreadable: failures.map(({ entry, error, index }) => ({
        index,
        name: readableName(entry),
        reason: describeIssues(error),
      })),
    };
  });

/**
 * One profile as the machine's own export serves it (rest-api.md L46-74).
 *
 * A **sibling** of `ShotProfileSchema` below, not an extension of it. That one
 * describes the copy of the profile a shot record embeds, which is a different
 * payload from a different endpoint; merging them would mean every firmware
 * quirk in one became a constraint on the other.
 *
 * Units are `profileShape.ts`'s contract and are the opposite of the shot
 * time-series: nothing here is scaled by 10, every `time` is milliseconds, and
 * `waterTemperature` is real degrees Celsius. Nothing is required — the only
 * crash-critical property is that the body is an object at all, which
 * `looseObject` already enforces.
 */
const ProfileTransitionSchema = z.looseObject({
  curve: z.string().optional(),
  end: z.number().optional(),
  start: z.number().optional(),
  time: z.number().optional(),
  volume: z.number().optional(),
});

const ProfileDefinitionPhaseSchema = z.looseObject({
  name: z.string().optional(),
  restriction: z.number().optional(),
  skip: z.boolean().optional(),
  // Every documented phase stop condition is numeric (PhaseStopConditionsDto,
  // websocket.md L192-196) — unlike the global ones, two of which are boolean.
  stopConditions: z.record(z.string(), z.number()).optional(),
  target: ProfileTransitionSchema.optional(),
  type: z.string().optional(),
  waterTemperature: z.number().optional(),
});

const MachineProfileDefinitionSchema = z.looseObject({
  globalStopConditions: z
    .looseObject({
      // Upstream's own misspelling (websocket.md L204) is ground truth. Both
      // spellings are accepted so a corrected firmware still reads, and neither
      // is rewritten — see `profileDefinition.ts` on why the export is echoed
      // rather than normalized.
      switchToManuaFlowCtrl: z.boolean().optional(),
      switchToManualFlowCtrl: z.boolean().optional(),
      switchToManualPressureCtrl: z.boolean().optional(),
      time: z.number().optional(),
      waterPumped: z.number().optional(),
      weight: z.number().optional(),
    })
    .optional(),
  name: z.string().optional(),
  phases: z.array(ProfileDefinitionPhaseSchema).optional(),
  recipe: z
    .looseObject({
      coffeeIn: z.number().optional(),
      coffeeOut: z.number().optional(),
      ratio: z.number().optional(),
    })
    .optional(),
  waterTemperature: z.number().optional(),
});

export type MachineProfileDefinition = z.output<
  typeof MachineProfileDefinitionSchema
>;

/**
 * Settings are passed through untouched: which knobs exist is a firmware
 * decision, and pinning them here would drop fields a newer build added rather
 * than showing them to the user.
 *
 * That has a consequence the audit against the reference turned up. This
 * aggregate includes the `system` section (rest-api.md L109, L115), and that
 * section is documented as carrying `sprofilerToken`, `visualizerToken`,
 * `mqttUsername`, and `mqttPassword` (L182-183, L193-194). The schema still
 * stays loose — modelling the payload here would drop the new knob a user is
 * asking about, which is the whole point — so the credential filter lives at the
 * *presentation* boundary instead, in `tools.ts`'s `renderSettingValue`.
 *
 * **Any future consumer of `getSettings()` must route through that rather than
 * printing the object.**
 */
const MachineSettingsSchema = z.looseObject({});

export type MachineSettings = z.output<typeof MachineSettingsSchema>;

/**
 * The `versions` block inside the settings aggregate (rest-api.md L109, L120).
 *
 * Read from the aggregate this client already fetches, which is why
 * `GET /api/settings/versions` (L427-444) stays on the not-called list: it would
 * be a second round trip for data already in hand.
 */
const MachineVersionsSchema = z.looseObject({
  coreVersion: z.string().optional(),
  frontVersion: z.string().optional(),
  staticVersion: z.string().optional(),
});

export type MachineVersions = z.output<typeof MachineVersionsSchema>;

/**
 * The machine's service log (rest-api.md §5, L467-484).
 *
 * Nothing is required, for the same reason the settings schema requires
 * nothing: which services a build tracks is a firmware decision, and pinning
 * `lastDescaleTimestamp` here would turn a firmware that only logged
 * backflushes into a `MalformedUpstreamError`. What the object still buys is
 * the usual boundary guarantee — an error page, a truncated body, or a bare
 * array fails here with `/api/maintenance` named rather than several modules
 * later. `maintenance.ts` is where the keys are interpreted.
 */
const MachineMaintenanceSchema = z.looseObject({});

export type MachineMaintenance = z.output<typeof MachineMaintenanceSchema>;

const NumberSeries = z.array(z.number());

const ShotDatapointsSchema = z.looseObject({
  pressure: NumberSeries.optional(),
  pumpFlow: NumberSeries.optional(),
  shotWeight: NumberSeries.optional(),
  targetPressure: NumberSeries.optional(),
  targetPumpFlow: NumberSeries.optional(),
  // Real machines send this — current firmware carries a full
  // `targetTemperature` series alongside `temperature`, matching SCALE_BY_10.
  // Optional like the rest because the chart-story fixtures predate it and do
  // not carry one.
  targetTemperature: NumberSeries.optional(),
  temperature: NumberSeries.optional(),
  timeInShot: NumberSeries.optional(),
  waterPumped: NumberSeries.optional(),
  weightFlow: NumberSeries.optional(),
});

const ShotProfileSchema = z.looseObject({
  globalStopConditions: z
    .looseObject({
      time: z.number().optional(),
      weight: z.number().optional(),
    })
    .optional(),
  name: z.string().optional(),
  phases: z
    .array(
      z.looseObject({
        stopConditions: z.record(z.string(), z.number()).optional(),
        type: z.string().optional(),
      }),
    )
    .optional(),
  waterTemperature: z.number().optional(),
});

export const ShotDataSchema = z.looseObject({
  datapoints: ShotDatapointsSchema,
  duration: z.number(),
  id: IdSchema,
  profile: ShotProfileSchema,
});

export type ShotData = z.output<typeof ShotDataSchema>;

/**
 * What the machine answers a successful upload with (rest-api.md L87-93:
 * `{"id": 4, "name": "18g Double"}` — a bare object, not the `{"success": true}`
 * shape the "Common Response Formats" block shows; that generic block is
 * contradicted by three endpoint-specific examples, so it is not a contract).
 *
 * Loose to the point of accepting nothing at all, and that is the point: by the
 * time this body arrives the profile is already on the machine, so a schema that
 * could fail here would report a write that landed as a write that did not —
 * the one answer that makes a user upload the same profile twice.
 */
const CreatedProfileSchema = z.looseObject({
  id: IdSchema.optional(),
  name: z.string().optional(),
});

export type CreatedProfile = z.output<typeof CreatedProfileSchema>;

/**
 * Wait `ms`, or less if `signal` aborts first. A signal that has already
 * aborted fires no `abort` event, so it ends the wait at once.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * The error for a read whose caller stopped waiting, with the reason the
 * signal carries in words. The SDK aborts with an error when the client goes
 * away, and the HTTP layer aborts with one when the server stops.
 */
function readAborted(path: string, signal: AbortSignal): ReadAbortedError {
  const { reason } = signal;
  return new ReadAbortedError(
    path,
    reason instanceof Error ? reason.message : String(reason),
  );
}

/**
 * Stop a write before it is sent when its caller has already gone, or this
 * server is stopping. Nothing has reached the machine, so the caller gets the
 * same answer as for an aborted read.
 *
 * This is the only place a write looks at the signal. Once the request has
 * left, it is never aborted: see `RequestOptions`.
 */
function sendOnlyIfWaiting(path: string, signal: AbortSignal | undefined) {
  if (signal?.aborted) throw readAborted(path, signal);
}

/**
 * Whether the machine has answered us lately.
 *
 * Recorded from the requests the server already makes rather than from a
 * synthetic probe: the upstream is an ESP32 on Wi-Fi, and a `/health` endpoint
 * that pinged it on a timer would put steady load on the one device we are
 * trying not to hammer. The cost is that a server nobody has used yet reports
 * `unknown`, which is the truth.
 *
 * "Reachable" means the machine answered, not that it answered well: a 404 for
 * a shot that does not exist still proves the network path works, so only a
 * genuine network failure sets `unreachable`.
 */
export type UpstreamState = "ok" | "unknown" | "unreachable";

export interface UpstreamHealth {
  lastCheckedAt?: string;
  lastError?: string;
  state: UpstreamState;
}

let upstreamHealth: UpstreamHealth = { state: "unknown" };

/**
 * Which firmware answered, observed the same way liveness is.
 *
 * "Which firmware is this" is the first question when an API-shape bug report
 * arrives, and the answer is already inside the settings payload — so it is
 * remembered when something reads the settings and never fetched on its own.
 * `/health` is a container HEALTHCHECK; it must make no upstream request.
 *
 * Note that the "a cache hit must never `recordUpstream("ok")`" rule does *not*
 * extend here. A version string is a fact about the machine, not a claim that it
 * is answering now; `machine.state` and `lastCheckedAt` stay the only
 * reachability signals.
 */
let upstreamVersions: MachineVersions | undefined;

/** Never throws: a malformed `versions` block must not fail a settings read. */
function recordVersions(block: unknown): void {
  const parsed = MachineVersionsSchema.safeParse(block);
  if (parsed.success) upstreamVersions = parsed.data;
}

export function getUpstreamVersions(): MachineVersions | undefined {
  return upstreamVersions;
}

function recordUpstream(state: UpstreamState, error?: string): void {
  upstreamHealth = {
    lastCheckedAt: new Date().toISOString(),
    ...(error === undefined ? {} : { lastError: error }),
    state,
  };
}

export function getUpstreamHealth(): UpstreamHealth {
  return { ...upstreamHealth };
}

/**
 * A genuine disagreement the audit found, and a reason to keep tolerating both
 * shapes: every response example in the reference is a **bare object** (e.g.
 * rest-api.md L112-122 for `/api/settings`, L178-197 for
 * `/api/settings/system`), while this repo's msw handlers wrap single records in
 * a one-element array because that is what the machine was observed doing.
 * The reference is a hand-written document, not a packet capture, so it is not
 * evidence to drop either shape.
 */
function unwrapArray(data: unknown): unknown {
  if (Array.isArray(data) && data.length > 0) {
    return data[0];
  }
  return data;
}

const MAX_ERROR_DETAIL = 200;

/** Cut a piece of a body the machine sent to `MAX_ERROR_DETAIL` characters. */
function bounded(text: string): string {
  return text.length > MAX_ERROR_DETAIL
    ? `${text.slice(0, MAX_ERROR_DETAIL)}…`
    : text;
}

/**
 * The machine's own words about why it refused, bounded and best-effort.
 *
 * Everything about this is deliberately defensive: it runs on the failure path,
 * the body may be an error page rather than a sentence, and a body that will not
 * read must never turn an HTTP error into a *different* error. Draining it is a
 * bonus rather than an accident — `statusReader` already records that the ESP32
 * serves one request at a time and a dangling body costs the next caller.
 */
async function readErrorDetail(
  response: Response,
): Promise<string | undefined> {
  try {
    const text = (await response.text()).trim();
    return text === "" ? undefined : bounded(text);
  } catch {
    return undefined;
  }
}

/**
 * The detail for a 200 whose body is not JSON: its content type and a short
 * piece of the body.
 *
 * The piece is what lets a person tell a router's login page from the
 * machine's own web page. Whitespace is collapsed so an HTML page fits on one
 * line of a log, and the length is bounded so a whole page never reaches the
 * model's text. The content type is bounded too: whatever device answers on
 * the address chooses it.
 */
function describeNonJson(contentType: string | null, text: string): string {
  const type =
    contentType === null
      ? "no content-type"
      : `content-type ${bounded(contentType)}`;
  const snippet = text.replace(/\s+/g, " ").trim();
  if (snippet === "") return `body is empty (${type})`;
  return `body is not JSON (${type}): ${bounded(snippet)}`;
}

/**
 * Whether a body that did not parse came from something other than the
 * machine.
 *
 * The machine labels every answer `application/json`
 * (`docs/upstream/rest-api.md` L536). So a body with another label, such as an
 * HTML page or plain text, is probably another device's. A body with no label
 * counts only when it starts like markup. A body labelled JSON that does not
 * parse, or an empty one with no label, is the machine's own fault: a firmware
 * bug, or a reboot part-way through an answer. Checking the URL is the wrong
 * advice for those.
 */
function isForeignBody(contentType: string | null, text: string): boolean {
  if (contentType !== null) return !/json/i.test(contentType);
  return text.trimStart().startsWith("<");
}

/**
 * A network failure in words, for the log and `/health`.
 *
 * Node's fetch says only "fetch failed" and puts the real error on `cause`.
 * Bun puts it on the error itself. So the cause's message is added when there
 * is one.
 */
function describeNetworkError(error: Error): string {
  const { cause } = error;
  return cause instanceof Error
    ? `${error.message}: ${cause.message}`
    : error.message;
}

/**
 * The codes a failed host-name lookup carries. `ENOTFOUND` is what both
 * runtimes send for a `.local` name that nothing resolves (seen on Bun 1.4.4
 * and Node 22). The `EAI_*` codes are getaddrinfo's other answers for a name
 * it could not resolve.
 */
const NAME_LOOKUP_CODES = new Set([
  "EAI_AGAIN",
  "EAI_FAIL",
  "EAI_NODATA",
  "EAI_NONAME",
  "ENOTFOUND",
]);

function hasLookupCode(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { code } = value as { code?: unknown };
  return typeof code === "string" && NAME_LOOKUP_CODES.has(code);
}

/**
 * Whether a fetch failed because the host name did not resolve.
 *
 * Bun sets the code on the fetch error itself. Node sets it on the error's
 * `cause`, under a bare "fetch failed". So both places are checked.
 */
function isNameLookupFailure(error: Error | undefined): boolean {
  return hasLookupCode(error) || hasLookupCode(error?.cause);
}

/**
 * One shared read on its way to the machine.
 *
 * `waiters` counts the callers that still want the body. A caller with no
 * signal can never leave, so it keeps the read going. When the last caller
 * with a signal leaves, `controller` aborts the request: nobody is left to
 * use the answer, and the machine serves one request at a time.
 */
interface Flight {
  body: Promise<unknown>;
  controller: AbortController;
  waiters: number;
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

export function createClient(config: ClientConfig) {
  const {
    baseUrl,
    cacheMaxEntries = 32,
    initialDelayMs = 1500,
    maxRetries = 3,
    now = Date.now,
    overallTimeoutMs = 20000,
    timeoutMs = 10000,
  } = config;

  const normalizedBaseUrl = baseUrl.replace(/\/$/, "");
  /**
   * Response bodies as the machine sent them, keyed by `cacheKey`.
   *
   * `unknown` is the honest type. A cached body is not trusted as any type
   * until `request` runs it through the caller's schema, so no read takes its
   * type from a cast.
   */
  const cache = createCache<unknown>({ maxEntries: cacheMaxEntries, now });

  /**
   * Cacheable reads that are on their way to the machine, by `cacheKey`.
   *
   * A second caller for the same key waits for the request already out and
   * does not send its own. The machine serves one request at a time, so each
   * duplicate cost a whole round trip. The shot graph makes them by design: the
   * host sends the app its tool input before the tool's result, so the app asks
   * for a shot while `view_shot_graph` is still fetching it. Models also call
   * tools in parallel.
   *
   * An entry is also the right to store. A request stores its body only while
   * it is still the entry for its key, and `evict` removes the entry. So a read
   * that started before a write and finished after it does not store a body
   * from before the write. Without that, the next `list_profiles` call, which
   * is the check a failed write tells the caller to make, would answer from
   * that body.
   */
  const inFlight = new Map<string, Flight>();

  /**
   * Drop what a read stored for `path`. Also drop the read in flight for it, so
   * no caller joins that read and it does not store its body.
   */
  function evict(path: string): void {
    const key = cacheKey("GET", path);
    cache.delete(key);
    inFlight.delete(key);
  }

  /**
   * When a call last ended with the machine unreachable, by `now()`. It is
   * `undefined` before that, and again once the machine answers.
   *
   * Only `perform` reads or writes it. A cache hit never reaches `perform`,
   * so a hit neither starts the window nor ends it. A caller that joins a
   * request in flight does not reach `perform` either: that request moves the
   * window once, for all its callers.
   */
  let unreachableAt: number | undefined;

  /** Whether the last unreachable result is inside `UNREACHABLE_WINDOW_MS`. */
  function recentlyUnreachable(): boolean {
    return (
      unreachableAt !== undefined &&
      now() - unreachableAt < UNREACHABLE_WINDOW_MS
    );
  }

  /**
   * `body` is a pre-serialized string, never a stream: `perform` may re-send it,
   * and a stream body is consumed by the first attempt.
   *
   * There is no cache option here. `perform` is the retry loop and nothing
   * else, and only `request` (a GET) caches. So no write can store an entry, and
   * the type says so rather than a comment.
   *
   * `maxAttempts` defaults to the client's `maxRetries`, which — despite the
   * name — already counts attempts rather than retries: `maxRetries: 3` produces
   * three requests, not four. Do not add one.
   *
   * Only a read takes a `signal`, and the type says so. A write whose request
   * has left may already have changed the machine. Aborting it would only stop
   * this server from learning whether it did, and that is the ambiguity
   * `maxAttempts: 1` exists to keep small. A write method checks its caller's
   * signal once, before anything is sent (`sendOnlyIfWaiting`), and never
   * passes it here.
   */
  type RequestOptions =
    /** A read. It stops when `signal` aborts. */
    | {
        body?: never;
        maxAttempts?: number;
        method?: "GET";
        signal?: AbortSignal;
      }
    /** A write whose whole payload is in the URL, like profile-select. */
    | {
        body?: never;
        maxAttempts?: number;
        method: Exclude<HttpMethod, "GET">;
        signal?: never;
      }
    /** A write with a JSON body. */
    | {
        body: string;
        maxAttempts?: number;
        method: "POST";
        signal?: never;
      };

  /**
   * How a successful response becomes a value.
   *
   * Split out because not every endpoint answers with JSON. `profile-select`
   * replies with a short ack whose format is a firmware detail, and parsing it
   * as JSON would turn a successful selection into a failure.
   */
  type BodyReader<T> = (response: Response, path: string) => Promise<T>;

  /**
   * For JSON endpoints. It parses the body and does not check its shape:
   * `request` runs the schema, so that the cache can hold the body as the
   * machine sent it.
   *
   * It reads text and parses it here, not with `response.json()`, for two
   * reasons. A 200 whose body is not JSON is an answer, not a network failure.
   * A router page, a captive portal, or another device on the machine's old IP
   * address all answer this way, and asking again gets the same page. So the
   * failure is a `MalformedUpstreamError`, which `perform` does not retry, and
   * `/health` stays "ok" because something did answer. The second reason is
   * the two runtimes: on an empty body Bun's `response.json()` returns `null`
   * and Node's throws, so the same answer used to be "malformed" on one and
   * "unreachable" on the other. `JSON.parse("")` throws on both.
   * `isForeignBody` then decides whether the user is told to check the URL or
   * that the machine sent something it could not parse.
   *
   * A body that fails in the middle of the stream still throws from `text()`.
   * That is a network failure, and it is still retried.
   */
  const jsonReader: BodyReader<unknown> = async (response, path) => {
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      const contentType = response.headers.get("content-type");
      throw new MalformedUpstreamError(
        path,
        describeNonJson(contentType, text),
        isForeignBody(contentType, text),
      );
    }
  };

  /** For endpoints whose whole answer is the status code. */
  const statusReader: BodyReader<void> = async (response) => {
    // Drained rather than ignored so the connection is released; the ESP32
    // serves one request at a time and a dangling body costs the next caller.
    await response.text();
  };

  /**
   * For a write whose answer is worth reading but must never fail the call.
   *
   * `statusReader`'s reasoning one step further. The JSON path the reads use
   * (`jsonReader`, then `request`'s schema check) is wrong here: a non-JSON
   * ack and a schema mismatch both fail the call, and by then the call has
   * already changed the machine. A failed upload tells the caller the profile
   * may not be saved, which is the answer that leads to a second copy. So the
   * body is best-effort: the new id when the machine sends one, an empty record
   * when it does not, and the caller says which.
   */
  const createdProfileReader: BodyReader<CreatedProfile> = async (response) => {
    const text = await response.text();
    try {
      const parsed = CreatedProfileSchema.safeParse(
        unwrapArray(JSON.parse(text)),
      );
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  };

  async function perform<T>(
    path: string,
    read: BodyReader<T>,
    {
      body,
      maxAttempts = maxRetries,
      method = "GET",
      signal,
    }: RequestOptions = {},
  ): Promise<T> {
    // The deadline is what a host actually feels. Three attempts at a 10s
    // timeout plus 1.5s and 3s of backoff is ~34s, past the point where most
    // hosts abandon a tool call — so the model gets a timeout with no message
    // instead of "the machine may be powered off".
    const deadlineAt = now() + overallTimeoutMs;
    let lastError: Error | undefined;
    let lastHttpError: UpstreamHttpError | undefined;
    let attempts = 0;
    // Whether any attempt got an HTTP answer. Such a call never starts the
    // unreachable window, even when every body then broke off.
    let answered = false;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      // Before every attempt, so a backoff the caller abandoned sends nothing.
      if (signal?.aborted) throw readAborted(path, signal);
      const remaining = deadlineAt - now();
      if (remaining <= 0) break;

      attempts += 1;
      const controller = new AbortController();
      const attemptTimeoutMs = Math.min(timeoutMs, remaining);
      // Aborted with a reason, so the log and /health name the limit. With no
      // reason the error says only "The operation was aborted."
      const timeoutId = setTimeout(
        () =>
          controller.abort(
            new DOMException(
              `no complete response within ${attemptTimeoutMs} ms`,
              "TimeoutError",
            ),
          ),
        attemptTimeoutMs,
      );
      // The caller's abort stops this attempt the way the timer does. The
      // catch below tells the two apart by checking `signal`.
      const unlink = linkAbort(controller, signal);

      try {
        const response = await fetch(`${normalizedBaseUrl}${path}`, {
          // rest-api.md Notes item 5: all requests and responses are JSON, so
          // the header is set whenever a body is sent.
          ...(body === undefined
            ? {}
            : { body, headers: { "Content-Type": "application/json" } }),
          method,
          signal: controller.signal,
        });

        // An HTTP status — any HTTP status — proves the network path works.
        // So it also ends the window: the next failure gets the full ladder.
        recordUpstream("ok");
        unreachableAt = undefined;
        answered = true;

        if (!response.ok) {
          throw new UpstreamHttpError(
            response.status,
            response.statusText,
            path,
            await readErrorDetail(response),
          );
        }

        return await read(response, path);
      } catch (error) {
        // The caller stopped waiting. That says nothing about the machine, so
        // it does not reach the unreachable path below: `/health` and the
        // fail-fast window stay as they were. It is not retried and does not
        // wait out a backoff, because nobody is left to use the answer.
        if (signal?.aborted) throw readAborted(path, signal);
        // The machine answered with a body a reader could not parse. That is
        // a definitive answer, and asking again gets the same bytes.
        if (error instanceof MalformedUpstreamError) throw error;
        if (error instanceof UpstreamHttpError) {
          if (!isRetriableStatus(error.status)) throw error;
          lastHttpError = error;
        } else {
          lastError = error as Error;
          // The machine did not answer this attempt, and it did not answer a
          // moment ago either. One real attempt keeps the answer observed. The
          // backoff and the retries would only make the user wait again.
          if (recentlyUnreachable()) break;
        }

        if (attempt >= maxAttempts - 1) break;
        // A retry with its backoff skipped is just hammering a machine that
        // has already failed, so no budget for the wait means no budget for
        // the attempt either.
        const backoff = initialDelayMs * 2 ** attempt;
        if (deadlineAt - now() <= backoff) break;
        await sleep(backoff, signal);
      } finally {
        clearTimeout(timeoutId);
        unlink();
      }
    }

    // A machine that answered 503 three times is reachable and faulty, which is
    // a different thing to tell the user than "it may be powered off".
    if (lastHttpError) throw lastHttpError;

    const reason =
      lastError === undefined
        ? `no attempt completed within ${overallTimeoutMs}ms`
        : describeNetworkError(lastError);
    recordUpstream("unreachable", reason);
    // Only a call that may retry starts the window. A write that allows one
    // attempt does so in order never to repeat itself, and one dropped
    // connection says less than a whole ladder of them. It may also be the
    // machine busy with the write, and the check that follows a failed write
    // must keep its full ladder. A call that broke early on the window above
    // may retry, so it starts the window again. A call in which the machine
    // sent headers does not: something answered, and only the body failed.
    if (maxAttempts > 1 && !answered) unreachableAt = now();
    throw new UpstreamUnreachableError(
      Math.max(attempts, 1),
      reason,
      isNameLookupFailure(lastError),
    );
  }

  interface ReadOptions {
    /** Aborts when the caller stops waiting. Omit for a caller that never does. */
    signal?: AbortSignal;
    /** Serve this path from cache for this long. Omit to always fetch. */
    ttlMs?: number;
    /**
     * Whether a one-element array should be treated as the object inside it.
     * True for every endpoint that returns a single record, and false for the
     * ones whose array *is* the answer.
     */
    unwrap?: boolean;
  }

  /**
   * The body for a cacheable GET: the request already in flight for `key`, or
   * a new one that later callers can join.
   *
   * The request stores its body itself, not through one of its callers, so
   * no caller has to stay for the body to be stored. It stores only a body
   * that `storable` accepts, and only while it is still the entry for `key`.
   *
   * Every caller that stays gets the same outcome, and `perform` runs once. A
   * caller whose `signal` aborts leaves early with `ReadAbortedError`. So the
   * request reaches the machine once, `recordUpstream` runs once, and the
   * unreachable window moves once. A joiner adds no observation of its own,
   * for the same reason a cache hit adds none.
   *
   * The request is not tied to one caller. A caller whose `signal` aborts
   * stops waiting at once, and the request goes on for the callers that stay.
   * Only when the last caller leaves does the request itself abort.
   */
  function shareRead(
    key: string,
    path: string,
    ttlMs: number,
    storable: (body: unknown) => boolean,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    let flight = inFlight.get(key);
    if (flight === undefined) {
      const controller = new AbortController();
      const started: Flight = {
        body: perform(path, jsonReader, { signal: controller.signal })
          .then((body) => {
            // If a write evicted this key while the request was out, the
            // entry is gone. The body may be from before the write, so its
            // callers get it and the cache does not.
            if (inFlight.get(key) === started && storable(body)) {
              cache.set(key, body, ttlMs);
            }
            return body;
          })
          .finally(() => {
            // After an eviction, the entry may be a newer request for the key.
            if (inFlight.get(key) === started) inFlight.delete(key);
          }),
        controller,
        waiters: 0,
      };
      inFlight.set(key, started);
      flight = started;
    }
    return waitFor(flight, key, path, signal);
  }

  /**
   * One caller's wait on a shared read. It ends with the read, or earlier
   * when the caller's `signal` aborts.
   */
  function waitFor(
    flight: Flight,
    key: string,
    path: string,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    flight.waiters += 1;
    if (signal === undefined) return flight.body;

    return new Promise((resolve, reject) => {
      const leave = () => {
        flight.waiters -= 1;
        if (flight.waiters === 0) {
          // The last caller has gone. Take the entry down first, so a caller
          // that arrives now starts its own request and does not join one
          // that is stopping. Then stop asking the machine.
          if (inFlight.get(key) === flight) inFlight.delete(key);
          flight.controller.abort(signal.reason);
        }
        reject(readAborted(path, signal));
      };
      signal.addEventListener("abort", leave, { once: true });
      flight.body.then(
        (body) => {
          signal.removeEventListener("abort", leave);
          resolve(body);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", leave);
          reject(error);
        },
      );
    });
  }

  /**
   * A GET whose answer is JSON, checked against `schema`, and served from
   * cache for `ttlMs` when one is given.
   *
   * The cache holds the body as the machine sent it, not the parsed value.
   * Every call runs the body through the caller's own schema, a cache hit
   * included. So the type of a hit comes from that schema and not from a cast,
   * and a body cached for one reader cannot reach another reader as the wrong
   * type. The parse costs about a tenth of a millisecond for a whole shot; the
   * round trip it saves costs a second. A caller that joined a request in
   * flight parses the body the same way.
   *
   * The parse builds a fresh copy of every field the schema declares, so a
   * caller that changes one of those cannot change what the next caller gets.
   * A key the schema does not declare is different. `looseObject` keeps it as
   * a reference into the cached body, so every caller shares it, and no caller
   * may change it. The settings and maintenance schemas declare no keys, so
   * all of their sections are shared this way.
   *
   * Only a read with `ttlMs` is shared. A read without one, which today is
   * only `/api/system/status`, sends its own request every time. Its tool
   * promises a reading taken after the call. A caller that joined a request
   * sent before it called could get a reading from before a write it had just
   * seen finish, such as a `select_profile`. The guard in `delete_profile`
   * reads the selected profile this way and must not get that.
   */
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    { signal, ttlMs, unwrap = true }: ReadOptions = {},
  ): Promise<T> {
    // A caller that has already gone gets nothing, not even a cache hit. So
    // a walk through shot history stops at its next probe.
    if (signal?.aborted) throw readAborted(path, signal);
    const key = cacheKey("GET", path);
    const check = (body: unknown) =>
      schema.safeParse(unwrap ? unwrapArray(body) : body);

    // Deliberately no `recordUpstream("ok")` on a hit. A cache hit says the
    // machine answered *once*, not that it is answering now, and /health
    // exists to answer exactly that question — reporting a machine as up
    // because we still remember its last shot would make the endpoint lie for
    // as long as the TTL.
    const cached = ttlMs === undefined ? undefined : cache.get(key);
    let body: unknown;
    if (cached !== undefined) {
      body = cached;
    } else if (ttlMs === undefined) {
      body = await perform(path, jsonReader, { signal });
    } else {
      // A body that fails its schema is not stored. The next call asks the
      // machine again, as it did before reads were shared.
      body = await shareRead(
        key,
        path,
        ttlMs,
        (sent) => check(sent).success,
        signal,
      );
    }

    // Thrown here, after `perform` has returned, so a body that fails its
    // schema is never retried. That is a definitive answer: the machine is
    // running firmware this server does not understand, and asking it again
    // produces the same bytes.
    const parsed = check(body);
    if (!parsed.success) {
      throw new MalformedUpstreamError(path, describeIssues(parsed.error));
    }
    return parsed.data;
  }

  return {
    /**
     * Where this client sends its requests, with no trailing slash. Error text
     * and `/health` read the process-wide client's copy through
     * `getMachineUrl`, so they name the URL that was actually used.
     */
    baseUrl: normalizedBaseUrl,

    async getLatestShotId(signal?: AbortSignal): Promise<string> {
      const data = await request("/api/shots/latest", LatestShotSchema, {
        signal,
        ttlMs: LATEST_SHOT_TTL_MS,
      });
      return data.lastShotId ?? "";
    },

    async getShotData(shotId: string, signal?: AbortSignal): Promise<ShotData> {
      return request(
        `/api/shots/${idSegment("shot", shotId)}`,
        ShotDataSchema,
        {
          signal,
          ttlMs: SHOT_TTL_MS,
        },
      );
    },

    async getMachineProfiles(
      signal?: AbortSignal,
    ): Promise<MachineProfileList> {
      return request("/api/profiles/all", MachineProfilesSchema, {
        signal,
        ttlMs: MACHINE_CONFIG_TTL_MS,
        unwrap: false,
      });
    },

    /**
     * One profile as the machine's own export serves it.
     *
     * Named for what it returns rather than `getProfile`, because `profiles.ts`
     * already exports a `getProfile` that reads bundled documentation — and the
     * whole point of this endpoint is that the two are different things.
     *
     * Cached with the rest of the machine's configuration: a profile is edited
     * on the machine, so 30s is long enough to fold the burst one question
     * makes and short enough not to serve a phase the user just changed.
     */
    async getProfileDefinition(
      machineProfileId: string,
      signal?: AbortSignal,
    ): Promise<MachineProfileDefinition> {
      return request(
        `/api/profile/${idSegment("profile", machineProfileId)}`,
        MachineProfileDefinitionSchema,
        { signal, ttlMs: MACHINE_CONFIG_TTL_MS },
      );
    },

    /**
     * The counters only move when a shot is recorded, minutes apart, so the
     * 30-second "fold one question's burst" window is the right cache — long
     * enough to answer a follow-up for free, short enough not to keep serving a
     * stale count after a descale recorded mid-conversation.
     */
    async getMaintenance(signal?: AbortSignal): Promise<MachineMaintenance> {
      return request("/api/maintenance", MachineMaintenanceSchema, {
        signal,
        ttlMs: MACHINE_CONFIG_TTL_MS,
      });
    },

    async getSettings(signal?: AbortSignal): Promise<MachineSettings> {
      const settings = await request("/api/settings", MachineSettingsSchema, {
        signal,
        ttlMs: MACHINE_CONFIG_TTL_MS,
      });
      recordVersions(settings.versions);
      return settings;
    },

    async getStatus(signal?: AbortSignal): Promise<MachineStatus> {
      return request("/api/system/status", MachineStatusSchema, { signal });
    },

    /**
     * A call that changes the machine, and is safe to repeat.
     *
     * Retrying it is safe for the same reason the tool advertises
     * `idempotentHint: true`: selecting profile 15 twice leaves the machine in
     * the state selecting it once does. That is a property of this endpoint,
     * not of POST in general — a future write that is not idempotent must not
     * inherit this loop without saying so. (`createProfile` below is that
     * write, and it says so.)
     *
     * The reference confirms the shape — `POST /api/profile-select/*`, id in the
     * path, no body (rest-api.md L36-39) — which is why this call needs nothing
     * from `perform()` that a GET does not. The sibling
     * `DELETE /api/profile-select/*` (L41-44) deletes a profile — the two
     * differ only by HTTP verb, which is what makes the path hazardous.
     *
     * `signal` is checked once, before the request is sent, as for every
     * write here.
     */
    async selectProfile(
      machineProfileId: string,
      signal?: AbortSignal,
    ): Promise<void> {
      const path = `/api/profile-select/${idSegment("profile", machineProfileId)}`;
      sendOnlyIfWaiting(path, signal);
      await perform(path, statusReader, { method: "POST" });
    },

    /**
     * The one call here that is not safe to repeat.
     *
     * `selectProfile`'s docblock states the rule: a write that is not
     * idempotent must opt out of this loop explicitly. The machine's own
     * documentation settles it — rest-api.md L82, on
     * `POST /api/profile`: *"A fresh id is always assigned, regardless of any id
     * in the body."* There is no dedupe to lean on.
     *
     * So `maxAttempts: 1` opts this request out of the retry loop entirely. Not
     * just out of the 5xx retry `isRetriableStatus` would otherwise grant a 503
     * — which on this endpoint means an ESP32 busy writing to flash, i.e.
     * precisely the case where the write may already have landed — but out of
     * the network-failure retry too. A duplicate profile the user has to find
     * and delete on a touchscreen is a worse outcome than one failed call the
     * caller can check and repeat deliberately.
     */
    async createProfile(
      profile: unknown,
      signal?: AbortSignal,
    ): Promise<CreatedProfile> {
      sendOnlyIfWaiting("/api/profile", signal);
      try {
        const created = await perform("/api/profile", createdProfileReader, {
          body: JSON.stringify(profile),
          maxAttempts: 1,
          method: "POST",
        });
        // The machine may reuse an id. A profile deleted on the machine's own
        // screen inside `MACHINE_CONFIG_TTL_MS` may still have its definition
        // here, under the id the machine has just given the new profile. So
        // that entry goes too, when the machine says which id it gave. An id
        // `idSegment` refuses was never read, so nothing is cached for it.
        const segment =
          created.id === undefined
            ? undefined
            : segmentIfUsable("profile", created.id);
        if (segment !== undefined) evict(`/api/profile/${segment}`);
        return created;
      } finally {
        // `finally`, not "on success" — and this is the whole point.
        //
        // The cached profile list is stale the instant the machine accepts the
        // upload, which the TTL cannot know: it is thirty seconds of "edited on
        // the machine, so do not serve it too long", and a write *this server*
        // performed starts its staleness at a moment the TTL never sees.
        //
        // The failure path matters more than the success path. When the upload
        // errors ambiguously — a 5xx, or a connection that dropped after the
        // request left — the tool tells the caller to check `list_profiles`
        // before trying again, because a second upload creates a second
        // profile. Answering that check from a pre-upload snapshot reports a
        // write that landed as missing, and walks the caller straight into the
        // duplicate that `maxAttempts: 1` exists to prevent.
        //
        // `evict` names the GET key, not POST: the entry to drop is the one the
        // read stored. It also drops a list read that is still in flight, so
        // that read does not store a list from before the upload, and no read
        // that starts after the upload joins it.
        evict("/api/profiles/all");
      }
    },

    /**
     * Delete a saved profile. **Named this way on purpose.**
     *
     * `DELETE /api/profile-select/{id}` (rest-api.md L41-44) differs from
     * `selectProfile`'s `POST /api/profile-select/{id}` by HTTP verb and nothing
     * else. A method called `deleteProfile` sitting beside `selectProfile` is one
     * autocomplete away from the wrong call, and the wrong call here destroys a
     * profile somebody spent months dialling in. The name is long so the two can
     * never be confused at a call site, and it is the only method in this file
     * whose name says what it costs.
     *
     * Verified on hardware: removes exactly the named profile and leaves the
     * selection alone.
     *
     * **`maxAttempts: 1`, and the reason is worse than `createProfile`'s.**
     * `selectProfile`'s docblock states the rule: a write that is not idempotent
     * must opt out of this loop explicitly — and a delete is that write twice
     * over. The reference documents no response
     * body, no status codes, and crucially **nothing about whether ids are
     * reused or renumbered after a delete**. If they are, a retried DELETE whose
     * first attempt already landed removes a *different, arbitrary* profile.
     * `createProfile`'s worst case is a duplicate the user deletes; this one's is
     * silent data loss the user cannot attribute. Retrying is not available until
     * somebody establishes that ids are stable.
     */
    async deleteProfileFromMachine(
      machineProfileId: string,
      signal?: AbortSignal,
    ): Promise<void> {
      const id = idSegment("profile", machineProfileId);
      sendOnlyIfWaiting(`/api/profile-select/${id}`, signal);
      try {
        await perform(`/api/profile-select/${id}`, statusReader, {
          maxAttempts: 1,
          method: "DELETE",
        });
      } finally {
        // `finally`, for `createProfile`'s reason, plus one of its own.
        //
        // The list is stale the instant the machine accepts the delete, and on
        // an ambiguous failure the tool sends the caller to `list_profiles` to
        // find out whether it landed — answering that from a pre-delete snapshot
        // reports a profile that is already gone as still present, which is the
        // exact prompt to try the delete again against an id the machine may
        // have since reassigned.
        //
        // The second eviction is unconditional here. `createProfile` makes it
        // only when the machine names the new id: a create finds a definition
        // cached under its id only when the machine reused that id. A delete
        // finds one whenever the profile was read. The reason for this one is
        // id reuse too. `get_profile_info` reads the list first, so it cannot
        // reach the definition of a profile the list no longer holds. But if
        // the machine gives the deleted id to a new profile inside
        // `MACHINE_CONFIG_TTL_MS`,
        // the list holds that id again. Without this eviction,
        // `get_profile_info` would then serve the deleted profile's
        // definition under the new profile's name, and that definition is
        // what `upload_profile` takes as input.
        evict("/api/profiles/all");
        evict(`/api/profile/${id}`);
      }
    },
  };
}

let cachedClient: ReturnType<typeof createClient> | null = null;
let clientOverrides: Partial<ClientConfig> = {};

/**
 * The process-wide client for the configured machine.
 *
 * `GAGGIUINO_URL` is read here, each time a client is built, and not once at
 * module load. It goes through `loadMachineUrl`, the same check `index.ts` runs
 * at startup, so the client uses the URL the startup log names. A `baseUrl` in
 * the `resetClient` config still wins.
 */
export function getClient() {
  if (!cachedClient) {
    cachedClient = createClient({
      baseUrl: loadMachineUrl(),
      ...clientOverrides,
    });
  }
  return cachedClient;
}

/**
 * The URL the process-wide client sends its requests to.
 *
 * Error text and `/health` name the machine through this and never through
 * their own copy of the environment. A copy can go stale; this cannot, because
 * it is the client's own value.
 */
export function getMachineUrl(): string {
  return getClient().baseUrl;
}

/**
 * Drop the cached client so tests can re-intercept its requests. The optional
 * config applies to the client built on the next `getClient()` call, which is
 * how tests exercise the retry path without waiting out the real backoff. That
 * client also reads `GAGGIUINO_URL` again, so this is a full seam: change the
 * variable, reset, and the next client uses the new URL.
 */
export function resetClient(config: Partial<ClientConfig> = {}) {
  cachedClient = null;
  clientOverrides = config;
  // Observed upstream health is process-wide too, so it resets with the client
  // — otherwise one test's failed fetch would leak into the next one's
  // assertion about a freshly started server. Versions are observed the same
  // way and reset for the same reason.
  upstreamHealth = { state: "unknown" };
  upstreamVersions = undefined;
}

import {
  getClient,
  getMachineUrl,
  type MachineProfile,
  type MachineProfileList,
  type UnreadableProfile,
} from "./client";
import {
  describeUpstreamError,
  fallbackLogFields,
  ReadAbortedError,
} from "./errors";
import { listProfileEntries } from "./profiles";

/**
 * What profiles exist, and what this server knows about them.
 *
 * These are different questions: `data/profiles.yaml` is curated
 * *documentation* — what a profile is for, which roasts it suits, the ratio to
 * aim at — while the machine holds the inventory. Serving the documentation as
 * the inventory would hide profiles the user built and recommend ones they
 * deleted, so the machine is the authority on what exists and the YAML on what
 * it means, joined on the profile's name. Neither is complete alone:
 *
 * - **On the machine, documented** — the normal case, everything filled in.
 * - **On the machine, undocumented** — a profile the user made. Real, and
 *   selectable, with every documentation field null. This is the case the
 *   widened output schema exists for.
 * - **Documented, not on the machine** — still worth showing (it is what the
 *   dial-in guidance talks about), flagged so nothing recommends switching to
 *   a profile that is not there.
 *
 * When the machine cannot be reached the catalog degrades to the documentation
 * alone and says so, rather than failing a question the bundled data can very
 * nearly answer. `onMachine` is `null` in that case, not `false` — this server
 * did not check, and claiming it did would be the same class of lie the split
 * exists to fix.
 *
 * When the machine's list holds an entry this server cannot read, the entries
 * it can read are still listed, and `note` says what was left out. A
 * documented profile that could be one of the left-out entries gets
 * `onMachine: null` for the same reason: this server could not tell. The write
 * tools refuse while `unreadable` is not empty.
 */
export interface CatalogEntry {
  basketNotes: string | null;
  description: string | null;
  /** Whether this server has curated documentation for the profile. */
  documented: boolean;
  /** Stable id for `get_profile_info`: the documented id, else the machine's. */
  id: string;
  /** The value `select_profile` needs, when the machine offered one. */
  machineProfileId: string | null;
  /**
   * The profile's name **as the machine spells it**, when it is on the machine.
   *
   * Not the same string as `name`. For a documented profile `name` is the
   * bundled YAML's spelling, because the join is on the lowercased, trimmed name
   * and `documentedEntry` keeps the YAML's copy — so the two legitimately differ
   * in case and spacing. This repo already contains an instance:
   * `profiles.yaml` says `LMD 9-8 v1.5 (Milk)` where the machine says `(milk)`.
   *
   * It exists because `delete_profile` makes the caller echo the profile's exact
   * name, and a confirmation gate has to check against what the user can
   * actually see. Deliberately absent from `ProfileOutput`, which is a
   * `z.object` and strips it before `structuredContent`, so no tool advertises
   * it and no permission grant moves.
   */
  machineName: string | null;
  name: string;
  onMachine: boolean | null;
  recommendedDose: string | null;
  roastLevels: string[];
  targetRatio: string | null;
  targetTime: string | null;
  type: string | null;
}

export interface ProfileCatalog {
  entries: CatalogEntry[];
  /**
   * Why the machine's list could not be read, for the `tool.call` record
   * (`fallbackLogFields`). Never part of tool output. A tool that answers
   * from this catalog passes it on in its reply, so a fallback to the
   * documentation does not hide the network error from the operator. When the
   * list was read but some entries were not, it is `unreadableProfiles`, with
   * the reason for each.
   */
  logFields?: Record<string, unknown>;
  /** Why the entries look the way they do; carried into tool output verbatim. */
  note: string;
  source: "documentation" | "machine";
  /**
   * Entries in the machine's list that this server could not read. Empty when
   * every entry parsed, and when the list was not read at all. Not part of any
   * tool's output schema: `note` carries it to the model, `logFields` to the
   * log, and the write tools refuse while it is not empty.
   */
  unreadable: UnreadableProfile[];
}

/**
 * Profile names are user-typed; match them the way a person would read them.
 * Exported because `upload_profile`'s taken-name check has to agree with the
 * lookup here: a name this server would treat as the same profile is a name it
 * must not let a second profile have.
 */
export function matchKey(name: string): string {
  return name.trim().toLowerCase();
}

function documentedEntry(
  profile: ReturnType<typeof listProfileEntries>[number],
  onMachine: boolean | null,
  machineProfileId: string | null,
  machineName: string | null = null,
): CatalogEntry {
  return {
    basketNotes: profile.basketNotes ?? null,
    description: profile.description,
    documented: true,
    id: profile.id,
    machineName,
    machineProfileId,
    name: profile.name,
    onMachine,
    recommendedDose: profile.recommendedDose ?? null,
    roastLevels: profile.roastLevel,
    targetRatio: profile.targetRatio,
    targetTime: profile.targetTime,
    type: profile.type,
  };
}

/**
 * `position` counts from 0 in the list the machine sent, entries this server
 * could not read included. So `profile-N` and the note's `entry N` name the
 * same place in that list.
 */
function machineOnlyEntry(
  profile: MachineProfile,
  position: number,
): CatalogEntry {
  const machineProfileId = profile.id ?? null;
  return {
    basketNotes: null,
    description: null,
    documented: false,
    // A profile the user made has no curated id, so it is addressed by the
    // machine's own — and by its position when the firmware sends no id at all.
    id: machineProfileId ?? `profile-${position + 1}`,
    machineName: profile.name,
    machineProfileId,
    name: profile.name,
    onMachine: true,
    recommendedDose: null,
    roastLevels: [],
    targetRatio: null,
    targetTime: null,
    type: null,
  };
}

/** The documentation on its own, for when the machine cannot be asked. */
function documentationOnly(
  note: string,
  logFields: Record<string, unknown> | undefined,
): ProfileCatalog {
  return {
    entries: listProfileEntries().map((profile) =>
      documentedEntry(profile, null, null),
    ),
    logFields,
    note,
    source: "documentation",
    unreadable: [],
  };
}

/**
 * Each readable profile with its position in the list the machine sent,
 * counting from 0.
 *
 * The client keeps the readable profiles in the machine's order and gives the
 * position of each entry it could not read. So the readable ones fill the
 * other positions, in order.
 */
function withPositions(
  profiles: readonly MachineProfile[],
  unreadable: readonly UnreadableProfile[],
): Array<{ position: number; profile: MachineProfile }> {
  const skipped = new Set(unreadable.map(({ index }) => index));
  let position = 0;
  return profiles.map((profile) => {
    while (skipped.has(position)) position += 1;
    const placed = { position, profile };
    position += 1;
    return placed;
  });
}

/**
 * Whether a profile with this name could be one of the entries this server
 * could not read. An entry with no readable name could be any profile.
 */
export function mayBeUnreadable(
  unreadable: readonly UnreadableProfile[],
  name: string,
): boolean {
  return unreadable.some(
    (entry) => entry.name === null || matchKey(entry.name) === matchKey(name),
  );
}

/**
 * One sentence, without its full stop, that names the entries this server
 * could not read by their place in the list, and by name where they have one.
 */
export function describeUnreadable(
  unreadable: readonly UnreadableProfile[],
): string {
  const count =
    unreadable.length === 1 ? "1 entry" : `${unreadable.length} entries`;
  const entries = unreadable.map(({ index, name }) =>
    name === null
      ? `entry ${index + 1}, with no readable name`
      : `entry ${index + 1}, named '${name}'`,
  );
  return `The machine's profile list held ${count} this server could not read (${entries.join("; ")})`;
}

export async function loadProfileCatalog(
  signal?: AbortSignal,
): Promise<ProfileCatalog> {
  let list: MachineProfileList;
  try {
    list = await getClient().getMachineProfiles(signal);
  } catch (error) {
    // An aborted read says nothing about the machine. Answering it from the
    // documentation would log an ok call for a caller that had gone.
    if (error instanceof ReadAbortedError) throw error;
    // Falling back is the right behaviour, but doing it silently would
    // present the bundled docs as the machine's inventory — the confusion
    // this module exists to prevent. The upstream diagnostic is already
    // written to be actionable, so it is reused rather than restated.
    const reason =
      describeUpstreamError(error, getMachineUrl()) ??
      "the request failed for a reason this server does not recognise";
    return documentationOnly(
      `The machine's own profile list could not be read, so these are this server's bundled documentation and may not match what is on the machine. ${reason}`,
      fallbackLogFields(error),
    );
  }

  const { profiles: machineProfiles, unreadable } = list;
  const documented = new Map(
    listProfileEntries().map((profile) => [matchKey(profile.name), profile]),
  );
  const seen = new Set<string>();

  const onMachine = withPositions(machineProfiles, unreadable).map(
    ({ position, profile }) => {
      const key = matchKey(profile.name);
      const docs = documented.get(key);
      if (!docs) return machineOnlyEntry(profile, position);
      seen.add(key);
      return documentedEntry(docs, true, profile.id ?? null, profile.name);
    },
  );

  // A documented profile the readable entries do not hold is absent only when
  // no unreadable entry could be it. Otherwise this server cannot tell.
  const notSeen = [...documented.entries()]
    .filter(([key]) => !seen.has(key))
    .map(([, profile]) =>
      documentedEntry(
        profile,
        mayBeUnreadable(unreadable, profile.name) ? null : false,
        null,
      ),
    );
  const absent = notSeen.filter((entry) => entry.onMachine === false).length;
  const unknown = notSeen.length - absent;

  const note = [
    "Read from the machine, with this server's bundled documentation merged in by profile name.",
  ];
  if (unreadable.length > 0) {
    note.push(
      `${describeUnreadable(unreadable)}, so ${unreadable.length === 1 ? "it is" : "they are"} not listed. select_profile, upload_profile and delete_profile refuse while the list holds an entry this server cannot read, because that entry could be the profile a change is about.`,
    );
  }
  if (unknown > 0) {
    note.push(
      `${unknown} documented profile(s) could be among those entries, so they are listed last with onMachine null: this server cannot tell whether the machine holds them.`,
    );
  }
  if (absent > 0) {
    note.push(
      `${absent} documented profile(s) are not currently on the machine and are listed last with onMachine false — do not recommend switching to one of those without asking the user to load it first.`,
    );
  }

  return {
    entries: [...onMachine, ...notSeen],
    // The log gets each entry's reason, which the note leaves out.
    logFields:
      unreadable.length > 0 ? { unreadableProfiles: unreadable } : undefined,
    note: note.join(" "),
    source: "machine",
    unreadable,
  };
}

/**
 * What one caller-supplied id resolves to. `ambiguous` is a first-class answer,
 * not a corner of `found`.
 *
 * The machine does not enforce unique names, and the documentation join is on
 * the name, so two machine profiles called "Zer0" become two rows that share
 * the documented id `zer0` *and* the name `Zer0`. A lookup that returned the
 * first match would then act on whichever copy the firmware happened to list
 * first — and for `delete_profile` the exact-name echo cannot tell the copies
 * apart either, so the id gate and the name gate fail together on exactly the
 * input they exist to check. Duplicates arise on documented paths (copy a
 * profile and keep its name; an upload that failed ambiguously but landed), so
 * every caller that acts on one profile has to be told there were two.
 */
export type CatalogLookup =
  | { catalog: ProfileCatalog; entry: CatalogEntry; kind: "found" }
  | { catalog: ProfileCatalog; kind: "missing" }
  | { candidates: CatalogEntry[]; catalog: ProfileCatalog; kind: "ambiguous" };

/**
 * Resolve an id, a machine profile id, or a name to one catalog entry.
 *
 * An exact `machineProfileId` match wins over every other kind of match. It is
 * the one key the machine itself guarantees is unique, so it is how a caller
 * steps out of an ambiguity — and it must not be shadowed by a user-made
 * profile that happens to be *named* "25".
 */
export async function findCatalogEntry(
  profileId: string,
  signal?: AbortSignal,
): Promise<CatalogLookup> {
  const catalog = await loadProfileCatalog(signal);
  const wanted = matchKey(profileId);
  const byMachineId = catalog.entries.filter(
    (candidate) =>
      candidate.machineProfileId !== null &&
      matchKey(candidate.machineProfileId) === wanted,
  );
  const matches =
    byMachineId.length > 0
      ? byMachineId
      : catalog.entries.filter(
          (candidate) =>
            matchKey(candidate.id) === wanted ||
            matchKey(candidate.name) === wanted,
        );
  const [first] = matches;
  if (first === undefined) return { catalog, kind: "missing" };
  if (matches.length > 1) {
    return { candidates: matches, catalog, kind: "ambiguous" };
  }
  return { catalog, entry: first, kind: "found" };
}

/**
 * Name each candidate by the one key that tells them apart, so the caller can
 * pass it straight back. The machine's own spelling of the name is shown where
 * there is one, because that is what the user sees on its screen.
 */
export function describeCandidates(candidates: CatalogEntry[]): string {
  return candidates
    .map((candidate) =>
      candidate.machineProfileId === null
        ? `id ${candidate.id} ('${candidate.machineName ?? candidate.name}')`
        : `machineProfileId ${candidate.machineProfileId} ('${candidate.machineName ?? candidate.name}')`,
    )
    .join(", ");
}

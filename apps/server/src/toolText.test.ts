import { collapseShot } from "@gaggiuino/shot-graph/fixtures";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import {
  FAKE_SHOT_ID_BASE,
  routeFakeMachine,
} from "./__fixtures__/fakeMachine";
import { getMachineUrl, resetClient } from "./client";
import { handleToolCall, TOOLS } from "./server";
import { mockServer } from "./test-setup";

/**
 * Every structured field the model is told to read is in the text as well.
 *
 * Hosts differ in which channel they give the model. A host that forwards only
 * `content` shows it the text and nothing else, so a field that a description,
 * a prompt or the guidance points at has to be printed. Each tool below sorts
 * every field of its output schema into one of two tables:
 *
 * - `rendered`: how the value reads in the text. The test checks that each
 *   value a scenario produced appears there.
 * - `notRendered`: why the value itself is not printed.
 *
 * The field list comes from the advertised output schema, so a field added to
 * a schema fails here until someone decides which table it belongs in.
 */

type Render = (value: unknown) => string;

interface FieldTable {
  notRendered: Record<string, string>;
  rendered: Record<string, Render>;
}

const asWritten: Render = (value) => String(value);

/** A number printed to one decimal place, then its unit. */
function tenths(unit: string): Render {
  return (value) => `${(value as number).toFixed(1)}${unit}`;
}

function under(
  prefix: string,
  fields: Record<string, Render>,
): Record<string, Render> {
  return Object.fromEntries(
    Object.entries(fields).map(([path, render]) => [
      `${prefix}.${path}`,
      render,
    ]),
  );
}

/** The headline numbers: a summary, a list row and a `get_shot_data` block. */
const OUTCOME_FIELDS: Record<string, Render> = {
  finalWeightG: tenths("g"),
  peakPressureBar: tenths(" bar"),
  pressureDeviationBar: tenths(" bar"),
  profileName: asWritten,
  shotId: (value) => `#${value}`,
  targetWeightG: (value) => `${value}g`,
  tempDeviationC: tenths("C"),
  tempStability: asWritten,
  timeToFirstDripSec: tenths("s"),
  totalDurationSec: tenths("s"),
  waterPumpedMl: tenths("ml"),
};

const PHASE_SAMPLE_FIELDS: Record<string, Render> = {
  flow: tenths(" ml/s"),
  pressure: tenths(" bar"),
  weight: tenths("g"),
};

/** The documentation fields both profile tools print. */
const PROFILE_FIELDS: Record<string, Render> = {
  basketNotes: asWritten,
  machineProfileId: asWritten,
  name: asWritten,
  recommendedDose: asWritten,
  "roastLevels[]": asWritten,
  targetRatio: asWritten,
  targetTime: asWritten,
  type: asWritten,
};

const PROFILE_FLAGS = {
  documented:
    "A flag, printed as a sentence: an undocumented profile says it has no documentation on this server.",
  onMachine:
    "A flag, printed as a sentence when false. When the machine was not asked, the note says so.",
};

const FIELDS: Record<string, FieldTable> = {
  get_latest_shot_id: {
    notRendered: {},
    rendered: {
      shotId: asWritten,
      ...under("summary", OUTCOME_FIELDS),
    },
  },
  get_profile_info: {
    notRendered: {
      ...PROFILE_FLAGS,
      definition:
        "Printed as prose by formatProfileDefinition, in readable units (seconds, not milliseconds), so its values do not appear as the wire carries them. profileDefinition.test.ts covers that prose.",
      id: "The caller already holds a key that works: the id or name it passed. machineProfileId, the id select_profile takes, is printed.",
    },
    rendered: {
      ...PROFILE_FIELDS,
      definitionNote: asWritten,
      description: asWritten,
    },
  },
  get_shot_data: {
    notRendered: {},
    rendered: {
      ...under("outcomeMetrics", OUTCOME_FIELDS),
      "phases[].durationSec": tenths("s"),
      "phases[].events[]": asWritten,
      "phases[].phaseNumber": (value) => `Phase ${value}`,
      ...under("phases[].samples.entry", PHASE_SAMPLE_FIELDS),
      ...under("phases[].samples.exit", PHASE_SAMPLE_FIELDS),
      ...under("phases[].samples.mid", PHASE_SAMPLE_FIELDS),
      "phases[].type": asWritten,
    },
  },
  list_profiles: {
    notRendered: {
      ...Object.fromEntries(
        Object.entries(PROFILE_FLAGS).map(([path, reason]) => [
          `profiles[].${path}`,
          reason,
        ]),
      ),
      source:
        "The note says it in words: it names the bundled documentation when the machine could not be read.",
    },
    rendered: {
      note: asWritten,
      ...under("profiles[]", PROFILE_FIELDS),
      // The list prints the first paragraph on one line, as tools.ts's
      // firstParagraph does. get_profile_info prints the rest.
      "profiles[].description": (value) =>
        String(value)
          .trim()
          .split(/\n\s*\n/, 1)
          .join("")
          .replace(/\s*\n\s*/g, " "),
      "profiles[].id": asWritten,
    },
  },
  list_recent_shots: {
    notRendered: {},
    rendered: under("shots[]", OUTCOME_FIELDS),
  },
};

interface Scenario {
  args: Record<string, unknown>;
  /** Extra machine responses, mounted over the fake machine. */
  mount?: () => void;
}

/** The synthetic shot: a pressure collapse, and a commanded brew temperature. */
function serveCollapseShot(): void {
  mockServer.use(
    http.get(`${getMachineUrl()}/api/shots/latest`, () =>
      HttpResponse.json([{ lastShotId: collapseShot.id }]),
    ),
    http.get(`${getMachineUrl()}/api/shots/${collapseShot.id}`, () =>
      HttpResponse.json([collapseShot]),
    ),
  );
}

/**
 * The fake machine's real captures, plus the synthetic shot for the values the
 * captures leave `null` (a temperature target, and an event).
 */
const SCENARIOS: Record<string, Scenario[]> = {
  get_latest_shot_id: [{ args: {} }, { args: {}, mount: serveCollapseShot }],
  get_profile_info: [
    // Documented and on the machine, with a dose and a basket note.
    { args: { profile_id: "17" } },
    // Built on the machine, with a definition and no documentation.
    { args: { profile_id: "22" } },
  ],
  get_shot_data: [
    { args: { shot_id: String(FAKE_SHOT_ID_BASE + 33) } },
    {
      args: { shot_id: collapseShot.id },
      mount: serveCollapseShot,
    },
  ],
  list_profiles: [{ args: {} }],
  list_recent_shots: [
    { args: { limit: 2 } },
    { args: { limit: 1 }, mount: serveCollapseShot },
  ],
};

interface JsonSchema {
  anyOf?: JsonSchema[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  type?: string | string[];
}

/** Every leaf of an output schema, with `[]` marking an array. */
function leafPaths(schema: JsonSchema, path: string): string[] {
  if (schema.anyOf) {
    return [...new Set(schema.anyOf.flatMap((s) => leafPaths(s, path)))];
  }
  if (schema.type === "null") return [];
  if (schema.properties) {
    return Object.entries(schema.properties).flatMap(([key, child]) =>
      leafPaths(child, path === "" ? key : `${path}.${key}`),
    );
  }
  if (schema.items) return leafPaths(schema.items, `${path}[]`);
  return [path];
}

/** True when `path` is `key` or lies under it. */
function isUnder(path: string, key: string): boolean {
  return (
    path === key || path.startsWith(`${key}.`) || path.startsWith(`${key}[]`)
  );
}

/** Every non-null value at a path, through each array on the way. */
function valuesAt(value: unknown, path: string): unknown[] {
  let current: unknown[] = [value];
  for (const segment of path.split(".")) {
    const key = segment.endsWith("[]") ? segment.slice(0, -2) : segment;
    current = current.flatMap((item) => {
      const next = (item as Record<string, unknown> | null)?.[key];
      if (!segment.endsWith("[]")) return [next];
      return Array.isArray(next) ? next : [];
    });
  }
  return current.filter((item) => item !== null && item !== undefined);
}

/**
 * True when `expected` is in the text as a token of its own: "0.3 bar" must
 * not be found inside "10.3 bar", or "Phase 1" inside "Phase 12".
 */
function appearsIn(text: string, expected: string): boolean {
  const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = /^[\w.]/.test(expected) ? "(?<![\\w.])" : "";
  const after = /\w$/.test(expected) ? "(?!\\w)" : "";
  return new RegExp(`${before}${escaped}${after}`).test(text);
}

function outputPaths(tool: string): string[] {
  const schema = TOOLS.find((candidate) => candidate.name === tool)
    ?.outputSchema as JsonSchema | undefined;
  if (schema === undefined) throw new Error(`${tool} has no output schema`);
  return leafPaths(schema, "");
}

beforeEach(() => {
  resetClient({ initialDelayMs: 1 });
  // The fake machine's route table, as fakeMachine.test.ts mounts it.
  mockServer.use(
    http.all(`${getMachineUrl()}/*`, ({ request }) => {
      const { pathname } = new URL(request.url);
      const { body, status } = routeFakeMachine(request.method, pathname);
      return new HttpResponse(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
        status,
      });
    }),
  );
});

describe("the text carries every structured field the model reads", () => {
  for (const [tool, table] of Object.entries(FIELDS)) {
    const keys = [
      ...Object.keys(table.rendered),
      ...Object.keys(table.notRendered),
    ];

    it(`${tool}: sorts every output field into one table`, () => {
      const paths = outputPaths(tool);
      const unsorted = paths.filter(
        (path) => !keys.some((key) => isUnder(path, key)),
      );
      const unknown = keys.filter(
        (key) => !paths.some((path) => isUnder(path, key)),
      );

      expect(unsorted, "fields in no table").toEqual([]);
      expect(unknown, "table entries that name no field").toEqual([]);
    });

    it(`${tool}: prints every rendered field it has a value for`, async () => {
      const checked = new Set<string>();

      for (const scenario of SCENARIOS[tool] ?? []) {
        // A fresh client, so the five-second cache on the latest shot id
        // cannot answer one scenario with another's shot.
        resetClient({ initialDelayMs: 1 });
        scenario.mount?.();
        const result = await handleToolCall(tool, scenario.args);
        expect(result.isError, result.text).toBeFalsy();

        for (const [path, render] of Object.entries(table.rendered)) {
          for (const value of valuesAt(result.structuredContent, path)) {
            checked.add(path);
            const expected = render(value);
            expect(
              appearsIn(result.text, expected),
              `${path}: "${expected}" is not in the text`,
            ).toBe(true);
          }
        }
      }

      // A field no scenario gave a value is a field this test did not check.
      expect(
        Object.keys(table.rendered).filter((path) => !checked.has(path)),
        "rendered fields no scenario gave a value",
      ).toEqual([]);
    });
  }

  it("covers every tool that declares an output schema and prints shots or profiles", () => {
    // get_status, get_maintenance_status and upload_profile have their own
    // text tests. The rest are the ones the guidance reads numbers from, so a
    // new tool with an output schema fails here until it is in the tables or
    // named below.
    const ownTextTests = new Set([
      "get_maintenance_status",
      "get_status",
      "upload_profile",
    ]);
    const expected = TOOLS.filter((tool) => tool.outputSchema !== undefined)
      .map((tool) => tool.name)
      .filter((name) => !ownTextTests.has(name))
      .sort();

    expect(Object.keys(FIELDS).sort()).toEqual(expected);
    expect(Object.keys(SCENARIOS).sort()).toEqual(expected);
  });
});

describe("view_shot_graph", () => {
  it("prints the same summary get_shot_data prints", async () => {
    // No output schema of its own, so the table above cannot reach it. Its
    // text is the summary, and the summary is what a host without MCP Apps
    // shows the model in place of the chart.
    const shotId = String(FAKE_SHOT_ID_BASE + 33);
    const summary = await handleToolCall("get_shot_data", { shot_id: shotId });
    const graph = await handleToolCall("view_shot_graph", { shot_id: shotId });

    expect(graph.text.startsWith(summary.text)).toBe(true);
  });
});

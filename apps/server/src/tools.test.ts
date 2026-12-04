import { collapseShot, londiniumShot33 } from "@gaggiuino/shot-graph/fixtures";
import { extractMeta, toChartData } from "@gaggiuino/shot-graph/normalize";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mockLatestShotResponse,
  mockMachineSettingsFromDocs,
  mockMachineStatus,
  mockProfileDefinition,
  mockShotData,
  mockShotWithTimeStop,
} from "./__fixtures__/api-responses";
import { extractOutcomeMetrics, formatOutcomeMetrics } from "./analysis";
import { getClient, resetClient, ShotDataSchema } from "./client";
import { UpstreamUnreachableError } from "./errors";
import { TEST_PASSPHRASE_HASH } from "./oauth/__fixtures__";
import { shapeDefinition } from "./profileDefinition";
import { handleToolCall } from "./server";
import { mockServer } from "./test-setup";
import {
  describeDeleteFailure,
  describeUploadFailure,
  TOOL_DEFINITIONS,
} from "./tools";

/**
 * Configure OAuth for the duration of a test, which is what `writeToolDisabled`
 * checks. All three variables are needed: `loadSecurityConfig` treats a
 * partial configuration as a startup error rather than as a mode, so stubbing
 * two of them makes the tool throw instead of returning its refusal.
 */
function configureOAuth(): void {
  vi.stubEnv("MCP_PUBLIC_URL", "https://box.tail1234.ts.net");
  vi.stubEnv("MCP_OAUTH_SECRET", "s".repeat(64));
  vi.stubEnv("MCP_OAUTH_PASSPHRASE_HASH", TEST_PASSPHRASE_HASH);
}

describe("tool dispatch", () => {
  beforeEach(() => {
    // Reset client before each test to ensure fresh MSW interception
    resetClient({ initialDelayMs: 1 });
    mockServer.use(
      http.get("http://gaggiuino.local/api/system/status", () =>
        HttpResponse.json([mockMachineStatus]),
      ),
      http.get("http://gaggiuino.local/api/shots/latest", () =>
        HttpResponse.json([mockLatestShotResponse]),
      ),
      http.get("http://gaggiuino.local/api/shots/1706547890", () =>
        HttpResponse.json([mockShotData]),
      ),
    );
  });

  describe("get_status", () => {
    it("returns formatted machine status", async () => {
      const result = await handleToolCall("get_status", {});
      expect(result.text).toContain("Gaggiuino Machine Status");
      expect(result.text).toContain("Temperature: 91");
      expect(result.text).toContain("Profile: Zer0");
    });

    it("returns structured content alongside the text", async () => {
      const result = await handleToolCall("get_status", {});
      expect(result.structuredContent).toEqual({
        brewActive: false,
        pressureBar: 0,
        profileName: "Zer0",
        steamActive: false,
        targetTemperatureC: 93,
        temperatureC: 91,
        upTimeSec: 3600,
        waterLevelPercent: 85,
        weightG: 0,
      });
    });

    it("reports engaged switches as booleans", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json([
            { ...mockMachineStatus, brewSwitchState: "true", weight: 12.5 },
          ]),
        ),
      );
      const result = await handleToolCall("get_status", {});
      expect(result.structuredContent).toMatchObject({
        brewActive: true,
        weightG: 12.5,
      });
      expect(result.text).toContain("Brew Switch: ON");
    });

    it("renders absent optional fields as N/A", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json([{ pressure: 0, temperature: 91 }]),
        ),
      );
      const result = await handleToolCall("get_status", {});
      expect(result.text).toContain("Profile: N/A");
      expect(result.text).toContain("Water Level: N/A%");
      expect(result.structuredContent).toMatchObject({
        profileName: null,
        upTimeSec: null,
      });
    });
  });

  describe("get_latest_shot_id", () => {
    it("returns latest shot ID", async () => {
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.text).toContain("1706547890");
      expect(result.structuredContent).toMatchObject({
        shotId: "1706547890",
      });
    });

    it("folds the shot's headline numbers into the same answer", async () => {
      // Folds the shot's headline numbers into the id answer; the follow-up
      // detail read is served from cache.
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.structuredContent?.summary).toMatchObject({
        finalWeightG: 38.1,
        peakPressureBar: 9.1,
        profileName: "LMD 9-8 v1.5 (milk)",
        shotId: "1706547890",
      });
      expect(result.text).toContain("Peak Pressure: 9.1 bar");
    });

    it("still returns the id when the shot record cannot be read", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () =>
          HttpResponse.json({ error: "gone" }, { status: 404 }),
        ),
      );
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        shotId: "1706547890",
        summary: null,
      });
      expect(result.text).toContain("Latest shot ID: 1706547890");
    });

    it("reports a machine that vanished mid-call instead of a bare id", async () => {
      // A 404 costs the summary and keeps the id; losing the machine entirely
      // is worth telling the user about, because the id is stale news by then.
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () =>
          HttpResponse.error(),
        ),
      );
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Could not reach the Gaggiuino machine");
    });

    it("returns message when no shot available", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{}]),
        ),
      );
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.text).toContain("No shot history available");
      expect(result.structuredContent).toEqual({ shotId: null, summary: null });
    });

    describe("pressure-collapse events", () => {
      /** The sentence collapse.test.ts pins for this fall. */
      const COLLAPSE =
        "pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar";

      /** A machine whose latest shot is `shot`, counting each request. */
      function latestShotIs(shot: { id: string }) {
        const requests = { latest: 0, shot: 0 };
        mockServer.use(
          http.get("http://gaggiuino.local/api/shots/latest", () => {
            requests.latest += 1;
            return HttpResponse.json([{ lastShotId: shot.id }]);
          }),
          http.get(`http://gaggiuino.local/api/shots/${shot.id}`, () => {
            requests.shot += 1;
            return HttpResponse.json([shot]);
          }),
        );
        return requests;
      }

      it("names each event, with its phase, in the text", async () => {
        // The tool says it is the only call needed for "how was my last
        // shot". A shot where the pressure collapsed has to say so here.
        latestShotIs(collapseShot);
        const result = await handleToolCall("get_latest_shot_id", {});

        expect(result.text).toContain(
          [
            "=== Events ===",
            `  Phase 2 (PRESSURE): ${COLLAPSE}`,
            "  For the phase breakdown, call get_shot_data with shot id 44.",
          ].join("\n"),
        );
      });

      it("reports the events get_shot_data lists, in the same words", async () => {
        latestShotIs(collapseShot);
        const latest = await handleToolCall("get_latest_shot_id", {});
        const detail = await handleToolCall("get_shot_data", {
          shot_id: "44",
        });

        expect(detail.text).toContain(`    - ${COLLAPSE}`);
        expect(latest.text).toContain(COLLAPSE);
      });

      it("keeps the events out of the structured content", async () => {
        // A structured events field would change the advertised output
        // schema, and with it every host's permission grant for this tool.
        latestShotIs(collapseShot);
        const result = await handleToolCall("get_latest_shot_id", {});

        expect(result.structuredContent).toEqual({
          shotId: "44",
          summary: extractOutcomeMetrics(collapseShot),
        });
      });

      it("costs no extra request: the latest id, then one shot", async () => {
        const requests = latestShotIs(collapseShot);
        await handleToolCall("get_latest_shot_id", {});

        expect(requests).toEqual({ latest: 1, shot: 1 });
      });

      it("leaves a shot with no events reading exactly as before", async () => {
        latestShotIs(londiniumShot33);
        const result = await handleToolCall("get_latest_shot_id", {});
        const metrics = extractOutcomeMetrics(
          ShotDataSchema.parse(londiniumShot33),
        );

        expect(result.text).toBe(
          `Latest shot ID: 33\n\n${formatOutcomeMetrics(metrics)}`,
        );
      });

      it("reports no event for a profile that names no phases", async () => {
        // get_shot_data has no breakdown to list an event under for such a
        // shot. Reporting one here would send the model to a breakdown that
        // says the phases are not available and shows no event.
        const { phases: _, ...profile } = collapseShot.profile;
        const shot = { ...collapseShot, profile };
        latestShotIs(shot);
        const result = await handleToolCall("get_latest_shot_id", {});

        expect(result.text).not.toContain("pressure fell");
        expect(result.text).not.toContain("=== Events ===");
      });

      it("reports no event in a FLOW phase, where the pressure value is a limit", async () => {
        // The same fall, with both phases FLOW. The headline says no PRESSURE
        // phase had a target, so an event saying a target held at 9.0 bar
        // would contradict it in the same answer.
        const shot = {
          ...collapseShot,
          profile: {
            ...collapseShot.profile,
            phases: [{ type: "FLOW" }, { type: "FLOW" }],
          },
        };
        latestShotIs(shot);
        const result = await handleToolCall("get_latest_shot_id", {});

        expect(result.text).toContain(
          "Pressure vs target: not measured, no PRESSURE phase with a target was found",
        );
        expect(result.text).not.toContain("pressure fell");
        expect(result.text).not.toContain("=== Events ===");
      });
    });

    it("stringifies a numeric id from the machine", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{ lastShotId: 1706547890 }]),
        ),
      );
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.structuredContent?.shotId).toBe("1706547890");
    });
  });

  describe("list_recent_shots", () => {
    /** A machine holding exactly these ids, 404 for everything else. */
    function machineWith(ids: number[]) {
      const present = new Set(ids.map(String));
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{ lastShotId: String(Math.max(...ids)) }]),
        ),
        http.get("http://gaggiuino.local/api/shots/:id", ({ params }) => {
          const id = String(params.id);
          if (!present.has(id)) {
            return HttpResponse.json({ error: "not found" }, { status: 404 });
          }
          return HttpResponse.json([{ ...mockShotData, id }]);
        }),
      );
    }

    it("summarizes several shots in one call", async () => {
      machineWith([1, 2, 3, 4, 5]);
      const result = await handleToolCall("list_recent_shots", { limit: 3 });
      const shots = result.structuredContent?.shots as Array<{
        shotId: string;
      }>;

      expect(shots.map((shot) => shot.shotId)).toEqual(["5", "4", "3"]);
      expect(result.text).toContain("Recent shots");
      expect(result.text).toContain("peak 9.1 bar");
    });

    it("defaults to five shots", async () => {
      machineWith([1, 2, 3, 4, 5, 6, 7]);
      const result = await handleToolCall("list_recent_shots", {});
      expect(result.structuredContent?.shots).toHaveLength(5);
    });

    it("returns fewer shots than asked for rather than failing", async () => {
      machineWith([9]);
      const result = await handleToolCall("list_recent_shots", { limit: 5 });
      expect(result.structuredContent?.shots).toHaveLength(1);
    });

    it("says so plainly when there is nothing to list", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{}]),
        ),
      );
      const result = await handleToolCall("list_recent_shots", { limit: 5 });
      expect(result.isError).toBeFalsy();
      expect(result.text).toContain("No shots found");
    });

    it("pages further back from a given id", async () => {
      machineWith([1, 2, 3, 4, 5]);
      const result = await handleToolCall("list_recent_shots", {
        before: "4",
        limit: 2,
      });
      const shots = result.structuredContent?.shots as Array<{
        shotId: string;
      }>;

      expect(shots.map((shot) => shot.shotId)).toEqual(["3", "2"]);
      expect(result.text).toContain("before #4");
    });

    it("puts a shot's events on indented lines under its row", async () => {
      // A trend read from the list should be able to leave out a shot whose
      // pressure collapsed, as the dial-in policy asks.
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{ lastShotId: "44" }]),
        ),
        http.get("http://gaggiuino.local/api/shots/44", () =>
          HttpResponse.json([collapseShot]),
        ),
      );
      const result = await handleToolCall("list_recent_shots", { limit: 1 });
      const [row, event] = String(result.text).split("\n").slice(2);

      expect(row).toMatch(/^#44 \| Collapse \| /);
      expect(event).toBe(
        "  Phase 2 (PRESSURE): pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar",
      );
    });

    it("refuses a limit that would flood the machine", async () => {
      const result = await handleToolCall("list_recent_shots", { limit: 500 });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("limit");
    });
  });

  describe("get_previous_shot_json", () => {
    it("resolves the real previous shot across a gap", async () => {
      // `id - 1` is the previous shot only on a machine that has never deleted
      // one.
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/9", () =>
          HttpResponse.json({ error: "not found" }, { status: 404 }),
        ),
        http.get("http://gaggiuino.local/api/shots/8", () =>
          HttpResponse.json([{ ...mockShotData, id: "8" }]),
        ),
      );

      const result = await handleToolCall("get_previous_shot_json", {
        shot_id: "10",
      });
      expect(JSON.parse(result.text).id).toBe("8");
    });

    it("explains itself when there is no older shot", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/:id", () =>
          HttpResponse.json({ error: "not found" }, { status: 404 }),
        ),
      );

      const result = await handleToolCall("get_previous_shot_json", {
        shot_id: "3",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("no shot older than #3");
      // Shot ids only grow, so the app must not offer a Retry that cannot
      // find one.
      expect(result.retryable).toBe(false);
    });

    it("has no older shot to offer for the very first one", async () => {
      const result = await handleToolCall("get_previous_shot_json", {
        shot_id: "1",
      });
      expect(result.isError).toBe(true);
      expect(result.retryable).toBe(false);
    });

    it("leaves a machine that would not answer open to a retry", async () => {
      // A machine that is switched off now may be switched on in a minute.
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/:id", () =>
          HttpResponse.json({ error: "busy" }, { status: 503 }),
        ),
      );

      const result = await handleToolCall("get_previous_shot_json", {
        shot_id: "3",
      });
      expect(result.isError).toBe(true);
      expect(result.retryable).toBeUndefined();
    });
  });

  describe("get_shot_data", () => {
    it("returns formatted shot summary", async () => {
      const result = await handleToolCall("get_shot_data", {
        shot_id: "1706547890",
      });
      expect(result.text).toContain("Shot #1706547890");
      expect(result.text).toContain("LMD 9-8 v1.5 (milk)");
    });

    it("never claims the chart was rendered", async () => {
      // The chart is a ui:// resource the host may or may not display. A
      // claimed render has the model pointing the user at a chart that is not
      // on the screen of a host without MCP Apps support.
      const result = await handleToolCall("view_shot_graph", {
        shot_id: "1706547890",
      });
      expect(result.text).not.toMatch(/rendered/i);
      expect(result.text).toContain("attached for hosts that display MCP Apps");
      expect(result.text).toContain("work from the summary above");
    });

    it("returns the summary as structured content with units normalized", async () => {
      const result = await handleToolCall("get_shot_data", {
        shot_id: "1706547890",
      });
      expect(result.structuredContent).toMatchObject({
        outcomeMetrics: {
          finalWeightG: 38.1,
          peakPressureBar: 9.1,
          profileName: "LMD 9-8 v1.5 (milk)",
          shotId: "1706547890",
          targetWeightG: 38,
          totalDurationSec: 34,
        },
      });
    });

    it("accepts a shot id sent as a number", async () => {
      const result = await handleToolCall("get_shot_data", {
        shot_id: 1706547890,
      });
      expect(result.isError).toBeUndefined();
      expect(result.text).toContain("Shot #1706547890");
    });
  });

  describe("get_shot_raw_data", () => {
    it("returns raw shot datapoints", async () => {
      const result = await handleToolCall("get_shot_raw_data", {
        shot_id: "1706547890",
      });
      expect(result.text).toContain("Shot #1706547890 Raw Data");
      expect(result.text).toContain("LMD 9-8 v1.5 (milk)");
      expect(result.text).toContain("Datapoints:");
    });

    it("declares no output schema, so returns no structured content", async () => {
      const result = await handleToolCall("get_shot_raw_data", {
        shot_id: "1706547890",
      });
      expect(result.structuredContent).toBeUndefined();
    });

    it("shows time stop condition when set", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547894", () =>
          HttpResponse.json([mockShotWithTimeStop]),
        ),
      );
      const result = await handleToolCall("get_shot_raw_data", {
        shot_id: "1706547894",
      });
      expect(result.text).toContain("time: 30s");
    });

    it("outputs non-scaled datapoints without normalization", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547894", () =>
          HttpResponse.json([mockShotWithTimeStop]),
        ),
      );
      const result = await handleToolCall("get_shot_raw_data", {
        shot_id: "1706547894",
      });
      expect(result.text).toContain("customField: [1,2,3,4]");
    });

    it("prints every series the chart draws in the units the chart draws it", async () => {
      // Both consumers convert through `@gaggiuino/shot-graph/scaling`. A
      // series one of them scales and the other does not is ten times off in
      // one place, and this is where the two are read side by side.
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/33", () =>
          HttpResponse.json([londiniumShot33]),
        ),
      );
      const result = await handleToolCall("get_shot_raw_data", {
        shot_id: "33",
      });

      const printed = new Map(
        [...result.text.matchAll(/^ {2}(\w+): (\[.*\])$/gm)].map(
          ([, field, values]) => [field, JSON.parse(values ?? "[]")],
        ),
      );
      const rows = toChartData(londiniumShot33);
      const charted = [...new Set(rows.flatMap((row) => Object.keys(row)))];

      expect(charted).toEqual(
        expect.arrayContaining(["pressure", "shotWeight", "temperature"]),
      );
      for (const field of charted) {
        const printedField = field === "time" ? "timeInShot" : field;
        expect(printed.get(printedField), field).toEqual(
          rows.map((row) => row[field as keyof typeof row]),
        );
      }
      expect(result.text).toContain(
        `Duration: ${extractMeta(londiniumShot33).duration.toFixed(1)}s`,
      );
    });
  });

  describe("list_profiles", () => {
    /** What the machine reports it is holding. */
    function machineProfiles(profiles: Array<Record<string, unknown>>) {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json(profiles),
        ),
      );
    }

    function profilesOf(result: { structuredContent?: unknown }) {
      return (
        result.structuredContent as {
          profiles: Array<Record<string, unknown>>;
        }
      ).profiles;
    }

    it("returns list of available profiles", async () => {
      machineProfiles([{ id: "15", name: "Zer0" }]);
      const result = await handleToolCall("list_profiles", {});
      expect(result.text).toContain("Zer0");
      expect(result.text).toContain("Adaptive");
    });

    it("never fetches a per-profile definition", async () => {
      // The N+1 guard. `get_profile_info` reads /api/profile/{id}; doing the
      // same from a list would be one sequential round trip per profile to a
      // device that serves one request at a time.
      let asked = 0;
      machineProfiles([
        { id: "15", name: "Zer0" },
        { id: "16", name: "Londinium" },
        { id: "17", name: "Blooming" },
      ]);
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/:id", () => {
          asked += 1;
          return HttpResponse.json({ name: "should not be reached" });
        }),
      );

      await handleToolCall("list_profiles", {});
      expect(asked).toBe(0);
    });

    it("returns every profile in full as structured content", async () => {
      machineProfiles([{ id: "15", name: "Zer0" }]);
      const result = await handleToolCall("list_profiles", {});
      const profiles = profilesOf(result);
      expect(profiles.length).toBeGreaterThan(1);
      expect(profiles[0]).toMatchObject({
        description: expect.any(String),
        id: expect.any(String),
        roastLevels: expect.any(Array),
      });
    });

    it("enriches a machine profile with the documentation for its name", async () => {
      machineProfiles([{ id: "15", name: "Zer0" }]);
      const result = await handleToolCall("list_profiles", {});
      const zer0 = profilesOf(result).find(
        (profile) => profile.name === "Zer0",
      );

      expect(zer0).toMatchObject({
        documented: true,
        id: "zer0",
        machineProfileId: "15",
        onMachine: true,
      });
      expect(zer0?.description).toEqual(expect.any(String));
      expect(result.structuredContent?.source).toBe("machine");
    });

    it("lists a profile the user built on the machine, undocumented", async () => {
      // The case the whole merge exists for: real, selectable, and invisible
      // to a documentation-only listing.
      machineProfiles([{ id: "42", name: "Sunday Filter Experiment" }]);
      const result = await handleToolCall("list_profiles", {});
      const custom = profilesOf(result).find(
        (profile) => profile.name === "Sunday Filter Experiment",
      );

      expect(custom).toMatchObject({
        description: null,
        documented: false,
        machineProfileId: "42",
        onMachine: true,
        roastLevels: [],
        type: null,
      });
    });

    it("puts the dose, the basket note and the description's lead in the text", async () => {
      // The dial_in_new_bag prompt sends the model to the profile's recommended
      // dose when the user gives none. A host that forwards only the text used
      // to show the model neither the dose nor any description.
      machineProfiles([{ id: "17", name: "LMD 9-8 v1.5 (milk)" }]);
      const result = await handleToolCall("list_profiles", {});

      expect(result.text).toContain(
        [
          "### LMD 9-8 v1.5 (Milk) (`lmd-9-8-v1.5-milk`)",
          "- Machine profile id: 17",
          "- Type: pressure-to-flow",
          "- Best for: medium, medium-dark roasts",
          "- Target ratio: 1:2",
          "- Target time: 25-35s",
          "- Recommended dose: 18-20g",
          "- Basket: Standard 20g basket (not high-extraction)",
          "- About: Optimized for milk drinks with medium to medium-dark roasts, using a pressure-to-flow transition to prevent overextraction.",
        ].join("\n"),
      );
      expect(result.text).toContain(
        "get_profile_info returns the whole description",
      );
    });

    it("prints no basket line for a profile without a basket note", async () => {
      machineProfiles([{ id: "15", name: "Zer0" }]);
      const result = await handleToolCall("list_profiles", {});
      const zer0 = String(result.text)
        .split("\n\n")
        .find((block) => block.startsWith("### Zer0 "));

      expect(zer0).toContain("- Recommended dose: 18-20g");
      expect(zer0).not.toContain("Basket");
    });

    it("flags a documented profile the machine is not holding", async () => {
      machineProfiles([{ id: "15", name: "Zer0" }]);
      const result = await handleToolCall("list_profiles", {});
      const absent = profilesOf(result).filter(
        (profile) => profile.onMachine === false,
      );

      expect(absent.length).toBeGreaterThan(0);
      expect(result.text).toContain("Not currently on the machine");
      expect(String(result.structuredContent?.note)).toContain(
        "not currently on the machine",
      );
    });

    it("matches names case- and whitespace-insensitively", async () => {
      machineProfiles([{ id: "15", name: "  zer0  " }]);
      const result = await handleToolCall("list_profiles", {});
      const documented = profilesOf(result).filter(
        (profile) => profile.machineProfileId === "15",
      );

      expect(documented[0]).toMatchObject({ documented: true, id: "zer0" });
    });

    it("accepts a firmware that wraps the list under a key", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json({ profiles: [{ id: "15", name: "Zer0" }] }),
        ),
      );
      const result = await handleToolCall("list_profiles", {});
      expect(result.structuredContent?.source).toBe("machine");
    });

    it("falls back to bundled documentation and says why", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.error(),
        ),
      );
      const result = await handleToolCall("list_profiles", {});

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent?.source).toBe("documentation");
      // The upstream diagnostic is reused rather than replaced with a generic
      // "unavailable", so the user is told what to check.
      expect(String(result.structuredContent?.note)).toContain(
        "Could not reach the Gaggiuino machine",
      );
      // "We did not check" is not the same claim as "it is not there".
      expect(profilesOf(result).every((p) => p.onMachine === null)).toBe(true);
      // The answer is a success, but the log still says why the machine's
      // list was not read.
      expect(result.logFields).toMatchObject({
        attempts: expect.any(Number),
        upstreamReason: expect.any(String),
      });
    });

    it("logs the cause when it falls back on an answer it cannot use", async () => {
      // Another device answered on the machine's address. The record says
      // ok and has no `reason`, so without this it named no cause at all.
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.html("<html><title>Router login</title></html>"),
        ),
      );
      const result = await handleToolCall("list_profiles", {});

      expect(result.structuredContent?.source).toBe("documentation");
      expect(result.logFields).toEqual({
        upstreamReason: expect.stringMatching(
          /^Malformed response from \/api\/profiles\/all: body is not JSON \(content-type text\/html/,
        ),
      });
    });

    it("logs nothing extra when the list came from the machine", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "15", name: "Zer0" }]),
        ),
      );
      const result = await handleToolCall("list_profiles", {});
      expect(result.logFields).toBeUndefined();
    });

    describe("with an entry this server cannot read", () => {
      it("lists every profile it can read, and says what it left out", async () => {
        machineProfiles([
          { id: "15", name: "Zer0" },
          { id: "16" },
          { id: "42", name: "Sunday Filter Experiment" },
        ]);
        const result = await handleToolCall("list_profiles", {});

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent?.source).toBe("machine");
        const profiles = profilesOf(result);
        expect(profiles.find((p) => p.name === "Zer0")).toMatchObject({
          machineProfileId: "15",
          onMachine: true,
        });
        expect(
          profiles.find((p) => p.name === "Sunday Filter Experiment"),
        ).toMatchObject({ machineProfileId: "42", onMachine: true });

        const note = String(result.structuredContent?.note);
        expect(note).toContain(
          "The machine's profile list held 1 entry this server could not read (entry 2, with no readable name), so it is not listed.",
        );
        expect(note).toContain(
          "select_profile, upload_profile and delete_profile refuse",
        );
        expect(result.text).toContain("entry 2, with no readable name");
        // The note leaves out why; the log has it.
        expect(result.logFields).toEqual({
          unreadableProfiles: [
            { index: 1, name: null, reason: expect.stringMatching(/^name: /) },
          ],
        });
      });

      it("gives an id-less profile the position the note uses", async () => {
        // `profile-N` and the note's `entry N` name the same place in the
        // machine's list, the entry this server could not read included.
        machineProfiles([{ id: "16" }, { name: "Sunday Filter Experiment" }]);
        const result = await handleToolCall("list_profiles", {});

        expect(
          profilesOf(result).find((p) => p.name === "Sunday Filter Experiment"),
        ).toMatchObject({ id: "profile-2", machineProfileId: null });
        expect(String(result.structuredContent?.note)).toContain(
          "(entry 1, with no readable name)",
        );
      });

      it("does not call a documented profile absent when the entry it cannot read could be it", async () => {
        // A nameless entry could be any profile, so no documented profile the
        // readable entries miss can be called absent.
        machineProfiles([
          { id: "15", name: "Zer0" },
          { id: "16" },
          { id: "17", name: 17 },
        ]);
        const result = await handleToolCall("list_profiles", {});
        const notRead = profilesOf(result).filter((p) => p.name !== "Zer0");

        expect(notRead.length).toBeGreaterThan(0);
        expect(notRead.every((p) => p.onMachine === null)).toBe(true);
        const note = String(result.structuredContent?.note);
        expect(note).toContain(
          "2 entries this server could not read (entry 2, with no readable name; entry 3, with no readable name), so they are not listed.",
        );
        expect(note).toContain(
          `${notRead.length} documented profile(s) could be among those entries`,
        );
        expect(note).not.toContain("not currently on the machine");
        expect(result.text).toContain(
          "Could not tell whether it is on the machine",
        );
        expect(result.text).not.toContain("Not currently on the machine");
      });

      it("still calls a documented profile absent when the entry it cannot read has another name", async () => {
        machineProfiles([
          { id: "15", name: "Zer0" },
          { id: { slot: 3 }, name: "londinium" },
        ]);
        const result = await handleToolCall("list_profiles", {});
        const profiles = profilesOf(result);

        expect(profiles.find((p) => p.name === "Londinium")).toMatchObject({
          machineProfileId: null,
          onMachine: null,
        });
        expect(profiles.find((p) => p.name === "Adaptive")).toMatchObject({
          onMachine: false,
        });
        const note = String(result.structuredContent?.note);
        expect(note).toContain("entry 2, named 'londinium'");
        expect(note).toContain(
          "1 documented profile(s) could be among those entries",
        );
        expect(note).toContain("not currently on the machine");
      });

      it("falls back to the documentation only when no entry can be read", async () => {
        machineProfiles([{ id: "15" }, { id: "16" }]);
        const result = await handleToolCall("list_profiles", {});

        expect(result.structuredContent?.source).toBe("documentation");
        expect(String(result.structuredContent?.note)).toContain(
          "/api/profiles/all",
        );
      });
    });
  });

  describe("get_profile_info", () => {
    beforeEach(() => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "15", name: "Zer0" }]),
        ),
      );
    });

    it("returns profile details", async () => {
      const result = await handleToolCall("get_profile_info", {
        profile_id: "zer0",
      });
      expect(result.text).toContain("Zer0");
      expect(result.text).toContain("flow");
      expect(result.text).toContain("Description");
      expect(result.structuredContent).toMatchObject({
        id: "zer0",
        machineProfileId: "15",
        name: "Zer0",
      });
    });

    it("puts the dose and the basket note in the text", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "17", name: "LMD 9-8 v1.5 (milk)" }]),
        ),
        http.get("http://gaggiuino.local/api/profile/17", () =>
          HttpResponse.json(mockProfileDefinition),
        ),
      );
      const result = await handleToolCall("get_profile_info", {
        profile_id: "17",
      });

      expect(result.text).toContain(
        [
          "**Target time:** 25-35s",
          "**Recommended dose:** 18-20g",
          "**Basket:** Standard 20g basket (not high-extraction)",
        ].join("\n"),
      );
    });

    it("refuses to pick between two machine profiles with one name", async () => {
      // The definition is where the edit-and-upload workflow starts, so the
      // original's served in place of the copy is the copy edited from the
      // wrong base. Nothing tells the caller that unless the lookup does.
      let definitionReads = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([
            { id: "15", name: "Zer0" },
            { id: "25", name: "Zer0" },
          ]),
        ),
        http.get("http://gaggiuino.local/api/profile/:id", () => {
          definitionReads += 1;
          return HttpResponse.json(mockProfileDefinition);
        }),
      );

      for (const profile_id of ["zer0", "Zer0"]) {
        const result = await handleToolCall("get_profile_info", { profile_id });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("machineProfileId 15 ('Zer0')");
        expect(result.text).toContain("machineProfileId 25 ('Zer0')");
      }
      expect(definitionReads).toBe(0);

      const exact = await handleToolCall("get_profile_info", {
        profile_id: "25",
      });
      expect(exact.isError).toBeFalsy();
      expect(exact.structuredContent).toMatchObject({ machineProfileId: "25" });
    });

    it("resolves a machine profile id as well as a documented one", async () => {
      const result = await handleToolCall("get_profile_info", {
        profile_id: "15",
      });
      expect(result.structuredContent).toMatchObject({ name: "Zer0" });
    });

    it("describes an undocumented machine profile without pretending", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "42", name: "Sunday Filter Experiment" }]),
        ),
      );
      const result = await handleToolCall("get_profile_info", {
        profile_id: "42",
      });

      expect(result.isError).toBeFalsy();
      expect(result.text).toContain("created on the machine");
      expect(result.structuredContent).toMatchObject({ documented: false });
    });

    it("says when a documented profile is not loaded on the machine", async () => {
      const result = await handleToolCall("get_profile_info", {
        profile_id: "adaptive",
      });
      expect(result.isError).toBeFalsy();
      expect(result.text).toContain("Not currently on the machine");
      expect(result.structuredContent).toMatchObject({ onMachine: false });
    });

    it("returns an actionable error result for an unknown profile", async () => {
      const result = await handleToolCall("get_profile_info", {
        profile_id: "nonexistent",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("nonexistent");
      expect(result.text).toContain("Available ids:");
      expect(result.structuredContent).toBeUndefined();
    });

    describe("with an entry this server cannot read", () => {
      // A read answers from the entries it could read. It says when an entry
      // it could not read may be the profile asked for, or a second copy.
      function holding(profiles: unknown[]) {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json(profiles),
          ),
        );
      }

      it("answers, and warns that an entry with the same name may be a second copy", async () => {
        holding([
          { id: "15", name: "Zer0" },
          { id: { slot: 3 }, name: "Zer0" },
        ]);
        mockServer.use(
          http.get("http://gaggiuino.local/api/profile/15", () =>
            HttpResponse.json(mockProfileDefinition),
          ),
        );
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          machineProfileId: "15",
        });
        expect(result.text).toContain(
          "**This may not be the only profile with this name.** The machine's profile list held 1 entry this server could not read (entry 2, named 'Zer0')",
        );
        // The answer read the definition too, and the log still names the
        // entry it could not read.
        expect(result.logFields).toEqual({
          unreadableProfiles: [
            { index: 1, name: "Zer0", reason: expect.any(String) },
          ],
        });
      });

      it("does not warn when the entry it cannot read has another name", async () => {
        holding([
          { id: "15", name: "Zer0" },
          { id: { slot: 3 }, name: "Londinium" },
        ]);
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.isError).toBeFalsy();
        expect(result.text).not.toContain("may not be the only profile");
      });

      it("says a profile it cannot find may be an entry it could not read", async () => {
        holding([{ id: "15", name: "Zer0" }, { id: "16" }]);
        const result = await handleToolCall("get_profile_info", {
          profile_id: "mystery",
        });

        expect(result.isError).toBe(true);
        expect(result.text).toContain(
          "(entry 2, with no readable name), and it may be one of those.",
        );
      });

      it("does not ask the machine for a documented profile it could not confirm", async () => {
        let asked = 0;
        holding([
          { id: "15", name: "Zer0" },
          { id: { slot: 3 }, name: "Londinium" },
        ]);
        mockServer.use(
          http.get("http://gaggiuino.local/api/profile/:id", () => {
            asked += 1;
            return HttpResponse.json(mockProfileDefinition);
          }),
        );
        const result = await handleToolCall("get_profile_info", {
          profile_id: "londinium",
        });

        expect(asked).toBe(0);
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          definition: null,
          onMachine: null,
        });
        // The machine answered, so the note must not say it could not be
        // reached.
        expect(String(result.structuredContent?.definitionNote)).toBe(
          "The machine's profile list held 1 entry this server could not read (entry 2, named 'Londinium'), and one of those may be this profile, so this server has no id to read the machine's own definition of it with.",
        );
      });
    });

    describe("the machine's own definition", () => {
      function serveDefinition(id: string, body: object | null, status = 200) {
        mockServer.use(
          http.get(`http://gaggiuino.local/api/profile/${id}`, () =>
            status === 200
              ? HttpResponse.json(body)
              : new HttpResponse(null, { status }),
          ),
        );
      }

      it("reads the machine's definition alongside the documentation", async () => {
        serveDefinition("15", mockProfileDefinition);
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.text).toContain("## Machine definition");
        expect(result.text).toContain("Preinfusion");
        expect(result.structuredContent).toMatchObject({
          definition: { waterTemperature: 93 },
        });
      });

      it("answers what an undocumented profile actually does", async () => {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "42", name: "Sunday Filter Experiment" }]),
          ),
        );
        serveDefinition("42", mockProfileDefinition);
        const result = await handleToolCall("get_profile_info", {
          profile_id: "42",
        });

        expect(result.structuredContent).toMatchObject({
          definition: { waterTemperature: 93 },
          documented: false,
        });
        expect(result.text).toContain("Preinfusion");
      });

      it("degrades to the documentation when the firmware has no export", async () => {
        serveDefinition("15", null, 404);
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.isError).toBeFalsy();
        // Everything the tool did before still works.
        expect(result.text).toContain("Zer0");
        expect(result.text).toContain("Description");
        expect(result.text).toContain("predates");
        expect(result.text).toContain("removed since");
        expect(result.structuredContent).toMatchObject({ definition: null });
      });

      it("degrades rather than failing when the machine faults", async () => {
        serveDefinition("15", null, 503);
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.isError).toBeFalsy();
        expect(result.text).toContain("HTTP 503");
        expect(result.structuredContent).toMatchObject({ definition: null });
        // The record says ok, and it has no `reason`. So the machine's
        // answer goes to the log as the cause.
        expect(result.logFields).toEqual({
          upstreamReason: "HTTP 503: Service Unavailable for /api/profile/15",
        });
      });

      it("logs the network error when the definition read could not reach the machine", async () => {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profile/15", () =>
            HttpResponse.error(),
          ),
        );
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({ definition: null });
        expect(result.logFields).toMatchObject({
          upstreamReason: expect.any(String),
        });
      });

      it("logs the network error when the profile list could not be read", async () => {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.error(),
          ),
        );
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });

        expect(result.isError).toBeFalsy();
        expect(result.logFields).toMatchObject({
          upstreamReason: expect.any(String),
        });

        // A profile only the machine knows is missing from the documentation,
        // and the refusal carries the same fields.
        const missing = await handleToolCall("get_profile_info", {
          profile_id: "42",
        });
        expect(missing.isError).toBe(true);
        expect(missing.logFields).toMatchObject({
          upstreamReason: expect.any(String),
        });
      });

      it("does not ask the machine for a profile it does not hold", async () => {
        let asked = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/profile/:id", () => {
            asked += 1;
            return HttpResponse.json(mockProfileDefinition);
          }),
        );
        const result = await handleToolCall("get_profile_info", {
          profile_id: "adaptive",
        });

        expect(asked).toBe(0);
        expect(result.text).toContain("is not on the machine");
      });
    });
  });

  describe("get_machine_settings", () => {
    it("prints whatever the machine exposes, nested", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/settings", () =>
          HttpResponse.json([
            {
              boiler: { offsetTemp: 8, steamSetPoint: 155 },
              brew: { basketPrefill: true },
            },
          ]),
        ),
      );
      const result = await handleToolCall("get_machine_settings", {});

      expect(result.text).toContain("steamSetPoint: 155");
      expect(result.text).toContain("offsetTemp: 8");
      expect(result.text).toContain("basketPrefill: true");
    });

    it("passes through a field this server has never heard of", async () => {
      // A schema that modelled the known knobs would drop exactly the field a
      // user asking about a new firmware setting wants to see.
      mockServer.use(
        http.get("http://gaggiuino.local/api/settings", () =>
          HttpResponse.json([{ someFutureKnob: 3 }]),
        ),
      );
      const result = await handleToolCall("get_machine_settings", {});
      expect(result.text).toContain("someFutureKnob: 3");
    });

    it("prints booleans and numbers the firmware sends as strings", async () => {
      // The hardware capture shows this firmware habit: scalar values arrive
      // as "155"/"false" strings rather than JSON numbers and booleans. They
      // are recognisable values, not secrets to redact.
      mockServer.use(
        http.get("http://gaggiuino.local/api/settings", () =>
          HttpResponse.json([
            { system: { steamDelay: "155", warmupEnabled: "false" } },
          ]),
        ),
      );
      const result = await handleToolCall("get_machine_settings", {});
      expect(result.text).toContain("warmupEnabled: false");
      expect(result.text).toContain("steamDelay: 155");
    });

    it("reports an unreachable machine rather than inventing defaults", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/settings", () =>
          HttpResponse.error(),
        ),
      );
      const result = await handleToolCall("get_machine_settings", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Could not reach the Gaggiuino machine");
    });

    describe("credential redaction", () => {
      function serveSettings(body: object) {
        // `/api/settings` is cached for MACHINE_CONFIG_TTL_MS, so a test that
        // serves two different payloads has to drop the client between them or
        // the second read is answered from the first.
        resetClient({ initialDelayMs: 1 });
        mockServer.use(
          http.get("http://gaggiuino.local/api/settings", () =>
            HttpResponse.json([body]),
          ),
        );
      }

      it("never prints the machine's upload tokens", async () => {
        serveSettings(mockMachineSettingsFromDocs);
        const result = await handleToolCall("get_machine_settings", {});

        expect(result.text).not.toContain("abc123xyz");
        expect(result.text).not.toContain("def456uvw");
        // The keys surviving is what makes this redaction and not dropping —
        // the user still learns the setting exists.
        expect(result.text).toContain(`sprofilerToken: ${"[hidden]"}`);
        expect(result.text).toContain(`visualizerToken: ${"[hidden]"}`);
      });

      it("hides a credential this server has never heard of", async () => {
        // The whole reason the rule is on value type rather than field name.
        // Any name-denylist implementation passes every other test here and
        // fails this one.
        serveSettings({ system: { futureUploadKey: "sk-live-9a8b7c6d5e" } });
        const result = await handleToolCall("get_machine_settings", {});

        expect(result.text).not.toContain("sk-live-9a8b7c6d5e");
        expect(result.text).toContain("futureUploadKey: [hidden]");
      });

      it("hides everything under a section whose own name reads as a secret", async () => {
        serveSettings({ credentials: { visualizer: "plaintext-value" } });
        const result = await handleToolCall("get_machine_settings", {});

        expect(result.text).not.toContain("plaintext-value");
        expect(result.text).toContain("visualizer: [hidden]");
      });

      it("still prints every setting that is not a credential", async () => {
        serveSettings(mockMachineSettingsFromDocs);
        const result = await handleToolCall("get_machine_settings", {});

        expect(result.text).toContain("pumpFlowAtZero: 0.5");
        expect(result.text).toContain("timezoneOffsetMinutes: -300");
        expect(result.text).toContain("releaseChannel: 0");
        expect(result.text).toContain("mqttPort: 1883");
        expect(result.text).toContain("mqttEnabled: false");
        expect(result.text).toContain("mqttTopicPrefix: gaggiuino");
        expect(result.text).toContain("steamSetPoint: 145");
        // This firmware's stringly-typed booleans and numbers are values, not
        // secrets, and must survive the filter.
        expect(result.text).toContain("forcePredictive: false");
        expect(result.text).toContain("hwScalesEnabled: true");
        expect(result.text).toContain("coreVersion: a06f97fd");
      });

      it("distinguishes an unset credential from a withheld one", async () => {
        serveSettings({ system: { mqttPassword: "" } });
        const empty = await handleToolCall("get_machine_settings", {});
        expect(empty.text).toContain("mqttPassword: (not set)");

        serveSettings({ system: { mqttPassword: "hunter2" } });
        const set = await handleToolCall("get_machine_settings", {});
        expect(set.text).toContain("mqttPassword: [hidden]");
        expect(set.text).not.toContain("hunter2");
      });

      it("explains the redaction once, and only when something was hidden", async () => {
        serveSettings(mockMachineSettingsFromDocs);
        const hidden = await handleToolCall("get_machine_settings", {});
        expect(hidden.text.match(/withheld by this MCP server/g)?.length).toBe(
          1,
        );

        serveSettings({ boiler: { steamSetPoint: 145 } });
        const clean = await handleToolCall("get_machine_settings", {});
        expect(clean.text).not.toContain("withheld by this MCP server");
      });
    });
  });

  describe("upload_profile", () => {
    /** A profile the strict input schema accepts, matching the reference. */
    const valid = {
      globalStopConditions: { time: 40000, weight: 36 },
      name: "18g Double",
      phases: [
        {
          name: "Preinfusion",
          stopConditions: { pressureAbove: 4, time: 10000 },
          target: { curve: "LINEAR" as const, end: 3, time: 5000 },
          type: "PRESSURE" as const,
        },
      ],
      recipe: { coffeeIn: 18, coffeeOut: 36, ratio: 2 },
      waterTemperature: 93,
    };

    let received: unknown;
    let requests = 0;

    beforeEach(() => {
      configureOAuth();
      received = undefined;
      requests = 0;
      // The taken-name check reads this before every upload.
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "15", name: "Zer0" }]),
        ),
      );
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function machineAccepts(body: object = { id: 4, name: "18g Double" }) {
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", async ({ request }) => {
          requests += 1;
          received = await request.json();
          return HttpResponse.json(body);
        }),
      );
    }

    function machineRejects(status: number, detail?: string) {
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          requests += 1;
          return new HttpResponse(detail ?? null, { status });
        }),
      );
    }

    it("refuses when no credential is configured, and makes no request", async () => {
      vi.stubEnv("MCP_PUBLIC_URL", "");
      vi.stubEnv("MCP_OAUTH_SECRET", "");
      machineAccepts();
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("MCP_PUBLIC_URL");
      expect(result.text).toContain("MCP_OAUTH_SECRET");
      // The gate has to come before the fetch, not after it.
      expect(requests).toBe(0);
    });

    it("is allowed when OAuth is configured", async () => {
      // OAuth is the only credential that can enable a write; this is the
      // deployment the write tools exist for.
      configureOAuth();
      machineAccepts();
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBeUndefined();
      expect(requests).toBe(1);
    });

    it("sends the profile unchanged and reports the new id", async () => {
      machineAccepts();
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(received).toEqual(valid);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        machineProfileId: "4",
        name: "18g Double",
      });
      expect(result.text).toContain("select_profile");
    });

    it("accepts a profile downloaded from the machine unchanged", async () => {
      // The round trip that binds the loose read schema to the strict write
      // one. get_profile_info's `definition` is this shape, and "copy the
      // profile that works and change one thing" is the actual workflow.
      machineAccepts();
      const result = await handleToolCall("upload_profile", {
        profile: mockProfileDefinition,
      });

      expect(result.isError).toBeFalsy();
      expect(received).toEqual(mockProfileDefinition);
    });

    it("accepts get_profile_info's definition of a profile with no recipe or global stops", async () => {
      // The round trip above starts from the raw fixture; this one starts from
      // what get_profile_info actually hands the model, where a missing
      // section is an explicit null. Refusing that shape broke the documented
      // get -> edit -> upload path for every profile without those sections.
      const { globalStopConditions, recipe, ...bare } = mockProfileDefinition;
      const definition = shapeDefinition(bare);
      expect(definition).toMatchObject({
        globalStopConditions: null,
        recipe: null,
      });

      machineAccepts();
      const result = await handleToolCall("upload_profile", {
        profile: { ...definition, name: "18g Double v2" },
      });

      expect(result.isError).toBeFalsy();
      // Absent, not null: the reference documents neither field as nullable,
      // and absent is the form it reads as "none".
      expect(received).toEqual({ ...bare, name: "18g Double v2" });
    });

    it("rejects the x10 wire format a model just read off a shot", async () => {
      machineAccepts();
      const tooHot = await handleToolCall("upload_profile", {
        profile: { ...valid, waterTemperature: 930 },
      });
      expect(tooHot.isError).toBe(true);
      expect(tooHot.text).toContain("waterTemperature");

      const tooHigh = await handleToolCall("upload_profile", {
        profile: {
          ...valid,
          phases: [
            {
              ...valid.phases[0],
              target: { ...valid.phases[0]?.target, end: 91 },
            },
          ],
        },
      });
      expect(tooHigh.isError).toBe(true);
      expect(requests).toBe(0);
    });

    it("rejects a key the machine would silently zero out", async () => {
      machineAccepts();
      const result = await handleToolCall("upload_profile", {
        profile: {
          ...valid,
          phases: [{ ...valid.phases[0], pressure: 9 }],
        },
      });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("phases");
      expect(requests).toBe(0);
    });

    it("rejects a phase type or curve outside the machine's vocabulary", async () => {
      machineAccepts();
      const badType = await handleToolCall("upload_profile", {
        profile: { ...valid, phases: [{ ...valid.phases[0], type: "RAMP" }] },
      });
      expect(badType.isError).toBe(true);

      const badCurve = await handleToolCall("upload_profile", {
        profile: {
          ...valid,
          phases: [
            {
              ...valid.phases[0],
              target: { ...valid.phases[0]?.target, curve: "SMOOTH" },
            },
          ],
        },
      });
      expect(badCurve.isError).toBe(true);
      expect(requests).toBe(0);
    });

    it("requires a pressure or flow phase to say what it targets", async () => {
      machineAccepts();
      const noTarget = await handleToolCall("upload_profile", {
        profile: {
          ...valid,
          phases: [{ name: "Bare", type: "PRESSURE" as const }],
        },
      });
      expect(noTarget.isError).toBe(true);
      expect(noTarget.text).toContain("target");

      // A MANUAL phase legitimately has none.
      const manual = await handleToolCall("upload_profile", {
        profile: {
          ...valid,
          phases: [{ name: "Hands on", type: "MANUAL" as const }],
        },
      });
      expect(manual.isError).toBeFalsy();
    });

    it("requires a name and at least one phase", async () => {
      machineAccepts();
      const noName = await handleToolCall("upload_profile", {
        profile: { ...valid, name: "" },
      });
      expect(noName.isError).toBe(true);

      const noPhases = await handleToolCall("upload_profile", {
        profile: { ...valid, phases: [] },
      });
      expect(noPhases.isError).toBe(true);
      expect(requests).toBe(0);
    });

    it("rejects a caller-supplied id rather than letting it look like an edit", async () => {
      machineAccepts();
      const result = await handleToolCall("upload_profile", {
        profile: { ...valid, id: 4 },
      });

      expect(result.isError).toBe(true);
      expect(requests).toBe(0);
    });

    it("does not retry, and says the write may have landed", async () => {
      // The crux. A retried create leaves two profiles, so a failure with no
      // clear answer must send the caller to look rather than repeat.
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          requests += 1;
          return HttpResponse.error();
        }),
      );
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(requests).toBe(1);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("may have been applied");
      expect(result.text).toContain("list_profiles");
      // The generic unreachable text would say this instead, and it would be
      // the wrong advice about a request that may have succeeded.
      expect(result.text).not.toContain("powered off");
      // The advice is this tool's own, but the log still gets the error.
      expect(result.logFields).toMatchObject({
        attempts: 1,
        upstreamReason: expect.any(String),
      });
    });

    it("says a 501 saved nothing, after one request", async () => {
      // The fake machine refuses every write this way. A 501 is definitive,
      // so the may-have-landed advice would send the caller to check for a
      // profile that cannot exist.
      machineRejects(501, "The fake Gaggiuino is read-only.");
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(requests).toBe(1);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("nothing was saved");
      expect(result.text).toContain("The fake Gaggiuino is read-only.");
      expect(result.text).toContain("Retrying will not help");
      expect(result.text).not.toContain("cannot confirm");
    });

    it("does not retry a 503 either", async () => {
      // 503 is retriable under isRetriableStatus — an ESP32 busy writing to
      // flash. That is exactly when the write may already have landed.
      machineRejects(503);
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(requests).toBe(1);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("list_profiles");
      expect(result.text).not.toMatch(/then retry/);
    });

    it("quotes the machine's own reason for rejecting a profile", async () => {
      machineRejects(422, "phases[0].target missing");
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("phases[0].target missing");
      expect(result.text).toContain("safe to repeat");
    });

    it("says nothing was saved when the firmware has no upload endpoint", async () => {
      machineRejects(404);
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("Nothing was saved");
    });

    it("makes the new profile visible to the tools it tells you to call next", async () => {
      // The cached profile list is stale the instant the machine accepts the
      // upload, and the tool's own text says "pass that id to select_profile".
      // Without eviction that call answers "No profile matching '4'".
      let listed = [{ id: "15", name: "Zer0" }];
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json(listed),
        ),
      );
      machineAccepts();

      await handleToolCall("list_profiles", {}); // warms the cache
      await handleToolCall("upload_profile", { profile: valid });
      listed = [...listed, { id: "4", name: "18g Double" }];

      const after = await handleToolCall("list_profiles", {});
      expect(after.text).toContain("18g Double");
    });

    it("re-reads the profile list even when the upload failed ambiguously", async () => {
      // The dangerous case. The failure text sends the caller to list_profiles
      // to find out whether the write landed; answering that from a pre-upload
      // snapshot reports a landed write as missing, and the caller uploads
      // again — the duplicate maxAttempts: 1 exists to prevent.
      let listed = [{ id: "15", name: "Zer0" }];
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json(listed),
        ),
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.error(),
        ),
      );

      await handleToolCall("list_profiles", {});
      const failed = await handleToolCall("upload_profile", { profile: valid });
      expect(failed.text).toContain("list_profiles");
      // The write did land; the machine just never got to say so.
      listed = [...listed, { id: "4", name: "18g Double" }];

      const after = await handleToolCall("list_profiles", {});
      expect(after.text).toContain("18g Double");
    });

    it("refuses a name the machine already holds, and sends nothing", async () => {
      // Matched the way every lookup here matches, so a copy differing only
      // in case is refused too — select_profile could not tell it apart.
      machineAccepts();
      const result = await handleToolCall("upload_profile", {
        profile: { ...valid, name: " zer0 " },
      });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("'Zer0' (machineProfileId 15)");
      expect(result.text).toContain("Nothing was saved");
      expect(requests).toBe(0);
    });

    it("refuses a taken name even when the machine gave the holder no id", async () => {
      machineAccepts();
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ name: "18g Double" }]),
        ),
      );
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("named '18g Double'. Nothing was saved");
      expect(requests).toBe(0);
    });

    it("leaves a bug in the taken-name check to the dispatcher", async () => {
      // Same contract as describeUploadFailure: only an upstream failure is
      // turned into advice; anything else is this server's bug and is not
      // dressed up as "could not read the machine's profile list".
      machineAccepts();
      const spy = vi
        .spyOn(getClient(), "getMachineProfiles")
        .mockRejectedValue(new Error("planted bug"));
      try {
        await expect(
          handleToolCall("upload_profile", { profile: valid }),
        ).rejects.toThrow("planted bug");
      } finally {
        spy.mockRestore();
      }
      expect(requests).toBe(0);
    });

    it("turns a blind retry after an ambiguous failure into a refusal", async () => {
      // The failure this tool's own text warns about: the upload landed, the
      // machine never said so, and a second call would leave two copies.
      let listed = [{ id: "15", name: "Zer0" }];
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json(listed),
        ),
        http.post("http://gaggiuino.local/api/profile", () => {
          requests += 1;
          return HttpResponse.error();
        }),
      );

      const failed = await handleToolCall("upload_profile", { profile: valid });
      expect(failed.text).toContain("may have been applied");
      listed = [...listed, { id: "4", name: "18g Double" }];

      const retried = await handleToolCall("upload_profile", {
        profile: valid,
      });
      expect(retried.isError).toBe(true);
      expect(retried.text).toContain("machineProfileId 4");
      expect(requests).toBe(1);
    });

    it("fails closed when the profile list cannot be read", async () => {
      machineAccepts();
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.error(),
        ),
      );
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("Nothing was saved");
      expect(result.text).toContain("powered off");
      expect(result.logFields).toMatchObject({
        upstreamReason: expect.any(String),
      });
      expect(requests).toBe(0);
    });

    it("fails closed when the list holds an entry it cannot read", async () => {
      // A nameless entry could carry the name being uploaded, so a free name
      // cannot be shown. Reading the rest of the list is not enough.
      machineAccepts();
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "15", name: "Zer0" }, { id: "16" }]),
        ),
      );
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("Nothing was saved");
      expect(result.text).toContain(
        "(entry 2, with no readable name). This server saves no profile while the list holds an entry it cannot read, because such an entry could have that name.",
      );
      expect(result.logFields).toEqual({
        unreadableProfiles: [
          { index: 1, name: null, reason: expect.stringMatching(/^name: /) },
        ],
      });
      expect(requests).toBe(0);
    });

    it("names a readable holder of the name before an entry it cannot read", async () => {
      machineAccepts();
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "4", name: "18g Double" }, { id: "16" }]),
        ),
      );
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("'18g Double' (machineProfileId 4)");
      expect(requests).toBe(0);
    });

    it("leaves a failure it does not recognise to the dispatcher", () => {
      // Same contract describeUpstreamError has: anything that is not an
      // upstream failure is a bug in this server, and must not be dressed up as
      // advice about a profile that may or may not have been saved.
      expect(
        describeUploadFailure(new Error("boom"), "18g Double"),
      ).toBeUndefined();
    });

    it("says nothing was saved when the machine's name did not resolve", () => {
      // No request left this server, so there is no copy to look for, and
      // the advice is about the name.
      const failure = describeUploadFailure(
        new UpstreamUnreachableError(1, "getaddrinfo ENOTFOUND", true),
        "18g Double",
      );

      expect(failure?.text).toMatch(/^Nothing was saved\. /);
      expect(failure?.text).toContain("did not resolve to an address");
      expect(failure?.text).toContain("mDNS");
      expect(failure?.text).not.toContain("may have been applied");
      expect(failure?.logFields).toEqual({
        attempts: 1,
        upstreamReason: "getaddrinfo ENOTFOUND",
      });
    });

    it("treats an unreadable success body as a success, not a failure", async () => {
      // The profile is on the machine by the time the body arrives. Reporting
      // this as a failure is what makes a user upload it a second time.
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          requests += 1;
          return new HttpResponse("saved", { status: 200 });
        }),
      );
      const result = await handleToolCall("upload_profile", { profile: valid });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        machineProfileId: null,
        name: "18g Double",
      });
      expect(result.text).toContain("do not upload it again");
    });
  });

  describe("get_maintenance_status", () => {
    function serveMaintenance(body: object | null, status = 200) {
      resetClient({ initialDelayMs: 1 });
      mockServer.use(
        http.get("http://gaggiuino.local/api/maintenance", () =>
          status === 200
            ? HttpResponse.json(body)
            : new HttpResponse(null, { status }),
        ),
      );
    }

    it("summarizes the machine's own service log", async () => {
      serveMaintenance({
        lastBackflushTimestamp: 1753000000,
        lastDescaleTimestamp: 1753900000,
        shotsSinceBackflush: 10,
        shotsSinceDescale: 42,
      });
      const result = await handleToolCall("get_maintenance_status", {});

      expect(result.isError).toBeFalsy();
      expect(result.text).toContain("## Descale");
      expect(result.text).toContain("Shots since: 42");
      // Order is the machine's own key order, not this server's preference.
      expect(result.structuredContent).toMatchObject({
        services: [
          { service: "backflush", shotsSince: 10 },
          { service: "descale", shotsSince: 42 },
        ],
      });
    });

    it("unwraps a record the firmware wrapped in an array", async () => {
      serveMaintenance([{ lastDescaleTimestamp: 1753900000 }]);
      const result = await handleToolCall("get_maintenance_status", {});
      expect(result.text).toContain("## Descale");
    });

    it("reads a 404 as firmware without a service log, not as a broken machine", async () => {
      serveMaintenance(null, 404);
      const result = await handleToolCall("get_maintenance_status", {});

      expect(result.isError).toBe(true);
      expect(result.text).toContain("does not track service history");
      // The generic 404 text reads as a bug report; this one is an answer.
      expect(result.text).not.toContain("no endpoint at");
    });

    it("still reports a 503 as a machine fault", async () => {
      serveMaintenance(null, 503);
      const result = await handleToolCall("get_maintenance_status", {});

      expect(result.isError).toBe(true);
      expect(result.text).toContain("HTTP 503");
    });

    it("still reports an unreachable machine as unreachable", async () => {
      resetClient({ initialDelayMs: 1 });
      mockServer.use(
        http.get("http://gaggiuino.local/api/maintenance", () =>
          HttpResponse.error(),
        ),
      );
      const result = await handleToolCall("get_maintenance_status", {});

      expect(result.isError).toBe(true);
      expect(result.text).toContain("Could not reach the Gaggiuino machine");
    });

    it("rejects a body that is not a record", async () => {
      serveMaintenance([]);
      const result = await handleToolCall("get_maintenance_status", {});

      expect(result.isError).toBe(true);
      expect(result.text).toContain("/api/maintenance");
    });
  });

  describe("select_profile", () => {
    // `vi.stubEnv` outlives the test that set it, and this suite shares a
    // process with the auth tests — leaving the OAuth variables set would
    // silently change what they are testing.
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** What the machine holds, plus a record of what it was asked to select. */
    function machineHolding(profiles: Array<Record<string, unknown>>) {
      const selected: string[] = [];
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json(profiles),
        ),
        http.post(
          "http://gaggiuino.local/api/profile-select/:id",
          ({ params }) => {
            selected.push(String(params.id));
            return HttpResponse.text("OK");
          },
        ),
      );
      return selected;
    }

    it("refuses when the server has no credential configured", async () => {
      // An open /mcp over a tunnel would let anyone drive the machine, so the
      // credential gate comes first.
      vi.stubEnv("MCP_PUBLIC_URL", "");
      vi.stubEnv("MCP_OAUTH_SECRET", "");
      machineHolding([{ id: "15", name: "Zer0" }]);

      const result = await handleToolCall("select_profile", {
        profile_id: "zer0",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("MCP_PUBLIC_URL");
    });

    describe("with the endpoint authenticated", () => {
      beforeEach(() => {
        configureOAuth();
      });

      it("refuses to guess between two machine profiles with one name", async () => {
        // Both rows share the documented id and the name, so either key
        // resolves to two profiles. The first listed is as likely to be the
        // copy as the original.
        const selected = machineHolding([
          { id: "15", name: "Zer0" },
          { id: "30", name: "Zer0" },
        ]);

        for (const profile_id of ["zer0", "Zer0"]) {
          const result = await handleToolCall("select_profile", { profile_id });
          expect(result.isError).toBe(true);
          expect(result.text).toContain("machineProfileId 15");
          expect(result.text).toContain("machineProfileId 30");
          expect(result.text).toContain("Nothing was selected");
        }
        expect(selected).toEqual([]);

        const exact = await handleToolCall("select_profile", {
          profile_id: "30",
        });
        expect(exact.isError).toBeUndefined();
        expect(selected).toEqual(["30"]);
      });

      it("lets an exact machine profile id win over a profile named like one", async () => {
        // The machine id is the one key the machine keeps unique, so it is how
        // a caller steps out of an ambiguity. A user-made profile *named* "25"
        // must not make that key ambiguous too.
        const selected = machineHolding([
          { id: "25", name: "Zer0" },
          { id: "40", name: "25" },
        ]);

        const result = await handleToolCall("select_profile", {
          profile_id: "25",
        });
        expect(result.isError).toBeUndefined();
        expect(selected).toEqual(["25"]);
      });

      it("selects by documented id, posting the machine's own id", async () => {
        const selected = machineHolding([{ id: "15", name: "Zer0" }]);

        const result = await handleToolCall("select_profile", {
          profile_id: "zer0",
        });
        expect(result.isError).toBeFalsy();
        expect(selected).toEqual(["15"]);
        expect(result.text).toContain("Zer0");
      });

      it("selects by the machine's own profile id", async () => {
        const selected = machineHolding([{ id: "15", name: "Zer0" }]);

        await handleToolCall("select_profile", { profile_id: "15" });
        expect(selected).toEqual(["15"]);
      });

      it("answers a 501 at once, with the machine's own reason", async () => {
        // The fake machine refuses every write this way. One request, and the
        // reason, instead of three requests and "check the machine, then
        // retry".
        machineHolding([{ id: "15", name: "Zer0" }]);
        let posts = 0;
        mockServer.use(
          http.post("http://gaggiuino.local/api/profile-select/15", () => {
            posts += 1;
            return HttpResponse.json(
              { error: "The fake Gaggiuino is read-only." },
              { status: 501 },
            );
          }),
        );

        const result = await handleToolCall("select_profile", {
          profile_id: "15",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("The fake Gaggiuino is read-only.");
        expect(result.text).toContain("Retrying will not help");
        expect(posts).toBe(1);
      });

      it("accepts an ack that is not JSON", async () => {
        // The reply format is a firmware detail. Parsing it as JSON would turn
        // a successful selection into a failure.
        const selected = machineHolding([{ id: "15", name: "Zer0" }]);
        mockServer.use(
          http.post("http://gaggiuino.local/api/profile-select/15", () => {
            selected.push("15");
            return new HttpResponse("done", { status: 200 });
          }),
        );

        const result = await handleToolCall("select_profile", {
          profile_id: "15",
        });
        expect(result.isError).toBeFalsy();
        expect(selected).toEqual(["15"]);
      });

      it("refuses while the list holds an entry it cannot read, even for an exact id", async () => {
        // The nameless entry could be a second Zer0, and the user may mean
        // that one. Even the one key the machine keeps unique cannot rule
        // that out.
        const selected = machineHolding([
          { id: "15", name: "Zer0" },
          { id: "7", name: "Adaptive" },
          { id: "16" },
        ]);

        for (const profile_id of ["zer0", "15", "adaptive", "nonexistent"]) {
          const result = await handleToolCall("select_profile", {
            profile_id,
          });
          expect(result.isError).toBe(true);
          expect(result.text).toContain(
            `(entry 3, with no readable name). This server changes no profile while the list holds an entry it cannot read, because such an entry could be '${profile_id}', or a second profile with its name. Nothing was selected.`,
          );
          expect(result.logFields).toEqual({
            unreadableProfiles: [
              {
                index: 2,
                name: null,
                reason: expect.stringMatching(/^name: /),
              },
            ],
          });
        }
        expect(selected).toEqual([]);
      });

      it("will not select a documented profile the machine does not hold", async () => {
        machineHolding([{ id: "15", name: "Zer0" }]);

        const result = await handleToolCall("select_profile", {
          profile_id: "adaptive",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("not loaded on the machine");
      });

      it("refuses rather than guessing when the machine is unreachable", async () => {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.error(),
          ),
        );

        const result = await handleToolCall("select_profile", {
          profile_id: "zer0",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("could not be reached");
        expect(result.logFields).toMatchObject({
          upstreamReason: expect.any(String),
        });
      });

      it("names the id it could not find", async () => {
        machineHolding([{ id: "15", name: "Zer0" }]);

        const result = await handleToolCall("select_profile", {
          profile_id: "not-a-profile",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("Available ids:");
      });

      it("blames the id, not the firmware, on a 404 from the machine", async () => {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "99", name: "Zer0" }]),
          ),
          http.post("http://gaggiuino.local/api/profile-select/99", () =>
            HttpResponse.json({ error: "no such profile" }, { status: 404 }),
          ),
        );

        const result = await handleToolCall("select_profile", {
          profile_id: "99",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("no profile with id '99'");
        expect(result.text).not.toContain("firmware version");
      });
    });
  });

  describe("delete_profile", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /**
     * The machine, plus counters for the two things that must not happen by
     * accident. `deleted` records every id the DELETE verb actually reached —
     * most of the tests below assert it stays empty, because for a destructive
     * tool "returned an error" and "did not delete anything" are different
     * claims and only the second one matters.
     */
    function machineHolding(
      profiles: Array<Record<string, unknown>>,
      selectedProfileId?: string,
    ) {
      const deleted: string[] = [];
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json(profiles),
        ),
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json([
            { ...mockMachineStatus, profileId: selectedProfileId },
          ]),
        ),
        http.delete(
          "http://gaggiuino.local/api/profile-select/:id",
          ({ params }) => {
            deleted.push(String(params.id));
            return HttpResponse.text("OK");
          },
        ),
      );
      return deleted;
    }

    it("refuses when the server has no credential configured, and deletes nothing", async () => {
      // The gate has to come before the fetch, not after it — same assertion
      // upload_profile makes, and it matters more here.
      vi.stubEnv("MCP_PUBLIC_URL", "");
      vi.stubEnv("MCP_OAUTH_SECRET", "");
      const deleted = machineHolding([{ id: "15", name: "Zer0" }]);

      const result = await handleToolCall("delete_profile", {
        confirm_name: "Zer0",
        profile_id: "15",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("MCP_PUBLIC_URL");
      expect(deleted).toEqual([]);
    });

    describe("with the endpoint authenticated", () => {
      beforeEach(() => {
        configureOAuth();
      });

      it("refuses a duplicate name by id or by name, and deletes nothing", async () => {
        // The repro that motivated the lookup change: both copies share the
        // documented id *and* the exact name, so the id gate and the name
        // gate passed together and the first copy listed was deleted.
        const deleted = machineHolding(
          [
            { id: "15", name: "Zer0" },
            { id: "25", name: "Zer0" },
          ],
          "7",
        );

        for (const profile_id of ["zer0", "Zer0"]) {
          const result = await handleToolCall("delete_profile", {
            confirm_name: "Zer0",
            profile_id,
          });
          expect(result.isError).toBe(true);
          expect(result.text).toContain("machineProfileId 15 ('Zer0')");
          expect(result.text).toContain("machineProfileId 25 ('Zer0')");
          expect(result.text).toContain("Nothing was deleted");
        }
        expect(deleted).toEqual([]);
      });

      it("deletes only the copy named by its machine profile id", async () => {
        const deleted = machineHolding(
          [
            { id: "15", name: "Zer0" },
            { id: "25", name: "Zer0" },
          ],
          "7",
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Zer0",
          profile_id: "25",
        });
        expect(result.isError).toBeUndefined();
        expect(deleted).toEqual(["25"]);
      });

      it("refuses the ambiguity before the selected-profile guard can steer it", async () => {
        // With the first copy selected, the guard used to refuse and advise
        // selecting something else first — advice that, followed, deletes the
        // original and keeps the copy. The ambiguity has to be the answer.
        const deleted = machineHolding(
          [
            { id: "15", name: "Zer0" },
            { id: "30", name: "Zer0" },
          ],
          "15",
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Zer0",
          profile_id: "zer0",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("machineProfileId 30");
        expect(result.text).not.toContain("currently has selected");
        expect(deleted).toEqual([]);
      });

      it("refuses while the list holds an entry it cannot read, and deletes nothing", async () => {
        // The entry it cannot read carries the same name. The exact id and
        // the exact name both match the readable copy, so every other gate
        // would pass, and the user may have meant the other copy.
        let statusReads = 0;
        const deleted = machineHolding(
          [
            { id: "15", name: "Zer0" },
            { id: "27", name: "[TEST] mcp upload" },
            { id: null, name: "[TEST] mcp upload" },
          ],
          "15",
        );
        mockServer.use(
          http.get("http://gaggiuino.local/api/system/status", () => {
            statusReads += 1;
            return HttpResponse.json([
              { ...mockMachineStatus, profileId: "15" },
            ]);
          }),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain(
          "(entry 3, named '[TEST] mcp upload'). This server changes no profile while the list holds an entry it cannot read, because such an entry could be '27'",
        );
        expect(result.text).toContain("Nothing was deleted.");
        expect(deleted).toEqual([]);
        // Refused at the lookup, before any other gate reads the machine.
        expect(statusReads).toBe(0);
      });

      it("deletes the profile when the id and the exact name agree", async () => {
        const deleted = machineHolding(
          [
            { id: "15", name: "Zer0" },
            { id: "27", name: "[TEST] mcp upload" },
          ],
          "15",
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(result.isError).toBeUndefined();
        expect(deleted).toEqual(["27"]);
        expect(result.text).toContain("cannot be undone");
      });

      it("refuses a name that differs only in case, and deletes nothing", async () => {
        // The gate is a strict ===, not another findCatalogEntry. That helper
        // trims and lowercases, so routing the confirmation through it would let
        // "zer0" confirm "Zer0" and the whole check would be theatre.
        const deleted = machineHolding(
          [{ id: "27", name: "[TEST] mcp upload" }],
          "15",
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[test] MCP UPLOAD",
          profile_id: "27",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("Refusing to delete");
        expect(deleted).toEqual([]);
      });

      it("refuses a name that belongs to a different profile, and deletes nothing", async () => {
        // The off-by-one this exists for: ids on a real machine are sparse, so
        // a model that shifts one row deletes a profile nobody discussed.
        const deleted = machineHolding(
          [
            { id: "26", name: "Londinium" },
            { id: "27", name: "[TEST] mcp upload" },
          ],
          "15",
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Londinium",
          profile_id: "27",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("[TEST] mcp upload");
        expect(deleted).toEqual([]);
      });

      it("accepts the machine's own spelling of a documented profile's name", async () => {
        // `entry.name` is the bundled YAML's spelling for a documented profile,
        // and the join is on the lowercased name — so the machine can legitimately
        // spell it differently. The user reads the machine's version, so it has
        // to be accepted or the gate refuses a correct answer.
        const deleted = machineHolding(
          [{ id: "21", name: "LMD 9-8 v1.5 (milk)" }],
          "15",
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "LMD 9-8 v1.5 (milk)",
          profile_id: "21",
        });
        expect(result.isError).toBeUndefined();
        expect(deleted).toEqual(["21"]);
      });

      it("refuses to delete the profile the machine has selected, and deletes nothing", async () => {
        const deleted = machineHolding([{ id: "15", name: "Zer0" }], "15");

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Zer0",
          profile_id: "15",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("currently has selected");
        expect(deleted).toEqual([]);
      });

      it("fails closed when the machine will not report what is selected", async () => {
        // Without a status read this server does not know what is selected, and
        // "probably fine" is not a basis for an irreversible delete.
        const deleted: string[] = [];
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "27", name: "[TEST] mcp upload" }]),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.error(),
          ),
          http.delete(
            "http://gaggiuino.local/api/profile-select/:id",
            ({ params }) => {
              deleted.push(String(params.id));
              return HttpResponse.text("OK");
            },
          ),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("status check");
        // The machine's own failure text, so the user is told what to check.
        expect(result.text).toContain("Could not reach the Gaggiuino machine");
        expect(result.logFields).toMatchObject({
          upstreamReason: expect.any(String),
        });
        expect(deleted).toEqual([]);
      });

      it("still deletes on firmware that reports no selected profile", async () => {
        // Absent and unreadable are different, on purpose. A failed status read
        // is transient, so refusing costs nothing permanent; a firmware that
        // never reports the field would refuse forever, which makes the tool
        // useless on that machine rather than safer on it. `profileId` is
        // undocumented, so this is a real firmware, not a hypothetical.
        const deleted = machineHolding([
          { id: "27", name: "[TEST] mcp upload" },
        ]);

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(result.isError).toBeUndefined();
        expect(deleted).toEqual(["27"]);
      });

      it("will not guess at an id when the machine cannot be reached", async () => {
        // The catalog degrades to the bundled documentation when the machine is
        // down, and a documented profile's id is this server's own, not the
        // machine's. Deleting by it would be deleting by a number that means
        // something else.
        const deleted: string[] = [];
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.error(),
          ),
          http.delete(
            "http://gaggiuino.local/api/profile-select/:id",
            ({ params }) => {
              deleted.push(String(params.id));
              return HttpResponse.text("OK");
            },
          ),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Zer0",
          profile_id: "zer0",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("could not be reached");
        expect(result.logFields).toMatchObject({
          upstreamReason: expect.any(String),
        });
        expect(deleted).toEqual([]);
      });

      it("refuses an id it cannot find at all, and deletes nothing", async () => {
        const deleted = machineHolding([{ id: "15", name: "Zer0" }], "15");

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Whatever",
          profile_id: "does-not-exist",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("Nothing was deleted");
        expect(result.text).toContain("Available ids:");
        expect(deleted).toEqual([]);
      });

      it("will not confirm a delete the machine failed with a 5xx", async () => {
        // The ESP32 answers 503 while it is busy writing to flash, which is
        // exactly when a write may have landed anyway — so this must not read
        // as "nothing happened".
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "27", name: "[TEST] mcp upload" }]),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete(
            "http://gaggiuino.local/api/profile-select/:id",
            () => new HttpResponse("flash busy", { status: 503 }),
          ),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("cannot confirm");
        expect(result.text).toContain("flash busy");
        expect(result.text).toContain("list_profiles");
      });

      it("refuses a profile the machine does not hold", async () => {
        const deleted = machineHolding([{ id: "15", name: "Zer0" }], "15");

        const result = await handleToolCall("delete_profile", {
          confirm_name: "Adaptive",
          profile_id: "adaptive",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("not on the machine");
        expect(deleted).toEqual([]);
      });

      it("stops the deleted profile appearing in the next list_profiles", async () => {
        // The eviction in `finally`, from the caller's side: a 30s stale list
        // still showing the profile reads as "the delete silently failed", and
        // invites a second delete against an id the machine may have reassigned.
        let listed: Array<Record<string, unknown>> = [
          { id: "15", name: "Zer0" },
          { id: "27", name: "[TEST] mcp upload" },
        ];
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json(listed),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete("http://gaggiuino.local/api/profile-select/:id", () => {
            listed = [{ id: "15", name: "Zer0" }];
            return HttpResponse.text("OK");
          }),
        );

        await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        const after = await handleToolCall("list_profiles", {});
        expect(after.text).not.toContain("[TEST] mcp upload");
      });

      it("re-reads the profile list even when the delete failed ambiguously", async () => {
        // The failure text sends the caller to list_profiles to find out
        // whether the delete landed. Answering from the list read before the
        // delete shows a profile that is gone, which invites a second delete.
        let listed: Array<Record<string, unknown>> = [
          { id: "15", name: "Zer0" },
          { id: "27", name: "[TEST] mcp upload" },
        ];
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json(listed),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete("http://gaggiuino.local/api/profile-select/:id", () => {
            // The delete lands, and the connection drops before the answer.
            listed = [{ id: "15", name: "Zer0" }];
            return HttpResponse.error();
          }),
        );

        const failed = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(failed.text).toContain("list_profiles");

        const after = await handleToolCall("list_profiles", {});
        expect(after.text).not.toContain("[TEST] mcp upload");
      });

      it("does not serve a deleted profile's definition for a new profile that took its id", async () => {
        // The reference does not say whether ids are reused. If the machine
        // gives the deleted id to a new profile, the list holds that id again,
        // and get_profile_info reads the definition by it. The old definition
        // is what upload_profile would take as input.
        let listed: Array<Record<string, unknown>> = [
          { id: "15", name: "Zer0" },
          { id: "27", name: "[TEST] mcp upload" },
        ];
        let definition: Record<string, unknown> = {
          ...mockProfileDefinition,
          name: "[TEST] mcp upload",
        };
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json(listed),
          ),
          http.get("http://gaggiuino.local/api/profile/27", () =>
            HttpResponse.json(definition),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete("http://gaggiuino.local/api/profile-select/:id", () => {
            listed = [{ id: "15", name: "Zer0" }];
            return HttpResponse.text("OK");
          }),
        );

        await handleToolCall("get_profile_info", { profile_id: "27" });
        await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        // A new profile, saved on the machine's screen, gets id 27.
        listed = [...listed, { id: "27", name: "[TEST] reused id" }];
        definition = { ...mockProfileDefinition, name: "[TEST] reused id" };

        const after = await handleToolCall("get_profile_info", {
          profile_id: "27",
        });
        expect(after.structuredContent).toMatchObject({
          definition: { name: "[TEST] reused id" },
        });
      });

      it("does not retry, and says the delete may have landed", async () => {
        // Worse than upload's duplicate: the reference never says whether ids
        // are reused after a delete, so a retry that lands twice could remove a
        // different profile.
        let attempts = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "27", name: "[TEST] mcp upload" }]),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete("http://gaggiuino.local/api/profile-select/:id", () => {
            attempts += 1;
            return HttpResponse.error();
          }),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(attempts).toBe(1);
        expect(result.isError).toBe(true);
        expect(result.text).toContain("list_profiles");
        expect(result.text).toContain("ids are reused");
        expect(result.logFields).toMatchObject({
          attempts: 1,
          upstreamReason: expect.any(String),
        });
      });

      it("says a 501 deleted nothing, after one request", async () => {
        let attempts = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "27", name: "[TEST] mcp upload" }]),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete("http://gaggiuino.local/api/profile-select/:id", () => {
            attempts += 1;
            return HttpResponse.text("The fake Gaggiuino is read-only.", {
              status: 501,
            });
          }),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(attempts).toBe(1);
        expect(result.isError).toBe(true);
        expect(result.text).toContain("'[TEST] mcp upload' was not deleted");
        expect(result.text).toContain("The fake Gaggiuino is read-only.");
        expect(result.text).toContain("Retrying will not help");
        expect(result.text).not.toContain("cannot confirm");
      });

      it("calls a 404 ambiguous rather than blaming the id", async () => {
        // errors.ts's generic branch matches this path regardless of method and
        // would name select_profile — advice for the wrong verb, and wrong about
        // what happened.
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "27", name: "[TEST] mcp upload" }]),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "15" }]),
          ),
          http.delete(
            "http://gaggiuino.local/api/profile-select/:id",
            () => new HttpResponse(null, { status: 404 }),
          ),
        );

        const result = await handleToolCall("delete_profile", {
          confirm_name: "[TEST] mcp upload",
          profile_id: "27",
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("already gone");
        expect(result.text).toContain("list_profiles");
        expect(result.text).not.toContain("select_profile");
      });

      it("leaves a failure it does not recognise to the dispatcher", async () => {
        expect(
          describeDeleteFailure(new Error("boom"), "Zer0"),
        ).toBeUndefined();
      });

      it("says nothing was deleted when the machine's name did not resolve", () => {
        const failure = describeDeleteFailure(
          new UpstreamUnreachableError(1, "getaddrinfo ENOTFOUND", true),
          "Zer0",
        );

        expect(failure?.text).toMatch(/^'Zer0' was not deleted\. /);
        expect(failure?.text).toContain("did not resolve to an address");
        expect(failure?.text).not.toContain("may have been applied");
      });
    });
  });

  describe("get_dial_in_guidance", () => {
    it("returns dial-in guidance with profiles", async () => {
      const result = await handleToolCall("get_dial_in_guidance", {});
      expect(result.text).toContain("dialling in");
      expect(result.text).toContain("Available Profiles");
    });
  });

  describe("view_shot_graph", () => {
    it("returns shot summary text as fallback", async () => {
      const result = await handleToolCall("view_shot_graph", {
        shot_id: "1706547890",
      });
      expect(result.text).toContain("Shot #1706547890");
      expect(result.text).toContain("LMD 9-8 v1.5 (milk)");
    });

    it("appends the comparison shot when one is given", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547894", () =>
          HttpResponse.json([mockShotWithTimeStop]),
        ),
      );
      const result = await handleToolCall("view_shot_graph", {
        compare_shot_id: "1706547894",
        shot_id: "1706547890",
      });
      expect(result.text).toContain("Comparison shot:");
      expect(result.text).toContain("Time Stop Profile");
      expect(result.text).toContain("with the comparison overlaid");
    });

    it("costs one upstream fetch per shot, not one per caller", async () => {
      // Rendering a graph is two reads of the same shot: this tool builds the
      // text summary, then the app it renders calls get_shot_raw_json for the
      // same id. Without the cache a comparison overlay costs four round trips
      // to an ESP32 for two shots that have already finished.
      let primary = 0;
      let comparison = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () => {
          primary += 1;
          return HttpResponse.json([mockShotData]);
        }),
        http.get("http://gaggiuino.local/api/shots/1706547894", () => {
          comparison += 1;
          return HttpResponse.json([mockShotWithTimeStop]);
        }),
      );

      await handleToolCall("view_shot_graph", {
        compare_shot_id: "1706547894",
        shot_id: "1706547890",
      });
      await handleToolCall("get_shot_raw_json", { shot_id: "1706547890" });
      await handleToolCall("get_shot_raw_json", { shot_id: "1706547894" });

      expect(primary).toBe(1);
      expect(comparison).toBe(1);
    });

    it("costs one fetch per shot when the app asks while this tool is still fetching", async () => {
      // The host sends the app its tool input before this tool's result, so
      // the app's reads overlap this tool's. Nothing is in the cache yet, so
      // only sharing the request in flight folds them.
      const requests = { comparison: 0, primary: 0 };
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let comparisonArrived = () => {};
      const appIsWaiting = new Promise<void>((resolve) => {
        comparisonArrived = resolve;
      });
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", async () => {
          requests.primary += 1;
          await released;
          return HttpResponse.json([mockShotData]);
        }),
        http.get("http://gaggiuino.local/api/shots/1706547894", async () => {
          requests.comparison += 1;
          comparisonArrived();
          await released;
          return HttpResponse.json([mockShotWithTimeStop]);
        }),
      );

      const calls = Promise.all([
        handleToolCall("view_shot_graph", {
          compare_shot_id: "1706547894",
          shot_id: "1706547890",
        }),
        handleToolCall("get_shot_raw_json", { shot_id: "1706547890" }),
        handleToolCall("get_shot_raw_json", { shot_id: "1706547894" }),
      ]);
      // The app's last read has reached the machine, so all three calls are
      // out before either shot comes back.
      await appIsWaiting;
      release();
      const results = await calls;

      expect(results.map(({ isError }) => isError)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      expect(requests).toEqual({ comparison: 1, primary: 1 });
    });
  });

  describe("get_shot_raw_json", () => {
    it("returns raw shot data as JSON string", async () => {
      const result = await handleToolCall("get_shot_raw_json", {
        shot_id: "1706547890",
      });
      const parsed = JSON.parse(result.text);
      expect(parsed.id).toBe("1706547890");
      expect(parsed.datapoints.pressure).toBeDefined();
      expect(Array.isArray(parsed.datapoints.pressure)).toBe(true);
    });
  });

  describe("input validation", () => {
    it("rejects a missing required argument, naming the field", async () => {
      const result = await handleToolCall("get_shot_data", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Invalid arguments for get_shot_data");
      expect(result.text).toContain("shot_id");
    });

    it("rejects a mistyped argument, naming the field", async () => {
      const result = await handleToolCall("get_profile_info", {
        profile_id: { nope: true },
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("profile_id");
    });

    it("rejects an empty string where an id is required", async () => {
      const result = await handleToolCall("get_shot_data", { shot_id: "" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("shot_id");
    });

    it("never reaches the machine when arguments are invalid", async () => {
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/*", () => {
          requests += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );
      await handleToolCall("get_shot_raw_json", {});
      expect(requests).toBe(0);
    });
  });

  describe("upstream failures", () => {
    it("maps a 404 on a shot to a not-found result naming the id", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/999", () =>
          HttpResponse.json({ error: "no" }, { status: 404 }),
        ),
      );
      const result = await handleToolCall("get_shot_data", { shot_id: "999" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("No shot with id '999'");
      expect(result.text).toContain("get_latest_shot_id");
    });

    it("asks for the shot the caller named, never another endpoint, and names the id back", async () => {
      // Sent as it came, this id asked the machine for its settings, which a
      // read-only tool must not reach.
      let settingsRequests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/settings", () => {
          settingsRequests += 1;
          return HttpResponse.json(mockMachineSettingsFromDocs);
        }),
        http.get("http://gaggiuino.local/api/shots/*", () =>
          HttpResponse.json({ error: "no" }, { status: 404 }),
        ),
      );
      const result = await handleToolCall("get_shot_data", {
        shot_id: "../settings",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("No shot with id '../settings'");
      expect(settingsRequests).toBe(0);
    });

    it("refuses 'latest' as a shot id, and says where the latest id comes from", async () => {
      // `/api/shots/latest` is the latest-id pointer. Sent, its body failed
      // the shot schema and the text called it a bug worth reporting.
      let requests = 0;
      mockServer.use(
        http.all("http://gaggiuino.local/*", () => {
          requests += 1;
          return HttpResponse.json([mockLatestShotResponse]);
        }),
      );
      const result = await handleToolCall("get_shot_data", {
        shot_id: "latest",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("'latest' cannot be a shot id");
      expect(result.text).toContain("get_latest_shot_id");
      expect(requests).toBe(0);
    });

    it("refuses a dot-segment shot id as a result, with no request", async () => {
      let requests = 0;
      mockServer.use(
        http.all("http://gaggiuino.local/*", () => {
          requests += 1;
          return HttpResponse.json({ error: "no" }, { status: 404 });
        }),
      );
      const result = await handleToolCall("get_shot_raw_json", {
        shot_id: "..",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("'..' cannot be a shot id");
      expect(requests).toBe(0);
    });

    it("maps an empty upstream payload to a malformed-response result", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () =>
          HttpResponse.json([]),
        ),
      );
      const result = await handleToolCall("get_shot_data", {
        shot_id: "1706547890",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("could not understand");
    });

    it("maps a partial shot payload to a malformed-response result", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () =>
          HttpResponse.json([{ id: "1706547890" }]),
        ),
      );
      const result = await handleToolCall("get_shot_raw_data", {
        shot_id: "1706547890",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("could not understand");
      expect(result.text).toContain("duration");
    });

    it("maps an unreachable machine to a check-the-machine result", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.error(),
        ),
      );
      const result = await handleToolCall("get_status", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Could not reach the Gaggiuino machine");
    });

    it("says a .local name did not resolve, instead of only that the machine may be off", async () => {
      // The first-run failure in Docker: `.env.example` ships
      // http://gaggiuino.local and the runner image has no mDNS resolver.
      // The error is Bun's own shape for a name that does not resolve.
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(() =>
          Promise.reject(
            Object.assign(
              new TypeError("getaddrinfo ENOTFOUND gaggiuino.local"),
              { code: "ENOTFOUND" },
            ),
          ),
        );
      try {
        const result = await handleToolCall("get_status", {});
        expect(result.isError).toBe(true);
        expect(result.text).toContain(
          "the name gaggiuino.local did not resolve",
        );
        expect(result.text).toContain("set GAGGIUINO_URL");
        expect(result.logFields).toMatchObject({
          upstreamReason: "getaddrinfo ENOTFOUND gaggiuino.local",
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("maps a web page on the machine's address to a check-the-URL result", async () => {
      // Another device answered. Telling the user the machine may be off
      // sends them to check the one thing that is not wrong.
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.html("<html><title>Router login</title></html>"),
        ),
      );
      const result = await handleToolCall("get_status", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("not with JSON");
      expect(result.text).toContain("Router login");
      expect(result.text).toContain("GAGGIUINO_URL");
      expect(result.text).not.toContain("Could not reach");
    });

    describe("naming the machine", () => {
      // The URL in the advice comes from the client, so it is the one the
      // failed request went to — not a copy of the environment taken at import.
      beforeEach(() => {
        vi.stubEnv("GAGGIUINO_URL", "http://10.0.0.9");
        resetClient({ initialDelayMs: 1 });
        mockServer.use(
          http.get("http://10.0.0.9/api/system/status", () =>
            HttpResponse.error(),
          ),
          http.get("http://10.0.0.9/api/profiles/all", () =>
            HttpResponse.error(),
          ),
        );
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it("names it in a failed call's result", async () => {
        const result = await handleToolCall("get_status", {});
        expect(result.text).toContain("machine at http://10.0.0.9.");
      });

      it("names it in the note a degraded answer carries", async () => {
        const result = await handleToolCall("list_profiles", {});
        expect(String(result.structuredContent?.note)).toContain(
          "machine at http://10.0.0.9.",
        );
      });

      it("names it in the note on a definition it could not read", async () => {
        mockServer.use(
          http.get("http://10.0.0.9/api/profiles/all", () =>
            HttpResponse.json([{ id: "15", name: "Zer0" }]),
          ),
          http.get("http://10.0.0.9/api/profile/15", () =>
            HttpResponse.error(),
          ),
        );
        const result = await handleToolCall("get_profile_info", {
          profile_id: "zer0",
        });
        expect(String(result.structuredContent?.definitionNote)).toContain(
          "machine at http://10.0.0.9.",
        );
      });

      it("names it when an upload cannot check the name", async () => {
        configureOAuth();
        const result = await handleToolCall("upload_profile", {
          profile: { ...mockProfileDefinition, name: "New" },
        });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("machine at http://10.0.0.9.");
      });
    });

    it("maps a 5xx to a machine-fault result", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json({ error: "boom" }, { status: 503 }),
        ),
      );
      const result = await handleToolCall("get_status", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("returned HTTP 503");
    });

    it("maps a 404 on a non-shot endpoint to a firmware hint", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json({ error: "no" }, { status: 404 }),
        ),
      );
      const result = await handleToolCall("get_latest_shot_id", {});
      expect(result.isError).toBe(true);
      expect(result.text).toContain("no endpoint at /api/shots/latest");
    });
  });

  describe("a caller that stops waiting", () => {
    // An aborted read is about the caller, not the machine. No tool may turn
    // it into an answer about the machine: not a fault, not the bundled
    // documentation, not a refusal that blames the machine.
    function gone(): AbortSignal {
      const caller = new AbortController();
      caller.abort(new Error("Connection closed"));
      return caller.signal;
    }

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    /**
     * A valid input for every tool that reaches the machine. A tool missing
     * from here fails the first test below, so a new one is covered on
     * purpose. The compiler cannot see a handler that forgets to pass its
     * signal on, because every client method takes it as optional.
     */
    const MACHINE_TOOL_INPUTS: Record<string, Record<string, unknown>> = {
      delete_profile: { confirm_name: "Zer0", profile_id: "15" },
      get_latest_shot_id: {},
      get_machine_settings: {},
      get_maintenance_status: {},
      get_previous_shot_json: { shot_id: "1706547890" },
      get_profile_info: { profile_id: "zer0" },
      get_shot_data: { shot_id: "1706547890" },
      get_shot_raw_data: { shot_id: "1706547890" },
      get_shot_raw_json: { shot_id: "1706547890" },
      get_status: {},
      list_profiles: {},
      list_recent_shots: {},
      select_profile: { profile_id: "15" },
      upload_profile: { profile: { ...mockProfileDefinition, name: "New" } },
      view_shot_graph: { compare_shot_id: "1706547889", shot_id: "1706547890" },
    };
    const MACHINE_TOOLS = TOOL_DEFINITIONS.filter(
      (tool) => tool.annotations.openWorldHint === true,
    ).map((tool) => tool.name);

    it("has an input for every tool that reaches the machine", () => {
      expect(Object.keys(MACHINE_TOOL_INPUTS).sort()).toEqual(
        [...MACHINE_TOOLS].sort(),
      );
    });

    it.each(MACHINE_TOOLS)(
      "%s sends nothing for a caller that has already gone",
      async (name) => {
        configureOAuth();
        let requests = 0;
        mockServer.use(
          http.all("http://gaggiuino.local/*", () => {
            requests += 1;
            return HttpResponse.json({});
          }),
        );

        const result = await handleToolCall(
          name,
          MACHINE_TOOL_INPUTS[name] ?? {},
          { signal: gone() },
        );

        expect(result.logOutcome).toBe("aborted");
        expect(requests).toBe(0);
      },
    );

    it.each<
      [
        string,
        "createProfile" | "deleteProfileFromMachine" | "selectProfile",
        Record<string, unknown>,
      ]
    >([
      ["select_profile", "selectProfile", { profile_id: "15" }],
      [
        "upload_profile",
        "createProfile",
        { profile: { ...mockProfileDefinition, name: "New" } },
      ],
      [
        "delete_profile",
        "deleteProfileFromMachine",
        { confirm_name: "Zer0", profile_id: "15" },
      ],
    ])(
      "%s sends no write when the caller leaves after its reads",
      async (tool, method, input) => {
        // A write that has not been sent changes nothing on the machine, so
        // a caller that has gone gets no write. The caller leaves at the last
        // moment: after every read, as the write method is entered.
        configureOAuth();
        const writes: string[] = [];
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json([{ id: "15", name: "Zer0" }]),
          ),
          http.get("http://gaggiuino.local/api/system/status", () =>
            HttpResponse.json([{ ...mockMachineStatus, profileId: "7" }]),
          ),
          http.post("http://gaggiuino.local/api/profile", () => {
            writes.push("upload");
            return HttpResponse.json({ id: 4 });
          }),
          http.all("http://gaggiuino.local/api/profile-select/:id", () => {
            writes.push("select or delete");
            return HttpResponse.text("OK");
          }),
        );
        const caller = new AbortController();
        const client = getClient();
        const write = client[method].bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        vi.spyOn(client, method).mockImplementation(((...args: unknown[]) => {
          caller.abort(new Error("Connection closed"));
          return write(...args);
        }) as never);

        const result = await handleToolCall(tool, input, {
          signal: caller.signal,
        });

        expect(result.logOutcome).toBe("aborted");
        expect(result.text).toContain("Nothing was changed on the machine.");
        expect(writes).toEqual([]);
      },
    );

    it("answers an aborted read as aborted, not as a machine fault", async () => {
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          requests += 1;
          return HttpResponse.json([mockMachineStatus]);
        }),
      );

      const result = await handleToolCall("get_status", {}, { signal: gone() });

      expect(result).toMatchObject({
        isError: true,
        logFields: { abortReason: "Connection closed" },
        logOutcome: "aborted",
      });
      expect(result.text).toContain(
        "The call stopped before the machine answered: Connection closed.",
      );
      expect(result.text).not.toContain("Could not reach");
      expect(requests).toBe(0);
    });

    it("does not answer list_profiles from the documentation", async () => {
      const result = await handleToolCall(
        "list_profiles",
        {},
        { signal: gone() },
      );

      expect(result.logOutcome).toBe("aborted");
      expect(result.structuredContent).toBeUndefined();
    });

    it("does not fall back to the documentation for an abandoned definition read", async () => {
      const caller = new AbortController();
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "15", name: "Zer0" }]),
        ),
        http.get("http://gaggiuino.local/api/profile/15", () => {
          caller.abort(new Error("Connection closed"));
          return HttpResponse.json(mockProfileDefinition);
        }),
      );

      const result = await handleToolCall(
        "get_profile_info",
        { profile_id: "zer0" },
        { signal: caller.signal },
      );

      expect(result.logOutcome).toBe("aborted");
    });

    it("sends no upload when its name check was abandoned", async () => {
      configureOAuth();
      const caller = new AbortController();
      let uploads = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () => {
          caller.abort(new Error("Connection closed"));
          return HttpResponse.json([{ id: "15", name: "Zer0" }]);
        }),
        http.post("http://gaggiuino.local/api/profile", () => {
          uploads += 1;
          return HttpResponse.json({ id: 4 });
        }),
      );

      const result = await handleToolCall(
        "upload_profile",
        { profile: { ...mockProfileDefinition, name: "New" } },
        { signal: caller.signal },
      );

      expect(result.logOutcome).toBe("aborted");
      expect(uploads).toBe(0);
    });

    it("deletes nothing, and blames nothing, when its selected-profile check was abandoned", async () => {
      // The check fails closed either way. The answer must still say what
      // happened: the caller left, the machine did not fail to answer.
      configureOAuth();
      const caller = new AbortController();
      let deletes = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () =>
          HttpResponse.json([{ id: "15", name: "Zer0" }]),
        ),
        http.get("http://gaggiuino.local/api/system/status", () => {
          caller.abort(new Error("Connection closed"));
          return HttpResponse.json([mockMachineStatus]);
        }),
        http.delete("http://gaggiuino.local/api/profile-select/:id", () => {
          deletes += 1;
          return HttpResponse.text("OK");
        }),
      );

      const result = await handleToolCall(
        "delete_profile",
        { confirm_name: "Zer0", profile_id: "15" },
        { signal: caller.signal },
      );

      expect(result.logOutcome).toBe("aborted");
      expect(result.text).not.toContain("status check");
      expect(deletes).toBe(0);
    });
  });

  describe("unknown tool", () => {
    it("answers an unknown tool with a value, not a throw", async () => {
      // An expected failure, so a value like the others. `callTool` turns it
      // into Invalid Params; nothing reads it off a caught exception.
      await expect(handleToolCall("unknown_tool", {})).resolves.toEqual({
        text: "Unknown tool: unknown_tool. tools/list names the tools this server serves.",
        unknownTool: true,
      });
    });
  });
});

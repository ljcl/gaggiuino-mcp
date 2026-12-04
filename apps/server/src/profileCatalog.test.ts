import { describe, expect, it } from "vitest";
import {
  type CatalogEntry,
  describeCandidates,
  describeUnreadable,
  mayBeUnreadable,
} from "./profileCatalog";

function entry(overrides: Partial<CatalogEntry>): CatalogEntry {
  return {
    basketNotes: null,
    description: null,
    documented: false,
    id: "profile-1",
    machineName: null,
    machineProfileId: null,
    name: "Zer0",
    onMachine: true,
    recommendedDose: null,
    roastLevels: [],
    targetRatio: null,
    targetTime: null,
    type: null,
    ...overrides,
  };
}

describe("describeCandidates", () => {
  it("names each candidate by the key that tells it apart", () => {
    // The machine id where there is one, because that is what the caller can
    // pass back to step out of the ambiguity; the catalog id otherwise.
    expect(
      describeCandidates([
        entry({ machineName: "zer0", machineProfileId: "15" }),
        entry({ id: "profile-2" }),
      ]),
    ).toBe("machineProfileId 15 ('zer0'), id profile-2 ('Zer0')");
  });
});

describe("describeUnreadable", () => {
  it("names each entry by its place in the list, and by name where it has one", () => {
    expect(
      describeUnreadable([
        { index: 1, name: null, reason: "name: missing" },
        { index: 4, name: "Zer0", reason: "id: bad" },
      ]),
    ).toBe(
      "The machine's profile list held 2 entries this server could not read (entry 2, with no readable name; entry 5, named 'Zer0')",
    );
  });
});

describe("mayBeUnreadable", () => {
  it("matches a name the way a lookup does", () => {
    const named = [{ index: 0, name: " zer0 ", reason: "id: bad" }];
    expect(mayBeUnreadable(named, "Zer0")).toBe(true);
    expect(mayBeUnreadable(named, "Adaptive")).toBe(false);
  });

  it("lets an entry with no readable name be any profile", () => {
    const nameless = [{ index: 0, name: null, reason: "name: missing" }];
    expect(mayBeUnreadable(nameless, "Adaptive")).toBe(true);
    expect(mayBeUnreadable([], "Adaptive")).toBe(false);
  });
});

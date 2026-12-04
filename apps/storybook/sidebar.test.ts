/**
 * The sidebar order and the review page's links, checked against the story
 * index Storybook builds.
 *
 * `buildIndex` builds the index with the same `StoryIndexGenerator` that
 * `storybook build` uses to write `index.json`. That generator reads
 * `options.storySort` from the source text of `preview.tsx` and sorts the
 * entries with it. So this test sees the order the published Storybook shows.
 * CI's check job does not build Storybook. Without this test, a sort that
 * Storybook cannot read, or a link to a renamed story, shows first on Pages.
 *
 * Run it with this package's `test` script. Storybook resolves the config
 * directory and each entry's `importPath` against the working directory.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildIndex } from "storybook/internal/core-server";
import { beforeAll, expect, test } from "vitest";

type StoryIndex = Awaited<ReturnType<typeof buildIndex>>;

let index: StoryIndex;

beforeAll(async () => {
  index = await buildIndex({ configDir: ".storybook" });
}, 60_000);

test("the review page is the first entry in the sidebar", () => {
  expect(Object.keys(index.entries)[0]).toBe("introduction--docs");
});

test("the roots follow the package layering, and every root is placed", () => {
  const roots = [
    ...new Set(
      Object.values(index.entries).map((entry) =>
        entry.title.split("/")[0]?.trim(),
      ),
    ),
  ];
  // A root that `storySort.order` in preview.tsx does not name sorts after the
  // named ones. Add a new root to that list on purpose, then add it here.
  expect(roots).toEqual(["Introduction", "Design System", "UI", "Shot Graph"]);
});

test("every story that the review page links to exists", async () => {
  const page = index.entries["introduction--docs"];
  if (!page) throw new Error("introduction--docs is not in the index");
  // Storybook resolves `importPath` against the working directory, and so
  // does this read.
  const source = await readFile(
    resolve(process.cwd(), page.importPath),
    "utf8",
  );

  const links = [...source.matchAll(/\]\(\?path=\/(story|docs)\/([^)\s]+)\)/g)];
  expect(links.length).toBeGreaterThan(0);

  const broken = links
    .filter(([, type, id]) => index.entries[id ?? ""]?.type !== type)
    .map(([link]) => link);
  expect(broken).toEqual([]);
});

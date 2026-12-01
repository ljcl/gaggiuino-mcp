/**
 * Gives `preview.tsx` a way to resize the test frame under
 * `bun run test:stories`. The Storybook UI never loads this file.
 *
 * `@storybook/addon-vitest` 10.6 tries to apply a story's viewport itself. It
 * imports `@vitest/browser/context`, and Vitest 5 serves only `vitest/browser`
 * as the virtual module, so that import reaches a stub that throws. The addon
 * catches the throw and does nothing. So every story rendered in Vitest's
 * default 414×896 frame, whatever viewport it declared, and a story that pins
 * the 360 px Claude iOS card tested a 414 px one.
 *
 * Delete this file, its `setupFiles` entry and the `beforeEach` in
 * `preview.tsx` once the addon imports `vitest/browser`. The stories that
 * declare a viewport assert the window size in their play functions, so they
 * show whether the viewport still applies.
 */
import { page } from "vitest/browser";

/** The frame size this test file started with: Vitest's own default. */
const initial = { height: window.innerHeight, width: window.innerWidth };

globalThis.__storyViewport = async (size) => {
  const { height, width } = size ?? initial;
  await page.viewport(width, height);
};

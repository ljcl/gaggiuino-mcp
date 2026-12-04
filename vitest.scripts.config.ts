import { defineConfig } from "vitest/config";

/**
 * Tests for the root dev scripts (`bun run test:scripts`). Each test runs a
 * script as a real `bun` process, because what it pins is what a developer
 * sees at the terminal: the message, the exit status, and no stack trace.
 *
 * It is not a turbo task. The suite takes seconds, and the scripts import
 * fixtures from two packages, so a cached pass would need an input list kept
 * in step with those imports by hand.
 *
 * Deliberately NOT named vitest.config.ts, for the reason
 * vitest.stories.config.ts gives.
 */
export default defineConfig({
  test: {
    include: ["scripts/**/*.test.ts"],
    name: "scripts",
    // A spawned script waits out its own 20 s timeout before it fails.
    testTimeout: 30_000,
  },
});

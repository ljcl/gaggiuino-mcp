import { ConfigError, describeListenFailure, loadServerConfig } from "./config";
import { BUN_BODY_LIMIT_BYTES, createFetchHandler } from "./http";
import { loadProfiles, loadPrompts } from "./loader";
import { logger } from "./logging";
import { describeSecurity, loadSecurityConfig } from "./mcpAuth";
import { SERVER_VERSION } from "./version";

/**
 * Bootstrap only: validate the environment, serve, wire the signals. Everything
 * with behaviour worth asserting lives in a module this imports, which is why
 * this file is the one exclusion from the coverage set.
 */

let config: ReturnType<typeof loadServerConfig>;
let security: ReturnType<typeof loadSecurityConfig>;
try {
  config = loadServerConfig();
  // Inside the same guard: `MCP_PUBLIC_URL` is validated here too, and a bad
  // one is worse than a bad PORT. It is the value an access token's audience is
  // checked against, so getting it wrong fails silently — discovery succeeds, a
  // token is issued, and then every request 401s.
  security = loadSecurityConfig();
  // The data files too, so a broken *.local.yaml stops the server here rather
  // than being ignored or failing every request that reads it — prompts/list
  // included, which can make a host abandon discovery altogether. The README
  // says overrides merge "at startup"; this is what makes that true.
  loadProfiles();
  loadPrompts();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  // Fail before binding a port, and name the variable. Unvalidated, a bad PORT
  // would bind NaN and a bad GAGGIUINO_URL would surface much later as a failed
  // fetch inside a tool call, blamed on the machine being offline.
  logger.error("config.invalid", { message: error.message });
  process.exit(1);
}

const handler = createFetchHandler({ security });

logger.info("server.starting", {
  machineUrl: config.machineUrl,
  version: SERVER_VERSION,
});
for (const report of describeSecurity(security)) {
  logger[report.level](report.event, report.fields);
}

function listen() {
  try {
    return Bun.serve({
      fetch: handler.fetch,
      hostname: config.host,
      // Bun's default is 128 MiB, on every route. See `BUN_BODY_LIMIT_BYTES`.
      maxRequestBodySize: BUN_BODY_LIMIT_BYTES,
      port: config.port,
    });
  } catch (error) {
    // A port that cannot be bound is a startup failure like a bad PORT, so it
    // gets one record too, not Bun's stack trace. Anything else is a bug and
    // keeps its stack.
    const failure = describeListenFailure(error, config);
    if (!failure) throw error;
    logger.error("server.listen_failed", failure);
    process.exit(1);
  }
}

const server = listen();

logger.info("server.listening", {
  host: config.host,
  mcpEndpoint: `http://${config.host}:${config.port}/mcp`,
  port: config.port,
});

/**
 * `docker stop` sends SIGTERM, so both signals are handled. Stop accepting
 * first, so nothing lands on a handler that is closing. Then abort what
 * remains, before the drain and not after it. `server.stop()` resolves only
 * when every request has finished, and a read waiting on a machine that does
 * not answer would hold it for its 20 s deadline: longer than Docker's 10 s
 * grace period. `handler.shutdown()` aborts the reads and lets a write that
 * was already sent finish.
 */
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("server.stopping", { signal });
  const drained = server.stop();
  await handler.shutdown();
  await drained;
  logger.info("server.stopped", { signal });
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

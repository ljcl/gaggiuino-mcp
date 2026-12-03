/**
 * One-line JSON structured logging to stderr.
 *
 * Each record carries an `event` name and typed fields, so `docker logs | jq
 * 'select(.event == "tool.call" and .outcome != "ok")'` answers "which tool
 * failed, and why". stderr keeps stdout free if a stdio transport is ever
 * added.
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
}

const SEVERITY: Record<LogLevel, number> = {
  debug: 10,
  error: 40,
  info: 20,
  silent: 100,
  warn: 30,
};

export function parseLogLevel(value: string | undefined): LogLevel {
  const candidate = value?.trim().toLowerCase();
  if (candidate && candidate in SEVERITY) return candidate as LogLevel;
  return "info";
}

export interface LoggerOptions {
  level?: LogLevel;
  /** Injectable clock, so tests can assert a stable record. */
  now?: () => Date;
  /** Injectable sink, so tests can read records without capturing stderr. */
  write?: (line: string) => void;
}

/**
 * The most characters a record keeps of one string field.
 *
 * Sized for a stack trace. A value that a caller chose is usually far
 * shorter, and is the reason the cap exists. Some fields this server writes
 * can be longer: a `ZodError` message lists every issue, and it is the
 * `reason` of `tool.error` when an output schema fails. Such a field keeps
 * its first 4096 characters, which hold the first issues, and its length.
 * Error records are clipped too, because an error's message can quote what a
 * caller sent.
 */
export const LOG_FIELD_MAX_CHARS = 4096;

/**
 * Shorten every top-level string field to `LOG_FIELD_MAX_CHARS`.
 *
 * Many fields are read off a request, and such a field is as long as the
 * caller makes it. Logged verbatim, a 100 MiB `client_id` on `/oauth/token`
 * wrote one 100 MiB line to stderr, and Docker's default log driver keeps
 * every byte (#253). The cap is here, in the one place every record passes,
 * so a new event cannot forget it. A clipped value keeps its start and says
 * how long it was. The length is the evidence an operator needs; the rest is
 * not.
 *
 * Only top-level strings. A list or an object is written as it is, so a field
 * that holds a list the caller sizes must bound the list itself.
 * `protectedToolsIn` names each tool once for this reason.
 */
function clipStrings(fields: LogFields): LogFields {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      typeof value === "string" && value.length > LOG_FIELD_MAX_CHARS
        ? `${value.slice(0, LOG_FIELD_MAX_CHARS)}… (${value.length} characters)`
        : value,
    ]),
  );
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const {
    level = "info",
    now = () => new Date(),
    write = (line) => {
      console.error(line);
    },
  } = options;

  function emit(
    recordLevel: LogLevel,
    event: string,
    fields?: LogFields,
  ): void {
    if (SEVERITY[recordLevel] < SEVERITY[level]) return;
    write(
      JSON.stringify({
        level: recordLevel,
        event,
        time: now().toISOString(),
        ...(fields && clipStrings(fields)),
      }),
    );
  }

  return {
    debug: (event, fields) => emit("debug", event, fields),
    error: (event, fields) => emit("error", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
  };
}

/**
 * The process-wide logger.
 *
 * The level resolves lazily on first use rather than at module load, so
 * `setLogLevel` from a test setup file takes effect regardless of module import
 * order.
 */
let configured: Logger | undefined;
let configuredLevel: LogLevel | undefined;

export function setLogLevel(level: LogLevel): void {
  configuredLevel = level;
  configured = undefined;
}

function active(): Logger {
  if (!configured) {
    configured = createLogger({
      level: configuredLevel ?? parseLogLevel(process.env.LOG_LEVEL),
    });
  }
  return configured;
}

export const logger: Logger = {
  debug: (event, fields) => active().debug(event, fields),
  error: (event, fields) => active().error(event, fields),
  info: (event, fields) => active().info(event, fields),
  warn: (event, fields) => active().warn(event, fields),
};

import {
  configureSync,
  getJsonLinesFormatter,
  getLogger,
  isLogLevel,
} from "@logtape/logtape";
import type { LogLevel, LogRecord } from "@logtape/logtape";

let configured = false;

/**
 * Configure structured JSON Lines logging to stdout/stderr via LogTape.
 * Safe to call multiple times (only configures once per process).
 */
export function setupLogging(rawLevel?: string): void {
  if (configured) return;
  configured = true;

  const candidate = (rawLevel ?? "").trim().toLowerCase();
  const lowestLevel: LogLevel = isLogLevel(candidate) ? candidate : "info";
  const format = getJsonLinesFormatter({
    categorySeparator: ".",
    properties: "flatten",
  });

  const sink = (record: LogRecord): void => {
    const line = format(record);
    if (record.level === "error" || record.level === "fatal") {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }
  };

  configureSync({
    sinks: { jsonl: sink },
    loggers: [
      // Silence LogTape's internal meta-logger banner on startup.
      {
        category: ["logtape", "meta"],
        lowestLevel: "warning",
        sinks: ["jsonl"],
      },
      { category: ["volley"], lowestLevel, sinks: ["jsonl"] },
    ],
  });
}

export function serverLogger(scope: string) {
  return getLogger(["volley", scope]);
}

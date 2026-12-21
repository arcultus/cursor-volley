import { loadConfig } from "./config.ts";
import { serverLogger, setupLogging } from "./logger.ts";
import { startServer } from "./server.ts";

setupLogging(process.env["LOG_LEVEL"]);
const log = serverLogger("main");

const config = loadConfig(process.env);
const running = startServer(config);

log.info("server started", {
  host: running.server.hostname,
  port: running.server.port,
  sqlite: config.sqlitePath || ":memory:",
  providers: [
    ...(config.oauth.discord ? ["discord"] : []),
    ...(config.oauth.google ? ["google"] : []),
    ...(config.oauth.github ? ["github"] : []),
  ],
});

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log.info("server shutting down", { signal });
  void running.stop().then(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

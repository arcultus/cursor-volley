import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

const config = loadConfig(process.env);
const running = startServer(config);

console.log(
  `cursor-volley-server listening on http://${running.server.hostname}:${running.server.port}`,
);

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  console.log(`Received ${signal}, shutting down...`);
  void running.stop().then(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

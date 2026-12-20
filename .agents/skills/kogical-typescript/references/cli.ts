// Helpers every repo script shares: the repo root, usage text, fatal errors and portability.
// Copy to scripts/ts/src/lib/cli.ts. ROOT assumes that location; adjust the "../" count if not.
import { readFileSync } from "node:fs";
import path from "node:path";

/** The repository root (this file is scripts/ts/src/lib/cli.ts). */
export const ROOT = path.resolve(import.meta.dir, "../../../..");

/**
 * The comment block at the top of `file` (after the shebang), without the `//` markers.
 * Every script documents its usage there, so `--help` prints that instead of a second copy.
 */
export function header(file: string): string {
  const lines = readFileSync(file, "utf8").split("\n");
  const out: string[] = [];
  for (const line of lines.slice(lines[0]?.startsWith("#!") ? 1 : 0)) {
    if (!line.startsWith("//")) break;
    out.push(line.replace(/^\/\/ ?/, ""));
  }
  return `${out.join("\n")}\n`;
}

/** Print the script's header to stderr and exit: 0 when asked for with --help, 2 on a usage error. */
export function usage(file: string, code = 2): never {
  process.stderr.write(header(file));
  process.exit(code);
}

/** Print `error: message` to stderr and exit 1. */
export function die(message: string, code = 1): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(code);
}

/** True when `bin` is on PATH. */
export const have = (bin: string): boolean => Bun.which(bin) !== null;

/** Exit with an install hint unless every tool in `bins` is on PATH. */
export function need(bins: string[], hint = ""): void {
  for (const bin of bins) {
    if (!have(bin)) die(`${bin} not found on PATH${hint ? ` (${hint})` : ""}`);
  }
}

/** `name` with the platform's executable suffix (`.exe` on Windows). */
export const exe = (name: string): string =>
  process.platform === "win32" ? `${name}.exe` : name;

/** Exit unless running on Linux, for scripts that drive Linux-only tools. */
export function linuxOnly(what: string): void {
  if (process.platform !== "linux") die(`${what} only works on Linux`);
}

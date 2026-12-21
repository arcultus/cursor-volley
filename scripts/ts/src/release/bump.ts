import { resolve } from "node:path";

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;
const PKG_VERSION_RE = /("version"\s*:\s*")([^"]+)(")/;
const APP_VERSION_RE = /(export const APP_VERSION\s*=\s*")([^"]+)(")/;

export const PACKAGE_FILES = [
  "package.json",
  "packages/game/package.json",
  "apps/server/package.json",
  "apps/web/package.json",
] as const;

export const CONSTANTS_FILE = "packages/game/src/constants.ts";

export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string;
}

export function parseSemver(raw: string): Semver | null {
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  const prerelease = m[4] ?? "";
  if (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    !Number.isInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch, prerelease };
}

export function resolveNextVersion(current: string, target: string): string {
  const trimmed = target.trim();
  if (trimmed === "patch" || trimmed === "minor" || trimmed === "major") {
    const cur = parseSemver(current);
    if (!cur) throw new Error(`Invalid current version: ${current}`);
    if (trimmed === "major") return `${cur.major + 1}.0.0`;
    if (trimmed === "minor") return `${cur.major}.${cur.minor + 1}.0`;
    return `${cur.major}.${cur.minor}.${cur.patch + 1}`;
  }
  const parsed = parseSemver(trimmed);
  if (!parsed) {
    throw new Error(
      `Invalid version "${target}". Use patch, minor, major, or X.Y.Z.`,
    );
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.prerelease}`;
}

export function readPackageVersion(text: string): string {
  const m = PKG_VERSION_RE.exec(text);
  if (!m?.[2]) throw new Error('Could not find "version" field');
  return m[2];
}

export function readAppVersion(text: string): string {
  const m = APP_VERSION_RE.exec(text);
  if (!m?.[2]) throw new Error("Could not find APP_VERSION constant");
  return m[2];
}

export function replacePackageVersion(text: string, next: string): string {
  if (!PKG_VERSION_RE.test(text)) {
    throw new Error('Could not find "version" field');
  }
  return text.replace(PKG_VERSION_RE, `$1${next}$3`);
}

export function replaceAppVersion(text: string, next: string): string {
  if (!APP_VERSION_RE.test(text)) {
    throw new Error("Could not find APP_VERSION constant");
  }
  return text.replace(APP_VERSION_RE, `$1${next}$3`);
}

async function run(): Promise<void> {
  const repoRoot = resolve(import.meta.dir, "../../../..");
  const arg = Bun.argv[2]?.trim();

  if (!arg || arg === "--help" || arg === "-h") {
    console.log(
      "Usage: bun scripts/ts/src/release/bump.ts <patch|minor|major|X.Y.Z|--check>",
    );
    process.exit(arg ? 0 : 1);
  }

  const constantsPath = resolve(repoRoot, CONSTANTS_FILE);
  const constantsText = await Bun.file(constantsPath).text();
  const currentAppVersion = readAppVersion(constantsText);

  if (arg === "--check") {
    const mismatches: string[] = [];
    for (const rel of PACKAGE_FILES) {
      const txt = await Bun.file(resolve(repoRoot, rel)).text();
      const v = readPackageVersion(txt);
      if (v !== currentAppVersion) {
        mismatches.push(`${rel}: ${v} (expected ${currentAppVersion})`);
      }
    }
    if (mismatches.length > 0) {
      console.error(
        `Version mismatch against ${CONSTANTS_FILE} (${currentAppVersion}):\n  ${mismatches.join("\n  ")}`,
      );
      process.exit(1);
    }
    console.log(`All workspace versions match ${currentAppVersion}.`);
    return;
  }

  const next = resolveNextVersion(currentAppVersion, arg);

  for (const rel of PACKAGE_FILES) {
    const full = resolve(repoRoot, rel);
    const txt = await Bun.file(full).text();
    await Bun.write(full, replacePackageVersion(txt, next));
  }
  await Bun.write(constantsPath, replaceAppVersion(constantsText, next));

  console.log(`Bumped version: ${currentAppVersion} -> ${next}`);
  for (const rel of [...PACKAGE_FILES, CONSTANTS_FILE]) {
    console.log(`  updated ${rel}`);
  }
}

if (import.meta.main) {
  await run();
}

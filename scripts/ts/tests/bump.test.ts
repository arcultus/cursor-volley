import { describe, expect, test } from "bun:test";
import {
  parseSemver,
  readAppVersion,
  readPackageVersion,
  replaceAppVersion,
  replacePackageVersion,
  resolveNextVersion,
} from "../src/release/bump.ts";

describe("version bump script", () => {
  test("parses semver with optional leading v and prerelease", () => {
    expect(parseSemver("0.4.0")).toEqual({
      major: 0,
      minor: 4,
      patch: 0,
      prerelease: "",
    });
    expect(parseSemver("v1.2.3-rc.1")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: "-rc.1",
    });
    expect(parseSemver("not-a-version")).toBeNull();
  });

  test("resolves patch, minor, major, and explicit versions", () => {
    expect(resolveNextVersion("0.4.0", "patch")).toBe("0.4.1");
    expect(resolveNextVersion("0.4.0", "minor")).toBe("0.5.0");
    expect(resolveNextVersion("0.4.0", "major")).toBe("1.0.0");
    expect(resolveNextVersion("0.4.0", "v0.4.2")).toBe("0.4.2");
    expect(() => resolveNextVersion("0.4.0", "banana")).toThrow();
  });

  test("replaces package.json and APP_VERSION cleanly", () => {
    const pkg = '{\n  "name": "x",\n  "version": "0.1.0"\n}\n';
    expect(readPackageVersion(pkg)).toBe("0.1.0");
    const updatedPkg = replacePackageVersion(pkg, "0.4.0");
    expect(readPackageVersion(updatedPkg)).toBe("0.4.0");

    const constants =
      'export const APP_VERSION = "0.4.0";\nexport const X = 1;';
    expect(readAppVersion(constants)).toBe("0.4.0");
    const updatedConst = replaceAppVersion(constants, "0.5.0");
    expect(readAppVersion(updatedConst)).toBe("0.5.0");
  });
});

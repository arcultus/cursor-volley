import { describe, expect, test } from "bun:test";
import { inlineModuleScript } from "./singlefile.ts";

describe("inlineModuleScript", () => {
  test("replaces module script tag and escapes closing script tags", () => {
    const html =
      '<html><body><script type="module" src="./src/index.ts"></script></body></html>';
    const out = inlineModuleScript(html, 'const s = "</script>";');
    expect(out).toContain(
      '<script type="module">\nconst s = "<\\/script>";\n</script>',
    );
    expect(out).not.toContain('src="./src/index.ts"');
  });

  test("throws when template is missing the expected script tag", () => {
    expect(() => inlineModuleScript("<html></html>", "")).toThrow(
      'Expected <script type="module" src="./src/index.ts"></script> in index.html',
    );
  });
});

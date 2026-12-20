#!/usr/bin/env bun
// Bundle src/index.ts for the browser and inline it into dist/index.html.
//
//   singlefile.ts [--help]
import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { die, ROOT, usage } from "../lib/cli.ts";

const SCRIPT_TAG = '<script type="module" src="./src/index.ts"></script>';

/** Replace the module script tag in `html` with an inline minified module bundle. */
export function inlineModuleScript(html: string, bundledJs: string): string {
  if (!html.includes(SCRIPT_TAG)) {
    throw new Error(`Expected ${SCRIPT_TAG} in index.html`);
  }
  // Avoid prematurely closing the enclosing <script> tag if the bundle contains "</script".
  const safeJs = bundledJs.replaceAll("</script", "<\\/script");
  return html.replace(
    SCRIPT_TAG,
    () => `<script type="module">\n${safeJs}\n</script>`,
  );
}

async function buildSingleFile(): Promise<void> {
  const entryPath = path.join(ROOT, "src", "index.ts");
  const templatePath = path.join(ROOT, "index.html");
  const outDir = path.join(ROOT, "dist");
  const outPath = path.join(outDir, "index.html");

  const result = await Bun.build({
    entrypoints: [entryPath],
    target: "browser",
    minify: true,
    format: "esm",
  });

  if (!result.success) {
    const details = result.logs.map((log) => log.message).join("\n");
    die(`bundle failed:\n${details}`);
  }

  const output = result.outputs[0];
  if (!output) die("bundle produced no output");

  const bundledJs = await output.text();
  const templateHtml = await Bun.file(templatePath).text();
  const finalHtml = inlineModuleScript(templateHtml, bundledJs);

  mkdirSync(outDir, { recursive: true });
  await Bun.write(outPath, finalHtml);
  console.log(
    `Built ${path.relative(ROOT, outPath)} (${finalHtml.length} bytes)`,
  );
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { help: { type: "boolean", short: "h" } },
    strict: true,
  });
  if (values.help) usage(import.meta.path, 0);
  await buildSingleFile();
}

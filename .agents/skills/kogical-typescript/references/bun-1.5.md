# Bun 1.5 for agents

Checked against Bun 1.5.0 (`bun <command> --help`) and the [Bun 1.5 release notes](https://bun.com/blog/bun-v1.5), December 2026. If the installed Bun is newer, its `--help` and release notes win over this file.

Bun 1.5 turned Bun into the whole toolchain: besides the runtime, package manager, bundler and test runner, it now lints, formats, type checks and compiles to machine code. None of these need extra packages.

## `bun lint`

A linter built into Bun, with 1,048 rules (`bun lint --rules` lists them), grouped by plugin: ESLint, typescript-eslint, unicorn, React, Vitest and more. With no config it runs the recommended rules of ESLint and typescript-eslint, plus a few for `bun:test`.

- **Config.** It reads existing `eslint.config.*`, `.eslintrc.*`, `.oxlintrc.json` and `oxlint.config.ts`, but Kogical projects keep the config in `bunfig.toml` (`bun lint --init` adds the section, unless an oxlint config exists). The `[lint]` keys:

  ```toml
  [lint]
  typeAware = true                      # type-aware rules; typeCheck = true also reports type errors
  plugins = ["import", "node", "promise"] # built-in plugins by name, or ESLint plugin packages and paths
  ignorePatterns = ["vendor/", "**/*.gen.ts"]
  maxWarnings = 0

  [lint.categories]                     # correctness, suspicious, pedantic, perf, style, restriction, nursery
  correctness = "error"

  [lint.rules]                          # "off", "warn", "error", or an array with options; beats categories
  "typescript/no-explicit-any" = "error"
  eqeqeq = ["error", "smart"]
  "unicorn/*" = "off"                   # a wildcard can only turn rules off

  [[lint.overrides]]                    # later overrides win, and all of them beat [lint.rules]
  files = ["scripts/**"]
  rules = { "no-console" = "off" }
  ```

  Also `settings`, `globals`, `parserOptions` and `tsconfig`. An unknown key or rule name exits with code 2. `bun lint --print-config <file>` prints the resolved config.

- **Flags.** `--fix` (skips fixes that change behavior or drop comments), `--type-aware`, `--staged`, `--changed[=<branch>]`, `--rule '<rule>: <level>'`, `--quiet`, `--max-warnings=<n>`, `--explain <rule>`, `--doctor` (which rules run natively, which packages can go). `bun lint --help --all` shows the rest.
- **Inline disables** use the ESLint syntax: `// eslint-disable-next-line typescript/no-explicit-any`.
- **Gaps.** JavaScript plugin rules still run as JavaScript. ESLint's deprecated formatting rules (`semi`, `quotes`, `indent`) don't run; `bun fmt` handles formatting. There's no language server yet, so editors won't show `bun lint` errors as you type.
- If `package.json` has a `lint` script, `bun lint` runs it. `--no-script` skips it.

## `bun fmt`

A port of Prettier, built in. Output matches Prettier on 9,648 of its 9,731 tests. Formats JS, TS, JSX, CSS, SCSS, Less, HTML, Vue, Svelte, Angular, JSON, YAML, TOML, Markdown, MDX, GraphQL and Handlebars. Import sorting and the Tailwind, `package.json` and Svelte plugins are built in.

- **Config.** It reads existing Prettier and oxfmt configs. Otherwise use `[fmt]` in `bunfig.toml`, with Prettier's option names (`printWidth`, `semi`, `useTabs`...). An empty `[fmt]` means Prettier's defaults.
- **Flags.** `--check` / `-c` (exit 1 if a file needs formatting, for CI), `--staged` (formats staged files and stages them again), `--changed[=<branch>]`, `--doctor`, `--stdin-filepath=<path>`.

## `bun check`

A TypeScript type checker built into Bun, ported from typescript-go. It reads the nearest `tsconfig.json`, uses every CPU core, and aims to report the same errors as `tsc` (up to 3.7x faster than `tsc` 7.1 in Bun's benchmarks). It doesn't need the `typescript` package.

- **Flags.** `-p <tsconfig or dir>`, `-b` (project references, like `tsc -b`), `-i` (incremental), `-f` (ignore saved incremental results), `--no-follow-imports` (only errors in the named files), `--all` (don't group repeated errors), `--timing`, and any `tsc` compiler option to override tsconfig (`bun check --noUncheckedIndexedAccess`).
- **Before running.** `bun --check file.ts` type checks, then runs. `bun test`, `bun build` and `bun run` accept `--check` too.
- **AOT.** `bun check --aot <entry>` also reports the errors `bun compile` would. Add `--explain` to list slow paths (below).
- No language server yet: editors still use TypeScript's own.

## `bun compile` (AOT)

Ahead-of-time compilation of TypeScript and JavaScript to machine code. Not bundling: it type checks the program, then uses the types to generate native code for the whole program, npm packages included. CommonJS, proxies and `any` still work, just more slowly. `bun compile --help` marks it **experimental** in 1.5.0, although the release notes say it's already used in production.

`bun compile ./server.ts` writes `./server`. It's short for `bun build --compile --aot`. With no entry point it uses `package.json`'s `bin`, then `module`, then `main`, then `index.ts`. `bun compile <package>` compiles an installed package's CLI. In code: `Bun.build({ entrypoints: ["./server.ts"], compile: { aot: true, outfile: "./server" } })`.

### Flags worth knowing

| Flag | What it does |
| :--- | :--- |
| `--trim` | (Experimental) Drops the Bun and Node.js APIs the code never calls. Hello world: 19.4 MB, versus 69.5 MB untrimmed and 160.5 MB with `bun build --compile`. |
| `--trim-locales=en,de-AT` | Keeps only these locales. Implies `--trim`. |
| `--explain` | Lists code that compiled to a slow path and how to fix it, worst first. Other reports: `json`, `guards`, `trim`, `allocations`. |
| `--development` | Development build. The default is production. |
| `--asset=<path>` | Embeds a file or folder. Files read with `node:fs` or `Bun.file()` aren't included otherwise. |
| `--aot-allow-code-from-disk` | Lets `import()`, `require()` and `new Worker()` load code that isn't in the executable. Larger and slower. |
| `--compile-autoload-dotenv` | Reads `.env` at run time. Off by default with AOT. |
| `--compile-autoload-bunfig` | Reads `bunfig.toml` at run time. Off by default with AOT or `--trim`. |
| `--no-compile-runtime` | Writes only the compiled program, without the Bun runtime. Run it with `bun --aot-program-file` on the same Bun version. |
| `--obfuscate` | Strips function names and source locations into `<outfile>.map`. |
| `--compile-inspector` | Lets a debugger attach. Larger and slower. |
| `--disallow-code-generation-from-strings` | Makes `eval()` and `new Function()` throw. |
| `--aot-record-order`, `--aot-order=<files>` | Profile-guided layout: build once to record, run, then build with the order file. |
| `--no-aot` | Bundles the JavaScript instead of compiling it, like `bun build --compile`. |

`bun compile --help` lists the rest.

### Caveats

- Type errors fail the build.
- It builds for the platform you're on.
- The executable doesn't read `.env` or `bunfig.toml` unless you pass the autoload flags above.
- `import()` only loads code that was in the build unless you pass `--aot-allow-code-from-disk`.
- You can't replace most built-in methods or hook the module loader, so some packages break. Macros and breakpoints don't work.
- Untyped code, `eval` and `new Function` can run slower than on the JIT. In Bun's benchmarks compiled apps start up to 4.7x faster, but a warmed-up JIT can win on long-running servers (compiled Express was 11% slower).
- `import type { int32 } from "bun"` gives a 4-byte integer type. The build fails if the compiler can't prove a value fits.

`bun test --aot` and `bun run --aot` run tests and scripts through the compiler, to catch AOT-only problems early.

## Test runner and bundler

- `bun test` runs Vitest-style test files without installing `vitest`: `"vitest"` is a built-in module, with `vi.mock` hoisting, `test.extend` and `expect.poll`. It doesn't read `vitest.config.ts`. New projects import from `bun:test`.
- `bun test --parallel=<n>` runs files in parallel.
- `bun build --dts` writes `.d.ts` files. `bun build --library ./src/index.ts` builds a package to publish (JavaScript, `.d.ts` files and a `package.json` in `dist`).
- `bun build` now builds for production by default. Use `--development` for a development build.

## Runtime additions

`Bun.serve()` supports HTTP/2. New APIs include `Bun.diff`, `Bun.FetchSession`, `import.meta.glob`, and zip support in `Bun.Archive`.

## Breaking changes when upgrading to 1.5

- `"vitest"` imports no longer alias `bun:test`; they're a separate built-in module.
- `BUN_JSC_useSharedArrayBuffer` is now `BUN_JSC_alwaysUseSharedArrayBuffer`. Bun won't start with the old name set.
- `Bun.write(fd, "")` no longer truncates the file. Use `fs.ftruncateSync(fd)`.
- `Bun.SQL` no longer reads the `PASSWORD` environment variable. Use `PGPASSWORD` or `MYSQL_PASSWORD`.
- `Bun.redis`: `getBuffer()` is deprecated. Use `dump()`.
- `bun publish --provenance` is now an error.
- On Windows, Bun uses I/O completion ports instead of libuv, so native addons that need more of libuv (`zeromq` 6, `deasync`) no longer work there.

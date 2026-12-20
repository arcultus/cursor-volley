---
name: kogical-structure
description: >-
  Kogical's opinionated repo layout: AGENTS.md as the one instructions file
  with CLAUDE.md linked to it, .agents/skills with .claude/skills linked to it,
  a root justfile importing recipes from scripts/just/ with standard fmt, lint,
  test and ci recipes that CI runs, a Bun package of TypeScript scripts in
  scripts/ts/, setup scripts for a fresh machine, pinned tool versions,
  .editorconfig, a PR template, GitHub branch auto-delete on merge, and which
  skills to suggest. Use when setting up a new Kogical repo, when a repo is
  missing any of these, when adding a task runner, repo scripts or CI, or
  whenever the user points at this skill in any other repo.
license: MIT
compatibility: >-
  Needs git and a filesystem with symlinks (Windows needs Developer Mode or
  core.symlinks; there's a fallback below), just, and Bun for the
  TypeScript scripts.
metadata:
  author: kogical
  version: "0.1.1"
---

# Kogical repo structure

This skill is opinionated: it's how Kogical lays out its own repos, so every agent and every person finds things in the same place. If the user points you at it in a repo that has nothing to do with Kogical, apply it the same way.

Never create, move, link or install anything without asking the user first. Show what you'd change, then wait.

## One instructions file, one skills folder

Agents look for instructions and skills in different places. Keep one real copy of each and link the rest to it:

| Real | Link | Why |
| :--- | :--- | :--- |
| `AGENTS.md` | `CLAUDE.md` → `AGENTS.md` | Claude Code reads `CLAUDE.md`; most other agents read `AGENTS.md`. |
| `.agents/skills/` | `.claude/skills` → `../.agents/skills` | `bunx skills add` installs into `.agents/skills/`; Claude Code reads `.claude/skills/`. |

From the repo root:

```bash
ln -s AGENTS.md CLAUDE.md
mkdir -p .agents/skills .claude
ln -s ../.agents/skills .claude/skills
```

Commit the links themselves (git stores them as symlinks). Check with `git ls-files -s CLAUDE.md .claude/skills`: both should show mode `120000`.

**No symlinks?** On Windows without Developer Mode, or a clone with `core.symlinks=false`, a link becomes a text file holding its target path. In that case make `CLAUDE.md` a real file whose only line is `@AGENTS.md` (Claude Code reads the import), and tell the user `.claude/skills` needs symlink support.

**Files already there.** If the repo already has a real `CLAUDE.md`, or a real `.claude/skills/` with skills in it, don't overwrite either. Show the user what's there and propose a merge: the `CLAUDE.md` content goes into `AGENTS.md`, the skills move to `.agents/skills/`. Replace them with links only after the user approves.

## Scripts and the justfile

Repo tasks are TypeScript scripts run with Bun. [just](https://just.systems) wraps them in short, named, documented commands, whatever language the repo is in. The work lives in the scripts; a recipe is just the handle. The layout:

```text
justfile                # settings and imports only
scripts/
  just/                 # recipes, one .just file per topic
    rust.just           #   recipes wrapping the scripts and tools; rust.just, ts.just
                        #   or luau.just for the repo's own language
    scripts.just        #   checks for scripts/ts itself
    release.just
  ts/                   # the scripts themselves: a small Bun package
    package.json
    tsconfig.json
    bunfig.toml
    bun.lock
    src/
      lib/cli.ts        #   helpers every script shares
      release/          #   one folder per topic, matching scripts/just/release.just
        bump.ts
        bump.test.ts
  bash/setup.sh         # the only shell scripts: they run before Bun is installed
  powershell/setup.ps1
```

### The root justfile

It holds settings and imports, nothing else:

```just
# Recipes live in scripts/just/*.just; this file only wires them together.
set shell := ["bash", "-euo", "pipefail", "-c"]
# Recipes only call programs, so PowerShell can run them on Windows.
set windows-shell := ["pwsh.exe", "-NoLogo", "-NoProfile", "-Command"]

import 'scripts/just/rust.just'
import 'scripts/just/scripts.just'
import 'scripts/just/release.just'

# List available recipes
default:
    @just --list

# Explain and run a recipe (or list all recipes when called without arguments)
help *args:
    @just --explain {{args}}
```

- `-euo pipefail` makes a recipe stop at the first failing line.
- just has no wildcard imports: when you add a file to `scripts/just/`, add its `import` line.
- Leave out `windows-shell` (and `setup.ps1`, below) in a repo that only targets Linux.

### Recipes

- Each recipe has a `#` comment above it, which `just --list` shows, and a `[group('<topic>')]` attribute, so the list is grouped by topic.
- Recipes run from the repo root, even when imported, so paths in them are relative to the root.
- A recipe is one call: a script (`bun scripts/ts/src/release/bump.ts {{version}}`) or a tool command (`cargo fmt --all`), passing its arguments through. Logic, loops and conditions go in the script, never in the recipe. That keeps recipes readable and working under both bash and PowerShell, and the scripts testable.

Every repo has the same four entry points, defined in the `.just` file of the repo's main language:

| Recipe | Does |
| :--- | :--- |
| `fmt` | Formats everything. |
| `lint` | Checks formatting, lints and type-checks. Warnings are errors. |
| `test` | Runs every test. |
| `ci` | `ci: lint test`: everything CI runs. |

Each one depends on the matching recipe of the other `.just` files (`fmt: scripts-fmt luau-fmt`), so one command covers the whole repo. CI runs exactly `just ci`, so a local run matches CI. `AGENTS.md` says: "Before finishing, run `just fmt && just ci`."

### scripts/ts

`scripts/ts/` is its own Bun package, with its own `package.json`, `tsconfig.json`, `bunfig.toml` and `bun.lock`. The repo's main language doesn't matter: a Rust or Luau repo gets the same scripts package, and a TypeScript repo keeps its scripts' dependencies out of the product's.

- Code goes in `src/<topic>/`, one folder per `.just` file, with shared helpers in `src/lib/`.
- Configure it, and write the scripts, the way `kogical-typescript` says if it's installed (it has a ready `cli.ts` helper and the rules for writing scripts).
- `scripts/just/scripts.just` checks the package itself:

  ```just
  # Format the scripts
  [group('scripts')]
  scripts-fmt:
      cd scripts/ts && bun fmt

  # Check the scripts' formatting, lint them, and type-check them
  [group('scripts')]
  scripts-lint:
      cd scripts/ts && bun install --frozen-lockfile --silent
      cd scripts/ts && bun fmt --check
      cd scripts/ts && bun lint --max-warnings=0
      cd scripts/ts && bun check

  # Run the scripts' tests
  [group('scripts')]
  scripts-test:
      cd scripts/ts && bun test
  ```

### Setup scripts

The only shell scripts in the repo are the setup scripts, because they run on a fresh machine before Bun or just are installed:

- `scripts/bash/setup.sh` for Linux and macOS, and `scripts/powershell/setup.ps1` for Windows. Leave out `setup.ps1` in a repo that only targets Linux.
- By default they only **check**: they list each missing tool or library, with what it's needed for, and exit 1 if anything is missing.
- With `--install` (`-Install` in PowerShell) they install what's missing with the system's package manager: pacman, apt or dnf on Linux, Homebrew on macOS, winget on Windows. Tools pinned elsewhere (Rust through `rustup`, Roblox tools through `rokit`) are left to their own installers; the script says how to get those.
- Start `setup.sh` with `set -euo pipefail` and `setup.ps1` with `$ErrorActionPreference = 'Stop'`, and put a usage comment at the top of each.

## Pin every tool

Every tool the repo needs has its exact version written in a file in the repo, and CI reads the same file. Your machine, a new contributor's and CI then run the same versions, and a new release can't break the build until someone bumps the pin on purpose.

| Tool | Pinned in |
| :--- | :--- |
| Bun | `"packageManager": "bun@<version>"` in each `package.json`; CI's `oven-sh/setup-bun` reads it with `bun-version-file` |
| npm packages | exact versions, no `^` or `~` (`[install] exact = true` in `bunfig.toml` makes `bun add` do this) |
| Rust | `rust-toolchain.toml` |
| Roblox tools (Rojo, StyLua, Selene...) | `rokit.toml` |
| just, and other CI-only tools | the version in the workflow, such as `tool: just@1.59.0` in `taiki-e/install-action` |

A pin goes stale quietly: a repo pinned to an old Bun never sees `bun lint`. When a skill or a release note shows a newer version is worth having, propose bumping the pin, and run `just ci` on the new version before committing.

## .editorconfig and the PR template

Add an `.editorconfig` so editors match the formatters before they ever run. Its indent settings must agree with the formatter configs (Prettier and `bun fmt` read it too):

```ini
root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
trim_trailing_whitespace = true
indent_style = space
indent_size = 2

[{justfile,*.just,*.rs,*.py}]
indent_size = 4

[*.luau]
indent_style = tab
indent_size = 4
```

Drop the sections for languages the repo doesn't use, and add one for each it does.

Add `.github/pull_request_template.md` with a checklist that repeats the `AGENTS.md` rule:

```markdown
## Summary

<!-- What this changes and why. Link related issues ("Fixes #12"). -->

## Testing

<!-- How you checked it. -->

## Checklist

- [ ] `just fmt && just ci` passes
- [ ] Docs updated for any change they describe
- [ ] No secrets or build output committed
```

## GitHub repository settings

Turn on **Automatically delete head branches** on GitHub so merged PR branches don't accumulate on `origin` (ask the user before changing remote settings):

```bash
gh api -X PATCH repos/<owner>/<repo> -F delete_branch_on_merge=true
```

Pair that with `git config --global fetch.prune true` locally so `git fetch` and `git pull` drop deleted remote tracking refs automatically.

## Skills to suggest

When setting a repo up, or when it's clearly missing one, suggest skills that fit. Give the exact command, and install only after the user says yes:

| Repo | Suggest | Command |
| :--- | :--- | :--- |
| Roblox game | the `roblox-*` skills (`bunx skills add kogical/skills --list` shows them) | `bunx skills add kogical/skills --skill roblox-development roblox-modern-luau ...` |
| TypeScript project | `kogical-typescript` | `bunx skills add kogical/skills --skill kogical-typescript` |
| Any repo | `docs-rebuild`, `docs-upkeep` | `bunx skills add kogical/skills --skill docs-rebuild docs-upkeep` |
| Any repo | `grill-me` and `grilling` (not Kogical's, but very useful for stress-testing a plan) | `bunx skills add mattpocock/skills --skill grill-me grilling` |

`grill-me` only calls `grilling`, so install both. Skills from anywhere else: mention them only when the repo clearly needs something these don't cover.

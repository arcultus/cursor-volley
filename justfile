# Recipes live in scripts/just/*.just; this file only wires them together.
set shell := ["bash", "-euo", "pipefail", "-c"]
# Recipes only call programs, so PowerShell can run them on Windows.
set windows-shell := ["pwsh.exe", "-NoLogo", "-NoProfile", "-Command"]

import 'scripts/just/ts.just'
import 'scripts/just/scripts.just'

# List available recipes
default:
    @just --list

# Explain and run a recipe (or list all recipes when called without arguments)
help *args:
    @just --explain {{args}}

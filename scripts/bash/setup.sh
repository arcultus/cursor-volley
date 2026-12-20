#!/usr/bin/env bash
# Check (or install) the tools needed to develop cursor-volley on Linux/macOS.
#
# Usage:
#   scripts/bash/setup.sh            # check only, exit 1 if anything is missing
#   scripts/bash/setup.sh --install  # install missing tools
set -euo pipefail

install_mode=false
if [[ "${1:-}" == "--install" ]]; then
  install_mode=true
elif [[ -n "${1:-}" ]]; then
  echo "usage: $0 [--install]" >&2
  exit 2
fi

missing=()
have() { command -v "$1" >/dev/null 2>&1; }

if ! have bun; then
  missing+=("bun (runtime, bundler, linter, formatter, type checker, test runner)")
fi
if ! have just; then
  missing+=("just (task runner)")
fi

if (( ${#missing[@]} == 0 )); then
  echo "All tools installed: bun ($(bun --version)), just ($(just --version))"
  exit 0
fi

echo "Missing tools:"
for item in "${missing[@]}"; do
  echo "  - $item"
done

if [[ "$install_mode" != true ]]; then
  echo "Re-run with --install to install missing tools."
  exit 1
fi

install_just() {
  if have pacman; then
    sudo pacman -S --needed just
  elif have apt-get; then
    sudo apt-get update && sudo apt-get install -y just
  elif have dnf; then
    sudo dnf install -y just
  elif have brew; then
    brew install just
  else
    echo "Could not detect package manager for just; install from https://just.systems" >&2
    exit 1
  fi
}

if ! have bun; then
  curl -fsSL https://bun.com/install | bash
fi
if ! have just; then
  install_just
fi

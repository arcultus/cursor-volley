# Check (or install) the tools needed to develop cursor-volley on Windows.
#
# Usage:
#   scripts/powershell/setup.ps1           # check only, exit 1 if anything is missing
#   scripts/powershell/setup.ps1 -Install  # install missing tools with winget
param(
    [switch]$Install
)
$ErrorActionPreference = 'Stop'

$missing = @()
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    $missing += 'bun (runtime, bundler, linter, formatter, type checker, test runner)'
}
if (-not (Get-Command just -ErrorAction SilentlyContinue)) {
    $missing += 'just (task runner)'
}

if ($missing.Count -eq 0) {
    Write-Host "All tools installed: bun ($(bun --version)), just ($(just --version))"
    exit 0
}

Write-Host 'Missing tools:'
foreach ($item in $missing) {
    Write-Host "  - $item"
}

if (-not $Install) {
    Write-Host 'Re-run with -Install to install missing tools.'
    exit 1
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw 'winget not found. Install bun from https://bun.com and just from https://just.systems.'
}

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    winget install --id Oven-sh.Bun --exact --accept-source-agreements --accept-package-agreements
}
if (-not (Get-Command just -ErrorAction SilentlyContinue)) {
    winget install --id Casey.Just --exact --accept-source-agreements --accept-package-agreements
}

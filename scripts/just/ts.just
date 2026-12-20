# Format the whole repo
[group('ts')]
fmt: scripts-fmt
    bun fmt

# Check formatting, lint, and type-check
[group('ts')]
lint: scripts-lint
    bun install --frozen-lockfile --silent
    bun fmt --check
    bun lint --max-warnings=0
    bun check

# Run every test
[group('ts')]
test: scripts-test
    bun test src

# Build standalone single-file dist/index.html
[group('ts')]
build:
    bun scripts/ts/src/build/singlefile.ts

# Everything CI runs
[group('ts')]
ci: lint test

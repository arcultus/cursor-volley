# cursor-volley

A minimal 2D mouse-swing volleyball game with no characters and no hit limit. Hover under the ball to cushion it, whip your mouse to spike, and play solo against a prediction-based bot.

## Play

Build the standalone single-file page and open `dist/index.html` in any browser:

```bash
just build
```

- **Mouse / Touch** — move and swing on the left side of the net.
- **Space / Enter** — start, resume, or rematch.
- **P / Esc** — pause · **R** — restart · **M** — mute sound.

## Rules

- **Unlimited touches** — hit the ball as many times as you want on your side.
- **Ground touch scores** — first to 11, win by 2.
- **Three bot tiers** — Easy, Normal, and Hard share the exact same physics and net limits as your cursor ring.

## Development

Requires [Bun](https://bun.com) `1.5.0` and [just](https://just.systems). Run `scripts/bash/setup.sh` (or `scripts/powershell/setup.ps1` on Windows) to check what's missing; pass `--install` (`-Install`) to install via your package manager.

```bash
bun install
just fmt && just ci   # format, lint, type-check, and run unit tests
just build            # bundle into standalone dist/index.html
```

## License

[Apache 2.0](LICENSE) — Copyright 2026 arcultus.

#!/bin/sh
# Run the Orca CLI with the given arguments, resolved the way D19 and AGENTS.md say:
# `$ORCA_CLI_COMMAND` if it is set, then `~/.local/bin/orca-ide`, then `orca-ide` on
# PATH. Never a bare `orca`: on Linux that is the screen reader.
if [ -n "${ORCA_CLI_COMMAND:-}" ]; then
  exec "$ORCA_CLI_COMMAND" "$@"
fi
# `-f` matters as much as `-x`: `-x` answers true for a directory, and the Node
# resolver in src/shared/cli.ts refuses one too, so both steps must see a file.
if [ -n "${HOME:-}" ] && [ -f "$HOME/.local/bin/orca-ide" ] && [ -x "$HOME/.local/bin/orca-ide" ]; then
  exec "$HOME/.local/bin/orca-ide" "$@"
fi
exec orca-ide "$@"

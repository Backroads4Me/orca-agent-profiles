#!/bin/sh
# Run the Orca CLI with the given arguments, resolved the way D19 and AGENTS.md say:
# `$ORCA_CLI_COMMAND` if it is set, then `~/.local/bin/orca-ide`, then `orca-ide` on
# PATH. Never a bare `orca`: on Linux that is the screen reader.
if [ -n "${ORCA_CLI_COMMAND:-}" ]; then
  exec "$ORCA_CLI_COMMAND" "$@"
fi
if [ -n "${HOME:-}" ] && [ -x "$HOME/.local/bin/orca-ide" ]; then
  exec "$HOME/.local/bin/orca-ide" "$@"
fi
exec orca-ide "$@"

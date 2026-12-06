#!/bin/sh
# Run the Orca CLI with the given arguments, resolved the way D19 and AGENTS.md say:
# `$ORCA_CLI_COMMAND` if it is set, then `~/.local/bin/orca-ide`, then `orca-ide` on
# PATH. Never a bare `orca`: on Linux that is the screen reader. Every argument is
# forwarded whole: "$@" stays quoted at each exec.
if [ -n "${ORCA_CLI_COMMAND:-}" ]; then
  # A named command is a path. `exec` would search PATH for a bare name while the
  # Node resolver in src/shared/cli.ts would look in the working directory, so both
  # refuse one instead of disagreeing.
  case "$ORCA_CLI_COMMAND" in
    */*) exec "$ORCA_CLI_COMMAND" "$@" ;;
    *) echo "orca-cli.sh: ORCA_CLI_COMMAND must name the CLI by path, not a bare name: $ORCA_CLI_COMMAND" >&2; exit 127 ;;
  esac
fi
# `-f` matters as much as `-x`: `-x` answers true for a directory, and the Node
# resolver in src/shared/cli.ts refuses one too, so both steps must see a file.
if [ -n "${HOME:-}" ] && [ -f "$HOME/.local/bin/orca-ide" ] && [ -x "$HOME/.local/bin/orca-ide" ]; then
  exec "$HOME/.local/bin/orca-ide" "$@"
fi
exec orca-ide "$@"

# Orca Agent Profiles

An Orca plugin for defining agent profiles and teams: named members with
instructions, when to use them, agent, model and effort, plus a configurable
lead. A lead agent reads the profiles to choose and launch workers. Teams are
stored as `*.team.json` files that can be shared, imported and changed.

## What loads it

Orca loads the plugin from `orca-plugin.json` at the repository root. It is a
`trusted-worker` plugin: `main` names `dist/worker.mjs`, one components panel,
one `*.team.json` custom editor, one status bar item and one MCP server are all
declared there, and the plugin asks for `workspace:read`, `workspace:write`,
`notifications:show` and `storage:own`.

`dist/` is generated and gitignored, and the host checks every file the manifest
names, so a build must run before the plugin is validated or checked.

The MCP server is launched by `node -e` with a bootstrap that resolves the plugin's stable copy under
the Orca scripts folder in the user's home, because Orca launches a contributed server with the
agent's working directory rather than the plugin's folder. `src/shared/paths.ts` is the single source
of that location, and a test fails when the manifest's bootstrap names a different one. See D28 in
`docs/decisions.md`.

## Order of commands

```text
npm ci          # or npm install; installs the four pinned devDependencies
npm run setup   # orca-ide plugin types .: writes .orca/types/, which tsconfig extends
npm run build   # node build.mjs: emits dist/worker.mjs, dist/panel.mjs,
                # dist/team-editor.html and dist/mcp-server.mjs
npx tsc -p .    # typecheck: strict, noEmit
npm test        # orca-ide plugin test .: every *.test.ts under node:test
npm run validate   # orca-ide plugin validate . --json
```

`npm run setup` must run once per clone: `tsconfig.json` extends
`.orca/types/tsconfig.json`, which only that command writes.

`plugin validate` runs the host's strict manifest checks, offline, and never runs plugin code. A
valid `trusted-worker` plugin exits `0` and its result reports `needsApproval: true` together with
everything approval would grant: the plugin runs code, so loading it needs the owner's decision.
Exit `2`, `plugin_invalid`, is the failure to fix. Approval is what exits `3`
(`approval_required`), and it belongs to the commands that load a plugin, which an agent never
runs: approving is the owner's act, and `--approve` is never passed on their behalf.

`npm run setup`, `npm test` and `npm run validate` run the Orca executable through
`dev/orca-cli.sh`, which resolves it as `$ORCA_CLI_COMMAND` if it is set, then
`~/.local/bin/orca-ide`, where Orca installs it on Linux, then `orca-ide` on `PATH`. Never a bare
`orca`: on Linux that is the screen reader. `tests/orca-cli.test.ts` runs each step against fakes.

## No host, home path or model id in a committed file

The plugin is meant to be published, so nothing a user clones may identify the
machine it was written on. No committed file names a bot, a path under a home
directory, a host name, a model id, or a secret of any shape.

`tests/privacy.test.ts` enforces this over every file the repository would ship: each tracked file,
plus every untracked file git does not ignore, so a violation cannot hide in a file nobody has added
yet, or in a file type the gate has never heard of - the stylesheet, a shell script, a patch. Files
are skipped on their bytes, a NUL meaning binary, never on their extension. Two lists drive it: a
committed list of generic shapes, and host facts derived at run time from the environment and from
the model values in the generated `local/*.team.json`, which are read from disk because git ignores
that folder and so cannot list it. Deriving them at run time is what keeps the gate itself from
becoming the one committed file that names a host. A name split across lines, joined from adjacent
literals, or spelled with either slash is found by scanning normalised text as well as raw lines.
`AGENTS.md`, the repository's own rules text, is the single path exempt from the identity rules
because it quotes those words in order to forbid them; the test pins that exemption to one entry, and
no file is exempt from the secret shapes.

Your own team file belongs in `local/`, which is ignored.

## Status

The manifest, the build and the privacy gate are in place; the panel, the
editor, the schema, the MCP tools and the installer are the slices that follow.
`docs/decisions.md` records the settled design decisions behind the layout and
the rules above.

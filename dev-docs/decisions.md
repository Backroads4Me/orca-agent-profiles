# Decisions

These are the settled choices behind the repository. Two sources bind them:

- the specification that `AGENTS.md` names as this repository's authority, cited as `brief N`;
- the architect design and the coordinator's accepted amendments to it, cited as `amendment N`.

Where an amendment overrides the design, the amendment is what this file records.

`Status: accepted, amendment N` marks an entry an accepted amendment settles. `Status: proposed`
marks an entry the amendments did not reach: it is the working design, not yet confirmed.

The amendments that belong to later slices land with those slices, as their code is written.

## Manifest and build

**D1 - no `publisher`, id `agent-profiles`.**
The authoring guide's manifest reference says `publisher` is deprecated and "leave it out", and
Orca derives the install identity as `<publisher>.<id>` from the repository owner, or `local` for a
folder install. A manifest value is ignored for catalog and Git installs and must equal the owner
if kept. Keeping it out of the manifest leaves the repository owner as the single source of the
identity. Whether the owner's own handle is used as that repository owner stays an open choice for
the owner, and it contradicts the plain reading of the overnight request, so it is flagged.
Status: proposed.

**D2 - `engines.orca` is `">=1.4.276"`.**
`engines.orca` must cover the newest `Since` of any field used. The newest here is
`contributes.mcpServers` at 1.4.276 (D28 keeps that contribution, so it stays the newest);
`statusBarItems` is 1.4.248, `ui: "components"` is 1.4.246, `customEditors` is 1.4.245. It is not
`">=1.4.286"`: that is the version installed here, not the oldest version the plugin runs on.
Status: proposed.

**D3 - `execution: "trusted-worker"`, `pluginApi: 1`.**
`main`, `panels` and `statusBarItems` all require the trusted-worker profile. `pluginApi` is
refused on `data` and `declarative` plugins and defaults to 1; naming it states the API major the
plugin targets.
Status: proposed.

**D4 - capabilities are `workspace:read`, `workspace:write`, `notifications:show`, `storage:own`.**
Every capability is a line the owner must read before approving, so the set is the smallest that
still does the job. No `agent:launch`: launches go through `orca-ide orchestration worker-start`.
No `terminal:*`, no `secrets:own`, no `settings:own`.
Status: proposed.

**D5 - bundle with esbuild into `dist/`, which stays gitignored; four targets.**
`dist/worker.mjs` (node/esm), `dist/mcp-server.mjs` (node/esm, nothing external), `dist/panel.mjs`
(browser/esm with `orca` and `orca/*` external) and `dist/team-editor.html` (an IIFE with its
stylesheet inlined from `src/editor/team-editor.css`, so the frame is one file and needs no network).
A missing stylesheet or a second bundle output fails the build rather than shipping an unstyled frame.
Committing bundles is rejected: it doubles the review surface and would place generated text inside
a file the privacy gate then has to scan. The consequence is recorded in the README: validate and
check require a build first.
Status: proposed.

**D6 - four devDependencies, each pinned exactly; nothing else.**
`typescript` 5.9.3, `@types/node` 24.19.4 pinned to the Node on this machine, `esbuild` 0.28.2 for
the build, and `zod` 4.6.7. `package-lock.json` is committed so a reviewer reviews a pinned
dependency tree. `npm install` records the tree once; a fifth dependency needs its own decision.
Vendoring zod's published tree is rejected (840 files, 8.4 MB, and split `.d.ts` files the guide
warns "rarely resolve once copied"), and hand-rolling a validator is rejected because brief 336
names zod and wants one shared schema.
Status: proposed.

**D7 - tests run under `orca-ide plugin test .` with `node:test`; no test framework is installed.**
The host runner takes every `*.test.ts(x)`, skipping `dist`, `node_modules` and dot-folders, and
resolves `orca` and `orca/testing` to what this Orca ships, so a panel or worker test exercises the
real runtime at zero dependency. Vitest is rejected for the same reason.
Status: proposed.

**D8 - types come from `orca-ide plugin types .`; `tsconfig.json` extends `./.orca/types/tsconfig.json`.**
Hand-declared ambient `orca` types drift from what the host ships. The consequence is in the README:
`npm run setup` must run once per clone before `npx tsc -p .` can resolve.
Status: proposed.

**D29 - the editor frame is authored as `.ts`, not `.tsx`.**
The frame is built as one IIFE with its stylesheet inlined, and an IIFE has no module loader, so a
JSX file compiled against `jsxImportSource: "orca"` would emit an `import` of a package that is not
on `node_modules` and the bundle would fail to resolve. `tsconfig.json` keeps those JSX settings
because the panel is a real ES module and needs them. So the frame is written against the global
`orca` frame API and the DOM, and slice S9 decides its JSX question deliberately - an explicit
`jsxFactory` and `jsxFragment` for the frame's own render helpers, or an `orca` external with a
global shim - rather than discovering it when a `.tsx` file stops building.
Status: proposed.

**D35 - the shared path module is browser-safe and `paths-node.ts` is the Node half.**
`build.mjs` bundles the components panel and the custom editor for `platform: browser`, so one `node:` import in a module they can reach breaks both bundles while the worker
build keeps passing and the break surfaces late. `src/shared/paths.ts` imports nothing and holds the constants and the pure functions over the roots it is handed;
`src/shared/paths-node.ts` imports `node:os` and `node:path` for the real home directory, the default roots, and the `APS_TESTING` tripwire that refuses a resolved path
under the real `~/.orca`, the appimage cache or the Electron profile directory. `tests/paths.test.ts` does not scan for a Node import, it runs the build: it bundles
every browser-reachable shared module in each of the two shapes, with the options from `dev/browser-targets.ts` that `build.mjs` itself builds with, and asserts the Node
half really does import `node:os` and `node:path`, so neither half of the guard can pass by checking nothing.
Status: proposed.

**D37 - the schema names the zod package by a relative path, because the host's loader refuses a bare one.**
The S2 slice brief has `src/shared/schema.ts` import zod bare. Orca cannot load it that way: `orca-ide plugin test .` imports every
plugin file through the host's resolver, which keeps `orca`, `orca/*` and URL specifiers, rewrites relative ones, and refuses anything
else - `cannot import "zod": plugins load without a bundler, so only "orca" and relative files can be imported`. The exemption is
narrow: the resolver checks the file doing the importing, so a `*.test.*` file may bare-import and a module beside it may not. The
reference plugin this repository takes its patterns from never meets the rule because it runs its tests under vitest.
So `src/shared/schema.ts` imports the pinned package as `../../node_modules/zod/index.js`, which is the relative form the host's own
message asks for, and `build.mjs` keeps resolving that line through esbuild so the four shipped bundles inline zod and name no
install layout at run time. `tests/paths.test.ts` builds the shared modules for the browser in both shapes and
`tests/schema.test.ts` asserts that one path still resolves, so neither assumption can rot quietly.
Vendoring zod's published tree stays rejected for D6's reasons; adding a test framework to dodge the rule would contradict D7.
The same rule fixes a ceiling S8 has to design against. Bundling the whole of `src/shared` with zod 4.6.7
for `platform: browser` measures 754,914 bytes in the panel's shape and 794,492 in the editor's;
`APS_SIZE_REPORT=1 npm test` prints both from `tests/paths.test.ts` itself, so the figures come off the
build instead of being carried along by hand. Both figures belong to the sources rather than to the
checkout: `dev/browser-targets.ts` gives every bundle an `absWorkingDir` of the repository root and
`preserveSymlinks`, because esbuild measures the `// src/shared/paths.ts` comment it writes above each
inlined file from that directory, and a `node_modules` that links out of the tree otherwise puts the
linked folder's real path into every one of them. `tests/paths.test.ts` bundles each shape again from
another working directory and requires the same bytes, with no path comment reaching outside the tree,
so a figure that belonged to a location rather than to the code fails the suite. Those two measure the
shared modules in each build shape,
not a shipped file: they move when `src/shared` moves and stand still when a frame's own code is
deleted. What the host loads for the editor is measured separately, at 768,527 bytes, read off
`dist/team-editor.html` itself after a freshness check and printed by the same run from the frame's own
test. A test compares each of these figures with a fresh measurement rather than trusting the copy here:
the three figures exactly, because none of them measures something that jitters. The two shapes are the
shared modules bundled from the sources, and the frame is esbuild output with nothing host-specific in
it, which is why `dist/team-editor.html` came back with the same sha256 (`706f4e0235ae519f5a8fb75a83f4aa57af116d1366c2852e36ed207ac5563361`) and the same 768,527 bytes
across three clean rebuilds of one commit. A figure that differs by a single byte fails the suite, so an
editor change moves the prose figure in the same commit. The two shapes differ because the
panel keeps `orca` external and the frame keeps nothing external, which is also why a shared module that
imported `orca` would build for one and fail the other. The host is not what binds either shape. Orca
1.4.286's artifact validation gives a panel entry and a custom editor entry 10 MiB each: in
`out/main/chunks/plugin-artifact-validation-CYBqOn6y.js`, `var z=10485760` is declared and both entries are
measured against it, at `J(\`panel "${e.id}" entry\`, e.entry, z)` and at
`J(\`custom editor "${e.id}" entry\`, e.entry, z)`. That chunk carries `1048576` twice as well, which is how
the two figures get confused, but neither use is an entry limit: `f=1048576` guards
`J(\`syntax "${e.id}" grammar\`, e.path, f)`, and `B=1048576` is passed to no asset check at all. The plugin
holds both browser shapes to 1 MiB of its own, so the payload is noticed the day it grows rather than when
it is huge. Roughly 75% of that budget goes on one import, so S8 keeps each shipped file under it by
minifying, by building against `zod/v4-mini`, or by keeping the schema out of the panel's bundle;
`tests/paths.test.ts` asserts that ceiling in both shapes with the options the build really uses, so the
size is measured by a gate and not by guesswork.
The relative path holds only under amendment 52's duty, and `tests/schema.test.ts` fails if any
part of it changes: zod pinned exactly with no range, the committed lockfile pinning the same
version, the installed package at that version, zod's own exports map resolving a bare import to
the `index.js` the schema names, and the schema sitting two folders below the root.
Status: accepted, amendment 52. The slice brief says "import it bare"; the host makes that impossible.

**D47 - the Node floor is `>=22.18.0`, and non-erasable TypeScript fails the compile.**
The test suite runs the TypeScript sources directly under Node's type stripping, which is unflagged
only from 22.18.0 and 23.6.0; below the floor a run dies with `ERR_UNKNOWN_FILE_EXTENSION` naming
the imported `.ts` file, an error no one would connect to the Node version. `engines.node` states
the version that runs the suite, so the mismatch is a refused install rather than a mystery.
`tsconfig.json` sets `erasableSyntaxOnly`, so `enum`, parameter properties and namespaces - the
constructs stripping cannot erase - are refused by `npx tsc -p .` instead of surfacing at test time.
Status: accepted, amendment 56.
## Schema and validation

**D9 - validation is two layers, and unverified blocks the destructive paths.**
Structure rules always run. Host rules run only when host facts are injected; without them a rule
is reported as unverified rather than as a pass, which is what lets a starter team with deliberately
blank agents validate. Unverified blocks Import and Install, with the message
`could not check on this host: <reason>`; it stays non-blocking only for read-only consumers, the
MCP server, `tools/check-teams.ts` and live editor status. The host-facts interface carries a
per-agent model listing with three states, `listed(models)`, `unlistable` (never refuse) and
`failed(reason)` to unverified, because an installed-agent list alone cannot express "this agent
does not list its models". Host rules cover `lead.agent`, `members.i.fallback.*` and
`fallbacks.i.*` as well as a member's own `agent`, `model` and `effort`. `agent` accepts `""`
structurally so a shipped starter validates, and an empty agent is an issue at `members.i.agent`
for Import and Install whether or not host facts are present.
Status: accepted, amendments 2, 3, 4 and 5. Amendment 6 is a **DEVIATION** from brief 9 ("Save
refuses"): save refuses structure issues only, and host problems and an unset agent show as member
status instead. It is on the owner's list for blessing; it is implemented, not dropped.

**D10 - the panel, the editor, the worker and the MCP server all import the one schema module.**
The panel could call the worker instead; importing directly is fewer moving parts and guarantees the
surfaces cannot disagree about what a valid team is.
Status: proposed.

**D11 - a placeholder `whenToUse` is a fixed word set plus a 12-character floor.**
Brief 337-345 requires refusing empty or placeholder `whenToUse` without defining either. The set is
tbd, todo, n/a, none, fixme, xxx, a question mark, and angle-bracket or brace placeholders; both
checks report at `members.i.whenToUse`.
Status: proposed.

**D12 - member names are unique across the members and the lead.**
Brief 337 says only "unique in the team". A member sharing the lead's name is ambiguous to a small
local lead model, so the lead is inside the unique set.
Status: proposed.

**D30 - the validator returns one result, and the gate decides what to refuse.**
`validateTeam` answers with `issues` - each carrying the layer it came from, `structure`, `host` or
`incomplete` (D42) - and `unverified`, each carrying the rule, the reason and the line a surface shows.
It also returns `data`, the parsed team, so a surface binds itself to what the schema produced rather
than re-parsing with `teamFileSchema.safeParse` and meeting a different path shape and the skipped
`superRefine` of D31. `gateIssues(result, gate)` is where the surfaces differ: `save` takes structure
issues alone, `import` and `install` take everything. A surface never filters the arrays itself, so the
refusal an owner sees cannot depend on which file asked for it.
Status: accepted, amendments 2, 5, 6 and 54.

**D31 - the structure rules are a function the validator calls, not only a zod refinement.**
zod 4.6.7 reports an unrecognized key and a rule violation in the same object together, but a failing field skips that object's whole `superRefine`.
`tests/schema.test.ts` pins both halves. `validateTeam` therefore parses the shape and then runs `structureRules` over the value it was given, with guards for whatever the
shape parse could not read, so what a caller sees never depends on which way zod chose. The exported schema attaches the same function for a caller holding a parsed team.
Status: accepted, amendment 9.

**D32 - a lead's `whenToUse` is a key that can hold no value.**
Brief 39-40 refuses it and the design reports it at `lead.whenToUse`. A `.strict()` object would report it as an unrecognized key, which is the right path with the wrong
sentence, so the lead's shape names the key as `z.never()` carrying the reason: present at all it reports at `lead.whenToUse`, and TypeScript refuses to set it.
Status: proposed.

**D33 - an empty `folders` list does not contradict `writes: false`.**
Brief 338 refuses `folders` on a member that writes nothing. An empty list names no path, so it contradicts nothing, and treating it as a violation would make every
read-only member invalid the moment a form wrote the key. A list that names paths on such a member reports at `members.i.folders`.
Status: proposed.

**D34 - the host layer checks every agent, and no lead model.**
Amendment 4 puts `lead.agent`, `members.i.fallback.*` and `fallbacks.i.*` beside a member's own triple, so each is a slot the host answers. The lead's `model` is not a slot:
brief 93-99 has the plugin never set or confirm what a bot chat runs on, so an intended model is neither refused nor left unverified. A member with `enabled: false` is
exempt from the host layer, because brief 152-153 settles an unresolved profile by remapping it or disabling it; `checkDisabledMembers` turns those checks back on for a surface
that wants them. Structure rules run on every member whatever `enabled` says.
Status: accepted, amendments 3, 4 and 5.

**D39 - a model that takes no effort answers with an empty list, and `"unknown"` stays the silence.**
`effortsFor` has two ways of saying something about efforts and they must not collapse into each other.
`[]` is the agent's own answer that this model accepts no effort at all: it rules the value out, so an
`effort` there is a host issue naming the model. `"unknown"` is nobody having said anything: it is
`unverified`, which blocks Import and Install and nothing else. Slice S4's probe returns `[]` only where
the agent itself reports no effort levels for that model, and `"unknown"` for a model it has nothing to
say about; `tests/schema.test.ts` pins the difference, and that the refusal reads `accepts no effort
levels` rather than ending on an empty list, which reads as a formatting bug to whoever has to act on it.
Status: accepted, amendment 57. S4 implements the probe against this.

**D46 - the sources keep the three listing states apart, and a failed gather is not an empty install.**
`src/shared/model-sources.ts` answers D9's three states from the host commands. Only an agent that
lists nothing at all is `unlistable`, and that is `claude` alone; a missing binary, a non-zero exit
and unparseable output each answer `failed` with the reason, and a model nothing has said anything
about answers `"unknown"` per D39. `agy models` puts its progress line on stderr when
stdout is not a TTY and on stdout when it is, and its entries arrive as `id<TAB>label`
on stdout either way; the parser reads stdout only and skips the progress line wherever
it appears, so an empty or broken `agy models` is a failure, never a silence. Efforts
follow D51. Every host command, the Orca CLI's included, runs through one runner with a
timeout (`HOST_COMMAND_TIMEOUT_MS`, 15 seconds) so a hung `agy models` cannot stall the
plugin worker, and a failed answer carries the command's trimmed stderr, because "not
signed in" is the line an owner can act on and an exit code is not. The gather of
installed agents carries a reason when that list itself fails, because an empty
`installedAgents` would read as "nothing is installed" and turn a broken CLI into refusals
on every member instead of unverified host checks. The `claude` source lists without
shelling out (`unlistable`); its efforts are asked of `claude --help` per D51. Parsing the
`--model` alias examples `claude --help` prints, as labelled suggestions, belongs to S10
(amendment 24); S4 ships no alias list.
Status: accepted, amendments 24, 57 and 60.

**D51 - every effort list is what a binary said when asked; no effort vocabulary is a constant.**
A list of efforts is an assertion about a model, and a wrong one refuses a valid effort and blocks
Import and Install, so the plugin offers only lists a binary printed at run time (amendment 60).
`pi` efforts come from the `--thinking` line of `pi --help`, for a model the table marks as
thinking. An antigravity model's efforts are the `-low`, `-medium`, `-high` and `-xhigh` suffixes
its listed ids carry (brief 299-301); a bare id listed among suffixed ones answers `"unknown"`,
because the listing encodes efforts as suffixes and gave it none. When no listed id carries a
suffix at all, the `--effort` levels `agy --help` prints answer, asked once. `claude` efforts are
the `--effort` levels `claude --help` prints, asked once; listing never runs it. `parseEffortNames`
reads the parenthesised list on the `--effort` line or its continuation line, pipe-separated as
`agy` prints it or comma-separated as `claude` does (spike 3b). Help that names no list, or a help
command that fails, answers `"unknown"` per D39, never a list and never `[]`.
Status: accepted, amendments 57 and 60.

**D40 - `lead.bot` is a slug, and `team.name` has to survive being slugged.**
`lead.bot` selects a bot folder, so it is confined to `LEAD_BOT_PATTERN`: lowercase letters, digits and
hyphens, starting with a letter or digit, at most 64 characters, which is what a folder name holds on
every platform Orca runs on. `team.name` is free text, but the installed file is named after the team and
an imported file chooses that name, so a name with nothing to slug would install as a file called
`.team.json`; the structure rule refuses it at `team.name`. A blank name is the shape's to refuse at that
same path, so the rule stays quiet on it rather than giving a form two lines for one box.
Status: accepted, amendment 7.

**D41 - `schemaVersion` is a positive integer, and this build reads exactly one.**
The field is `z.number().int().positive()`; `CURRENT_SCHEMA_VERSION` is 1, which is what the plugin writes
and the newest it reads. Any other value is a structure issue at `schemaVersion` saying it was written by a
newer plugin, which is the only reading available while 1 is also the floor. The branch for a version older
than anything this build reads is unreachable today - the guard needs a positive integer, so none exists
below 1 - and it is kept, commented, for the release that introduces v2 rather than deleted or tested
against a value the schema will not accept. Nothing migrates a file in place: a newer team is refused and
left on disk.
Status: accepted, amendment 8.

**D42 - an agent nobody chose is its own kind of report, not a question for the host.**
An empty `agent` belongs in neither of the two arrays it was first reported in. That array means "this
machine could not answer", so a form printed `could not check on this host` beside a box the owner had left
empty, and one member with no agent, a model and an effort took three lines to say it. `incomplete` is the
third layer: the file is well-formed and the choice is simply unmade. Save never refuses it, which is what
D9's amendment 6 needs a shipped starter to survive. Import and Install always do, with host facts or
without them, because a profile with no agent cannot run anywhere. A slot whose agent is blank or names an
agent that is not installed gets exactly one entry, at `<slot>.agent`, and its `model` and `effort` get
none: the agent is the thing that is wrong, and a question about a model has no subject. Three entries per
slot stay in `unverified` only where the host was never asked at all, which is the case amendment 2 keeps
non-blocking for a read-only consumer. `tests/schema.test.ts` and `tests/presets.test.ts` pin both halves,
and `tools/check-teams.ts` counts an unchosen value on its own column so the starter's six blanks stay
visible without failing the check.
Status: accepted, amendments 5 and 55.

**D52 - callers gate on `gateBlocked`, never on whether `data` came back.**
`validateTeam` returns `data` whenever the shape parsed (D30, amendment 54), and that includes a
team with structure, host or incomplete violations. So the presence of `data` says the file is a
team, not that it may be saved, imported or installed: that question is the gate's, and a surface
asks `gateBlocked(result, gate)` for it. The strings in `data` are the author's, untrimmed, so
matching a member name, an agent id, a model id, an effort or a `fallbacks[].for[]` entry means
trimming and case-folding where appropriate: `src/shared/slots.ts` (`slotValue`, `slotListed`) is
the single shared helper for `agent` (trimmed, lower case), `model` and `effort` (trimmed) across
`checkSlot`, `launchFlags`, `launchArgv`, `workerStartArgv` and `gatherHostFacts`, and the scrubber
scans and digests strings as written (D45, D49). `tests/schema.test.ts` pins `data` present beside
a refusing gate for a host failure and an unchosen agent, an untrimmed name coming back untrimmed,
and padded slot values validating cleanly; `tests/flags.test.ts` and `tests/model-sources.test.ts`
pin the trimmed, folded lookups.
Status: accepted, amendments 58 and 75.

**D53 - team files stay strict: an unknown key is a structure error, and the refusal is what ships.**
Every object in the schema is `.strict()`, the way Orca refuses an unknown manifest key, so a
mistyped field arrives as an error addressed at that key instead of a field silently ignored. A
team file carrying a key this version does not know is refused rather than tidied. `loadTeamFile`
returns not-ok with `${path}: ${message}` naming the key (`src/worker/teams.ts:loadTeamFile`); the panel
draws that line in place of a team. The worker answers the file's state rather than its fields: a
refused file arrives at the panel as a `TeamAnswer` in the `refused` state, carrying the path and
the line, and `bodySlot` renders that state as a refusal, with nothing else on the screen claiming
the file was read (`src/panel/panel.tsx`, `src/shared/protocol.ts`);
and `setMemberEnabled` refuses to write such a file for that reason, its bytes left untouched
(`src/worker/main.ts`). `tests/schema.test.ts`, `tests/worker.test.ts` and `tests/panel.test.ts`
hold those three halves. The text-preserving save - the file is edited as its own text rather than
as the validator's normalised team - is what makes a refusal cost no rewrite: a refused save
writes nothing, so the file keeps the bytes the person wrote. Past that refusal the write is a
rename, which is the boundary `SAVE_GUARANTEE` in `src/worker/save-contract.ts` states for every
team-file write, this one included. The escape is to delete the unknown field
or to update the schema, and that cost is taken knowingly: a key this version cannot name is more
likely a typo than a gift from a newer version, and a team the lead runs on a guess is worse than
a team that says what it does not understand. What the custom editor does with such a file belongs
to slice S9 and is recorded there; this entry claims only the three halves named above.
Status: accepted, the owner's decision of 2026-12-07 ("ship strict as is").

## MCP server and stable copy

**D13 - the MCP server is one bundled file with zod inlined.**
That satisfies brief 227, "one dependency-free Node file, no install step", and brief 336, "one
schema shared by the editor, the MCP server and import", which a literal reading keeps apart. Its
own imports are node: builtins only.
Status: proposed.

**D14 - the stable copy root is `os.homedir()/.orca/scripts/agent-profiles/`.**
Not `$ORCA_USER_DATA_PATH`: the plugin host forks with that variable set to Orca's Electron profile
directory, so it points at application state, not at the Orca data folder. `HOME` is in the worker
env allowlist, so `os.homedir()` resolves. The directory is not the install identity, so a
registered bot tool call survives a publisher or version change.
Status: accepted, amendment 25.

**D15 - one real team file, reached by the readers in different ways.**
Registration is per bot and passes `--team <absolute installed team file>`, because a single shared
sibling file would give a second lead bot the first team and would let the MCP server and the
skill's `jq` fallback disagree between an edit and the next Install. The sibling `team.json` stays
only for the contributed worker server, where it is a symlink to the canonical file with a
byte-equal copy as the fallback and a status problem when the two diverge.
Status: accepted, amendment 28.

**D16 - `list_profiles` never returns agent, model, effort or instructions.**
A single tool returning notes and launch settings leaves the choice to the model; splitting the read in two is what keeps the
lead's choice guidance-led, and it is the only defence against model-led selection. `get_profile`
takes the chosen name and returns the launch settings.
Status: proposed.

**D28 - the contributed MCP server is launched by a bootstrap that resolves the stable copy.**
Orca launches `contributes.mcpServers` with the agent's working directory, not the plugin folder, so
`args: ["dist/mcp-server.mjs"]` would resolve against wherever the agent happens to be standing and
the server would never start. Dropping the contribution and relying on per-bot `bot tools add`
(amendment 28) was considered and rejected: the brief's third MCP path is the contributed one, and it
is what makes the plugin's tools visible under Settings -> MCP servers. So the manifest runs
`node --input-type=module -e <bootstrap>`, and the bootstrap resolves
`os.homedir()/.orca/scripts/agent-profiles/mcp-server.mjs` - the stable copy of D14, absolute and
independent of the launch directory - imports it and calls `main()`. `src/shared/paths.ts` is the
single source of that location; the manifest cannot import code, so it spells the same segments out
and a test fails when the two disagree. The server module exports `main()` and runs it only when it
is the process entry, comparing real paths so a launch through a symlinked folder still counts, and
importing it does not take over stdin.
`tests/mcp-server.test.ts` launches exactly what the manifest says, with `HOME` pointed at a temp
folder holding the stable copy and the working directory at another temp folder with no build in
it, and asserts `initialize` and `tools/list` are answered; it does the same for the direct
`node <stable copy>` launch a per-bot registration uses, and with no stable copy the bootstrap exits
non-zero instead of hanging. Slice S6 installs that copy and owns what is in it (D38); until it
does, this server contributes no tools and says so.
Status: proposed.

**D38 - the stable copy and its ownership header are S6's; the server's tools and team-file resolution are S7's.**
Ownership of the installed file is settled so that exactly one module ever writes it. `src/worker/mcp-copy.ts`,
which slice S6 adds, installs the stable copy, stamps the amendment 26 ownership header, and enforces that
header with the `>=` version check: the file the manifest's bootstrap launches carries its provenance from
the moment it exists, and nothing else writes it. `src/mcp-server/server.ts` reads. It answers `initialize`
and `tools/list` from the tool table it is handed, and slice S7 fills that table with `list_profiles` and
`get_profile` and resolves the team file inside the server; it never installs the stable copy and never
writes the header. The table is empty today, so the contributed server starts, answers, contributes no
tools and says so plainly. The split is what keeps a server that only reads apart from one that also owns
an installed file on disk.
Status: accepted, round-1 review.

**D36 - the one fs-writer rule covers `src/**`.**
Amendment 42's rule is about the code Orca loads into the plugin host: exactly one module under `src/**` may import the fs write APIs, so the fs spy in the plugin-check
test means "zero writes". `dev/**`, `tests/**` and `tools/**` are never loaded by the host and write what they must: `dev/fake-cli.ts` writes the stand-in executables,
`tests/mcp-server.test.ts` writes an installed server, and `tools/check-teams.ts` reads the team files it checks. `dev/fixtures.ts` says so in its header rather than
claiming to be the only writer. The assertion over `src/**` lands with S6, the slice that adds the activation guard that makes mounting the worker safe.
Status: accepted, amendment 50.

**D58 - the ownership header's markers, its comment form and its place in the leading bytes are all pinned, because the header is read by a rule and not by a parser.**
An installed file says whose it is through `readOwnership` and `readMarkdownOwnership`, and
neither one parses. Each finds `HEADER_START` and `HEADER_END` by `indexOf` in the file's
first `HEADER_SCAN_BYTES` bytes and then reads the fields with a regex that asks each line to
open with that artifact's comment token: `//` in a bundle, which is also what keeps the header
inert to `node`, and `<!-- -->` in a `SKILL.md`, which is the form Markdown renders as
nothing. Three properties of the header therefore decide whether a copy on an owner's machine
is still ours to replace, and a test pins each. Its marker literals are pinned in
`tests/mcp-copy.test.ts` beside the installed copy. Its comment form is pinned by the form
test there, and by the skill's own header test in `tests/skill-copy.test.ts`, each of which
hands the header back to the reader that consumes it. Its place is pinned by measuring the
header's last byte against `HEADER_SCAN_BYTES` from byte 0, with the shebang line in front of
it in a bundle and the frontmatter in front of it in a skill. What stays free is the wording
of any line the readers do not look up, such as the "do not edit" sentence, and the order the
lines come in, since the fields are collected into a map. None of the three pinned properties
may change as an edit: a deliberate change is a migration in which the readers take the old
and the new while installs write only the new, so a copy already on disk is recognised
throughout and the next install puts it in the current layout. A header no reader recognises
is not cosmetic: it answers "whose file is this?" with "not ours", and the install that could
have repaired the copy refuses to touch it.
Status: accepted, review of the shebang-at-byte-0 branch.

## Writing to disk and to the host

**D17 - export goes through `files.saveAs` from a panel control press, with no worker-side fallback
to a typed path.**
The host never lets the plugin learn the path. A worker-side write to a path the owner typed would
be a second destructive path for the same effect. The scrubber must reach zero unresolved matches
before the save opens.
Status: accepted, amendment 38.


**D45 - the scrubber and the privacy gate share the definite credential formats, and only those.**
The scrubber scans every string a team file carries, at its dotted path: `team.description`,
names, ids, the lead's and members' text, `folders`, and every fallback's `when` and `for`
(amendment 59). Brief 140-146 says what must be caught, not which fields may be skipped, and a
team file that leaves the machine carries all of them. `scrubFieldsOf` walks the value rather than
a list of known keys, walks an object that contains itself once along each path, and
`tests/scrubber.test.ts` plants a secret in every string leaf it reads from the team schema
itself, so a field added to the schema later is tested without being listed.
`src/shared/secret-rules.ts` holds the definite credential formats (amendment 62 a-c, the D50
coverage table) as `SECRET_RULES`, and the scan, `matchRules`. Both consumers run exactly that set,
as the same rule objects, over whole raw text, so a value on the line after its key is found by
both or by neither (amendment 64). `tests/scrubber.test.ts` holds P3: every shared rule object
runs in each consumer, and every rule each consumer runs is either a shared rule or one of that
consumer's own named rules, so a credential added to one consumer alone fails from that side.
`tests/scrubber-properties.test.ts` holds P5: the two return the same shared-format findings on
the same text, multiline text included.
Locator and identity rules diverge on purpose. The gate asks whether a publishable repository
identifies its developer, unattended, over files a developer can reword, and it defends against
names and paths split or concatenated on purpose, so it blocks on its identity words, the
developer's home, the bot folder, the generic account roots, URL userinfo, email and ssh targets
and IPv4, and runs its words and paths under its folds; it also skips a four-part number written
after `version`, a precision choice it can afford because it blocks only the repository's own
text. Words fold across slash spellings, backslash line continuations, string concatenation and
line breaks (`seams`); path rules fold across slash spellings, backslash line continuations and
quoted string concatenation seams (`"..." + "..."`), while keeping bare line breaks separate so a
route ending at `/` cannot merge with the next line's word. A path broken by a bare newline or
unquoted expression is outside that fold and stays clean unless a word rule catches an embedded
name. The scrubber asks whether an owner's export carries their credentials or identity, about
prose the owner cannot reword around a rule: it blocks only on the exact host facts (the owner's
home, a bot's folder, the host name and the user name), lists the generic shapes as `possible`,
and does not fold, because the owner is not hiding text from themselves and folding only invents
matches. The same text can therefore produce different locator findings in the two consumers.
The shape builders both use live in `src/shared/locators.ts`; what each builds from them is its own.
The three rule kinds are `credential`, `host-fact` (`host name`, `user name`) and `locator`
(`bot folder path`, `home directory`, generic home paths, userinfo, email/ssh targets and IPv4).
Distinct definite kinds, and `host-fact` rules against any other kind, both report when they
overlap (amendments 78 and 78a), with containment of a path rule against non-path rules decided by
its anchored root rather than how far `PATH_TAIL` reached. Within the same kind (such as
`credential` against `credential`, or overlapping path rules inside `locator`), and between
`credential` and `locator` when a `possible` match is involved, earlier rules claim first so one
path stays one class, one framed token stays one credential, a password URL stays
`url credentials` without duplicating `url userinfo` or `email or ssh target`, and generic
`possible` shapes around a credential do not add noise.
The scrubber reports field path, class, tier, count and a digest of the field text, never a
match, and refuses export until every finding is removed or accepted, which is D17's condition
(D49).
Status: accepted, amendments 62-69, 78 and 78a.

**D18 - the child env is an allowlist: `PATH`, `HOME`, `LANG`, `LC_*` and `ORCA_USER_DATA_PATH`.**
The CLI uses `ORCA_USER_DATA_PATH` to pick which Orca profile and instance to talk to, so dropping
every `ORCA_*` would break the call rather than protect it. Orca's session variables are dropped,
so a child cannot reach the running host. Child processes go through `execFile` with an argv array
and `shell: false`, so no argument is ever re-parsed by a shell.
Status: accepted, amendment 39.

**D19 - the Orca executable resolves as `$ORCA_CLI_COMMAND`, then `~/.local/bin/orca-ide` on Linux,
then `orca-ide` on `PATH`; never a bare `orca`.**
`ORCA_CLI_COMMAND` is absent from a plugin worker's environment, so the normal path lands on the
second step; the first stays for tests and direct runs. On Linux a bare `orca` is the screen reader.
A named `ORCA_CLI_COMMAND` must be a path: a bare name is refused by both resolvers, because Node
would look for it in the working directory and the shell's `exec` on `PATH`, and two resolvers
that read one value two ways are not one truth. The npm scripts resolve it the same way through
`dev/orca-cli.sh`.
Status: accepted, amendment 40.

**D43 - the Node CLI module is the single truth for resolution; `dev/orca-cli.sh` is pinned to it.**
`src/shared/cli.ts` implements D19 and is what the plugin code calls; `dev/orca-cli.sh` stays what
the npm scripts run, so neither can be deleted without breaking the other's user. A test runs both
over the same fixture trees across the whole matrix - env command, home binary, PATH binary, none,
a non-executable file and a directory at each step, an env with no `HOME`, and a bare-name env
command - and requires the same executable or the same loud failure. A second test passes ten
arguments through `dev/orca-cli.sh` at each of its three steps - one with a space, an empty one, a
glob, both quotes, a dollar sign, a tab and a newline - and requires each to arrive whole, then
runs the same arguments through `runCli` and requires the same; an unquoted `$@` at any step fails
it. Neither implementation may choose a bare `orca`, and a named `ORCA_CLI_COMMAND` that cannot run
fails there rather than falling through to the next candidate: silent fallback would point the
plugin at a different Orca than the caller named.
Status: accepted, amendment 40.

**D44 - a JSON command that went wrong names which of the four ways it went wrong.**
`runOrcaJson` distinguishes did not run (a spawn failure, which no exit code imitates), exited
non-zero (with the code), answered with non-JSON, and answered `ok: false` (with the host's own
error text). A host fact reporting `failed` carries one of these reasons, because "the host could
not answer" without the why is not a line an owner can act on; a non-JSON non-zero exit carries the
trimmed stderr too. A run with no exit code says which of three it was: it never started (the
errno), the timeout killed it (`ETIMEDOUT`), or another signal killed it (the signal, never
reported as a timeout). Resolution failure is a throw, not an envelope: it means the environment is
wrong, not that this question failed.
Status: accepted, S4 round-1 review.

**D48 - under `APS_TESTING` the CLI layer refuses the live host, and omitting a variable does not get around it.**
Loading `dev/fixtures.ts` or `dev/fake-cli.ts` sets `APS_TESTING`. Under it, `resolveOrcaCli`
refuses an env whose `HOME` is the real home before probing anything there, and neither resolution
nor `runCli` hands back or executes a program whose real path lies outside the system temp
directory, where every stand-in lives; the real `orca-ide` resolves into Orca's install folder and
is refused the same way. `runCli` resolves a bare name through the given env's `PATH` and nowhere
else, refuses a name that resolves to nothing - a missing or empty `PATH` resolves nothing - and
executes the path it resolved, so the program it vetted is the program that runs and the
platform's default search is never reached (amendment 67).
`tests/cli.test.ts` proves each part with decoys that are harmless if the guard stops firing:
`/bin/true` by path, by a symlink out of temp, by a bare name on a system `PATH`, and `true` and
`sh` by bare name under an env with no `PATH`, an empty one, `PATH=:` and no env at all. It walks
every test file's imports - static, side-effect, re-export and dynamic, in any quote - and requires
that any file reaching `src/shared/cli.ts` loads the harness. It seeds a child's parent env with
the real home and every protected root and reads the child's own environment back, so the test
fails if `childEnv` passes its input through or if `runCli` stops calling it. Each of the three
resolution steps requires an executable regular file, which the D43 matrix covers at every step.
Status: accepted, amendment 67.

**D49 - an accepted finding is bound to the text it was accepted for, resolves in any context, and is never written.**
A finding carries `digest`, SHA-256 of the domain-separated field text, and an acceptance names
path, class and that digest (amendment 61). Editing the field, pasting a second match of an
accepted class, or moving another member's text into the slot changes the digest, so the
acceptance resolves nothing and the finding blocks again; that holds for a possible-tier
acceptance as much as a definite one. An acceptance is plain data, re-derivable from those three
values (amendment 74): the panel and the worker are different JavaScript contexts, and an
acceptance the panel makes must still resolve after it crosses to the worker by a structured
clone or JSON, so `unresolved` honours any well-formed acceptance - three strings, the digest
64 hex digits - that names a finding exactly, and nothing else. Because an acceptance is plain
re-derivable data, it is **unauthenticated**: anyone holding a report digest or recomputing
`fieldDigest(text)` can construct `{ path, rule, digest }` and clear `exportAllowed`, and the
tuple carries no team-file or scan identity, so an acceptance from one scan replays against an
independent second scan or another team file holding the same text at the same path. Only an
explicit owner action in the panel may create an acceptance, and S11's export session keeps the
acceptance set bound in memory to one team file and one scan (clearing acceptances whenever the
target team file changes or a new export scan starts). `acceptFinding` and
`acceptPossible` make them, frozen. Acceptances never persist (amendment 70), and that is a
rule for callers rather than a property of the module: nothing in the scrubber writes one, and S11 keeps
them in the export session's memory. An acceptance written to disk would resolve the same
unchanged text again, which is the stale "yes" amendment 70 forbids, and a digest of a field whose
whole text is a guessable secret, such as a bare four-part address and nothing else, can be
confirmed by hashing guesses, which is a second reason the digest stays in memory. A report holds
digests too, and a surface must not log the report of a field it has not shown the owner.
`tests/scrubber.test.ts` holds this as P4: an edit, a replay onto another field and a member
reorder each leave the finding unresolved, and acceptances passed through `structuredClone` and a
JSON round trip still resolve exactly the findings they name.
Status: accepted, amendments 61, 70 and 74.

**D50 - what the scrubber claims: definite formats, possible shapes, and what is not claimed.**
A rule may block an export on its own only when its match is something ordinary prose cannot
produce (amendment 62). That is a checkable property, P1: `tests/prose-language.ts` generates the
prose language L - dictionary words in any capitalisation including every English word a rule
mentions, numbers, dotted versions, short letter-and-digit words, kebab, snake and slash compounds,
`Word: Word` pairs and sentence punctuation - seeded by `tests/prose-corpus.ts`, and
`tests/scrubber-properties.test.ts` requires 20,000 samples to produce no definite finding in the
scrubber and no shared-format finding in the gate. `APS_P1_SEED` reruns it under another seed.
A **strong run** below is 20 or more letters and digits, uninterrupted, with a digit inside it:
L never writes one. Capitalisation, a digit on its own, a colon followed by a word, and any
entropy score are never blocking evidence.

*Definite, shared with the gate (P2: each row is generated at its published length and at the
rule's floor, placed in every context, and must be exactly one finding of its class in both
consumers; the test reads this table's row ids, classes, column completeness and source-tag
citations against `ROWS`, `SECRET_RULES` and the fetched-URL list, while each row's generator tests
the shape stated in that row).* The last
column either quotes the page that was fetched and read (amendment 71), or says **scanner-observed**
and where the shape was seen, or says that nobody publishes one. Every prefix also takes the other
one of `-` and `_` as its separator, which no issuer issues and a hand-copied token gets.

| Row | Class | Issuer | Shape | Source, as read |
|---|---|---|---|---|
| `github-classic` | api token | GitHub | `gh` and one of `p o u s r`, `_`, then 20 or more of `[A-Za-z0-9]` holding a digit; issued as 36 | GitHub Docs [G1] lists the prefixes in a table ("Personal access token (classic) `ghp_`", "OAuth access token `gho_`", "User access token for a GitHub App `ghu_`", "Installation access token for a GitHub App `ghs_`", "Refresh token for a GitHub App `ghr_`") and publishes no length. GitHub Blog [G2] gives the body: 30 random Base62 characters ("... * 30 = 178") and "A 32 bit checksum in the last 6 digits of each token", "all without changing the token length" |
| `github-installation-jwt` | api token | GitHub | `ghs_`, an app id of `[A-Za-z0-9]`, `_`, then a whole JWT (see `json-web-token`) | GitHub Docs [G1]: "a stateless format (`ghs_APPID_JWT`) to all newly minted GitHub App installation tokens"; GitHub changelog [G3]: "a stateless JWT-format token has two dots" and "is longer (~520 characters)". No app id alphabet is published |
| `github-fine-grained` | api token | GitHub | `github_pat_` then a body holding a strong run; seen as 82 of `[A-Za-z0-9_]` (22, `_`, 59) | GitHub Docs [G1] publishes the prefix only ("Fine-grained personal access token `github_pat_`"). Scanner-observed: the gitleaks default rules [S1] match `github_pat_\w{82}` |
| `gitlab-token` | api token | GitLab | one of `glpat- gloas- gldt- glrt- glrtr- glcbt- gljsrt- glptt- glft- glimt- glagent- glwt- glsoat- glffct-`, then 20 or more of `[A-Za-z0-9_-]` holding a digit or a symbol | GitLab Docs [L1], "Token prefixes", lists every prefix in the shape column ("Personal access token `glpat-`", "Deploy token `gldt-`", "Runner authentication token `glrt-` or `glrtr-`", "CI/CD Job token `glcbt-`", "Job-scoped runner token `gljsrt-`", and the rest) and says "With the exception of Personal Access tokens, these prefixes cannot be configured"; it publishes no body. GitLab Docs [L2] says of a token created in the Rails console: "The token must be 20 characters long." |
| `aws-access-key` | api token | AWS | `AKIA`, `ASIA`, `ABIA` or `ACCA`, then 12 to 124 of `[A-Z0-9]` holding a digit, so 16 to 128 in all; issued as 16 after the prefix | AWS IAM User Guide [A1], "Understanding unique ID prefixes": "`AKIA` Access key", "`ASIA` Temporary (AWS STS) access key IDs", "`ABIA` AWS STS service bearer token", "`ACCA` Context-specific credential"; no length. AWS IAM API Reference [A2], `AccessKeyId`: "Minimum length of 16. Maximum length of 128. Pattern: `[\w]+`". The uppercase alphabet is scanner-observed: gitleaks [S1] matches `[A-Z2-7]{16}` after the prefix |
| `google-api-key` | api token | Google | `AIza` then exactly 35 of `[A-Za-z0-9_-]` holding a digit or a symbol | Google publishes no format: the page read [O2] writes `API_KEY` throughout. Scanner-observed: gitleaks [S1] matches `AIza[\w-]{35}` |
| `google-oauth-token` | api token | Google | `ya29.`, any `<segment>.` segments, then 20 or more of `[A-Za-z0-9_-]` holding a digit or a symbol | Google's OAuth 2.0 overview [O3] carries no `ya29.` example; Google Play Developer API, "Authorization" [O1], shows two `access_token` examples, each `ya29.` followed by 41 Base64url characters, and publishes no length. The dotted form (`ya29.c.` and a body) is scanner-observed from service-account OAuth token output and appears on no Google page read |
| `slack-token` | api token | Slack | `xoxb-`, `xoxp-`, `xapp-`, `xwfp-`, `xoxe-`, `xoxe.` before any of them, or the legacy `xoxa- xoxr- xoxs-`, then 20 or more of `[A-Za-z0-9-]` holding a digit or a symbol | Slack Docs [K1]: "Bot token strings begin with `xoxb-`", "User token strings begin with `xoxp-`", "App-level token strings begin with `xapp-`", "Workflow token strings begin with `xwfp-`", "Rotating app-level token strings begin with `xoxe.xapp-`", and an example `xoxp-111-222-333-` followed by 32 hex digits. Slack Docs [K2] shows a rotating access token as `xoxe.xoxb-1-...` and a refresh token as `xoxe-1-...`. Legacy `xoxa-`, `xoxr-` and `xoxs-` are on neither page; they are scanner-observed in gitleaks [S1] |
| `stripe-secret-key` | api token | Stripe | `sk_live_`, `sk_test_`, `sk_org_`, `sk_org_live_` or `sk_org_test_`, then a body holding a strong run; issued with 24 or 99 of `[A-Za-z0-9]` | Stripe Docs [T1]: live keys "start with `pk_live_`, `rk_live_`, and `sk_live_.`", test keys "start with `pk_test_` ... `rk_test_` ... and `sk_test_`", "Organization API key `sk_org_...`"; Stripe Docs [T2]: "Organization API keys are prefixed `sk_org`" and "support sandboxes and live mode". No body length or alphabet is published; scanner-observed in gitleaks [S1] (`[a-zA-Z0-9]{10,99}`) and issued keys at 24 or 99 |
| `stripe-restricted-key` | api token | Stripe | `rk_live_` or `rk_test_` then 20 or more of `[A-Za-z0-9]` holding a digit | Stripe Docs [T1], as above, and "Restricted API key (RAK) `rk_...`"; [T2]: "There's no `rk_org` prefix." No body length or alphabet is published; `[a-zA-Z0-9]{10,99}` is scanner-observed in gitleaks [S1] |
| `openai-key` | api token | OpenAI | `sk-`, any `<word>-` segments (`proj-`, `svcacct-`, `admin-`), then a body holding a strong run | OpenAI API reference [P1] shows `"redacted_value": "sk-abc...def"`, and [P2] shows `"value": "sk-admin-1234abcd"`. Neither overview nor reference publishes full key shapes; `sk-proj-`, `sk-svcacct-` and `T3BlbkFJ` bodies are scanner-observed in gitleaks [S1] |
| `anthropic-key` | api token | Anthropic | `sk-ant-` then a body holding a strong run; issued as `sk-ant-api03-` | Anthropic API overview [N2] publishes no prefix; Anthropic Docs [N1] shows an `export` of `ANTHROPIC_API_KEY` set to `"sk-ant-..."` and publishes no body length or version infix. `sk-ant-api03-` and `sk-ant-admin01-` with 93 `[a-zA-Z0-9_-]` characters and `AA` are scanner-observed in gitleaks [S1] |
| `private-key` | private key | PEM, OpenPGP, OpenSSH | a five-dash fence around `BEGIN <label> PRIVATE KEY`, `BEGIN <label> PRIVATE KEY BLOCK` or `BEGIN PGP SECRET KEY BLOCK`, the label any `[A-Za-z0-9 ]*`, in any case; with its matching END fence the block is one finding, and a lone END fence is one too | RFC 7468 section 2 [R1] shows a five-dash fence around `BEGIN PRIVATE KEY` and says "Labels are formally case-sensitive, uppercase"; the scanner reads any case, because a lowercased key is still a key. RFC 4880 section 6.2 [R2]: "BEGIN PGP PRIVATE KEY BLOCK   Used for armoring private keys." and "PGP 2.x generates the header "BEGIN PGP SECRET KEY BLOCK"". GnuPG source [R3] lists `"BEGIN PGP SECRET KEY BLOCK"` (`/* only used by pgp2 */`). OpenSSH source [R4] defines `MARK_BEGIN` as a five-dash fence around `BEGIN OPENSSH PRIVATE KEY`, while `PROTOCOL.key` describes only the binary `openssh-key-v1` format |
| `json-web-token` | json web token | any issuer | `eyJ` and Base64url, a dot, `eyJ` and Base64url, a dot, an optional signature, anywhere in the text, whose header decodes to a JSON object naming `alg` and whose claims decode to a JSON object | RFC 7519 section 7.2 [R5]; RFC 7515 sections 3.1 and 4.1.1 [R6] |
| `authorization-header` | authorization header | HTTP | the header name, `:` or `=`, an optional scheme word, then a JWT, an issuer token, a strong run, Base64 of 20 or more carrying `+` or `=`, or a Basic pair, never a placeholder | RFC 9110 section 11.6.2 [R7]; `=` after the name is this repository's addition |
| `bearer-value` | authorization header | HTTP | the scheme word `Bearer`, then a JWT, an issuer token, a strong run, or Base64 of 20 or more carrying `+` or `=` | RFC 6750 [R8]; the strong run and the `+` or `=` are this repository's precision rules |
| `basic-value` | authorization header | HTTP | the scheme word `Basic`, then canonical Base64 of 8 or more characters decoding to printable `user:pass` with text on both sides of the colon | RFC 7617 [R9], which allows an empty user or password; requiring both and eight characters is this repository's precision rule |
| `credential-pair-quoted` | credential pair | none | an identifier ending in `password`, `passwd`, `secret`, `token`, `api_key`, `apikey`, `access_key`, `private_key` or `secret_key`, `:` or `=`, then a quoted value of any characters that is not a placeholder | this repository, amendments 62c and 72 |
| `credential-pair-glued` | credential pair | none | the same key, `=` with no space on either side, then an unquoted value that is not a placeholder | this repository, amendments 62c and 72 |
| `url-credentials` | url credentials | URI | a scheme, `://`, a user, a colon and a password that is not a placeholder, before the authority's at sign; an at sign after the first `/`, `?` or `#` is not the authority's | RFC 3986 section 3.2.1 [R10] |

Pages fetched and read for the table, by the tag it cites:
[G1] `https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github`;
[G2] `https://blog.github.com/engineering/platform-security/behind-githubs-new-authentication-token-formats/`;
[G3] `https://blog.github.com/changelog/2026-05-15-github-app-installation-tokens-per-request-override-header/`;
[L1] `https://docs.gitlab.com/security/tokens/`;
[L2] `https://docs.gitlab.com/user/profile/personal_access_tokens/`;
[A1] `https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_identifiers.html`;
[A2] `https://docs.aws.amazon.com/IAM/latest/APIReference/API_AccessKey.html`;
[O1] `https://developers.google.com/android-publisher/authorization`;
[O2] `https://docs.cloud.google.com/docs/authentication/api-keys-use`;
[O3] `https://developers.google.com/identity/protocols/oauth2`;
[K1] `https://docs.slack.dev/authentication/tokens/`;
[K2] `https://docs.slack.dev/authentication/using-token-rotation/`;
[T1] `https://docs.stripe.com/keys`;
[T2] `https://docs.stripe.com/keys/organization-api-keys`;
[P1] `https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/projects/subresources/api_keys/methods/list`;
[P2] `https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/admin_api_keys/methods/create`;
[N1] `https://platform.claude.com/docs/en/get-api-key`;
[N2] `https://platform.claude.com/docs/en/api/overview`;
[R1] `https://www.rfc-editor.org/rfc/rfc7468.txt`;
[R2] `https://www.rfc-editor.org/rfc/rfc4880.txt`;
[R3] `https://raw.githubusercontent.com/gpg/gnupg/master/g10/armor.c`;
[R4] `https://raw.githubusercontent.com/openssh/openssh-portable/master/sshkey.c` and `https://raw.githubusercontent.com/openssh/openssh-portable/master/PROTOCOL.key`;
[R5] `https://www.rfc-editor.org/rfc/rfc7519.txt`;
[R6] `https://www.rfc-editor.org/rfc/rfc7515.txt`;
[R7] `https://www.rfc-editor.org/rfc/rfc9110.txt`;
[R8] `https://www.rfc-editor.org/rfc/rfc6750.txt`;
[R9] `https://www.rfc-editor.org/rfc/rfc7617.txt`;
[R10] `https://www.rfc-editor.org/rfc/rfc3986.txt`;
[S1] `https://raw.githubusercontent.com/gitleaks/gitleaks/master/config/gitleaks.toml`.

A placeholder is never a credential (amendment 72): a `$X`, `${X}`, `%X%` or `{{ x }}` reference,
a `<x>` slot, a value with no letter or digit (`***`) or of one repeated character, a `your...`
name without digits (`your`, word-separated `your_api_key`/`Your-Token`, or camelCase `yourToken`),
a short uppercase name (`TOKEN`) or underscore-separated uppercase variable name (`YOUR_API_KEY`,
`API_KEY_2`, with at most a single trailing digit), a short integer (up to 8 digits) or dotted
version number, a boolean, or one of `changeme`, `default`, `none`, `null`, `env`, `optional`,
`example`, `placeholder` and `redacted`. An issuer
body is a mask when it holds a run of eight of one character or a `your` segment. A placeholder is
demoted, not dropped: the definite rule refuses it and the scrubber's possible tier lists it, so a
real secret that happens to be spelled `changeme` is still in front of the owner, and the word list
cannot whitelist anything silently.
An issuer body is not a word (amendment 73): after a prefix no English word spells, the body must
hold a digit or a symbol, so `rk_live_internationalization` and `ghs_internationalization` are not
definite. The prefixes in `stripe-secret-key`, `github-fine-grained`, `openai-key` and
`anthropic-key` can be spelled from English words under compounding (`sk`, `org`, `live`, `test`,
`github`, `pat`, `ant`), so each needs a strong run, the way amendment 62 requires one for bare
`sk-`. Bare Basic is the one rule decided by decoding rather than by syntax: the one dictionary
word whose decode is printable with a colon inside it has four letters, and 500,000 random
two-word slash compounds produced none, so the eight-character floor holds it out of L by
measurement, not by construction.

*Definite, the scrubber's own:* the owner's home directory as given, a bot's folder (the Orca bot
folder followed by a segment, under any root), the host name and the user name when the caller
supplies them (three characters or more, `localhost` excluded). Each is an exact host fact.

*Possible, the scrubber's own:* generic unix, macOS and windows home paths, email and ssh targets,
URL userinfo that is not a password or whose password is a placeholder, IPv4-shaped text, an
issuer prefix glued to 20 or more characters that carry no evidence (`issuer prefix`: a
letters-only body, which is a word or a real key that drew no digit, or a mask), and a credential
key with a value the definite rule refused - a quoted or glued placeholder - or met by a colon or a
spaced `=` and an unquoted single token holding a digit or a symbol or being a placeholder
(`credential value`). These are shapes ordinary text also has, so their false positives - a
version read as an address, a route read as a home path - are expected and are not defects; they
carry no precision heuristic and have recall tests only (amendment 67). Each is listed as
`path: N possible <class>` and cleared together by one owner action, `acceptPossible(report)`, or
one class at a time with `acceptPossible(report, class)`. Whether that one action satisfies brief
145's "removes or accepts each one" is a reading of the brief, reported to the owner (amendment 68)
rather than settled here.

*Not claimed by the definite tier, and listed as possible instead:* the share of real issuer
bodies that are letters alone or, under a word-spelled prefix, hold no strong run. Computed for a
uniform draw: 0.18% of 36-character GitHub bodies, 2.97% at the 20-character floor, 1.57% of
20-character GitLab bodies, 0.55% of 16-character AWS bodies (2.01% at the 12-character floor), 0.07% of Google API key bodies,
1.47% of 24-character restricted Stripe bodies; measured over 200,000 random bodies each, 1.49% of
24-character Stripe secret bodies, 0.38% of 93-character Anthropic bodies, 0.02% of 48-character
OpenAI bodies, 0.0005% of 82-character GitHub fine-grained bodies, and none of the 99-character Stripe bodies.

*Not claimed, by either tier:*
- a password or secret in prose with no frame (`the password is` and a word), or after a key and a
  colon as a word with no digit or symbol that is not a placeholder, which is not even possible;
- a letters-only value after a key and a spaced `=` (`password = correcthorse`);
- a key name outside the list above (`pwd`, `passphrase`, `credentials`, `auth`);
- a secret with no issuer prefix and no key name: an AWS secret access key on its own, a random
  string, a hex digest;
- a Bearer or Authorization value with no strong run and no `+` or `=` (unpadded Base64 of letters,
  about 0.36% of random 32-character base62 values), and any opaque value after `Bearer` that is
  shorter than 20 characters;
- a Basic credential shorter than eight Base64 characters, or one whose colon is first or last;
- a token or key split by a line break or a space, or a private key with neither fence;
- a Slack token with fewer than 20 characters after its prefix, such as the pre-2016 example
  `xoxp-111-222-333-d6bc76` on Slack's own page [K1] (18), and the legacy `xoxo-` prefix gitleaks
  [S1] lists, which spells an English word;
- Stripe's `sk_prod_` and `rk_prod_`, which gitleaks [S1] lists and Stripe's pages [T1, T2] do not;
- GitLab session cookies (`_gitlab_session=`, [L1]), which carry no prefix of their own, and a
  routable `glpat-` token whose first segment is shorter than 20 characters;
- a JWT-shaped string whose segments do not decode to JSON (`eyJa.eyJb.sig`), which is a fragment;
- a private key outside a five-dash fence naming `PRIVATE KEY` or `SECRET KEY BLOCK`, such as a
  PuTTY `.ppk` file, which has no fence at all;
- an issuer outside the table: npm, PyPI, Hugging Face, Azure, DigitalOcean, Twilio, SendGrid,
  Discord, Telegram, Cloudflare, Supabase, Vercel, Linear, Grafana, age keys and every other;
- AWS's eight non-credential IAM resource identifier prefixes published on `[A1]` (`AGPA` group,
  `AIDA` user, `AIPA` EC2 instance profile, `ANPA` managed policy, `ANVA` policy version, `APKA`
  public key, `AROA` role, `ASCA` certificate), and the `A3T` prefix listed in gitleaks `[S1]`
  and absent from `[A1]`;
- Google OAuth client secrets (`GOCSPX-`) and OAuth refresh tokens (`1//`), which none of `[O1, O2, O3]`
  publishes;
- IPv6 addresses, in either tier.

*Definite outside L, by design:* a quoted value after a credential key always blocks unless it is a
placeholder, so prose that quotes a phrase after a key word and a colon (the word `secret`, a
colon, and a quoted three-word motto) is a definite finding the owner removes or accepts.
Status: accepted, amendments 62-75.

**D20 - the privacy gate derives its host facts at run time.**
The account name, the host name, the home directory and every model value in the generated
`local/*.team.json` are read from the environment and from the ignored team files, not from a
committed list, because a committed list would itself violate the rule it enforces. The account-name
pattern is bounded and case-insensitive (`\b<account>\b`): an unbounded match on a short account
name also matches `tested` and `listed`, which would fail every slice until the gate got loosened.
The bounded form still catches the owner's name inside starter guidance, which is wanted.
`AGENTS.md` is the single path exempt from the identity rules, because it is the repository's own
rules text and quotes those words in order to forbid them; the test pins the exemption to that one
entry, and no file is exempt from the secret shapes.
Status: accepted, amendment 41.

**D54 - the custom editor displays a team file and never writes one.**
A team file belongs to the agent that owns the team: that agent generates it, reviews it and repairs
it, and the person reads it in Orca. So the custom editor for `*.team.json` renders the file - the
lead, the members, the four slots the lead chooses on, the validator's problems, and what this host
could not check - and cannot write the team file: no box to type into, no save, no draft, no autosave,
and no `applyEdit` anywhere in the code the host loads. The one thing it persists is a key of its own,
`editor.display`, holding which members the person folded as a list of names. No other key, and no other
durable surface - `storage`, `settings` or `secrets` - takes a write, and no team bytes reach any of
them; the frame's test checks every durable write against the list the code itself declares. Team edits
come from the owner's agent through the team CLI - `src/cli/team-cli.ts`, shipped as
`dist/team-cli.mjs` and read by an agent through `skills/agent-profiles-team/SKILL.md`, whose own
writer's rules are D55. The person who wants a member renamed asks their agent; they do not type it
into the page.

Because the agent is the only writer, an outside change is the only change the viewer can meet, which
makes refresh the main path rather than a race to win. `decode` holds the bytes Orca sends and both
document paths redraw from them: the session's `onReplace` carries a value the session has accepted,
and the document's `onDidChange` carries the bytes themselves, which is the only way a file no session
accepted can arrive, so that is the path the viewer cannot lose. Each is proved with the other deaf. The
typing does not say a replace arrives only after `decode` ran for the same document, so the handler takes
the value it is handed instead of trusting that it did. In Orca's own shell `rebase` decodes first and the
replace carries that same value, so on the real refresh path the two assignments cannot be told apart: the
handler's own assignment is pinned by a synthetic session that replaces with a value its decode never saw,
not by an observation of the host.
`decode` never throws
at the host, because it runs inside Orca's own document dispatch and an exception there is thrown
into the loop that hands the document to every handler in the frame; a file that does not decode
answers `null`, and the reason is held beside it.

Two promises the viewer carries on its own, because nothing else vouches for them. A file the strict
schema refuses still opens, and says which key it refused and why, in words that send the person to
their agent rather than implying the file is fine; the bytes are untouched throughout, which is the
same ground the destructive paths stand on, where a host rule that cannot be answered blocks Import
and Install instead of writing on a guess (D9). The matching promise for a refused file, that Orca
opens it without rewriting a byte of it, is the strict-file rule D53 makes. And a value this host
could not check is labelled as unverified -
`agent not checked here` - never as a defect: the frame has no filesystem and no CLI, so every host
rule arrives unanswered, and calling that `missing` would state a fact about the owner's machine that
nothing established (amendments 2 and 55).
Status: accepted, S9 round-5 review.


**D55 - the owner's agent edits a team file through the team CLI: a dry run unless `--yes`, a refusal
over a stale read, host facts only when asked, and the shared resolver for the target.**

`src/cli/team-cli.ts` is the writer for a team file: `create`, `member add|set|remove|enable|disable`
and `lead set`, run from a shell by the owner or the owner's agent, built by `dev/team-cli-build.ts` to
`dist/team-cli.mjs`, installed in the stable copy directory beside `mcp-server.mjs`, and guided by
`skills/agent-profiles-team/SKILL.md`, the text an agent reads before it runs one. The panel serves a
person at a keyboard and the worker owns the running team's fields; neither is reachable from a script
or before Orca is open. Because this surface writes, four rules decide whether a writer can damage a
file it was asked to touch, and each is held where it runs:

- Nothing is written without `--yes`. Every edit prints the proposal and the diff it would apply, then
  stops at `dryRunStop` (`src/cli/team-cli.ts:dryRunStop`, reached from `src/cli/team-cli.ts:runCreate`
  and `src/cli/team-cli.ts:runEdit`) saying so, so a person reads the change before it exists. The save
  gate is not a confirmation prompt: a proposal the validator's save layer refuses is refused with or
  without `--yes` (`src/cli/team-cli.ts:runEdit` and `src/cli/team-cli.ts:runCreate`).
- The stale read is the last moment at which a write can be refused. Immediately before the write the
  command reads the file again and compares those bytes with the bytes it read at the start of the run
  (`src/cli/team-cli.ts:runEdit`), so a save that landed from the panel while the command was deciding
  is a refusal - `changed since it was read. Nothing was overwritten` - rather than a lost edit, and a
  file that went away in the meantime is refused the same way. Each of those sentences is true of the
  refusal it prints: the command wrote nothing. Past the check the write is a rename, so a write by
  another process between the check and the rename is overwritten without detection, which is the
  boundary `SAVE_GUARANTEE` in `src/worker/save-contract.ts` states for every team-file write, this
  command's included. The write itself is `saveTeamFile`
  (`src/worker/teams.ts:saveTeamFile`), which is what a change verb writes with: atomic, and a
  byte-equal no-op when the bytes already match. `create` writes with `createTeamFile`
  (`src/worker/teams.ts:createTeamFile`) instead, which creates the file with `O_EXCL` so a file
  that appeared after the command looked is refused rather than replaced. The module
  imports no filesystem write API of its own; every byte it puts on a disk goes through `WriteFs`.
- Host facts are opt-in. `validate` gathers them only when `--host` is given (`src/cli/team-cli.ts:runValidate`),
  and only then does a host-layer issue join `blocking` (`src/cli/team-cli.ts:runValidate`); a write is
  gated by the structure layer alone (`gateIssues` at `gate: "save"`, `src/shared/schema.ts:gateIssues`),
  so a host nobody asked about cannot refuse a save. The owner's own identity facts are a different gate
  and stay shut by default: the proposal is scanned for definite private locators before any write
  (`src/cli/team-cli.ts:scanProposal`, called from `src/cli/team-cli.ts:runCreate` and
  `src/cli/team-cli.ts:runEdit`) and a definite match refuses it, while a class that could not be read
  prints a note and invents no match.
- Which file a verb edits is the shared resolver's answer. `targetOf` calls `resolveTeamTarget`
  (`src/cli/team-cli.ts:targetOf`, `src/shared/team-target.ts:resolveTeamTarget`): the file flag, then a path a
  person typed into the panel's Team file box, then `AGENT_PROFILES_TEAM`, then the file beside the
  running program, then the walk upward from the working directory. It is the order the read-only
  MCP server and the worker resolve with too, so one folder cannot be answered differently by two
  surfaces. A directory holding two candidates and a directory the walk could not list are both
  refusals, each naming the folder, and neither says the folder holds nothing.

Rejected: `--force` past the stale read, which would make the lost edit a feature; host facts read by
default, which would let a host the person never named decide an exit code; and a second walk beside
the shared one, which is how two file-naming surfaces come to disagree about one folder.
`tests/team-cli.test.ts` holds the four rules on the CLI, `tests/team-target.test.ts` holds the shared
resolution across the worker, the MCP server and the CLI, and `tests/team-cli-artifact.test.ts` holds
the built `dist/team-cli.mjs` and its installed name.
Status: accepted, owner-side team CLI.

**D57 - the frame reads the document, the worker answers for status, and one test keeps them honest.**
The custom editor's authority is the bytes of the open document. It draws what the file declares,
`the file says it is blank` for a key the file filled with nothing, and `the file does not say` for a
key the file never mentions. It never calls the worker. The worker is the authority for status: the
panel and the status bar report what `teamAnswer` established, including what this host could not
check. Putting the worker behind the same screen as the document would give one page two answers to
compare, which is the drift the state table exists to prevent. What keeps the two surfaces agreeing
is a test that reads one file through both: `the defaults the frame prints are the ones the plugin
applies` runs the same team through `teamAnswer` and through the frame. For `Selectable` and
`Enabled` the tie is with the answer itself: the frame's sentence must name the value `teamAnswer`
settled, so a frame that printed a default of its own fails, and so does a worker that settled on a
different one. For `Dispatch skill` and `Project mode` the answer carries no value to tie to: the
worker settles neither for the lead, and the test asserts that silence on the answer and requires the
frame's sentence to name the constant in `defaults.ts`. Those two are therefore held by the shared
constant and by the answer staying silent about them, not by a settled value, because nothing settles
one: the schema's decision is applied where it is read, by each surface that needs it.

The values have one home. `src/shared/defaults.ts` holds them, `src/shared/schema.ts` builds its
enums from the same tuples and re-exports the constants, and every consumer reads them from there:
the frame's renderer, the CLI's `--selection` flag, the worker's own answer, which settles the
`enabled` and `selection` of the members it reports, and the MCP server, which answers `selection`
for the lead that dispatches on it. What one test over those trees enforces, precisely: no `.ts` file
under `src/editor/`, `src/cli/`, `src/worker/` or `src/mcp-server/` holds a string literal - single,
double or backtick quoted, a sum of literals, or an array of literals joined with `join("")` - equal
to one of the five values, the tokens taken from the TypeScript parser rather than from the text, so
prose and regular expressions cannot hide one and an interpolated template cannot make the rest of a
file unseen; every `defaultText:` in `src/editor/declared-fields.ts` is `defaulted(CONSTANT)` naming a
constant `defaults.ts` exports; and every place that settles one of those fields - `src/worker/main.ts`
on `selection` and `enabled`, `src/mcp-server/server.ts` on `selection` - is read off the tree and
refused unless it falls back to an identifier naming one of those constants. A settle is matched
against the syntax rather than against how the line reads, so a value no literal spells fails for not
naming a constant, which is the case a text scan cannot see.
Inside `src/shared/` the same test asks what the text is for rather than where it sits. Nothing there
settles a value - the rule that decides whether a team has someone for the lead to send work to reads
`SELECTION_DEFAULT`, the same constant every other surface reads - and only three files may spell one
at all: `defaults.ts`, which is their home, `presets.ts`, where a starter team's author chose a value
rather than the plugin deciding one, and `protocol.ts`, whose literal union is the answer's type and is
admitted in type positions only. The list is closed from both ends: a file that spells one without a
listing fails, and a listing whose file has stopped spelling one fails, so an exemption cannot be
added without a reason beside it and cannot outlive the reason it was added for.

A refused file gets a page of its own rather than an empty one. The headline is the plugin's own
sentence: what happened to the file, and who can act on it. The decoder's exact words appear once, on
the card beneath, at the path the decoder named: the key it refused, or the file itself when the
bytes are not JSON at all. Those three sentences are rows
of `tests/state-table.ts` beside the field rows, so a viewer that cleared the page and said nothing
fails its own rows instead of passing on a blank screen.
`dev/check-scenarios.ts` holds the rows against the schemas in both directions - the member's, the
lead's and the team block's - and `build.mjs` runs that check before anything bundles. It walks each
entry's declared keys to every depth, so a key with no row, or a row whose field has gone, stops the
build and is named. Two lists carry the keys that legitimately have no row of their own, each with the
reason beside it: the one declared key the frame never draws, and the nested object it prints as one
line, whose sub-keys that line's own sentence has to name. The three sentences of the refused page are
required by the same gate, from the same list the table builds them from.
Status: accepted, S10.

## Lead, models and the converter

**D21 - the lead's `model` is optional and always labelled intended; no mismatch warning.**
No supported source reports which model a bot's own chat is running on, so a warning would compare a
setting against nothing.
Status: proposed.

**D22 - Antigravity keeps model and effort as separate fields.**
The `-low`, `-medium`, `-high` and `-xhigh` suffixes its model listing prints are parsed into a base
model id plus the efforts that model accepts, and a suffixed id is never stored, because the
suffixed id and the bare id with `--effort` resolve identically.
Status: proposed.

**D23 - the converter adds Verifier by inheriting the local implementation role's agent, model and
effort, with `writes: false`.**
The source roles file has no Verifier and the brief invents no model for it, so inheriting the
runtime that already does the local implementation work invents nothing. It is the local
implementation role specifically, and that role is `writes: true`, so Verifier takes its launch
settings and nothing else. Verifier's `writes: false` follows from what Verifier is (brief 6.1): the
post-run verification role. It runs after the Engineer's commit settles, reproduces bugs and runs
the build, the tests and browser checks, never writes fixes, which are the Engineer's, and never
reviews a diff, which is the Reviewer's, a separate role on a separate model. Verifier comes from
one explicit, logged converter step, `--add-member Verifier --guidance-from-preset <second starter>
--launch-like Engineer`, so its guidance has one source (`src/shared/presets.ts`) and the generated
`local/README.md` records that it was added and from where.
Status: accepted, amendments 11 and 12.

**D24 - the converter drops `lookup`, `about` and `verified` from the team file.**
The MCP tools and the skill's `jq` fallback replace `lookup`. The other two are prose that would
carry provider and model facts into a generated artifact; they are written verbatim into the ignored
`local/README.md` instead, so the migration stays lossless.
Status: accepted, amendment 14.

**D25 - a long brief goes through `worker-start --spec-file -`, with the profile's instructions
first.**
`worker-start` has no system-prompt flag, so the instructions are placed at the top of the spec,
above the task.
Status: proposed.

## Teams that ship with the plugin

**D26 - the second starter ships its nine members with agent ids filled and model and effort blank.**
Agent ids are not model ids, host names or paths, so the repository's publication rule holds while
the starter still says which kind of runtime each member is for. Guidance text is written about "the
owner" and never names a bot or its owner, and each intended tier is stated in words, such as "a
local model" or "a strong hosted model". The starter says plainly that with models blank, every pi
member runs pi's default model until a model is chosen. The first starter stays fully blank with its
five members, and the real exported team is generated into the ignored `local/`. No text from the
source roles file is copied verbatim into a committed file, because it names the owner by name.
Presets ship as code in `src/shared/presets.ts`, not in plugin storage, so a preset is reviewable and
versioned with the plugin.

**Three limits the code source keeps open.** None is a bug to chase, and each is a thing the code and
the wording must not claim otherwise.

- `unreadable`, `malformed` and `incompatible` are unreachable from the static code source at run
  time. The presets are compiled constants in the file named above, so a preset read cannot fail to
  arrive, fail to parse, or answer a version this build cannot read. Those states are to be exercised
  at the consumer boundary with an injected fake provider, never fabricated in the code source; the
  obligation lives in slice 1's test case for each provider failure and both consumers in
  `dev-docs/recovery-build-plan.md`.
- `runCli` runs each command with `execFileSync`, so gathering a host fact blocks the worker's event
  loop for up to `HOST_COMMAND_TIMEOUT_MS` (15s) per binary (`src/shared/cli.ts`, and the constant in
  `src/shared/model-sources.ts`). A worker that is gathering a host fact is answering nothing else.
- "No network" is not a worker-enforced guarantee for the CLIs it spawns. `execFile` starts a child
  process and restricts that child's environment (D18) and its argv, not its connections, so a
  spawned agent CLI reaches the network whatever this plugin intends.

Status: accepted, amendments 20 and 21. Amendment 22 is a **DEVIATION** from brief 5's "Starter teams
are presets kept in plugin storage", and the owner blessed it on 2026-12-09: presets ship as code in
`src/shared/presets.ts`, which supersedes that sentence, and it is operative until the owner updates
brief section 5. The reason is a platform constraint, not a preference. The host exposes the plugin's
own store only to the `worker`, `panel` and `editor` surfaces (`.orca/types/orca-host/index.d.ts:56-79`)
and the team CLI is a detached Node process, so no surface that can read the store is a surface the
CLI has. The brief is itself split on the point: section 5 asks for storage while its prior-art table
lists "storage-only presets" under **Avoided**. Amendment 19 is a **DEVIATION** from brief 6.2's
"Agents and models are left blank", and the owner blessed it on 2026-12-09 by his answer of that
date, "Keep the ids, blank models only": the second starter's nine members keep their installed
agent ids while every `model` and `effort` field stays blank, and that brief sentence still governs
models, effort and the first starter. The blessing is operative until the owner updates brief 6.2.

## Status bar

**D27 - the status bar item's command opens nothing and answers with one sentence.**
No plugin-callable host method reveals a plugin's own sidebar panel, and no built-in command action
does either: `commands.run` accepts the renderer's own fifteen alias actions and nothing else, and
`editor.open` takes a workspace and a path but no view, so a person sent that way arrives in plain
text. So the command opens nothing. It answers with one constant, `OPEN_TEAM_SENTENCE` in
`src/worker/main.ts`: "Agent Profiles: open the Agent Profiles panel in the right sidebar; its Team
file box names the file." It carries no count and no state clause, because the bar and the card carry
the count, and a navigation hint that repeats it can be wrong in two places at once.
`tests/worker.test.ts` holds the command to that one sentence for a file inside a workspace, outside
one, and a broken one; requires it to ask the host for nothing at all - `editor.open`, `workspace.list`
and `commands.run` are never called, the sidebar toggle among them, which would move state the plugin
cannot read and could close the sidebar. A host that refuses every call therefore cannot stop the
command answering, and it borrows no state's clause, not even the row's own. The one method the worker
reaches is
the item's own `statusBar.update`.
Status: accepted, amendments 17 and 18.

**D56 - the state table gives the bar its sentence about the check, so no state borrows another's.**

The item carries three claims about the owner's disk and all three belong to the row:
`bar: { text, tone, says }` in `tests/state-table.ts`. `text` is the line, `tone` the light, and
`says` the clause the tooltip opens with - the sentence about the check itself - and the one thing the
`openTeam` command does not carry: that command answers with `OPEN_TEAM_SENTENCE` of its own, whose words
are exactly "Agent Profiles: open the Agent Profiles panel in the right sidebar; its Team file box names the
file.", holding no state clause and no count (D27, D72). The worker chooses each:
`barTextFor` and `statusTone` in `src/shared/protocol.ts` switch on the state, the team arm reading the
answer's own counts as well (D71), and `barSays` in `src/worker/main.ts` reaches `no problems` only under
`team`, where a file the worker read with nothing left to count against it is the only way in.
`tests/worker.test.ts` requires all three to be
what the row pins, for every row the worker can be driven into, and holds the whole tooltip to the
row's claim vocabulary, so a state that forbids a class cannot produce a sentence that makes it and
no state can drift into another state's sentence. `none` says the check ran, the search listed every
directory it could, and it found no team file, which is the one state that may say so
(`CLAIMS.absence`); `ambiguous` says the check ran and the search found more than one team file in
one directory. Both had been reaching `no problems` through an empty problem list, which hung a
verdict about the owner's profiles on two states that forbid it and, for `ambiguous`, contradicted
the next clause of its own tooltip.
Status: accepted, the bar's tooltip sentence.

**D71 - the bar names both quantities when it can hold both, and the unverified one leads.**

A team can carry entries the rules reported without refusing and entries this host could not check at the
same time, and the line named one of them. With 1 reported and 9 unverified it said `Profiles: 1
reported`, which left a person reading a file they were never told was partly unread, and the figure that
survived was the one still recoverable from the panel while the one that vanished was the one recoverable
from nowhere. So the team arm of `barTextFor` states both figures, `Profiles: 9 unverified, 1 reported`,
and the order is the rule that was decided: the unverified figure leads, because that is the claim with no
second source. `tests/state-table.ts` pins the line as a hand-written sentence per row under D56, so the
moment the code reorders the figures a row contradicts it, and the worker's own test holds the printed line
to the same sentence.

The item's width belongs beside that ranking, which is where it is recorded rather than where it is
enforced. `BAR_TEXT_LIMIT` is 64, and it is not enforced on this arm because it cannot bind: the prefix and
two counts reach 64 characters only when the counts run into the trillions, so a length branch would never
be taken, and a branch nobody can reach is a branch nobody has tested. Adding one would be a change to this
rule needing approval, not a proof of the rule as written. `barDir` is where the limit does real work,
because a directory name is the thing long enough to need it.
Status: accepted, the reviewer's finding that the bar hid one quantity behind the other.

**D72 - what the record says the command says is compared with the constant, and equality is where that check stops.**

The passages that speak for the item's command - D27 and D56 here, and the comment above `StateRow.bar` in
`tests/state-table.ts` - carry its sentence word for word, and `tests/decisions.test.ts` reads the constant out
of `src/worker/main.ts`'s syntax tree and requires each of them to contain exactly those words, a line wrap
being the only difference whitespace may account for. Before this the passages were held by *prohibition*: a
pattern forbade `opens the current team file`, `repeats ... in brackets`, and `naming the panel and the problem
count`. The re-review of `3851493` walked through that at 670/670 by saying the same false thing as "repeating
the row's clause in brackets as a navigation hint" - the pattern asked for the word `repeats`. A check that
recognises the phrasings somebody thought to ban catches last week's mistakes, which is the failure the
row-literal check met one layer down; the fix has the same shape, equality rather than a longer list. Under
equality a paraphrase is not a near miss, it is not the truth, and it fails by name.

The limit is written here so a green suite is not read as more than it is. Equality proves that the words a
passage *quotes* are the words the code speaks; it cannot reach the rest of the paragraph, which stays free to
assert anything beside a perfect quote. Three things follow from this entry passing: the quoted sentence is the
worker's own, every one of the passages names `OPEN_TEAM_SENTENCE`, and the command reaches no host method at
all (D27, with `tests/worker.test.ts` holding the absence of `editor.open` and of any second method). What does
not follow is that the remaining sentences of those passages are machine-checked - they are read by a reviewer.
The forbidden patterns stay because they are load-bearing for the phrasings they name: a passage carrying the
brackets claim *and* the exact quote still fails, which is the `B1d` mutation recorded in
`review-round-552879b.md`. They are a second net, not the closure.
Status: accepted, the reviewer's finding that a paraphrase of the forbidden reading passed the suite.

## Aiming a surface at a team file

**D59 - a panel is aimed by a path the person types, and that path travels with the request.**
Orca hands a panel a focused workspace's id, branch and display name and no path of its own
(`workspace.readContext`, and `PanelContext` carrying nothing but `panel.id`, in
`.orca/types/orca/index.d.ts`, the typings `npm run setup` writes). The `.team.json` custom editor
under D54 is a separate surface Orca opens on a path, and nothing tells a panel which file that
surface has open, so a panel holds no document of its own. A text field is therefore
the one way this surface can be pointed at a team file: the panel holds a Team file box and an Aim
button, and the path goes out as `target` on every request the screen makes - the roster, the
listing, the scrub, the readiness question and the one write - to be read once per request by
`requestedTarget` and resolved by `targetFor` through `resolveTeamTarget` (D55). The worker keeps no
target of its own, which is what stops one panel from silently retargeting another: two panels on
two workspaces ask two questions and each gets the answer to the file it named. A path that
travels with the request rather than settling in the worker is also what keeps the line in the bar
honest, since only an unaided request repaints it (D60).
Rejected: a plugin-wide current file, which would make the last panel to touch a box the author of
every other screen's answer, and a remembered aim, which would have a panel reading, on its next
opening, a file nobody chose today.
`tests/panel.test.ts` types into the box and presses the button, and requires the path to arrive on
each request and on the write and to be absent before the first press; `tests/worker.test.ts`
drives the one write through `orca.panels.handle(SET_MEMBER_REQUEST, ...)` - the request the panel's
press actually sends, not a direct call to `setMemberEnabled`, which is a function nothing on the
screen calls - and requires the named file's bytes to move, the searched file's not to, and the
answer handed back to be the aimed file's roster.
Status: accepted, an aimable panel.

**D60 - asking the panel for status runs the check, so one screen cannot hold two answers about one file.**
`STATUS_REQUEST` used to return the `WorkerStatus` the last full check had produced, while
`TEAM_STATUS_REQUEST` re-read the file each time it was asked. A team file appearing while the
worker was up therefore put the panel's own digit, its problem list and the bar's line on the old
reading and the roster beneath them on the new one, over a file that had not moved and with nothing
pushed to the worker to tell it otherwise. The status request now runs the check and answers from
that, so the three claims the person reads side by side come from one reading taken now. `refresh`
still returns the status to the caller and only updates the item in the bar when the request was
unaided - an answer addressed to one panel is that panel's, and moving the line every other window
is reading would let one screen retarget another without asking. A check that throws is still
remembered, because a crash is a fact about this plugin and not about anybody's file, and it is
remembered only for the unaided check, which is the only check whose failure the bar may report.
Rejected: invalidating the cached status when the file's `mtime` changes, which adds a clock to
agree two answers that agree already if the second one is taken when asked; and letting the panel
ask for the file and the count at two different times, which is the drift in a different place.
`tests/worker.test.ts` lays down no file, takes the bar's line, creates the file, asks the panel's
status question, and requires the line, the digit and the roster to name the file that now exists.
Status: accepted, one answer per screen per moment.

One check per request is also what the aim makes necessary rather than merely preferable: the bar's
cached reading belongs to the unaided search and cannot be handed to a screen aimed somewhere else,
so a cache that served both would have to be keyed by the file it described, and a panel retargeting
continuously would produce keys nothing else ever reads. It is not free. `runCheck` re-reads and
re-validates the file and, outside a plugin check, installs the stable copy and asks it whether it
is a server: `deps.probe` reaches `probeStableServer` in `src/worker/mcp-copy.ts`, which spawns
`node <stable copy>` and drives one `initialize` exchange under a timeout. So every status request
now spawns that one child, and every press of Aim asks one. The cache was rejected above for being a
second answer, and if the spawn ever has to be paid for the way to pay it is to keep the check on
request and cache the probe's verdict about the installed bundle, with invalidation of its own - a
fact about a file this plugin wrote, which is smaller than a key on anybody's team file.

**D61 - advice belongs to the surface that gives it, and only a search may say there is no team file.**
The panel and the bar used to tell a person to set `AGENT_PROFILES_TEAM` or pass a file flag. Orca
forks the trusted worker with a fixed allowlist of environment variables that does not include that
one, and a panel passes no flags, so both sentences were instructions nobody standing there could
follow. `resolveTeamTarget` now ends with `notFound`, which carries the directory the walk ran up
from and an `advice` string its caller supplies, because only the calling surface knows the levers
its own surface has: the CLI and the MCP server name their flags, the panel and the bar name the
Team file box and the directory they really searched. The same split holds what a state may
claim. A path a person typed is a path, and a path with nothing readable at it is `unreadable` and
names itself; `none`, `unlistable` and `ambiguous` are endings a walk produces and `none` is the
only state that may say there is no team file (D56). `TeamTargetOrigin` carries `panel` apart from
`argument` for the same reason: that the command named this file and that a person named it on a
screen are two facts a surface has to be able to tell apart. It is the screen that was aimed which
says so - its Team files card names the path as the person's own - while the line in the bar only
ever answers the unaided search (D60) and therefore never claims a file a panel was asked about;
the one origin the line does name is a value the environment carried into the process, which
nobody reading it could guess at or have set.
Rejected: advice written in the resolver, which would have one sentence to serve four surfaces and
served none of them truly; and answering a missing named path with `none`, which would have let an
absence be claimed by a surface that had run no search.
`tests/team-target.test.ts` holds the order and the endings, and `tests/panel.test.ts` fails if a
screen offers a lever that surface cannot pull.
No surface may render `no team file could be resolved`.
No surface may render `no *.team.json`.
Status: accepted, advice that fits the surface.

**D62 - a state table owes a row for every answer at every route, not one row per answer and one per route.**

`tests/state-table.ts` is the plugin's coverage claim: each row lays down a tree, drives a surface
over it, and fixes what that screen may and may not say. It was held to two gates - every state of
`TeamAnswer` has a row, and every route of `TEAM_TARGET_ORIGINS` has a row - and both were true while
the table was thin in the place that matters. Eight rows answered for `(team, working directory)`
together, so deleting any seven left the state covered by the eighth and the origin covered by
anything: the product of the two sets was never walked, and twelve of the aim-and-status rows could
vanish with `npm run build` and the whole suite green. `assertPairCoverage` walks the product,
compares each pair with a declared inventory in both directions - a deleted row leaves its pair short
of a declared row, an undeclared row is refused for arriving unannounced - and is called by
`build.mjs` where the viewer's schema gate is called. The five states that resolve no file
(`unchecked`, `none`, `unlistable`, `ambiguous`, `checkFailed`) are excluded by name with a reason,
as `VIEWER_UNDRAWN_FIELDS` does for the viewer, because an exclusion that is not written down is an
accident of the traversal.

Rejected: a lower bound of one row per pair, which is what the table had in all but name and is
exactly what let seven of eight go unnoticed; and counting rows by `id` alone, which cannot see a row
whose `state` or `origin` was quietly edited, since the inventory is keyed on both.
Deleting a row is refused by `npm run build`, which names the pair and the row its pair is short of,
and `tests/panel.test.ts` calls `assertPairCoverage` itself, so the suite holds the committed table
to the inventory the build enforces; the panel's own row gates and `dev/check-scenarios.ts` read the
same `PAIR_REQUIREMENTS`.
Status: accepted, coverage that walks the product.


**D63 - the rules' entries are counted in two groups, and a screen never calls a file clean over the group it does not count.**
The validator answers with entries at three layers (`structure`, `host`, `incomplete`) plus the
`unverified` entries this host could not answer. Before this ruling the surfaces counted only
`structure` as a problem and printed nothing about the other two, so a file whose lead had no agent
chosen showed a green badge reading `no problems` above a card listing that entry, a bar reading
`Profiles: OK`, and a viewer headline reading `Team OK` over `Nothing the validator reported` while
the member rows carried entries of their own. The number and the list beneath it were two different
quantities. `src/shared/protocol.ts` now states the grouping once - `COUNTED_LAYERS` is the layer
that refuses the file, `REPORTED_LAYERS` the layers that report without refusing, and `unverified`
is neither - and every surface reads its count from `reportedCount` or `reportedIssues` rather than
filtering layers itself. A team with counted entries keeps the sentence about loading and the
warning tone. A team with no counted entry but reported entries says how many are reported, on the
badge, on the line in the bar, and in the viewer's headline, and wears the neutral tone: the
check ran, it had something to say, and none of it refuses the file. Only a file with neither group
is called clean, and `S7-team-clean` is the row that proves that reading is still reachable. The
viewer's `What is wrong with this file` card is the counted layer and nothing else; the reported
layer is drawn on its own card, so the digit over each list is the length of that list.
Rejected: counting `incomplete` as a problem, which would refuse a file the loader loads and put a
save the save gate allows under a headline that says it will not work; and leaving the reported
entries unnumbered, which is what let a badge say `no problems` over them.
`S7-team-reported` in `tests/state-table.ts` is the row: a blank lead `agent` on an otherwise
well-formed file, with `cleanliness` among its forbidden claims. A panel that returns to the old
badge fails the row's own rule that the badge carries the worker's number, and a worker that returns
to `Profiles: OK` fails the line the bar is held to.
No surface may render `nothing the validator reported`.
No surface may render `The structure rules found nothing`.
No surface may render `Team OK`.
Status: accepted, the owner's walkthrough finding 1.

**D64 - the roster carries a member's `selection` as the file said it, and the column says whose value it is.**
`TeamStatusMember.selection` was a required token and `teamAnswer` settled it with `SELECTION_DEFAULT`,
so a member whose file never mentioned `selection` arrived in the panel's Selection column as `auto`
- the same word a file that had classified the member produces - and nothing on the screen told the
two files apart. The viewer had already settled this question for the same field the other way: the
document is drawn as its author wrote it, and where a key is optional because the schema decides its
meaning, the field prints the default *labelled*, in `defaulted`'s one sentence. The roster now reads
the file the same way. `selection` is optional in the answer, the worker omits it when the file omits
it, and the column prints `defaultedText(SELECTION_DEFAULT)`; sorting still runs on the value the
lead actually gets, so the order a person chose does not move. `defaultedText` and `NOT_SAID` moved
to `src/shared/defaults.ts` beside the constants they describe, so the panel, the viewer and the CLI
cannot say the same silence three ways, and the panel's two hand-written copies of the sentence went
away with it.
Rejected: printing nothing for a silent member, which would leave a blank cell where a decision about
the lead's choices is made; and settling the token in the worker and labelling it at the far end,
which puts the invention in the answer and depends on every surface remembering to undo it. The MCP
server keeps settling the value, because a tool answer is what an agent dispatches on and has to name
one value rather than describe an absence.
`tests/panel.test.ts` draws two members, one classified and one not, and requires the classified one's
token, the other's labelled default, and that the bare token appears nowhere. `tests/team-editor.test.ts`
now asserts the answer carries silence for `selection`, and the default-ownership inventory dropped the
worker's settle and the `protocol.ts` spelling exemption it no longer needs.
Status: accepted, the owner's walkthrough finding 6.

**D65 - the member row lists the validator's entries and nothing else.**
`teamStatus` took the validator's entries for a member and then added two sentences of its own:
`members.N.agent: no agent chosen yet` beside the validator's own entry at that same path, and
`members.N.model: no model set; the agent's own default runs` for a slot the rules never raise an
entry about at all. Over `sparse.team.json`, whose one member names no agent, the worker answered one
entry at `members.0.agent` and nothing at `members.0.model`, while the frame drew three. One unchosen
agent is one entry at its own path, with no companion entry for the model or the effort of the same
member: an absent `model` is not a finding, because the agent's own default running is what an absent
model means, and a second sentence about a slot the validator already spoke to is a second opinion
rather than a second fact. The frame's row list is therefore the validator's entries for that member
and nothing else, in the validator's words, and an absent slot is reported where the file's own
silence is reported - in the field row, as `the file does not say`.
Rejected: keeping the model line as advice, which puts a claim about the run in the list the person
reads as findings; and having the frame re-derive slot emptiness with its own comparison, which is
what let the two surfaces disagree about one file in the first place.
The tie is now tested rather than assumed: one file is read by the worker's `teamAnswer` and by the
frame, and the entries the frame lists have to be the worker's entries at the same paths in the same
words, with the member's own list equal to the worker's entries belonging to that member.
Status: accepted, the owner's walkthrough finding 14.

**D66 - a badge carries a word only for what the rules can raise.**
`BADGE_LABEL` gave all four slots a word at all four layers. The rules do not work that way.
`incomplete` is raised at `agent` alone: an `agent` the file omits altogether is refused by the shape
rules, and a `model` or `effort` the file omits is not a finding at all, because the agent's own
default and its own effort go with it. `whenToUse` is nobody's host rule, so it is raised at
`structure` alone. A label for a combination nobody can raise is a word waiting for a row to wear, so
each slot carries labels only at the layers its entries can arrive at, and an entry at a layer the
table has no word for sends the person to the list rather than borrowing one.
The one fact the incomplete layer raises is a key the file carries and leaves blank, and the frame's
word for it is `left blank`, the word the field row already uses (`FILE_SAYS_BLANK`). It is not
`missing`, which is absence wording for a key the frame has seen, and not `not chosen`, because
choosing is what the lead does with a member and says nothing about what the author wrote.
Rejected: keeping a label per layer for every slot "in case", which is what let three of the four
`missing` labels sit in the file unnoticed; and having the label table answer for slots the validator
never reports, which puts the frame back in the business of deciding what is a finding.
The set is not asserted, it is derived: `tests/team-editor.test.ts` runs one file per slot and layer
through `validateTeam`, requires the entry the case is for, and requires the table's labelled pairs to
be exactly the pairs the rules raised. A label nothing can earn, or an entry with no word, fails it.
No surface may render `agent missing`.
No surface may render `model missing`.
No surface may render `effort missing`.
Status: accepted, the owner's walkthrough finding 16.

**D67 - nothing to report is no badge.**
A badge is a thing the rules raised. An enabled member with no entries has had nothing raised about
it, and the honest rendering of that is no badge: the name and the enable switch carry the row, so
nothing is lost. The panel's own copy of the badge vocabulary draws `{ tone: "success", label: "OK" }`
there, which is a cleanliness claim that no worker answer established, and the build's rule is that a
surface states no cleanliness the answer did not establish; a green badge beside a member whose agent
nobody chose is also precisely the mixed signal this round began with. `badgeFor` returns `undefined`
for an empty list, and the shared vocabulary carries no word and no colour for a member being fine, so
an `OK` badge cannot arrive through the shared path; `tests/badges.test.ts` pins the empty list, an
entry belonging to another member, an entry belonging to the lead, and the absence of any
cleanliness word or tone.
The panel's copy is the file owner's edit to make: the two local constants go, the `hidden from the
lead` case for a disabled member stays in the panel wrapped around the shared call because it is a
panel state rather than a validator entry, Orca's `Tone` is mapped at the panel's own edge rather
than in the shared table, and `tests/panel.test.ts:215-226` moves with that deletion since it pins
the panel's own label list, `agent missing` among it. None of the five labels the rules cannot raise
crosses into `src/shared/badges.ts`; a state that genuinely needs one of those words comes as a
ruling first.
Status: accepted, the coordinator's ruling on the fourth difference between the two copies.

**D68 - the quiet file is described by its counts, not by a verdict.**
The frame has no filesystem and no CLI, so every host rule arrives there unanswered: on this machine a
team whose slots name an agent, a model and an effort is four values nobody checked. Its headline read
`Team OK`, with the unchecked count tacked on as a qualifier, and a qualifier does not rescue a
verdict. The answer established two things and no more: nothing was counted against the file and
nothing was reported about it. The quiet reading now says those two things and names the held count
beside them, and no word on the page concludes `OK`, `clean` or `no problems` from a check that could
not be made. `tests/team-editor.test.ts` sweeps every page the frame can draw in every state for the
verdict words and for a bare `OK` standing as a conclusion, and the rows carrying the unchecked count
require the sentence with the digit in it, so the digit stays the held card's length (S8). The amber
tone already waited on the held count, so the colour and the sentence now say the same thing.
Rejected: keeping `Team OK` with its qualifier, which is the cleanliness claim in the first line the
person reads; and dropping the held sentence, which would leave the amber colour with nothing to
explain.
Status: accepted, the reviewer's finding. Bringing `Team OK` under the forbidden cleanliness phrases in
`tests/state-table.ts` is the manifest worker's edit, sequenced after this one so the guard never
forgives wording that has already gone.

**D69 - a headline is pinned by the words of its claim and by the numbers of its counts.**
A headline carries two kinds of thing and each is held the way its own kind can be. The claim a
reading makes about the file is a contract in words, so it is matched word for word against the
sentence the frame writes: that the file will not load as a team and the person's agent is the party
who can fix it (D54), that the file loads as a team with entries reported and each listed under the
card it belongs to, that nothing was counted and nothing was reported. The numbers beside that claim
are behaviour, so they are not written into an expectation: each digit in the sentence has to be one
of the counts the answer carries, and the reported reading is drawn at two lengths so a digit cannot
be a character in the test. Neither half covers the other. A pattern over a sentence's facts is no
test of its claim, because a negation leaves the facts standing: with `The file never loads as a
team, and none of them is listed under a card it belongs to` in place of the reported reading, every
pattern still matched and the suite stayed green, which is the finding that brought the claim back
into the test. And a literal pin of the whole sentence makes numbers into text, which is how a
`1` came to sit in an expectation beside a list of any length. That a reading cannot be produced by
negating it is tested both ways: by the opposite of each reading, named, and by a probe that drops a
negation before every word of every sentence in turn, so catching the flip needs no reviewer's good
wording. Comments belong to this decision too, because they are prose the suite reads: a header
naming two lists over a status of three, or two cards over a frame that draws three, is a defect, and
the sweep that catches a doc comment hanging over nothing covers `src/editor` and adjacency only, so
the pin on a comment's *content* is the assertion the comment describes.
Status: accepted, the reviewer's finding. The probe the review ran on the shipped frame reproduced
on the drawn sentences; each one now fails, and D70 holds the rule that fails them.

**D70 - what the frame may say is a closed set of its words, held against what the frame draws.**

A rule about a screen's language cannot be a list of the words the rule's author
thought of. Two such lists stood in `tests/team-editor.test.ts`: seven verdict
phrases no drawn sentence was allowed to contain, and the same list read over the
frame's string literals. The frame said `Nothing was counted and nothing was
reported. 7 values were not checked on this host, so they are shown as
unverified.` and a reviewer added `It is sound.` to that sentence; every test
passed, because `sound` was not on the list, and `intact`, `as expected`, `in
order`, `error-free` and `valid` were not on it either. A list of that shape is a
record of past findings, not a rule. What the frame may say is now data: sixty-two
words, each recorded with the source literal that writes it, with `#` where a
count goes and `{a|b}` where the answer chooses a word form. Sixteen of them make
a claim about the file - that it loads, that a value was checked, that a card has
nothing in it - and each owes its opposite to a probe that also drops a negation
before every word in turn, so catching a flip needs no reviewer's good wording.

The set is data in `src/editor/frame-sentences.ts`, beside the frame it describes, because a second
suite has to read it: the manifest suite holds the frame's words against the shared claim vocabulary
through `frameClaimViolations`, which takes the forbidden phrases as an argument so neither side of
that comparison is built inside the other. The entries keep their shape - `from`, `text`, `undrawn`,
`negations` - and the check stays in `tests/team-editor.test.ts`, because a set is closed only by the
walk that compares it with what the mounted page draws; a data file cannot check itself. Two guards
hold that seam: the frame's sources test fails if any frame module imports the set, since a frame
carrying its own approval list would approve itself, and an approved word is still required to be a
literal in the frame's own sources, so an entry invented in the data file fails as the unapproved
sentence it is. The module is not `tests/prose-corpus.ts`, which is the export scrubber's adversarial
corpus of near-miss guidance strings that seed the P1 generator; a claim list compared against that
returns zero hits for a reason that means nothing, and the module says so at its top.

A closed set is worth nothing unless something says what it covers, and a set
compared against the three kinds of node its author happened to name covers only
those. `Not checked on this host, the file is fine` stood in the held card's `h2`
and the suite stayed green, while the same clause in the problems card heading
failed two tests - not because one heading is watched and the other is trusted,
but because one of those two sentences happened to be asserted by hand elsewhere.
The set is therefore derived from the drawing. Every leaf of every mounted page is
walked and judged by whose voice speaks it: the file's own text, read off the
fixture that page was mounted from; a rule's line, which has to carry the path the
rule raised it at; or the frame. Everything the frame speaks has to be on the list,
named by the element that shows it, and headings, field labels, badges, the fold's
word, the member placeholder and the refused page are in that walk. A leaf of one
of those shapes that gets classified as somebody else's voice fails as a broken
classification, so a node type cannot be lost by being mislabelled. Field values
are taken apart rather than waved through, because a value is built from three
sources at once: the file's text, the file's bytes spelled as JSON, and the
frame's own words for a key the file never carried. Those last words are the
frame's sentences, and treating them as the file's silence was the second hole -
`the file says it is blank` carried `and the file is fine` green until it was put
on the list. Coverage runs the other way too: twelve words are marked `undrawn`
with the reason nothing draws them and the test that watches them instead, an
approved word nothing draws fails, and a word marked undrawn that a page does draw
fails. `Nothing is shown until the file can be read as a team.` is among the drawn,
which is what stopped an earlier text here from claiming otherwise.

What the set cannot do is named here because a reader will otherwise assume it.
Adding a word to the list is an approval, not a proof. A sentence that is false
about the file, written into the frame's sources *and* onto the list, passes every
test in this file: the set is checked against the frame's words, and a wrong word
the frame agrees to is still a wrong word it agreed to. The set cannot tell whether
a sentence is true, only whether a person agreed to it being said. What it buys is
review visibility and a ratchet: new prose on a page cannot arrive without a name
appearing in this file's diff, and the enumeration cannot be narrowed quietly,
because it comes from the mounted page rather than from a list of node types
somebody keeps. Whether a claim about a file is *established* is a different
question and lives elsewhere - the answer establishes it (D63), the state table
holds what each state may say (D62), and the frame states nothing the answer did
not establish (D68). The rules' own messages are outside this set too: they are the
rules' claim about the file, held by `tests/state-table.ts` and by `CLAIMS`, and a
field's value is the file's text, held by the generated declared-field rows.
Rejected: the vocabulary list, in either direction; a hole in an approved sentence
that matches any text at all, which is how a negation slipped into a reading and
left it approved; comparing the set against a chosen subset of the page, which is
the hole this round fell into; and exempting the words the frame says for a silent
key as though they were the file's.
Status: accepted, the reviewer's finding. The reproductions from both rounds - the
reported reading stated backwards, a verdict word no list contained, and a verdict
word in a card's heading - all fail the suite now.
## Verification rule

**V1 - the slice gates, in this order.**
`npm ci` or `npm install`; `npm run setup`; `npm run build`; `npx tsc -p .` clean;
`orca-ide plugin test .` exit 0; `orca-ide plugin validate . --json` exit 0 with
`needsApproval: true` and never exit 2. `plugin validate` never loads the plugin, so on
Orca 1.4.286 it reports the approval it would need rather than returning `approval_required`;
exit `3` belongs to the commands that load a plugin. `orca-ide plugin check .` waits for the slice
that adds the activation guard which makes it safe to mount the worker; until that guard exists no
slice runs it, because mounting the worker is the thing that can disturb the running host. An agent
never passes `--approve`: that flag is the owner's consent to load, and the owner gives it. Likewise
`plugin dev load`, `plugin install` and `plugin shot` stay with the owner, who is the one person able
to approve a load; a slice reports what it needs approved and stops there.

`orca-ide plugin check .` reads the manifest and echoes each contribution; it starts nothing. A
contributed MCP server therefore passes it while being unable to answer a client at all: with the
server's `command` replaced by `/bin/false` and its `args` by one word no program reads, `plugin
check` still exits 0 with every `issues` and `warnings` array empty, and the broken command appears
in its output only as the text it was given. So `plugin check` is not a guarantee about a server a
person can use. The gate that holds a contributed server up is `tests/mcp-server.test.ts`, which
launches the built bundle over real stdio the way the manifest says and asserts the `initialize`
handshake completes without an error and `tools/list` answers with the expected tool names: a server
that refuses a client's protocol revision, or renames a tool, fails there and passes `plugin check`.
Status: proposed.

**V2 - tests reach a temp directory and fake executables only.**
Every test writes under `mkdtempSync(tmpdir())` and shells out only to fake `orca-ide`, `pi`, `agy`
and `claude` stand-ins written there, whose child env carries a temp `HOME` and none of Orca's
session variables. No test reads or writes a bot folder, the Orca data folder, or the Orca install,
and `tests/privacy.test.ts` asserts the harness stays inside its own directory. A stand-in compares
every argument of a call, the tenth and later included; a bare answer repeats, while an array is a
queue at any length and a call past its end exits 127; and rewriting a command's table restarts its
queues. `tests/fake-cli.test.ts` pins each of these.
Status: proposed.

**D73 - a write screen reports what it did to the file, and promises nothing a person has to do afterwards.**
Four surfaces touch a team file and each can prove a different amount, so what each may say follows from
what it can observe rather than from how the sentence would read.

The one change a person can start from the page is the panel's member enable switch
(`src/panel/panel.tsx`, `setMemberEnabled` in `src/worker/main.ts`). It edits the file as its own text
rather than as the validator's normalised team, so the keys the person wrote and the order they wrote
them in come back out and no default the validator invented is written in; it changes one key, writing
`"enabled": false` or removing the key when the member is shown; `saveTeamFile` writes atomically and
reports `unchanged` when the file already held exactly those bytes, so a repeated press is a no-op and
not a rewrite. It refuses rather than writing when the request named a path that is not the file the
plugin reads, when the file does not parse, when no member holds that name, and under the plugin-check
guard; D53 keeps it from rewriting a file carrying a key this version does not know. So what this save
establishes is four things: the value asked for was the value written, the write landed, the file still
parses, and the roster now on disk. A screen may show those and nothing beyond them. The panel's
press-and-answer test is what holds this: `tests/panel.test.ts`, "the enabled toggle is one request, and
the panel draws the answer it gets back" (`:421`), mounts the roster, presses the `Switch` labelled
`Verifier`, and keeps the redrawn screen to the answer the worker sent back - one request naming the
member and the value it should become, and the toggle showing what the file now holds rather than what
was clicked.
A refusal carries its reason in the worker's answer, which is where a reason for a refusal belongs.
Whether a screen renders that reason is a separate matter, held by no test, so no sentence of this
decision depends on it, and none of them describes the words a refusal answers with.

Every other change to a team file goes through the owner's agent and the bundled team CLI, which proposes
before it saves: an edit yields a proposed document and a reviewable diff, or the whole proposed file when
a diff cannot be produced, and the current bytes are backed up before the save. The CLI's gate is that
proposal and that backup; `--approve` is Orca's plugin-install flag and belongs to no CLI command here, so
no screen should describe a save as approved in the sense that flag carries.

The plugin also writes three of its own artefacts at activation, the stable server copy, the skill set and
the team CLI (`src/worker/main.ts`). Each is guarded by the ownership header D35 describes: a file with no
such header, one naming a different plugin, and a copy of this plugin carrying a newer version are all left
alone. A file already carrying this plugin's header at a version not newer than the running one is the
plugin's own stable copy, and the running plugin's bytes replace what stands there, a hand edit included;
those three paths hold plugin-owned artefacts, never a person's team file. Those artefacts
are named here because "the agent is the only writer" is true of team files, which is what D54 and D36
govern, and false as a general statement, and a rule with a false premise in it gets broken the first time
somebody checks. The MCP server's two tools are read-only: it never starts a worker and never writes a
team file.

Therefore **no surface of this plugin may promise an outcome that depends on a person pressing a button
later, or on an agent choosing to act afterwards.** `the lead will now see`, `the lead now sees`,
`will now receive` and `installed for the lead` are refused because each asserts a future consequence of an
act that has not happened: the plugin writes bytes and receives no acknowledgement about who reads them, so
neither the lead's attention, nor a delivery, nor a person's installation is anything a screen here can
confirm. The tense a write screen may use is the one it can prove, about the file: which path, whether the
bytes changed or already were those bytes, and the roster re-read from disk after the write. This rule
already existed as the doc comment on `setMemberEnabled` and as `WORDING.writeSays` beside the write class
in `tests/state-table.ts`; a comment on the function doing the refusing is a rule citing itself, and that
is what this decision replaces.

Each refused phrase belongs to the **`write`** class, and a fifth phrase is argued against this decision
rather than against a comment. `installed for the lead` belongs to the **`installation`** class as well and
is refused in both: the plugin installs nothing for a person, and the sentence it may say about its own
activation, that it installed its own server copy, skill set and CLI, is a different and provable claim.
Rejected: confirming the lead's attention because the file now names the member, which mistakes a byte
change for somebody reading it; leaving the four phrases resting on the list's own description of a refused
shape, which is policy by taste; and moving them into the `installation` class only, which would leave write
screens free to promise a delivery. If this decision and a phrase's authority ever disagree, the decision
governs and the phrase changes.
No surface may render `the lead will now see`.
No surface may render `the lead now sees`.
No surface may render `will now receive`.
No surface may render `installed for the lead`.
Status: accepted for the half the suite holds. The tense a write screen may use is held by the press and
its drawn answer (`tests/panel.test.ts:421`), and by the rows of `tests/state-table.ts` that forbid the
promising readings. What is *not* held is the wording a refusal answers with: the three reasons this
decision names - the mismatched path (`the change named <target>, which is not the file the plugin reads
(<path>)`), the file that does not parse (`<path> is not valid JSON: <reason>`) and the absent member
(`<name> is not a member of <path>`) - are spelled by `src/worker/main.ts` and `src/worker/teams.ts` and
asserted by no test, and the panel's one refusal render hands the screen a synthetic plugin-check reason
(`panel.test.ts:445`) rather than any of these. So this ruling governs what a screen may promise about the
file, not the sentence a refusal carries, and those three unasserted reasons stand as a named debt against
the worker's suite.

**D74 - a team file opens in Source, and the Team view is opt-in from the tab's toggle.**
The plugin contributes one custom editor, for the `*.team.json` suffix, and its `priority` settles a
question the plugin would otherwise answer for everybody: whether a team file arrives in the plugin's own
frame or in Source. The owner's ruling, as this slice's brief records it, is that the team editor is "an
opt-in view, not the way a team file opens", so `orca-plugin.json` carries `priority: "option"`: a
`*.team.json` file opens in Source like any other file, and the tab's view toggle offers `Team` beside
`Source`, where the entry's `title` is the word the toggle and the tab show.
`tests/walkthrough-manifest.test.ts:94` pins the value and that file's remaining tests pin the selector
beside it.

**Who decides, under each value.** `default` means matching files open in this editor, and Orca 1.4.286's
`out/shared/plugins/contributions/plugin-custom-editor-contribution.js` holds the rule that makes the
choice a real one rather than a label: files the host opens itself (`.json`, `.ts`, `.md`, `.csv`,
`.yaml`, lockfiles, `.env`) always behave as `option`, while "a longer suffix such as `.sketch.json` is
not one of them and opens by default". `.team.json` is exactly such a longer suffix, so under `default`
this plugin decides, in every repository on the machine, that a person's team file is read in its frame.
Under `option` the host opens Source and the person decides, one file at a time, from the toggle. The cost
is measured at the tab: reaching the Team view spends one click that opening Source does not, and reaching
Source spends nothing it did not spend before. That one click per file is the cost the owner accepted, and
what it buys is that the plugin no longer decides how a file in somebody else's repository is read.

brief 127 gives the naming rule (`<team>.team.json`) and brief 128-131 states this ruling as shipped
behaviour: the editor is registered for the suffix, a team file opens in Source, the tab's toggle offers
`Team` beside it, and one click per file is the cost. The spec says what a person sees. What this
register alone carries is who decided it, that `priority` is the field deciding it, and what the click
buys.

Rejected: `default`, which reaches into every repository's file openings to put this plugin's frame in
front of a team file; a `filenames` entry to narrow the selector, which the host's shared matcher ranks
above every suffix match host-wide while its schema refuses `* ? / \ < > : " |`, so it can state only a
wider selector than the naming rule and never a narrower one; and dropping the selector altogether, which
the `CustomEditorContribution` schema refuses, since an editor "must list at least one extension or file
name", and which `dev/browser-targets.ts` and `tests/team-editor.test.ts` both resolve the editor by.
Status: accepted, the owner's ruling on how a team file opens, landed by `57a101a` and pinned by
`tests/walkthrough-manifest.test.ts`.

**D75 - an install asks what stands at the path before it writes, and keeps five limits in the open.**

Three files are installed into folders this plugin shares with other people's installers: the stable
copy of the MCP server, the shared `SKILL.md`, and the team CLI. All three are written by the same
two steps, `preWriteState` then `writeObservedFile`, both in `src/worker/fs-writer.ts`, and both are
reached through `installOwnedFile` in `src/worker/mcp-copy.ts`, which the stable copy, the skill and
the CLI each call, so no installer can be the one that forgot to ask.

**The three states, and what each permits.** `preWriteState` answers one of three things, and a write
may act on two of them. *Proven absence* means the filesystem itself said the name is not there, or
that a component above it is not a directory; those are the codes `isAbsenceError` in
`src/shared/team-target.ts` holds, asked of an `lstat` by `entryKindOfLstatError`, the same codes the
read side asks, so the writer and the reader cannot disagree about what a code means. *Read* means
bytes are in hand, which is what an ownership header is judged from. *Blocked* is everything else, and
everything else is not absence: `EACCES` on the file or on a parent, `ELOOP`, `EIO`, and a name that
`lstat` called a file and the read then gave no bytes for. Proven absence creates. Bytes in hand
settle ownership against the header D35 describes. Blocked stops the run before the folder is made,
before any temp file is opened, and before any rename, and it is reported as its own outcome,
`blocked`, which is neither `refused`, a judgement about a file somebody did read, nor `unverified`, a
judgement about bytes this run put there. `writeFileIfChanged` asks the same question itself and throws
`WriteBlocked` rather than returning `wrote: false`, because a caller that reads "did not write" as
"nothing needed writing" would report an unchanged file it never touched.

An answer counts because `preWriteState` gave it, not because it has the right shape. Each answer is
recorded in a module-private registry alongside the path it was observed at, the adapter that answered,
and whether it has settled a decision, and `writeFileIfChanged`
honours a supplied state only when that registry holds the very object for the very path being written,
for the very adapter the write goes through, and unsettled by any earlier decision; a value a caller
built, cloned, or round-tripped is no answer at all, an answer from another adapter is somebody else's
view of one name, and a settled answer is one a decision has already been made on. The writer's asking is
the guarantee, not a step a caller can talk it out of taking, and the membership, path, adapter and
settled tests are separate, so one path's answer cannot be spent at another and one adapter's view cannot
settle another adapter's question.
The bytes behind an answer are kept in that record and never travel to the caller: a handle is a frozen
receipt of the kind, the path, and for a blocked lookup the cause, and `observedBytes` is the only road
to the bytes, minting a fresh copy on each call. A typed array with elements cannot be frozen, so an
answer whose bytes the caller could hold is an answer the caller could rewrite before handing it back,
and the writer would then compare against the rewrite.

**Two doors, one rule about an answer.** A write that claims nothing about ownership and a write that
does come through different doors, and what differs is what a mismatch costs. **A policy write goes
through `writeObservedFile`, which requires the answer to be this module's own, asked at this path, of
this adapter, and settled by no earlier write, and refuses before the folder is made, before any temp
file is opened and before any rename.** It refuses with `WriteStalePairing`, whose wording names the
pairing and never a read that failed, because a refusal reads nothing: the operations recorded across one
are empty, which is what makes "before any filesystem mutation" a measurement rather than a claim. **A
refused pairing retires the judgement rather than patching it: `installOwnedFile` takes the whole
ownership decision again from a fresh observation, and an install that cannot pair within
`PAIRING_ATTEMPTS` rounds reports `blocked` instead of writing.** A stale judgement describes a file this
write would not have seen, so it is not repaired, and the bound is what keeps the retry honest against a
rival that keeps making the answer stale. The writer's own door, `writeFileIfChanged`, keeps asking itself
when an answer handed to it has gone stale, because a caller with no policy has no policy to be
inconsistent about. `a policy write refuses an answer an earlier write already settled, before it touches
the filesystem`, `a policy write refuses an answer from another path, another adapter, or nobody, before
it touches the filesystem`, `a write that fails partway spends its answer, and the next call asks the
question again` and `a blocked answer is spent as well: when the block clears, the same answer buys a
fresh look` in `tests/fs-writer.test.ts` hold the doors and the spending, and `an install whose pairing
went stale mid-write is refused before anything is touched, and the stranger keeps its file` in
`tests/mcp-copy.test.ts` puts a rival's headerless file at a path this plugin owns, settles the answer in
between, and requires the stranger's bytes to still be what stands there afterwards. That last case is
reachable only by driving the two layers in the installer's order: `installOwnedFile` issues its answer
one statement before using it, through one adapter, and only the writer settles an answer, so no outside
actor can stale the install's own pairing. The refusal is therefore a contract held against the next
caller who caches an answer, retries around a blocked path, or routes a write through a second adapter,
which is the shape the adjudication reached by hand.

**A settled answer is evidence for nothing further: `observedBytes` withholds its bytes once a write has
decided on them, so one answer settles one question at either door.** The spending that decides a write is
the same spending that retires the bytes, or one answer could buy a write and then be read again to judge
whose file the path is, which is the same mixing seen from the other layer. **Every outcome says whose
look at the path it rests on: `reobserved` is `false` when the write decided from the answer it was handed
and `true` when it asked the filesystem again.** The no-op's sentence, `the file already holds these
bytes`, is a present-tense claim about disk that is really a claim about one look at it, and the field is
what lets that sentence stand without saying more than the code knows; the sentence itself is unchanged,
because what was missing was not honesty but the one boolean that made it checkable. A no-op records
nothing at all now, the parent folder included, since the folder is made on the way to a temp file and a
run that decided to leave a file alone has no business creating anything beside it.

**A handle with no bytes behind it is a programming error, not an I/O condition, and the `blocked` wording
it produces is a tripwire rather than a diagnosis.** `observePreWrite` answers `read` only when `fs.read`
gave bytes, so an issued `read` answer always carries them, and `every answer that says bytes are in hand
carries them, so the no-bytes branch stays a tripwire` in `tests/fs-writer.test.ts` holds that, which is
what keeps the branch from widening into something reachable. It stays a returned `blocked` rather than a
throw for the same reason the other refusals do: this layer already fails closed, the owner-visible
family is `refused`, `unverified` and `blocked`, and a throw here would trade a refused install for a
crash in the activation path, where the person running Orca sees no answer at all.

**What the writer guarantees, and what it does not.** The writer guarantees an observation: the three-way
question is always asked, and no caller can fabricate the answer or edit the bytes behind it. The writer
does not decide whose file the path is: called directly, it replaces a file it can read. Ownership is
`installOwnedFile`'s policy, and a caller that needs an ownership decision goes through `installOwnedFile`
rather than the writer. The same three sentences stand above `writeFileIfChanged` in
`src/worker/fs-writer.ts`, and `tests/decisions.test.ts` requires them word for word in both places.
`a readable foreign file is the writer's to replace and the installer's to refuse` in
`tests/fs-writer.test.ts` puts one file's bytes through both layers, so the boundary is a checked thing
and not a comment somebody may improve away.

A read that answers `undefined` settles nothing by itself: a file nobody may open, a read that went
wrong, and an absent name all answer that way, and the three have three different endings. Only the
filesystem's own no-such-name codes count as absence, which is why the entry is asked before the read,
and why an unreadable file is a reason to stop rather than a licence to create. An ownership header
can only be judged from bytes that came back, and nothing read afterwards can say what stood at a name
this run replaced without asking.

**Five limits, stated rather than assumed.** None is a bug to chase, and each is a thing the code and
the wording must not claim otherwise.

- The state and the rename are two operations. Between them a process that can write the folder can
  put anything at the path, and an `lstat` or a re-read immediately before the rename is refused by
  the same race it means to close, so none is attempted. What an install guarantees is about the state
  the plugin could see before it wrote, not about what an independent writer did during the call.
- The path is opened again for the probe (`runCheck` in `src/worker/main.ts`), after any read-back. A
  read-back attests that a file answered at one moment; it does not attest that the bytes Orca goes on
  to execute are those bytes, and the folder names above the path can be repointed between the two
  moments as well.
- Byte equality is not identity. `readBack` in `src/worker/fs-writer.ts` and `installedOutcome` in
  `src/worker/mcp-copy.ts` attest that the bytes at the path equalled the bytes this run expected at
  the moment of a no-follow read; a name replaced with a file of the same bytes right after the rename
  reads back the same and is reported the same. No surface may call that the identity of the file or a
  promise about what happens next.
- Permission bits are attested together with the bytes, or the write does not happen. No bits question
  is asked of the name. Two members of `WriteFs` answer it, one for each look: `WriteFs.mode` answers the
  record `preWriteState` issues, and `WriteFs.observeFile` is the single question the read-back asks,
  returning the bytes and the bits of a file opened once, without following a final-component link.
  Neither takes a pair from two opens, because the name can be pointed at another file between them and
  bytes from one file under bits from another describe no file at all.
  `preWriteState` issues carries those bits beside its bytes, `WriteOutcome.mode` carries the bits the
  write decided on, and `readBack` is handed them, so a success word means bytes and bits together on
  either door: `installed` and `unchanged` from the install side, `saved` and `unchanged` from the save
  door in `src/worker/save-contract.ts`. That is earned rather than assumed at both. `installedOutcome` in
  `src/worker/mcp-copy.ts` reads the bits out of `WriteOutcome.mode`, and a run whose answer learned
  none and whose caller chose none has nothing to hand the read-back, so a byte-equal file under that
  answer is `unverified`, on a reason that says the bytes came back and the bits never did, and never
  `unchanged`; the same is true of a byte-equal install whose record learned bits and whose file then
  answers nothing when the read-back asks again. `writeProposal` asks the same two questions of its own
  two words, so a byte-equal save that settled on no bits is `written-but-readback-failed` on a reason in
  that shape, and a proposal whose bytes already match is written by the writer instead of being compared
  against the preview's copy of the file, which is what puts a look this run took after the approval
  behind both halves of `unchanged`. It is what lets `installSkillSet` gate the harness links on those two
  statuses: no root is linked at a shared copy whose bits this run did not attest.
  The create road settles bits as deliberately as the edit road, and now says so: `createFileIfAbsent`
  sets them with `fchmod` on the descriptor its `O_EXCL` open made and carries them out of the call in
  `CreateOutcome`, and `writeProposal` hands those bits to the same read-back the edit takes, so `saved`
  from a create is earned by both questions rather than by the byte question alone. A create whose bits
  do not come back is `written-but-readback-failed`, on a sentence that says the bytes landed and the
  bits did not, and a create is never answered `saved` on a look that asked only about bytes.
  What this module cannot do is learn the bits of a file that stands under a
  link without following the link, so a name that is a link when the bits would be known answers nothing
  and `runWrite` throws `WriteModeUnknown` before the folder, before the temp file and before the rename;
  the installer reports that run `blocked`, and a file that comes back carrying permission bits nobody
  here chose is `unverified` rather than `installed`. A bits question asked of the *name* instead, which
  is what `statSync` answers, follows the link and returns the bits of a file this call has no claim on,
  so it is not the mechanism; the honest alternative to this limit is a way to attest bits without
  following, not a heuristic about when following looks safe.
- The member switch says `unchanged` before the door, and the word is about a field, not the file.
  `setMemberEnabled` in `src/worker/main.ts` returns `{ status: "unchanged" }` when the member's
  `enabled` flag already holds the value the press asked for, above the save contract and without
  reaching `writeProposal`, so the file is asked nothing: neither the entry, nor the bytes, nor the
  bits. The look behind the word is `loadTeamFile`'s read of the text, and a read that follows a link
  and asks no bits question cannot attest a file, so this is the switch's claim about one field and
  not the door's attestation; the words that attest a file are the door's `saved` and `unchanged`, and
  `dev-docs/worker-save-contract.md` says a surface showing this one has to keep them apart. What makes the
  word safe is what follows it, which is nothing: no write, no folder, no temp file and no rename.
  `the member toggle for a value the file already holds is answered before the door, and asks the file
  nothing` in `tests/save-contract.test.ts` measures that rather than arguing it, by holding the write
  adapter's record empty across the whole press. What that measures is the absence the safety rests on,
  which is that no folder, temp file, rename or other mutation followed the word. It does not by itself
  prove the door was never entered, because a byte-equal press that went through the door would leave the
  same record empty; that half of the claim is carried by the same test checking that the guard sits above
  the door's `writeProposal` call in `src/worker/main.ts` rather than below it. The way out is named and
  priced, not hidden. Deleting that early return leaves the
  door to answer the press, and the suite accepts it today: everything passes but the two tests whose
  subject is this short-circuit, the toggle test named a moment ago and this entry's own test in
  `tests/decisions.test.ts`, and both are rewritten along with such a change rather than defended
  against it. What
  it costs is behavior on the plugin's one in-UI write, which is the owner's to believe, because a
  press that changes nothing then runs the whole save gate, so a press on a file the gate refuses
  comes back a refusal where it now answers a no-op, and a member's `instructions` that match the home
  directory are exactly such a file, one the save gate refuses and `loadTeamFile` accepts. The cheaper
  closing was refused on its own grounds: asking `WriteFs.mode` in the handler
  answers a bits question outside the door, where no code is checking that the question was asked,
  which is the thing this entry exists to keep from happening.

**A check writes nothing, and the writer is what keeps that promise.** The door refuses a write it can see
coming, but the door decides from a read it took earlier, and a promise that rests on the file not moving
afterwards is not kept, it is hoped for. The byte-equal route makes the gap live rather than theoretical,
because a save whose bytes already match is let past the door's guard on purpose. So the run hands the
writer the rule as well, as `WriteVeto`, and `writeFileIfChanged` and `createFileIfAbsent` are asked that
rule after their own observation has decided a write is needed and before the folder, the temp file, the
exclusive create or the rename. A file that moved in that window comes back `refused` with `plugin check`,
`wrote: false`, nothing made and nothing renamed, and no path through this door reaches a mutation while a
check is running. What the byte-equal route still buys is the writer's own no-op and the look behind it,
which is what `unchanged` means here.

Because of the second limit, a status line about an install says what this check did, not what is
running: `this check did not start the stable MCP server` for a refusal or a blocked path, and `this
check did not start or verify the stable MCP server` for an unverified copy. A server started before
the check, by the host or by any other process, may be running on that path, and no branch of this
check knows or controls that. Failing closed on a platform with no equivalent of `open(O_NOFOLLOW)` is
likewise this check's decision about its own probe, and nothing wider.

Two rules follow for the line itself. It names the path once, at the front, and the installer's reason
is written to be read after it, so a person reads one path and not two. And an unverified copy is
described by what this run did: `this run wrote the bytes, and the bytes at the path could not be read
back`, against `this run wrote nothing, and the bytes at the path could not be read back`. The file
cannot say which of those two happened, and they are facts a person acts on differently.
Rejected: a read failure counted as absence, which is the hole this entry closes; deleting a name the
run did not create in order to tidy up after a blocked write, which is the finding D55 records about
the temp file; an `lstat` before and an `fstat` after an ordinary open as a substitute for the no-follow
read, which still races and confirms a descriptor rather than the path; a bits question asked of the
name at the moment of the write, which follows a link into a file nobody offered; and any sentence
claiming a foreign file is protected absolutely, which the first limit forbids.

**A failed write says what its temp file is.** The exclusive open refusing a name somebody already took
is the one failure that proves this call never wrote a byte to that name, so the answer calls it a temp
name that was already taken and says this call wrote nothing to it; a failure after the open is this
call's own residue, and is named as this call's temp file. `describeTempTaken` and `describeTempLeft` in
`src/worker/fs-writer.ts` hold the two sentences, and `WriteFailure` chooses between them with
`isExistsError`, the code `createFileIfAbsent` already reads. Neither name is removed here, for the
reason D55 records: resolving a name this call does not own is how a rival's file gets deleted, and the
two sentences send a person to different acts on the same-looking leftover.
Status: accepted, and pinned per installer by `tests/mcp-copy.test.ts` ("a
stable copy nobody may read is blocked before anything is written", "a stable copy whose bytes never
come back is blocked, whatever the entry claims"), `tests/skill-copy.test.ts` ("a skill nobody may read
is blocked before anything is written", "a team CLI nobody may read is blocked before anything is
written", "a skill whose bytes never come back is blocked, and no harness root is linked to it"),
`tests/worker.test.ts` ("a stable copy the plugin cannot read is blocked, and the check says it started
nothing"), and at the writer's own door by `tests/fs-writer.test.ts` ("a fabricated absence is no
answer: it cannot replace a foreign file the plugin cannot read", "a fabricated read is no evidence
either: it cannot make a changed file look unchanged", "an issued state is the writer's answer, and a
copy of that state is not", "an answer about one path is not spent at another", "an issued answer's bytes
belong to the writer, and scribbling on them changes nothing", "a readable foreign file is the writer's to
replace and the installer's to refuse", "a policy write refuses an answer an earlier write already
settled, before it touches the filesystem", "a policy write refuses an answer from another path, another
adapter, or nobody, before it touches the filesystem", "a policy write that keeps its answer decides from
it, asks nothing more, and says which look it used", "a write that fails partway spends its answer, and
the next call asks the question again", "a blocked answer is spent as well: when the block clears, the
same answer buys a fresh look", "a settled answer hands no bytes to a new ownership judgement, and a live
one still does", "every answer that says bytes are in hand carries them, so the no-bytes branch stays a
tripwire"), and in the installers by `tests/mcp-copy.test.ts` ("an install whose pairing went stale
mid-write is refused before anything is touched, and the stranger keeps its file"). The permission-bit
half is pinned at the writer's own door by `tests/fs-writer.test.ts` ("a name pointed at a 0o666 file at
the moment of the write leaves the bits the record knew", "a name turned into a link between the entry
question and the bits question is refused, not answered from the link", "a file widened between the
answer and the write is left at the bits the answer knew", "a name that is a link when its bits would be
learned is refused before anything is made", "a caller-chosen mode needs no bits question at write time,
and the answer says so", "a write onto proven absence asks the path no second question, even when a file
appeared", "the bits a write decided on travel with its answer, whichever ending it took", "a record
that learned no bits answers the write on its own, and the path is asked no second bits question",
"a byte-equal file under a record that learned no bits is the no-op, and the no-op asks the path no
bits question"), in the
installers by `tests/mcp-copy.test.ts` ("an install whose file comes back at widened bits is unverified,
and the answer names the bits", "an install onto a name that is a link is blocked before the folder, the
temp file and the rename", "an adapter that will not answer the bits question leaves the install
unverified, not installed", "a byte-equal stable copy at 0o666 whose bits this run never learned is
unverified, not unchanged"), by `tests/skill-copy.test.ts` ("a byte-equal shared skill at 0o666 whose
bits this run never learned gets no harness link"), and at the save door by
`tests/save-contract.test.ts` ("a byte-equal no-op
whose read-back cannot be read says nothing was written", "a save the writer found already matching is
unchanged, whatever the proposal expected", "a save onto a name that is a link is refused before a temp
file is opened, and says bits not bytes", "a save whose file comes back at other bits is not reported as
saved"). The two temp sentences are held by `tests/fs-writer.test.ts` ("a temp name the open refused is a
name taken, and a temp file this call wrote is its own").

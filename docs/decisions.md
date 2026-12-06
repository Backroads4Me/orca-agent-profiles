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
warns "rarely resolve once copied"), and hand-rolling a validator is rejected because brief 334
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
for `platform: browser` measures 707,867 bytes in the panel's shape and 747,348 in the editor's, against
the 1 MiB per-file limit the authoring guide gives the browser sandbox. The two shapes differ because the
panel keeps `orca` external and the frame keeps nothing external, which is also why a shared module that
imported `orca` would build for one and fail the other. Roughly 75% of the budget goes on one import, so
S8 keeps each shipped file under the limit by minifying, by building against `zod/v4-mini`, or by keeping
the schema out of the panel's bundle; `tests/paths.test.ts` asserts that ceiling in both shapes with the
options the build really uses, so the size is measured by a gate and not by guesswork.
Status: proposed. The slice brief says "import it bare"; the host makes that impossible, so this needs the owner's blessing.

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
exempt from the host layer, because brief 150-151 settles an unresolved profile by remapping it or disabling it; `checkDisabledMembers` turns those checks back on for a surface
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
its listed ids carry (brief 297-299); a bare id listed among suffixed ones answers `"unknown"`,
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

## MCP server and stable copy

**D13 - the MCP server is one bundled file with zod inlined.**
That satisfies brief 225, "one dependency-free Node file, no install step", and brief 334, "one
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
Paseo returns notes and launch settings from one tool; splitting the read in two is what keeps the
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

## Writing to disk and to the host

**D17 - export goes through `files.saveAs` from a panel control press, with no worker-side fallback
to a typed path.**
The host never lets the plugin learn the path. A worker-side write to a path the owner typed would
be a second destructive path for the same effect. The scrubber must reach zero unresolved matches
before the save opens.
Status: accepted, amendment 38.


**D45 - the scrubber and the privacy gate run one rule list with one scan.**
The scrubber scans every string a team file carries, at its dotted path: `team.description`,
names, ids, the lead's and members' text, `folders`, and every fallback's `when` and `for`
(amendment 59). Brief 140-146 says what must be caught, not which fields may be skipped, and a
team file that leaves the machine carries all of them. `scrubFieldsOf` walks the value rather than
a list of known keys, and `tests/scrubber.test.ts` plants a secret in every string leaf it reads
from the team schema itself, so a field added to the schema later is tested without being listed.
`src/shared/secret-rules.ts` holds the classes of brief 140-146 once - private key, token prefixes,
the HTTP Authorization value, credential pairs, URL userinfo, email and ssh targets, IPv4, the
bot folder, the owner's home and the generic unix, macOS and windows home roots - as
`exportRules(home)`, and holds the scan, `matchRules`. `src/shared/scrubber.ts` runs exactly that
list on each field, and `dev/privacy-gate.ts` runs exactly that list on each committed file beside
its own identity words (bot name, account, host, model id). Both scan whole text, so a value on
the line after its key is found by both or by neither. `tests/scrubber.test.ts` holds the two
consumers to the one list in both directions, rule object for rule object, and runs the same
multiline text through both and compares what each found.
A rule matches a secret, not a sentence. Each class whose candidate shape prose can share also
carries the positive signal prose lacks: a token's character mix (a digit beside a letter, or both
letter cases) after an issuer prefix or a credential key, an explicit `Authorization` header
name, Base64 that decodes to a `user:pass` pair for a bare Basic value (which catches a short
pair at any length), a JWT or a 16-character digit-and-letter value for a bare Bearer, a quoted
value, octets of 0 to 255 not introduced as a version, and an account segment under a home root.
`tests/prose-corpus.ts` holds role descriptions, tier sentences, algorithm names, version strings
and path-like names that sit next to each class; every entry must scan clean in both consumers.
One span of text is one finding: rules claim spans in list order and an overlapping match is
dropped, so a password URL is url credentials and not also an address, and a path is one class
however many roots it holds, which keeps an owner from accepting one class and being blocked by a
phantom second. The macOS and unix roots also refuse a drive-rooted path on their own.
The scrubber reports field path, class, count and a digest of the field text, never a match, and
it refuses export until every match is removed or accepted, which is D17's condition (D49).
Status: accepted, S4 round-1 and round-2 reviews.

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
The npm scripts resolve it the same way through `dev/orca-cli.sh`.
Status: accepted, amendment 40.

**D43 - the Node CLI module is the single truth for resolution; `dev/orca-cli.sh` is pinned to it.**
`src/shared/cli.ts` implements D19 and is what the plugin code calls; `dev/orca-cli.sh` stays what
the npm scripts run, so neither can be deleted without breaking the other's user. A test runs both
over the same fixture trees across the whole matrix - env command, home binary, PATH binary, none -
and requires the same executable, forwarding the arguments whole, and the same loud failure where
nothing is there. Neither implementation may choose a bare `orca`, and a named `ORCA_CLI_COMMAND`
that cannot run fails there rather than falling through to the next candidate: silent fallback would
point the plugin at a different Orca than the caller named.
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

**D48 - under `APS_TESTING` the CLI layer refuses the live host.**
Loading `dev/fixtures.ts` or `dev/fake-cli.ts` sets `APS_TESTING`. Under it, `resolveOrcaCli`
refuses an env whose `HOME` is the real home before probing anything there, and neither resolution
nor `runCli` hands back or executes a program whose real path lies outside the system temp
directory, where every stand-in lives; the real `orca-ide` resolves into Orca's install folder and
is refused the same way. A test that forgot to point its env at the stand-ins stops at the mistake.
`tests/cli.test.ts` proves the guard fires with `/bin/true` as the decoy, which is harmless if the
guard ever stops firing, and walks every test file's imports to require that any file reaching
`src/shared/cli.ts` loads the harness. Each of the three resolution steps requires an executable
regular file, and the matrix that pins `dev/orca-cli.sh` to the Node resolver covers a
non-executable file and a directory in an earlier `PATH` entry.
Status: proposed.

**D49 - an accepted finding is bound to the text it was accepted for.**
A finding carries `digest`, SHA-256 of the domain-separated field text, and an acceptance names
path, class and that digest (`acceptFinding`). Editing the field, pasting a second match of an
accepted class, or moving another member's text into the slot changes the digest, so the
acceptance resolves nothing and the finding blocks again. The digest identifies the text without
carrying it, so a report or a log that holds it holds no matched value. An acceptance of
`{ path, rule }` alone does not type-check, because that acceptance would survive an edit.
Status: proposed.

**D50 - known limits of the scrubber.**
Three shapes sit outside what the scrubber can judge, each because closing it would flag ordinary
prose or cannot be done from shape alone. Two get through; the third is flagged though it is not a
secret. They are the scrubber's documented boundary.
- A token whose body is split by a line break, such as `sk-` plus half a token on one line and
  the other half on the next, is not joined. Joining lines in front of issuer prefixes would build
  matches out of adjacent words, which is why the gate also keeps secret shapes off its seams fold.
  A value split from its key or scheme (`api_key:` then the value on the next line) is caught.
- A field whose whole text is a low-entropy secret, such as a bare IPv4 address and nothing else,
  can be confirmed from its D49 digest by guessing candidates: a hash of a guessable input is
  guessable. The digest carries no part of the value, and prose around the value puts guessing
  out of reach.
- A four-part version string whose parts are all 0 to 255, such as a release number of the form
  `1.4.28.<n>` written after the word `release`, reports as an ipv4 address unless a `v` or the
  word `version` introduces it. Shape alone cannot tell such a version from an address; the owner
  accepts the finding. (This file cannot spell the example out: the privacy gate reads it too.)
Status: proposed.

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
Status: accepted, amendments 20 and 21. Amendments 19 and 22 are **DEVIATIONS** - from brief 6.2's
wording and from brief 5 respectively - and are on the owner's list for blessing; they are
implemented, not dropped.

## Status bar

**D27 - the status bar item's command opens the current team file, or answers with text.**
No plugin-callable host method reveals a plugin's own sidebar panel, and no built-in command action
does either. So the item opens the current team file with `editor.open` when that file lies inside
an Orca workspace, and otherwise the worker command returns a string naming the panel and the
problem count, with the item's tooltip saying where the panel is. `commands.run` with the sidebar
toggle is never used: it toggles state the plugin cannot read and can close the sidebar.
Status: accepted, amendments 17 and 18.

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

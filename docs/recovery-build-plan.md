# Agent Profiles recovery build plan

## Outcome

Deliver the product in `agent-profiles-plugin-brief.md`: a user can create or import a team, choose a lead and members, validate it on the current host, install it, and dispatch work using the selected profile. Keep the CLI and authoring skill as useful alternate surfaces, not as the only way to make a team.

The brief is the acceptance authority. The decision that the UI only displays team files conflicts with the brief's UI editing and team actions. Treat that as a product deviation to correct, not as a platform restriction.

## Platform capability

Orca does not expose a native agent-profile record that this plugin can create. A team is this plugin's own JSON format, which is a different thing. The plugin runs a trusted worker with Node.js access and already writes files through `src/worker/fs-writer.ts`; `src/worker/main.ts` uses that writer for the member toggle, and activation writes the plugin's stable server, CLI and skill copies. The panel runs in a renderer and asks the worker to perform file operations.

Therefore, "the plugin cannot write team files" is not a platform limitation shown by this repository. The one-toggle rule is a product choice made to avoid stale form edits, not a consequence of Orca forbidding writes. Keep the shared atomic writer and the validator. The current member toggle does not compare the file's bytes immediately before it saves, so the new proposal and save contract must add and test the stale-read check, the preview and path targeting rather than assume they exist. Orca's user approval and plugin trust model remain in force.

## Verified starting point

- The team CLI has help, preset listing, dry-run creation and file-location guidance.
- A dry run of the starter preset creates a well-formed file with blank agent choices. It is not dispatchable until the lead and at least one enabled member have usable agent choices.
- The MCP server returns profile guidance and launch settings. It does not launch a worker. The lead's dispatch instructions must use the returned settings when it calls Orca's worker-start command.
- The no-team panel now points the owner to the authoring skill. The skill edits files but does not design a roster or complete the launch and dispatch path.
- The CLI distinguishes known blocked, verified and unverified runnability. Preserve that distinction.
- Tests use temporary directories and fake executables. They do not prove the live Orca panel or live MCP delivery; the owner performs those checks.

## Product and safety rules

1. A team is `clean` only when the save gate and requested host checks have no blocking findings, the lead has an agent, and at least one enabled member has an agent. `runnable` means that same condition. Blank slots on other members do not block `clean` but are always listed in the report. A team whose lead or every enabled member is blank is never clean. Unknown host facts never produce a clean or runnable verdict.
2. The team file is the canonical source. Every UI edit goes through the worker's shared writer, validates the whole proposal and checks that the file has not changed since it was read.
3. A write to a team file shows the target and proposed change before it happens and requires an explicit user action. The plugin's own artifacts written at activation (stable server copy, skill set, CLI) are exempt; they keep their ownership guard. No agent or worker adds `--yes` without showing the proposal and getting approval.
4. No automatic choice between ambiguous files, members or host mappings. Ask the owner.
5. Unknown schema versions are refused. The schemas are strict by owner decision, so a file with an unknown key is refused by name and left untouched; the editor never rewrites such a file. Whether to relax this for forward compatibility is an owner decision to raise, not one to make.
6. Keep high-consequence checks for privacy, file targeting, atomic writes, stale reads, validation and worker dispatch. Do not add a custom text heuristic unless a concrete failure mode and a test justify it.
7. Decision references in new prose use stable decision IDs, file paths and symbol or test names. Do not add line-number citations.
8. No plugin code, skill, prompt, test fixture or bundled team contains personal paths, host names, model IDs or private team contents.

## Ordered work

### Phase 0: establish the contract

The lead reads the workspace and repository instructions, the brief, the current CLI and schema behavior, and this plan. The lead records the active commit and working-tree state, confirms the test dependency directory is not a symlink, and leaves unrelated changes untouched.

**Exit condition:** the lead lists the brief requirements the current implementation does not meet, plus any decision that truly needs owner approval. Do not reopen settled design questions just to produce more prose.

### Phase 1: make readiness trustworthy

Complete and test the CLI readiness fix. `dispatch.runnable` is `true` only when the team is configured and relevant host checks answered without findings, `false` when a known condition blocks dispatch, and `null` when the host could not answer. The text verdict and JSON result agree. `exit 0` continues to mean only that the save validator refused nothing.

Keep the retired-wording rule small and exact: a retired phrase has one authority in one decision, written as `No surface may render \`phrase\`.`. The test finds the unique sentence whose inline-code operand exactly equals the phrase and requires that sentence to be in the cited decision. Do not restore inflection, token-shape, stop-word or quote-length heuristics.

Keep the frame sentence set's limit visible: it checks that approved wording matches rendered wording, not that an approved sentence is true. Do not describe that test as proving semantic truth.

**Acceptance:** tests cover blank settings, verified host success, known host failure, unverified host results and JSON parity. Mutation tests reject a wrong phrase operand, a wrong decision, missing refusal text and duplicate refusal text. No clean verdict appears for unverified host checks.

### Phase 2: complete the first-team path

Ship an Agent Profiles expert that uses the team-authoring skill plus bounded roster-design guidance. It asks for the project goal and constraints, proposes a lead and a small set of distinct members, assigns write scope and selection behavior, and explains each choice. It creates lead and members in one proposal, not a sequence of guesses. It discovers installed agent and model options through supported commands, never invents host-specific values, and asks the owner when a choice is not knowable.

The expert shows the CLI diff, waits for explicit approval, applies it, then validates with host checks. Its completion message says what is configured, what remains unverified, and how the lead receives profiles. It does not claim that a worker was dispatched unless it observed that dispatch.

**Acceptance:** a fresh user can start with no team file, discover the starter preset, make a usable lead-plus-members team, review and approve the writes, and get an accurate validation result. Tests use fake host commands and temporary team files.

### Phase 2b: a default starting team that works on first run

The shipped starter presets leave every agent blank. Replace the one-click path with a role-named starter (for example planner, implementer, verifier, reviewer, each with a real `whenToUse` and `notFor`) and a "Create starter team" action, in the panel's no-team state and in the CLI and expert flow, that:

1. Reads the agents installed on this host through the supported host check.
2. Proposes an agent for a slot only when the choice is unambiguous (exactly one installed agent fits). When several fit, it lists them and the owner chooses; the brief requires the user to choose. A slot it cannot answer stays blank and is named. It never invents an agent or model id, and leaves the model to the agent's own default.
3. Shows the proposed file, writes only after explicit owner action, and reports the result read back from disk.

**Acceptance:** with fake host facts listing one agent, a fresh directory yields a proposal assigning it, and after the owner confirms, `dispatch.runnable` is true. With two or more agents installed the proposal asks the owner to choose and writes nothing until they do. With no agents installed the result is blank, reported as such, and never clean. The bundled presets carry no host-specific values.

### Phase 3: restore UI team authoring

Ship in two steps. **3a (minimal GUI):** create from preset, edit agent, model, effort and instructions, enable or disable a member. **3b:** duplicate, import, export and the remaining supported fields. 3b starts only after 3a passes review.

Add the team actions promised by the brief: new from blank or preset, duplicate, import, export, validate, and editing for the supported team fields. Keep panel state separate from file state. The UI sends a named target and a proposed change to the worker. The worker re-reads, validates, scrubs where required, checks the original bytes, writes atomically, and returns the actual result.

Do not build a second write path or duplicate schema validation in the renderer. Prefer the CLI's shared edit operations where the UI can call them safely; otherwise extract shared proposal logic rather than copying it.

**Acceptance:** Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection. Invalid edits are refused; optional fields clear predictably; import requires resolution of host-specific choices; export scans for private locators; every displayed success matches the worker's read-back answer.

### Phase 4: finish install and dispatch

Complete the brief's lead installation flow: preview every affected path, write only after the surface has shown the proposal and taken the owner's confirmation, preserve hand-edited files, read back writes, and register the stable MCP server when needed. Add the shipped lead dispatch skill or equivalent instructions. It lists enabled profiles first, reads settings only for the chosen profile, applies write scope and selection rules, calls worker-start itself, and reports what actually ran.

The MCP server remains read-only. It supplies guidance and settings; it does not start workers or modify team files. The dispatch instructions are the bridge between MCP and worker-start.

Settle with the Architect, before building, how the stable server finds the right bot's team (the resolver searches relative to the server or working directory unless told), and test two bots and two candidate files in one directory. Turn the brief's remaining dispatch and install requirements into fake-command tests: the file fallback when the MCP server is unavailable, fallback-profile handling, owner authorization for `named-only` members, worktree selection by `writes`, the post-run check of write scope, reading the effective settings back from `worker-show`, byte equality of installed copies, and the missing-bot refusal.

**Acceptance:** protocol negotiation and both MCP tools pass built-stdio tests; a lead can choose one profile and dispatch a worker with that profile's agent, model, effort and instructions; the owner can verify the launch in Orca.

### Phase 5: verify, document and hand off

The verifier runs the gates in order:

1. `npm run build`
2. `npm test`
3. `npm run typecheck`
4. `sh dev/orca-cli.sh plugin check . --json`
5. `npm run validate`
6. `npm run teams`

The build precedes the test suite because tests read built artifacts. Never run `npm ci` through a symlinked `node_modules`. The tests and checks do not load, install or enable the plugin. The owner alone performs the live Orca walkthrough and any plugin approval.

The handoff names the exact commit, changed files, gates and results, skips and their preconditions, unresolved risks, and the owner-only live checks. No release, publish, merge or plugin load is part of this work.

## Owner decisions

Answered on 2026-12-08 at the owner's request. The lead builds to these and does not reopen them.

1. **Save gate.** Save checks structure only. A team written on one machine must stay savable on another that lacks an agent, and import depends on that. Host findings are shown beside the save, and `clean` and `runnable` (and installing the team to a lead) require them to pass. The brief's section 9 line "Save rejects invalid host settings" is superseded by this; the owner amends the brief, and until then this plan governs this one point.
2. **Strict schema.** Keep it. A file with an unknown key is refused by name and left untouched, and the editor never rewrites it. Forward compatibility is handled by raising `schemaVersion`, not by tolerating unknown keys. Revisit only when a version 2 is designed.
3. **Starter with several fitting agents.** Never auto-pick. The proposal lists the installed agents and the owner chooses once; one "use this agent for every unassigned slot" choice is allowed so a first team takes a single decision. The model is always left to the agent's own default.

## Owner live-check list

Automated tests cannot cover these. The owner runs them after the build, in Orca, and the handoff lists each as pending:

1. The plugin loads and the panel shows the no-team state.
2. "Create starter team" fills the assigned agents from this host and leaves the rest blank.
3. An edit in the panel is previewed, saved and re-read, and a file edited elsewhere in between is refused.
4. The lead lists profiles through the MCP server and starts a worker with a chosen profile's agent, model and effort.

## Team boundaries

The lead owns scope, cross-worker interfaces, integration and the final handoff. Assign one owner per file group:

| Worker | Owns | Does not own |
|---|---|---|
| Validator | CLI readiness output and focused CLI tests | Panel, schema migration or documentation |
| Writer | Worker proposal/save API, atomicity and concurrency tests | Renderer copy or MCP protocol |
| UI | Panel and editor flows plus renderer tests, after the writer contract is stable | Direct filesystem writes or a second schema |
| Onboarding | Expert skill, roster guidance and lead dispatch instructions | Writer implementation or panel components |
| Verifier | Read-only test and build review after integration | Production code changes |

The build team is defined in the ignored `local/build.team.json`. Map the slices to it: Core Engineer owns the Validator, Writer, Install and Onboarding slices (`src/cli/`, `src/worker/`, `src/shared/`, `src/mcp-server/`, `skills/`, `docs/`, `tools/`, `build.mjs`, `orca-plugin.json`), including presets and the decision register, UI Engineer owns `src/panel/` and `src/editor/`, Test Writer writes tests from the acceptance criteria, Verifier runs the gates, Reviewer reviews each slice on a model that did not write it, and Security Reviewer reviews the slices that touch writes, paths, import, export or the worker boundary, using `ocr review` as one input. Architect settles the writer contract before the UI starts. Consultant and Senior Dev are escalation only: Senior Dev needs the failing command and its output in its brief.

Do not run two workers on the same files. Each slice's workers edit only the test files their slice names; two workers never edit the same file in one phase.

## Worktrees and integration

The owner's started Phase 1 changes are committed on the working branch before the build starts. The lead creates an integration branch from that commit. Each writing worker works in its own worktree on a child branch of the integration branch, commits there, and reports the commit. The lead merges a verified child branch into the integration branch without editing conflicts: a conflict goes back to the owning worker. The Verifier and Reviewers pin the integration commit. Read-only roles use the main checkout and change nothing. The writer contract lands before the UI consumes it. The lead integrates each completed slice and runs its focused tests before assigning the next dependent slice.

## Stop conditions

Stop and ask the owner before changing the brief, relaxing a privacy or write-safety rule, modifying global agent or bot files, approving or loading the plugin, publishing or merging, or deciding how unknown additive fields are preserved. Do not stop for ordinary implementation choices covered by this plan.

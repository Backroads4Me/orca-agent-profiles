# Agent Profiles recovery build plan

## Goal and authority

Deliver the UI, portable team files, reviewed roster conversion, lead
installation and dispatch in the owner's plugin brief. The brief wins if a
decision record or code disagrees. The CLI and skill are alternatives to the
UI, not substitutes for it. `dev-docs/decisions.md` records past decisions; read
the entries relevant to a slice, not the entire history for every task.

First deliver an end-to-end MVP: create a starter team in the UI, configure
its lead and members, preview and save edits, install to the chosen lead, and
dispatch from the bound canonical file. The owner verifies that path live.
Then complete roster conversion, import, export and the remaining editing
actions. These are deferred, not dropped, and the MVP is not full product
acceptance. Safety, privacy, honest status and owner confirmation are not
deferred.

## Current state

Readiness reporting, the shared schema, the CLI, MCP profile reads, the
worker preview/save contract, the preset provider and worker-owned host facts
exist. The CLI uses the provider; the panel does not. Its provider consumer
test is a stand-in, not panel integration. The panel still writes a changed
member toggle without preview; team authoring UI, reviewed roster conversion,
and lead install/dispatch remain unfinished. The six gates pass with 1,021
tests passed and 2 skipped. Automated checks do not establish live Orca behavior.

Worker proposal host discovery runs asynchronously. Host findings remain
visible and a failed or absent check stays unverified. A slow host does not
block unrelated worker requests; the save rechecks the target and approved
bytes after waiting.

The accepted limits in D75 and `dev-docs/worker-save-contract.md` remain in force:
read-back attests bytes and permission bits at one moment, not file identity
or future execution; parent links and the check-to-rename window remain.
An already-satisfied toggle returns a field-level `unchanged` before the save
door; it is not a file attestation. Do not reopen these settled limits merely
to add more tests or prose.

## How to execute

1. Check the current branch, dirty files and the next unfinished slice below.
   Read the brief, repository `AGENTS.md`, this plan, and only the code and
   decisions needed for that slice. Do not assume the baseline is still HEAD.
2. Assign one small outcome per worker: name the slice and acceptance case,
   permitted files, inputs and outputs, exact focused checks, and what is out
   of scope. Split a slice further if one worker cannot complete it coherently
   in one attempt. A worker stops and reports a wrong premise or a required
   decision instead of expanding scope.
3. Implement and test in dependency order. Review each finished UI or
   installation slice independently against a pinned revision. Verify after
   the writer settles. Do not run overlapping writers on the same files.
4. Fix a finding only when it blocks the current acceptance case, violates
   the brief or an accepted safety rule, or is a demonstrated regression.
   Record other issues for later with impact and evidence. Do not start a
   new wording, mutation-test or hypothetical race investigation merely
   because a reviewer can imagine one.
5. After a slice passes, record its revision, checks, skips and next slice in
   the handoff. Do not mark the product done until the final gates and the
   owner's live checks pass. Ask the owner only for an unresolved product
   decision or an action reserved to the owner.

## Safety and product rules

- Save checks structure only. Host findings are displayed; install, `clean`
  and `runnable` require relevant host checks to pass. Unknown host facts never
  become a clean or runnable verdict. A lead and at least one enabled member
  need an agent. Blank slots on other members remain visible.
- Team schemas are strict. Refuse an unknown key or version by name and leave
  the file untouched. Never choose between ambiguous files or host mappings.
- Every UI team-file write, including a changed toggle, shows the exact target
  and proposed change and requires separate confirmation. The worker validates
  the whole proposal and checks for stale bytes. Its signed preview token
  binds a proposal; it does not prove a person approved it. The panel owns
  that confirmation.
- Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.
- Preserve ownership guards, exclusive create, file modes, read-back and the
  distinction between a refusal before a write and an unverified write.
  Plugin checks write nothing outside plugin storage. Do not delete a failed
  write's temporary file by pathname; report the path and possible contents.
- Use fake host executables and temporary files in tests. No plugin code,
  skill, prompt, fixture or bundled team contains personal paths, host names,
  model IDs or private team contents. Never load, install, enable or approve
  the plugin; the owner performs live checks.
- Do not change the brief, relax a safety rule, alter global agent or bot
  files, merge, publish, or release without the owner's authorization.

## Ordered slices

Complete each slice's focused tests and review before relying on it in the
next. Subdivide within a slice when needed; do not treat an entire phase as
one worker task.

### 1. Presets and host facts

The injected provider and worker-owned host-facts dependency are implemented.
The CLI uses the provider; the real worker and panel do not yet consume presets.
The separate `npm run teams` gate checks shipped presets; `npm run build` alone
does not. Caller-supplied host data cannot manufacture verified facts.

The worker's proposal previews, saves and changed toggles use bounded,
asynchronous host commands with the allowlisted environment. Focused fake-host
tests cover responsiveness, host findings, timeouts, cancellation, stale saves
and toggles, and successful writes. Plugin checks still start no host command.
The standalone CLI retains its synchronous command runner.

Brief sections 5 and 6.2 specify shipped-code presets and agent IDs in the
reference starter, as approved by the owner. The standalone CLI cannot access
the plugin's private store directly. Do not reopen this as a provider
hardening project.

### 2. First-team path and minimal UI

Work in this order. Each letter is a separate, bounded assignment; do not
give the whole slice to one worker. Complete and verify one before giving out
work that depends on it.

**2A. Read-only worker inputs (next assignment).** Expose the real preset
provider and the installed-agent result to the panel through worker requests.
Return serializable data and distinguish an empty list from an unavailable
host. Use bounded asynchronous host commands; plugin checks start no child.
Test the registered handlers with the shipped provider and fake host, including
provider failure and host success, empty and failure. Do not build UI or add
provider hardening.

**2B. Starter preview.** In the real no-team panel, let the owner select a
starter and name a target, then request and display the exact proposal and
target through the existing preview contract. With one installed agent,
propose it for unassigned slots; with several, let the owner select one and
optionally apply it to all unassigned slots. With none or an unverified host,
leave slots blank and explain. Never invent a model. Test the actual panel and
worker together for these choices and verify preview writes nothing. Do not
add save or general editing in this assignment.

**2C. Confirm starter save.** Add a separate confirmation that saves only the
shown target and proposal through the existing save contract. Invalidate it
when the target or proposal changes or a new preview starts. Test no write
before confirmation, stale refusal, invalid proposal and failed read-back.
Review the completed starter flow at a pinned revision.

**2D. Preview changed toggles.** Replace the current direct panel toggle write
with preview and separate confirmation. Keep an already-satisfied toggle's
field-level `unchanged` distinction unless deliberately replaced. Test
confirmation, stale refusal and no write before approval.

**2E. Minimal editing.** In separate small assignments, add team and lead
fields, then member fields: team name; lead name, bot, agent and instructions;
member name, when-to-use, write intent, agent, model, effort and instructions.
Use the same preview and confirmation flow. Test invalid edits and confirmation
invalidation. Review the completed editing flow before installation.

For each assignment run its focused worker, panel or save-contract tests and
`npm run typecheck`; rebuild first when a test uses a bundle. Run the six gates
at the starter and editing milestones. A worker reports its revision, files,
checks and remaining gap; it does not start the next letter.

### 3. Install and dispatch

- Bind each lead and its registration to the explicitly selected canonical
  file. Preview every path, diff and registration; require confirmation;
  verify the bot exists; install and read back a byte-identical bot copy.
  Write the approved lead instructions to `SOUL.md`, register the read-only
  MCP server and install the dispatch skill. If the bot is missing, show the
  owner the supported creation steps rather than creating it unattended.
- Dispatch reads the bound canonical file. Report drift or an inability to
  check the installed copy and offer reinstall. A missing, invalid, unreadable
  or bot-mismatched binding fails without falling back to a stale copy or
  another candidate. The file fallback reads the same canonical binding.
- Test two bots and opposing candidates, external edits, host failures,
  fallback and named-only roles, worktree/write-scope rules and the effective
  settings observed through `worker-show`. MCP lists guidance before settings
  and never launches or writes.

After this slice passes the six gates, ask the owner to perform the live MVP
checks in slice 6. Do not call it running until those checks pass. Continue
with slices 4 and 5 once the MVP is verified.

### 4. Reviewed legacy roster conversion

- Implement conversion and its proposal before connecting a UI. The owner
  chooses source and destination; the source is never edited. Preserve names,
  guidance, launch settings, write intent and representable fallbacks. Do not
  infer named-only status from prose. Ask for lead details and unresolved
  choices; list unmapped fields and policy text for explicit resolution or
  acceptance before saving.
- Show the complete proposed team and use the shared proposal, validation,
  confirmation and save flow. Conversion never switches a running lead.
  Test synthetic rosters, omissions, unresolved choices, source preservation,
  stale targets and read-back failure.

### 5. Complete team editing

- Add blank creation, duplicate, import, export, validation and the remaining
  team, lead and member fields. Connect the reviewed roster conversion to the
  UI. The renderer never writes files.
- Add supported CLI discovery for installed agents and models and a
  whole-team proposal/apply path. The expert asks for goals and constraints,
  explains a small roster, shows the proposal, waits for approval and reports
  what validation actually established.
- Import reports host findings and requires remapping or disabling unresolved
  profiles before install. Export scans for private data and requires the
  owner to remove or explicitly accept each finding. Test unknown-key refusal,
  host failures, scrubber findings and changed acceptance sessions.

### 6. Finish and hand off

In a fresh checkout, confirm `node_modules` is not a symlink, then run
`npm ci --offline` and `npm run setup`. If offline installation fails, report
the missing dependencies rather than silently changing the lockfile. On the
actual candidate checkout, run these gates in order:

1. `npm run build`
2. `npm test`
3. `npm run typecheck`
4. `sh dev/orca-cli.sh plugin check . --json`
5. `npm run validate`
6. `npm run teams`

Report the exact revision, dirty state, commands, results, skips and risks.
The owner alone loads the plugin and checks the panel, starter creation,
preview and stale refusal, Source/Team view toggle, real lead installation,
MCP delivery and an observed dispatch. Approval, release and publication
remain separate owner actions.

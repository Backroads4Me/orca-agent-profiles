# Agent Profiles build plan

This page is the only plan and the only status record. Update the status
line of a slice when it passes. The previous plan, decision record and review
notes are archived outside git in `local/archive/`, and the full pre-overhaul
tree is the `pre-overhaul` tag.

## Needs you

The shape of the suite on `main`, and the calls that are the owner's alone.

- `main` holds the trimmed suite: 816 tests, all passing, down from 898, and it carries `dev-docs/ui-plan.md`. The 82 tests that came out were 39 on schema, presets, privacy and paths, 19 on the team CLI and the CLI, 15 on the panel, editor, worker and save, and 9 on install and dispatch.
- A mutation run broke the code in 65 ways, and both the old suite and the trimmed one caught every one of them. 33 of those breaks are now caught by fewer tests than before, and one, near `src/shared/presets.ts:220`, went from 2 tests to 1.
- Only 198 of the 816 tests sit in files that hold no save, safety, install or dispatch behavior, so most of the suite guards behavior. Cutting further means giving up tests that are not about wording, not duplicates, and not about code that is already gone.
- Two calls are the owner's: whether to cut the suite further, and where; and which UI problems in `dev-docs/ui-plan.md` to fix first. The owner is reading that plan and has chosen no fix yet, including whether the lead gets an effort field, which is entry 8 and a decision before it is a control.

The four deletion passes left these questions open, each checked against the code:

- Are the deferred CLI features still wanted? In `src/`, `src/shared/scrubber.ts` and `src/shared/model-sources.ts` are reached only from `src/cli/team-cli.ts` and `src/shared/host-facts.ts`, and 51 tests sit in their two files, `tests/scrubber.test.ts` and `tests/model-sources.test.ts`. `src/shared/preset-provider.ts` and `src/shared/presets.ts` are not in that set: the worker reaches them for the panel's new-team flow.
- If that CLI chain stays, can `src/shared/flags.ts` thin to `launchFlags` alone? Its `launchArgv`, `workerStartArgv`, `flagValue` and its model and effort prefix fields have no caller in `src/`.
- Does the suite want its doc-comment rule back as a lint step? Nothing now fails when a doc comment stops sitting above the code it describes.
- Does `productionDeps` want a wiring test of its own? Only `tests/install-skills.test.ts` and `tests/team-cli-artifact.test.ts` reach it today, each for its own reason.
- Should the build-contract checks stay in `tests/panel.test.ts`? Three of them read `orca-plugin.json`, `build.mjs` and the built bundle as text, which is build behavior rather than panel behavior.
- Should a test pin that a shipped preset leaves the lead's `dispatchSkill` unset, so the plugin's own default decides it? `src/shared/defaults.ts` makes that default enabled, and nothing now says the presets stay silent about the key.
- Should the installer get a permission test of its own? `tests/mcp-copy.test.ts` pins the widened-bits and unverified answers and `tests/fs-writer.test.ts` pins the writer's rule, but no test writes over a file standing at unusual bits and reads those bits back at the installer level.
- Should `tests/mcp-copy.test.ts` keep the test that reads the installer's own source with regular expressions? Its note says swapping the policy door for the writer's own would change no observable outcome, so it guards structure rather than behavior.

## Goal: the MVP

The owner starts a team from a shipped preset in the panel, edits the lead and
members, saves the team file, binds the lead to it, and the lead dispatches a
member through the existing MCP server and dispatch skill. Nothing else is in
scope until the owner has checked that path live.

Deferred until after the MVP, in this order: model picker from installed
agents, import and export with the privacy scrubber, legacy roster conversion,
installed-copy drift reporting, the rest of the CLI.

## Rules

- One slice at a time. Each slice touches one area, changes about 300 lines or
  fewer, and has one focused test file. Split a slice that does not fit.
- Fix a finding only when it breaks the current slice's done check. Write
  anything else on the "Later" list below and move on.
- No tests that check the wording of docs, skills or status text. A test must
  fail when behavior breaks.
- When a slice replaces code, delete the old code and its tests in the same
  slice.
- A worker that fails twice escalates to the Builder, then the Senior Dev.
  Independent review only at S2 and S5, by the Senior Reviewer role as the
  team's roles file assigns it (Sonnet). That roles file is the source of
  truth for which model fills each role.
- Hard rules that do not change: never write a team file that fails schema
  validation; no personal paths, host names or model ids in committed files;
  never load, install, enable or approve the plugin (the owner does live
  checks).

## Checks

`npm run build`, `npx tsc -p .`, `npm test`, `npm run validate`,
`npm run teams`. Report real output.

## Slices

| Slice | Outcome | Done when | Status |
| --- | --- | --- | --- |
| S0 | Tag `pre-overhaul`, branch `overhaul`, archive old docs, this plan | Branch exists, plan replaces the old one | done |
| S1 | Delete tests that check doc wording | Build, typecheck and tests show no new failures | done |
| S2 | One `saveTeam(path, baseHash, doc)` in the worker: validate, refuse on hash mismatch, temp file then rename. The panel's writes use it. Delete preview tokens, `save-contract.ts`, the extra `fs-writer.ts` paths and their tests | Six cases pass: new file, edit, stale hash refused, invalid doc refused, unknown key refused, write is temp then rename | done |
| S3 | Panel editor: open the bound team file; edit team, lead and member fields (name, whenToUse, notFor, agent, model, effort, instructions, writes, enabled); Save shows the change, then writes through S2. Replace the state-table, badge and display-state machinery with plain status text and delete their tests | Panel test passes, then the owner's first live check | done; the owner's live check of open, edit, save and reopen passed on 2026-12-10 |
| S4 | "New team" from a shipped preset: pick a preset and name the team, show it, save. A name is enough: it stands for `~/.agents/teams/<slug>.team.json`, and a full path still works | The new file passes `npm run teams` validation | done; the owner created a team from a preset in the panel on 2026-12-10, and creating a team by name alone worked the same day |
| S5 | Install: copy the MCP server and both shipped skills to their stable paths - each skill to the shared skills root, and the dispatch skill again under `<home>/.claude/skills`, where a lead running on claude reads it, both copies real files rather than links - and record which team file the lead uses. The owner binds the lead to a team file by registering a bot tool with `orca-ide bot tools add` for the command `botToolCommand` returns; the plugin hands that command over and never runs it | `list_profiles` returns the new team in a test with fake home | done; the owner bound the lead with the bot tool command the plugin handed over and the server answered from that file on 2026-12-10 |
| S6 | Lead dispatches one member from the panel-made team | Owner's second live check. This is the MVP | done; the lead dispatched the Engineer from the panel-made team and it reported back on 2026-12-10, so the MVP path works; the Consultant approved the MVP at c52359d on 2026-12-10 |

## Later

- Remove now-unused modules once S3 lands: scrubber, secret rules, model
  sources, host facts, preset provider indirection, if nothing on the MVP
  path imports them.
- A folder passed as a team file is reported as unreadable, not as a directory.
- A write into a read-only folder names a temp file that was never created.
- A file that appears during a create is reported as `write-failed`, not as
  stale, so the owner is told to look at the path rather than to re-read.
- A team file that is a symlink cannot be edited: the writer refuses to follow
  it, and no verb offers the owner a way to edit through it.
- `src/shared/proposal.ts` still exports the types only the deleted save
  contract used. Delete the ones nothing imports once S3 settles the editor.
- Every new save path in the worker needs the plugin-check guard itself. The
  guard lives in the caller, so a path that forgets it writes during
  `plugin check`.

- A cancelled save request still writes: the worker's `saveDocument` handler never reads the
  request's abort signal, so a save the person abandons after pressing Save has its bytes on
  disk whatever the screen does next.
- The save runs no secret scan: `saveTeam` judges the document at the save gate alone,
  which filters structure issues. The scan returns with the privacy scrubber, whose rules
  it would apply.
- A write by someone else between `saveTeam`'s hash read and its rename is overwritten and
  the save still answers `ok`, because the check and the rename are two steps. The save
  `saveTeam` replaced had the same limit.
- `teamDocument` reads the file twice, once for the hash and once for the text, so a file
  someone else replaces between the two reads is drawn as the second read's bytes under the
  first read's hash. The save it invites is refused as `stale`, so nothing is written; what is
  wrong is the text on the screen, and the replacement characters it can hold.
- The read-back after a create asks only the byte question. `createFileIfAbsent` reports the
  mode it set and `confirmSave` never asks it, so `ok` after a create says nothing about the
  file's permission bits.
- The save's `stale` and `invalid` answers have no test from the screen: no case moves the file
  under an open panel or hands `saveTeam` a document the save gate refuses.
- `saveTeam`'s read-back uses `WriteFs.read`, which follows a final-component symlink, while
  `readBackBytes` in `src/worker/fs-writer.ts` reads with `readNoFollow`.
- After a write that failed and left the file unreadable, the panel's card still says the file
  is left exactly as it is, which is the one thing a failed write may not have done.

- `saveDocument` puts no size limit on the document it accepts.
- Under a plugin check `saveDocument` refuses a save that would change nothing.
- Saving an unchanged document reformats a hand-formatted file.
- A team file starting with a byte order mark is reported as invalid.
- The team CLI's `saveTeamFile` replaces a symlink with a plain file when it is called as a
  function; the CLI command itself refuses a dangling link before it saves. The command's own
  fault is a link to a readable file, where `WriteModeUnknown` is thrown and nothing catches it,
  so the command dies by stack trace instead of answering.

- A team of about 100 members makes the panel refuse to draw.
- The form offers no control for a member's `selection`, the lead's `projectMode` or
  `dispatchSkill`, so a person cannot set them from the panel and the file keeps what it holds.
- A stray `*.team.json` file under `/tmp` joins the worker's own upward search, so a test that
  runs the worker from a temporary directory can be answered with that file and fail for bytes
  nobody wrote.
- The path of the last Open is kept in the plugin's own storage, which every Orca window shares,
  so a save in one window decides which file the next panel in another window opens.
- A path that Open refused is remembered like one that worked, so a mistyped path stays in the
  box until it is typed over or the box is cleared and Open is pressed again.

- `WriteFs.symlink` has no caller: the install makes no links anywhere, so the writer's
  one link-making step is code nothing runs.
- A team file the lead's `--team` names that is not there is reported as unreadable: the
  answer says it could not be read and quotes `ENOENT`, though `isAbsenceError` in
  `src/shared/team-target.ts` already knows that code says the name is absent.
- An upgrade removes nothing: the links an older install made under `~/.claude/skills` and
  `~/.gemini/config/skills` stay where they are. The current install writes the shared root and
  the dispatch skill's copy under `~/.claude/skills`, and it never enters
  `~/.gemini/config/skills`. A link standing at the dispatch skill's second path is left as the
  owner made it rather than replaced, so an older install's link there keeps its own target and is
  reported instead of refreshed.
- A foreign file at the stable server's path stops the whole install: `runCheck` returns
  before the skills loop and the team CLI step, so the dispatch skill, the team skill and
  the team CLI go uninstalled as well, each without a problem line of its own.
- The dispatch skill's fallback tells the lead to read the team file its owner bound and leaves
  it no way to learn that path: nothing prints the `--team` of the lead's own bot tool command,
  and `AGENT_PROFILES_TEAM` names a file only where someone set it.
- The check's install report carries the stable server copy's status alone, so a run that wrote
  a shipped skill or the team CLI and found the server's bytes already in place answers
  `unchanged`, which reads as though nothing at all was written.
- A skill folder the owner symlinked is written through: the install asks the entry question
  about the `SKILL.md` at the shared path, and that look follows a linked folder above the name,
  so the bytes land inside whatever the folder points at.
- Two answers in `installClaudeSkillCopy` have no test of their own. Nothing drives the
  `WriteFailure` it re-throws when the folder above the dispatch skill's second copy declines the
  bytes, so the line that keeps the writer's own verdict rather than the refusal beside it is unheld,
  and nothing makes the owner's own links put that path on the shared copy, so the reason the
  `unchanged` answer carries is unheld too.

- A create makes the folders its path is missing: `createFileIfAbsent` runs `fs.mkdir` on the parent
  before the exclusive open, so a mistyped folder name is created on the way to a file nobody meant.
- Two creates that wrote nothing answer `unconfirmed`: a `not-created` outcome proves the path is
  empty and a read-back that finds no file says the same, and both come back as `write-failed`.
- A create refused for a symlink does not say it is one: `standingAt` answers with a `ReadCause`,
  and `READ_CAUSES` has no symlink member, so the owner reads `not readable`.
- A create refusal can say the file is left exactly as it is where no file stands: every
  `writeRefusals` refusal carries `FILE_LEFT_AS_IT_IS`, including those raised before a create wrote.
- Three behaviors lost their test with the state table and have none now: the layer word beside a
  problem line, the `unverified` word the bar counts, and the claims of an unlistable folder.
- `dev/panel.check.ts` draws the panel from hand-written mock answers that no longer match what the
  worker answers for the same file, so the check can pass a screen the worker never produces.
- A slow preset answer can show the preset not chosen: `src/panel/new-team.tsx` draws the last
  `newTeamPreview` answer that arrives, so choosing a second preset while the first answer is still
  out leaves the first preset's team on screen under the second preset's name.
- A create is not cancelled when the panel closes. The press carries the panel's abort signal, which
  abandons the screen's side of the request, and the worker's `createTeam` handler never reads that
  signal, so the file is written whatever the screen does next.
- The team editor's claim wording and its team block have no test: no case asks what `src/editor/team-editor.ts`
  says a save claims, or draws the two `TEAM_FIELDS` entries (`Name` and `Description`) it renders.

- A typed team name with only non-Latin letters is refused: `slugSegment` in `src/shared/paths.ts` turns every character outside `a-z0-9` into a hyphen, so a name in Chinese characters builds no file name and the schema refuses the file.
- `team.name` keeps the text as typed while only the file name is slugged, so the name inside the file can read differently from the name of the file that holds it.
- A `~/.agents/teams` folder the owner symlinked is written through: the writer asks the entry question about the team file's own name alone, and that look follows a linked folder above it, so the bytes land inside whatever the folder points at.
- `src/shared/paths.ts` has the doc comment of `teamFileName` written twice, one line above the other.
- The key order of a team written from a preset has no test of its own.

- The suite keeps its writes out of the real home folder by one test-mode check alone: `APS_TESTING` arms the tripwire in `src/shared/paths-node.ts`. When that check is broken, as in a mutation run, a test installs its stand-in server over the real one under `~/.orca/scripts/agent-profiles/`, so the test runner should also point `HOME` at a temporary folder.

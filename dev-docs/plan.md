# Agent Profiles build plan

This page is the only plan and the only status record. Update the status
line of a slice when it passes. The previous plan, decision record and review
notes are archived outside git in `local/archive/`, and the full pre-overhaul
tree is the `pre-overhaul` tag.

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
| S2 | One `saveTeam(path, baseHash, doc)` in the worker: validate, refuse on hash mismatch, temp file then rename. Panel toggles use it. Delete preview tokens, `save-contract.ts`, the extra `fs-writer.ts` paths and their tests | Six cases pass: new file, edit, stale hash refused, invalid doc refused, unknown key refused, write is temp then rename | done |
| S3 | Panel editor: open the bound team file; edit team, lead and member fields (name, whenToUse, notFor, agent, model, effort, instructions, writes, enabled); Save shows the change, then writes through S2. Replace the state-table, badge and display-state machinery with plain status text and delete their tests | Panel test passes, then the owner's first live check | save works in the panel; cleanup and live check to come |
| S4 | "New team" from a shipped preset: pick a preset and a target path, show it, save | The new file passes `npm run teams` validation | built; owner to try |
| S5 | Install: copy the MCP server and dispatch skill to their stable paths (one location, no symlink farm) and record which team file the lead uses | `list_profiles` returns the new team in a test with fake home | |
| S6 | Lead dispatches one member from the panel-made team | Owner's second live check. This is the MVP | |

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
- The member-count guard in `setMemberEnabled` is unreachable and untested: `loadTeamFile`
  validates the same parsed text the guard compares, so the file's member array and the
  validated team's cannot differ, and no test drives that refusal.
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
- The panel no longer sends the `scrub`, `readiness` or `setMember` requests: the privacy card
  and the read-only roster left with S3, so those three worker paths have a handler, a test and
  no caller. Delete them together with the handlers when privacy and the roster are decided.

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

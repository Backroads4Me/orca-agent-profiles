# Agent Profiles build plan

This page is the only plan and the only status record. Update the status
line of a slice when it passes. The previous plan, decision record and review
notes are archived outside git in `local/archive/`, and the full pre-overhaul
tree is the `pre-overhaul` tag.

## Current checklist

The owner's list for the current round. Each step lands on local main with its checks passing.

- [x] 0) Plan update. The install live check is recorded as done under Handoff, the standing rule sits under Rules, and this checklist sits at the top of the page.
- [x] 1) Generic defaults (parts 1a-1c landed: a member with blank agent, model and effort validates, saves, installs, is listed and fetched, and dispatches on Orca's default agent, which the lead reads from `agent installed --json` at dispatch time; the panel's new-team fields start blank and the bot picker starts empty; the shipped-file grep is done and keeps only hits that are correct for any user). Bot picker starts empty. No lead name field. Team name starts empty. Every member's agent, model and effort start blank. Blank fields must still dispatch: leave them out of the launch so Orca uses its defaults (today blank agents can't dispatch, so this is the riskiest step), and add a test where a member with all three blank dispatches. Then grep shipped files for ted, rusty, orca-agent-profiles, dev-docs, plan.md, npm, flare, qwen and make them generic.
- [x] 2) Team loop skill. Make it fully generic, with no repo or plan path. Wherever it says "escalate", it means stop and ask the user, and never change a member's agent, model or effort. Install it into the chosen bot's own folder (~/.orca/bots/<slug>/skills/), not ~/.claude/skills or ~/.agents/skills, and remove the copy already in the owner's home folders. If Orca doesn't load skills from the bot folder, stop this step and note it under Needs you. Landed 2026-12-11: Orca does load a bot's skills from the bot's own folder, the skill is generic and reads the plan only where the project keeps one, Install writes it into `<orcaRoot>/bots/<folder>/skills/agent-profiles-team-loop/` alone, and the worker's install step writes only the editing and dispatch skills into the home roots.
- [x] 3) Install = save. One Install button saves the team and installs. Replace the Preview wall of text with a short confirm: bot, member count, and files that will change, flagging SOUL.md if it will be overwritten. Installing twice must be safe. Landed 2026-12-11: the header draws one solid Install button, and it is the panel's only write control. Its press asks `botInstall` with action `confirm` and writes nothing; Confirm saves the draft through the one write path, then installs the digest that confirm handed back. The confirm is the bot's name with its id, the member count, the files whose bytes would change (the team file among them while the screen holds edits, `SOUL.md - will be overwritten` where other bytes stand), and the tool it registers. A refused save installs nothing and says why; a save that lands before a failed install says which half happened. A second Install lists no file, writes no byte and registers no second tool. Suite: 842 tests, all passing.
- [x] 4) Errors. With no bot chosen, Install is disabled with a short hint, and nothing errors. Any error clears on Discard or on the next change. Landed 2026-12-11: the Install press reads the lead bot from the draft, so a team whose lead names none draws the button disabled with "Choose a bot to install" beside it and asks the worker for no install, and a bot chosen in the picker readies the press before any save. The refusal of a save, an install answer that says the install did not happen, and a request nobody answered all come down on the next edit, on Discard, on Reload and on opening another team, and Discard stays reachable while one of them stands with no edit held to undo. What the check still holds against the file stays in the check's own list. Suite: 852 tests, all passing.
- [x] 5) Buttons. One consistent website-like theme: primary filled with the accent color, secondary outlined, no all-black buttons. Landed 2026-12-11: `src/shared/button-theme.ts` is the only place a button style is named, and every press the panel draws spreads one of its three: the filled press, the outlined press, and that outline in the theme's danger colour for the presses that take something away. The panel fills one press at a time, so the filled button is always the write being asked for: the confirm's Confirm while the confirm stands, Install while the screen reads a team, and the empty screen's press that starts a team while no file is open to save. Add member, Add fallback, Open, Discard, Reload, the File & setup shortcut and the section that starts a team all stand outlined, and Remove takes the danger outline. The frame's one control carries the same two styles on its `data-button` attribute, and `src/editor/team-editor.css` paints them only from the theme variables Orca hands a frame, each with a fallback, with hover, focus and disabled rules of its own. The host gives a components panel two style props and no stylesheet, and its one filled variant is painted from the theme's primary token (the paint Orca uses for its own default button): the accent fill Orca uses for its own calls to action is not passed to plugins, so a plugin's filled button is the theme's primary in light and in dark alike, and no colour a person sees was picked by the plugin. A test walks every press the panel draws and every button the frame draws against the theme file, and the stylesheet is checked for both styles, their hover, disabled and focus rules, and for any colour sitting outside a theme variable's fallback. Suite: 860 tests, all passing.
- [x] 6) Routing log. Also read launch from result.worker.startOptions.launch, so it stops logging "unconfirmed". Landed 2026-12-11: `workerLaunchValues` reads the launch record from every place `worker-show --json --full` puts it (the result's own `launch`, the worker's `launch`, and `result.worker.startOptions.launch`), taking each field from the `effective` set first and from `requested` only where no place records an effective value, so a launch the host recorded is logged `confirmed`. A member dispatched with no model has the field empty in both sets, and that entry stays `unconfirmed` rather than naming a model nobody ran.
- [x] Finish: one Verifier check over all steps, then a short summary and the owner's live-check steps (fresh bot, new team, Install, one dispatch) under "Needs you".

## UI redesign checklist

The owner's list for the panel redesign. `dev-docs/ui-redesign.md` holds each
slice, what it builds, and when it is done. All of it sits on the local branch
`ui`; nothing is pushed.

- [x] U0 Delete import/export. Suite: 704 tests, all passing.
- [x] U1 Truthful panel check. Suite: 709 tests, all passing.
- [x] U2 Draft document. Suite: 719 tests, all passing.
- [x] U3 Shell: header, callouts, the three tabs. Suite: 725 tests, all passing.
- [x] U4 Team tab and Members tab. Suite: 732 tests, all passing. The check now prints the Members tab with the second member's editor open.
- [x] U4b The owner's 12 fixes. The agent, model and effort fields become pickers answered by the host, for the lead, a member, and a member's `fallback`; the lead carries an `effort` of its own; the roster, the found team files and New team sit at the top of their tabs; the header holds one Reload and the save button, and the path moves to File & setup. Suite: 783 tests, all passing.
- [ ] Your live check 1 (Members tab)
- [ ] U5 Effort everywhere
- [ ] U6 Advanced fields
- [ ] U7 New team at the top, and empty states
- [ ] Your live check 2 (New team)
- [ ] U8 Polish
- [ ] R: Sonnet review

## Needs you

Steps 0 to 6 are on local `main`, nothing pushed. All five checks pass (868 tests). A new user's whole
path passed against a fake home: new team, choose a bot, Install, the installed server lists the
members, and a second Install changes nothing. Nothing was checked in the live Orca window.

**Live check**
1. Create a new bot in Orca.
2. Close and reopen the panel. Under New team, choose the Reference team, type a name and create it.
3. Pick the new bot in the lead's Bot list. Leave every agent, model and effort blank.
4. Press Install. Check the confirm (bot name, 9 members, the files that will change), then Confirm.
5. Start a new chat with the bot, so it loads its prompt, skills and tool.
6. Ask it to give the Verifier a small read-only task.
7. Run `orca-ide orchestration worker-show --dispatch <id> --json --full`. Under
   `startOptions.launch.effective` the agent should be Orca's default agent and the model empty.

**Decisions, after the live check**
- Buttons: a panel plugin can only use Orca's own button styles, so the filled Install button takes
  the theme's primary color, which is near-black in Orca's stock light theme. Keep it, or draw every
  button outlined?
- The preset still has a member named "Claude" ("launched only when the owner names it"). Keep it or
  remove it?
- The dispatch and team-editing skills still install into the home skill folders. Only the team loop
  skill moved into the bot's folder. Move those two as well?
- `dev-docs/` is listed in `.gitignore` but still tracked by git, so a published clone carries these
  internal notes. Untrack it before publishing?

**Choices made for you**
- Install replaced the separate Save button. With no bot chosen, edits cannot be saved until one is.
- Orca needs an agent to launch a worker, so a blank agent uses the one Orca marks as default.
- The package name `orca-agent-profiles` is unchanged.

## Panel live check (UI redesign)

The panel's live check, now that U4b has drawn it. Orca needs no restart: the plugin runs as a dev
plugin from this folder and reloads its worker after `npm run build`. Close and reopen the panel,
open a team file and try:

- The Team tab: the lead offers Bot, Agent and Role prompt, and no Name, Model or Effort. Orca's
  own bot settings choose the lead bot's model and effort, so a team file that names
  `lead.model` or `lead.effort` is refused with a line saying so (Ted decided this on
  2026-12-11). A file that still holds either key opens only after both are deleted from it.
- The header: edit a field and press "Discard changes", which puts every field back to the file.
  "Reload" is a worded button beside Install that re-reads the file and checks it again.
- The Model pickers list pi's models. Agent commands are looked up on the worker's PATH and then on
  the PATH of the account's interactive login shell, where pi's installer adds its folder.
- File & setup: settings that could not be checked on this computer fold into one line, "Couldn't
  check N settings on this computer", which opens to one line for each cause.
- The Members tab: press a member's "Fallback" handle, fill in the agent, model, effort and when,
  and press Install and Confirm. The when has to say something, because it is the sentence that
  tells the lead when the other run takes over, and the save refuses a fallback without one. To
  take the whole fallback back out, choose "None" in its Agent picker and press Install and
  Confirm: the member is left as a file that never mentioned one.
- The rest of the fixes in one pass: press Reload and watch the badge and the pickers answer again,
  read each "Role prompt" line beside the box it describes, choose from the agent, model, effort,
  roster and "Open a team file" lists, and switch members in the member picker.
- The Team tab: under "Team fallbacks", press "Add fallback", tick the members it covers, choose its
  agent, model and effort, write its when, and press Install and Confirm. A name the file holds that
  no member carries is offered ticked as "(no such member)", so it can be unticked. "Remove" takes
  one entry out, and the last one out takes the `fallbacks` key with it.

## Goal: the MVP

The owner starts a team from a shipped preset in the panel, edits the lead and
members, saves the team file, binds the lead to it, and the lead dispatches a
member through the existing MCP server and dispatch skill. Nothing else is in
scope until the owner has checked that path live.

Deferred until after the MVP, in this order: the model picker from installed
agents, legacy roster conversion, installed-copy drift reporting, the rest of
the CLI.

## Rules

- The plugin is for ANY user. A user installs it, creates a bot, makes a team, presses Install, and it works. Nothing of Ted's (names, repo, paths, models, efforts) may appear in shipped defaults, samples, skills, the lead prompt or dist.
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

- `src/shared/preset-provider.ts` is one layer more than the panel and the team
  CLI need; drop it if reading `src/shared/presets.ts` directly answers the
  same question.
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
- The save runs no secret scan: `saveTeam` judges the document at the save gate
  alone, which filters structure issues. Nothing in the plugin reads a team
  file for a credential or a private path before it is written, so a file
  holding one is refused by nothing. A scan needs its own rules, its own gate,
  and its own answer for what a possible match means.
- The team command asks no host, so `validate` can no longer reach `is clean`:
  a chosen agent leaves its host rules unanswered, which reads `is not
  verified`. `dispatch.runnable` keeps the same three answers, and the panel's
  "Not checked on this computer" list on File & setup is where those entries are listed.
- The bar's text still names the identity classes a check could not read
  (`home directory`, `host name`, `user name`) in `hostFactsUnavailable`, from
  `barSays` in `src/shared/protocol.ts`. Nothing checks those classes now, and
  the panel no longer repeats them: its header badge says only what the check
  counted, so the clause is the bar's to drop.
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
- The panel fixtures name the lead's bot `orca/team-delivery`, which `leadSchema` refuses: a bot names
  its own folder, so it has to be a slug. No panel test can read the bytes a save would write through
  the save gate until the fixture spells the bot the way the rules allow.
- A stray `*.team.json` file under `/tmp` joins the worker's own upward search, so a test that
  runs the worker from a temporary directory can be answered with that file and fail for bytes
  nobody wrote.
- The path of the last Open is kept in the plugin's own storage, which every Orca window shares,
  so a save in one window decides which file the next panel in another window opens.
- A path that Open refused is remembered like one that worked, so a mistyped path stays in the
  box until it is typed over or the box is cleared and Open is pressed again.
- A team file whose path runs past the 1,024 characters a control may carry is left out of the "Open
  a team file" list: the picker drops an oversized choice rather than take the whole list down with
  it, and nothing on the screen says the file is there. The only way to it is to type its path.

- A team-changed event that arrives while a save is still out can make the panel say edits were
  dropped when they were written. `plugin.on(TEAM_CHANGED_EVENT)` re-reads the file, and a
  `teamDocument` answer bearing a new hash drops the draft whose `against` no longer matches it,
  so the screen announces lost work above the bytes its own press put on disk. The save's answer
  arrives afterwards, and nothing connects the two: the event is not held behind the request it
  describes, so the order the two answers land in decides which of them the person reads last.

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

- Nothing fails when a doc comment stops sitting above the code it describes; the suite had that
  rule and it is not back as a lint step.
- `productionDeps` has no wiring test of its own. Only `tests/install-skills.test.ts` and
  `tests/team-cli-artifact.test.ts` reach it today, each for its own reason.
- Three checks in `tests/panel.test.ts` read `orca-plugin.json`, `build.mjs` and the built bundle
  as text, which is build behavior rather than panel behavior.
- No test pins that a shipped preset leaves the lead's `dispatchSkill` unset, so the plugin's own
  default decides it. `src/shared/defaults.ts` makes that default enabled.
- The installer has no permission test of its own. `tests/mcp-copy.test.ts` pins the widened-bits
  and unverified answers and `tests/fs-writer.test.ts` pins the writer's rule, but no test writes
  over a file standing at unusual bits and reads those bits back at the installer level.
- `tests/mcp-copy.test.ts` holds a test that reads the installer's own source with regular
  expressions. Its note says swapping the policy door for the writer's own would change no
  observable outcome, so it guards structure rather than behavior.
- The panel's Bot picker has no control that clears a chosen bot, and `team-cli lead set --name ""` writes a blank that the validator refuses, so neither can clear a lead's bot or name.
- With no bot chosen, Install answers with the bind command's refusal, and the install planner's own refusal is never seen.
- The suite has a race: tests/agent-facts.test.ts "the gather answers once for every installed
  agent" can fail because `dev/fake-cli.ts` appends every call to one shared log, so calls made
  concurrently read each other's lines.

- Ideas from company-hq (`plugins/company-hq` in JealousGx/orca-plugins, MIT). A
  read-only clone sits at `/home/ted/src/reference/orca-plugins`, outside this
  repository; never vendor it, and any code copied from it keeps its MIT
  copyright notice.
  - Fill real model ids from Orca's own catalog, as its `discover` does, rather
    than from typed text.
  - Check quota or headroom before routing a task to a member.
  - Give escalations a target: a decisions inbox the owner reads.
  - Say "why this model" in the routing log, as its `routing show` does, and
    check that the model that launched matches the one requested.

## Handoff (2026-12-11)

Done on local main, not pushed:

- The lead carries no model or effort; Orca's bot settings choose both, and a team file naming
  either is refused.
- A member may be `pinned: true` (CLI `--pinned`). A pinned member holds no `fallback`, and no
  team-level `fallbacks` entry may name it. `get_profile` answers `pinned` and `fallbacks`: the
  member's own fallback first, then each team-level entry naming it, in file order. The dispatch
  skill retries once, never falls back on 401 or 403, restarts on the next entry in a fresh worker
  and reports the switch. The idea comes from oglenyaboss/llstack (herdr-delegate) and
  Manuele-T/claude-model-router, both MIT; no code was copied. Ted's ask for an ordered list
  overrides the brief's single-fallback shape. The panel now has a Pinned switch.

Completed after the MVP handoff:

1. Routing log: a team CLI verb `log add --dispatch <id> --member <name> --task "<line>" --reason
   "<why>"` that reads the model that ran from `orca-ide orchestration worker-show --dispatch <id>
   --json --full`, marks values `unconfirmed` when that read fails, and stores lines under a
   plugin-owned folder in `~/.orca` keyed by the team file. A summary verb counts runs per
   agent and model, with a repeatable `--local <model>` flag for the local share. The dispatch skill
   logs after each launch and each fallback switch. Tests use a fake home.
2. A Pinned switch on the panel's member block.
3. Lead bot setup: the owner creates the bot in Orca. **Install to bot** previews the bot files and
   registers the profiles MCP tool only after confirmation; it writes the lead's Role prompt to
   `SOUL.md` when instructions are present, installs the dispatch skill and team file, and leaves
   byte-identical files and an already registered tool alone. Keep the lead Agent field.
4. Portable lead prompts: the bundled preset includes generic lead instructions that use the
   installed dispatch skill and bound team tool, without depending on other bot-local files. Fake
   host tests verify its lead prompt reaches `SOUL.md` through the confirmed three-file install.
5. Lead bot by id: `lead.bot` holds the bot's Orca id as `orca-ide bot list` reports it, and
   install writes into the `bots/` folder whose `bot.json` carries that id.
6. The lead's Bot field is a picker of the owner's Orca bots, asked through
   `agent-profiles.botChoices`: each choice reads as the bot's name and writes its id, a value no
   bot carries stays on the list marked as no such bot, an unread listing leaves the field the
   file's box and says why, Reload re-reads the listing, and the install card names the bot.
7. The team loop skill: `agent-profiles-team-loop` ships as the plugin's third skill. Install writes it
   into the lead bot's own folder, `<orcaRoot>/bots/<folder>/skills/agent-profiles-team-loop/SKILL.md`,
   under the same `dispatchSkill` flag as the dispatch skill, and Orca loads a bot's skills from that
   folder, so no home folder holds it. The worker's install step writes only the editing skill and the
   dispatch skill under `~/.agents/skills`, and the dispatch skill's second copy under
   `~/.claude/skills`. The shipped preset's lead prompt follows it for how work runs and the dispatch
   skill for choosing and launching a member, and a test ties that prompt to the two installed files.
8. Install needs a model on every member whose agent is pi: preview and install both refuse a team
   that leaves one blank, name those members, and write nothing. The rule does not reach a fallback,
   and a blank model stays a valid file.
9. The Starter preset is removed: the Reference team is the plugin's only shipped preset.
10. Install live check: passed on 2026-12-11. The owner's new bot dispatched the Verifier, and
    `launch.effective` in `orca-ide orchestration worker-show --dispatch <id> --json` matched the
    member's profile, so an installed bot runs the agent, model and effort its profile names.

Left to do:

1. Live check: the shape of a provider error in worker output is unverified.

Migrate a live team file whose lead names a model or effort:

    f=<team file>; jq 'del(.lead.model, .lead.effort)' "$f" > "$f.new" && mv "$f.new" "$f"

Test: `npm run build && timeout 600 sh dev/orca-cli.sh plugin test .`; type check: `npx tsc -p .`.

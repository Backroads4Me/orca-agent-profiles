# Agent Profiles build plan

This page is the only plan and the only status record. Update the status
line of a slice when it passes. The previous plan, decision record and review
notes are archived outside git in `local/archive/`, and the full pre-overhaul
tree is the `pre-overhaul` tag.

## Current checklist

Round 4, from the owner's live check of 2026-12-12. One step at a time; each lands on local main
with every check passing and its own commit. Nothing is pushed.

- [x] 1) A start screen. The panel opens the last team file it had open, which it keeps in the
  plugin's storage (`openedTeamFile` in `src/panel/panel.tsx`), so a person who comes to start a
  team sees an old one (the owner saw `test-team`) on the Team and Members tabs, and the New team
  section starts closed (`sectionOpen` starts `false` in `src/panel/new-team.tsx`). Give the panel
  two screens. With no team open (no remembered file, or the remembered file is gone), the panel
  shows only the New team section, open, with a short "Open a team" list of the team files found
  under it: no header card, no tabs, no Members tab. With a team open, the panel is as it is now,
  and the header gets a "New team" press that goes to the start screen. While the start screen is
  up, nothing of the previously open team is drawn, and choosing a preset draws nothing of any
  team until Create. Test: a fresh panel with no remembered file draws the New team section open
  and no team field; pressing New team from an open team hides every field of that team.
  Split for size: 1a is the partial screen and fixture changes; 1b resolves the remaining test and
  verifies the complete start screen. Neither part is marked done while the suite fails.
  Owner decision: always start at New team and open a team only when chosen. Split the correction:
  stop the worker's automatic search, add a default-folder-only listing, then stop restoring and
  probing saved paths, then make Reload visibly report its result. The split keeps each change and
  its tests reviewable.
  - [x] Worker activation does not search for a team; the status says not checked. Suite: 876 tests.
  - [x] The worker can list only the default teams folder, without resolving a team. Suite: 877 tests.
  - [x] Panel startup and its check fixtures use explicit file selection. This part exceeds 300
    changed lines because existing panel tests open their fixtures explicitly. Suite: 877 tests.
  Landed: New team starts without restoring or probing saved paths; people choose a default-folder
  file or enter a path. Suite: 877 tests.
- [x] Reload visibly reports its progress and result without claiming success after a failure.
  Landed: Reload shows progress, success or issues and preserves check failures. Suite: 878 tests.
- [x] 2) The preset picker shows only the picker, the name box and Create. Remove the heading and
  member list `presetSaid` draws in `src/panel/new-team.tsx` for a chosen preset (keep its refusal
  lines). Rename the shipped preset from "Reference team" to "Dev Team" in `src/shared/presets.ts`
  (its id may stay), and update tests and README text that name it. Test: choosing the preset draws
  no member name.
  Landed: the picker hides preset team details and the shipped preset is Dev Team. Suite: 878 tests.
- [x] 3) No "What Install would write" block. Remove it from the header in `src/panel/panel.tsx`
  (it lists the draft's changes as raw values, so picking a bot drew "Lead bot: <id>"). Delete the
  code only it uses and its tests. Test: picking a bot draws no line holding its id, and no line
  starting "What Install would write".
  Landed: the header no longer renders the draft change list or raw bot IDs. Suite: 877 tests.
- [ ] 4) An installed team says so and gets out of the way. Reopening the panel worked as round 3
  built it: the worker's read-only confirm answered, the button was disabled, and "new-bot-2 has
  this team." sat under it. But the whole "Install to bot" card stayed up with its dimmed filled
  button, so it still read as a job to do. When the bot holds these bytes and the screen holds no
  edit, and after "Bot configured", draw one success line in the header instead of the card:
  "Installed on <bot>." The card comes back on the first edit or when another bot is chosen. Test:
  after an install, and after a reopen whose confirm says nothing would change, no Install button
  is drawn and the line is; an edit brings the button back enabled.
- [ ] Finish: one Verifier check over all steps, then a short summary and the owner's live check
  under "Needs you".

Round 3 (the lead has no agent, bot names only, short confirm and result, a truthful Install
button, "Orca default" for blank agents, Install refuses profiles that cannot launch, the lead
prompt in Orca's SOUL.md shape, and skill rules for task titles and read-only work) landed on local
main on 2026-12-12 at 877 tests. The owner's live check that night passed install, dispatch and
SOUL.md: the worker's title began "Verifier:", nothing was installed or built, and SOUL.md kept its
shape after the first reply. The UI notes from that check are this round.

<details><summary>Round 3 checklist</summary>

- [x] 1) The lead has no agent of its own. Orca runs a bot on the agent in its own `bot.json`, and
  Install never reads `lead.agent`, yet `checkSlot` in `src/shared/schema.ts` exempts only a blank
  member, so a blank lead raises `lead.agent: no agent is set` on every team made from the preset.
  Drop the lead from `hostSlots`, drop `leadBlank` from `dispatchability` in `src/cli/team-cli.ts`,
  make `lead.agent` optional and ignored (a file that holds it still opens and saves unchanged), take
  `agent: ""` out of `presetLead`, and stop drawing the lead's Agent picker. `team-cli lead set
  --agent` goes too. Test: a team from the preset with every agent blank reports no issue and
  installs against a fake home.
  Landed: the lead is out of `hostSlots`, `leadBlank` is out of `dispatchability`, `lead.agent` is
  optional and read nowhere, `presetLead` carries no agent, the panel draws no lead Agent picker and
  `team-cli lead set --agent` is refused. Suite: 869 tests, all passing.
- [x] 2) Bot names only. No screen line and no worker answer the person reads carries a bot id:
  `botWords`, `botLine`, `confirmBotLine` and the duplicate-name label in `botOptions` in
  `src/panel/panel.tsx`, and the three reasons in `makePlan` in `src/worker/bot-install.ts` that
  print `botId`. Orca refuses a second bot with a name already in use, so names are unique among
  live bots. A deleted bot leaves its folder under `bots/` (with an old `bot.json`), so the picker
  lists only the bots `orca-ide bot list` returns, by name alone, and Install finds the folder by
  the chosen live bot's id; a leftover folder is never offered or chosen. The id stays in the team
  file and in the request, never on screen. Test: every confirm, result and refusal the panel draws
  for a fake bot holds its name and not its id, and a leftover folder with a different id beside
  the live bot's folder is ignored.
  Landed: the Bot picker labels every live bot by name alone, and the choice for a value no bot
  carries reads "a bot Orca does not list". `botWords`, `botLine` and `confirmBotLine` draw the
  name, and with no name to read they say the bot is not one of Orca's rather than falling back to
  the id; `botRecords` keeps a nameless listing record blank instead of naming a bot by its id; and
  `makePlan`'s refusals name the bot or say it is not one of Orca's, so the id is left in the team
  file and the request. The picker still offers only what `orca-ide bot list` answers, and
  `findBotFolder` opens a folder by the live bot's id alone, so a leftover folder is neither
  offered nor written. Suite: 871 tests, all passing.
- [x] 3) A short confirm and a short result. The confirm reads "Install this team on <bot>?",
  then, only where they apply, "This replaces <bot>'s SOUL.md (who the bot is and how it works)
  with the team's lead prompt." and "This adds the profiles tool to <bot>.", then Confirm and
  Cancel. No paths, no member count, no bot line. When nothing would change: "<bot> already has
  this team." The success callout is "Bot configured" with one line: "Start a new chat with <bot>
  so it picks up the team." A partial or refused install keeps its reason and lists no paths.
  Remove the "Nothing is written until you press Install to bot and confirm." line above the tabs,
  and shorten the card description to "Save the team and install it on the lead bot." Test: the
  confirm and result for a fake install draw exactly these lines.
  Landed: the confirm asks "Install this team on <bot>?" and draws, beside it, only the lines this
  press would make true, each naming the bot and carrying no path; a bot that holds every byte is
  told it already has this team instead of being asked; "Bot configured" says one line, to start a
  new chat; an incomplete install keeps its reason with no file list; the line above the tabs is
  gone, and the card says "Save the team and install it on the lead bot." One test compares every
  line the card and the callout draw against the lines this step names. Suite: 871 tests, all
  passing.
- [x] 4) Install's button tells the truth. After "Bot configured" the button is disabled until the
  next edit. On opening a team, on Reload and after an install, the panel asks the worker's
  read-only `confirm` once; when it says nothing would change, the card says "<bot> has this team"
  and the button stays disabled until an edit. Test: install, then the button is disabled; edit a
  field, then it is enabled.
  Landed: the panel asks the worker's read-only `confirm` itself when it comes to hold a file, on
  Reload and after an install, and while that answer says these bytes change nothing the card says
  "<bot> has this team" and the button is disabled; the press whose answer is "Bot configured" is
  disabled the same way, and either stands down until the next edit, which is the screen holding
  bytes the worker was never shown. The ask travels the same confirm path a press does and carries
  no document, so it speaks for the bytes on disk. One test installs, reads the disabled button,
  Reloads to show the claim outlives the result line, and edits a field to bring the press back.
  Suite: 872 tests, all passing.
- [x] 5) Blank agent pickers say what blank means. A member's Agent picker offers "Orca default"
  (value: blank) and shows it when the file names no agent, instead of the "choose an agent"
  placeholder in `choiceControl`. A fallback's Agent picker keeps "None", because a fallback needs
  an agent. Test: a member with no agent draws "Orca default" selected.
  Landed: a member's own Agent picker now carries "Orca default", chosen whenever the file names
  no agent, and picking it writes the blank the file holds; the fallback's picker keeps the "None"
  that ends the fallback and offers no blank, and the placeholder stays where a choice is still
  owed. The choice rides the picker as its own sentinel option, because the host drops a Select
  whose options hold an empty value. One test reads the selected blank and the fallback's "None".
  Suite: 873 tests, all passing.
- [x] 6) The problems callout matches what Install does. Today the callout says "N reported by the
  rules, none of them refused", while `gateIssues` calls the same lines install blockers, and
  `makePlan` in `src/worker/bot-install.ts` never asks any gate, so the screen, the gate and the
  press disagree. After step 1 the only `incomplete` lines left are a member or fallback that names
  a model or effort but no agent, which cannot launch. Make `makePlan` refuse a team with any
  `incomplete` issue, naming each one (unverified host entries still do not block). The panel draws
  those lines under "Fix before installing", names the field by its label (for example "Verifier
  fallback: Agent"), and disables Install with "Fix the line below to install" beside it. Drop the
  "reported by the rules" wording. Test: a team with a fallback missing its agent draws the line
  under that heading, the button is disabled, and the worker refuses the install on its own.
  Landed: `installBlockers` in `src/shared/protocol.ts` is the one answer for what an install
  refuses, and `makePlan` and the callout both read it, so a member or fallback that names a model
  and no agent is named on the screen and refused by the worker alike. Those lines stand under "Fix
  before installing", each naming its field the way the picker does ("Engineer fallback: Agent"),
  and Install is disabled with "Fix the line below to install" beside it until an edit hands the
  worker bytes it has never judged. "Reported by the rules" is gone, and what this computer turned
  down is now said as itself. Suite: 876 tests, all passing.
- [x] 7) The lead prompt in the shape Orca's bots keep. The test bot rewrote its installed SOUL.md
  on its first chat into a purpose line plus a "## How I work" section, and the rewrite added a bare
  `orca repo list`. Orca's own `AGENTS.md` in the bot folder says to change SOUL.md only when the
  owner asks. Write the preset's lead instructions in that shape already (one purpose sentence,
  then "## How I work" with the same rules as bullets), so the bot has nothing to add. Likely cause,
  not proven; the live check confirms it.
  Landed: `presetLead` ships the SOUL.md text the way Orca's bots keep it, one purpose
  sentence above a "## How I work" section with every rule a bullet, the rules
  themselves unchanged. Both installed skills stay named in the bullets, so the lead
  still launches workers only through the host's orchestration command. One test reads
  the shape off the shipped preset: the purpose sentence, the heading, every rule a
  bullet, and no host CLI command in the prompt. Suite: 877 tests, all passing.
- [x] 8) Skills: read-only stays read-only, and workers carry their role's name. In
  `skills/agent-profiles-dispatch/SKILL.md`: pass `--task-title "<member name>: <task in a few
  words>"` to `worker-start` (Orca titles the worker from the spec's first line otherwise, which is
  how the Verifier showed as "Team role instructions: ..."), and never put a label in front of the
  instructions in `--spec`; report a profile with no agent as "Orca's default agent (<id>), because
  the profile names no agent". In both skills (the owner chose this on 2026-12-12): `writes:
  false` means no change to tracked files, no commit and no push. Installing dependencies, building
  and running setup into ignored paths is allowed, but only in the worker's own worktree
  (`new-child`), never in a checkout someone else is using; a `writes: false` worker that needs no
  install or build may still run on `path:<repo>`. Anything beyond that, the lead stops and asks the
  owner. Name the checkout and commit the worker will run on in the brief, and say it in the report.
  Landed: the dispatch skill passes `--task-title "<member name>: <task in a few words>"` so
  the host never titles a worker from the spec's first line, keeps any label off the head of
  `--spec`, reports a profile with no agent as "Orca's default agent (<id>), because the
  profile names no agent", and names the checkout and commit in the brief and the report;
  both skills now say `writes: false` forbids tracked edits, commits and pushes while allowing
  install, build and ignored-path setup only in the worker's own `new-child` worktree, with a
  no-install reader still free to run on `path:<repo>` and anything beyond that stopping at the
  owner. No test added: the step is skill guidance only. Suite: 877 tests, all passing.
- [x] Finish: one Verifier check over all steps, then a short summary and the owner's live check
  under "Needs you".
  Verifier pass over steps 1-8: build, tsc, validate and teams exit 0, 877 tests passing, one commit per step, mutation checks for steps 2, 4 and 6 caught, no personal strings in shipped files, skills match the rules.

Round 2 (generic defaults, team loop skill, Install as the one write, error clearing, button theme,
routing log) landed on local main on 2026-12-11 with 868 tests passing, and the owner's live check
the same evening installed a fresh bot from the Reference team and dispatched the Verifier on
Orca's default agent. That check found the problems this round fixes.

</details>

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

Startup no longer searches, restores or probes saved team paths, and Reload reports its result.
Steps 1 through 3 pass all five checks, with 877 tests in the latest completed step. Step 4 is
unfinished: `npm test` failed twice at the same reopen assertion in `tests/panel.test.ts`. The
test sees the installed success line but also finds an Install card after reopening; the cause is
not yet established. Both runs passed 876 of 877 tests. Build, type-check, validate and teams pass.
One earlier test run logged concurrent fake CLI calls interleaved; its retry passed. The owner
still needs the live check after the round.

**Live check**
1. Close and reopen the panel. It returns to the last team you had open. Press New team: only the
   New team section shows, open, with the team files you can open below it. The tabs are gone.
2. Choose "Dev Team". No member list appears. Type a name and create it. The new team opens.
3. Pick a bot. No "What Install would write" line appears.
4. Press Install, then Confirm. The card is replaced by "Installed on <bot>."
5. Close and reopen the panel. The header says "Installed on <bot>." and there is no Install button.
   Change any field: the Install button comes back.

**Decisions**
- When the panel is reopened, should it go back to the last team you had open (round 4 does this,
  so step 5 above works), or always start at New team?
- Pushing: local main is 38 commits ahead of `origin/main`, and the repository is public. Build, type
  check and 877 tests pass on main. `dev-docs/` is tracked and already on the public remote, so a
  push publishes these notes too. Push now, or untrack `dev-docs/` first?
- Still open from round 2: the preset's "Claude" member; moving the dispatch and team-editing skills
  out of the home skill folders into the bot's folder.

**Choices made for you**
- The lead's Agent field is removed. Orca's own bot settings choose the lead's agent, model and
  effort. A file that still names one opens and saves unchanged.
- The filled button follows the theme's primary colour, which is blue in your theme.
- "Start a new chat" is said after every install, because an open chat keeps the prompt, skills and
  tools it started with.
- Install replaced the separate Save button. With no bot chosen, edits cannot be saved until one is.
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

- The install confirm still carries `memberCount` and the installed answer still carries
  `registeredTool`, though no line is drawn from either since the confirm became one question. The
  worker answers both, so a screen that wanted them back would need nothing new from it.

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

- Install refuses a member whose agent is `pi` and has no model, but a member with no agent that
  runs on Orca's default agent pi is not refused, so the same launch passes one way and not the
  other.
- The test bot's lead ran the Verifier in a worktree at bc89642 (793 tests), not at main (868), and
  reported "suite green" without saying which checkout it was. Round 3 step 8 asks the lead to name
  it; nothing checks it.

- Ideas from company-hq (`plugins/company-hq` in JealousGx/orca-plugins, MIT). A
  read-only clone sits outside this repository; never vendor it, and any code copied from it keeps its MIT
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

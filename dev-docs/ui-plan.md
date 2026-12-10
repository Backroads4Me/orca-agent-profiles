# The panel's ten worst UI problems

This page lists the ten things about the Agent Profiles panel that cost the owner the most,
worst first. Each entry gives the problem in plain words, the file and line, how the problem was
found, and one line that fixes it. Nothing here changes code.

## How these were checked

`npm ci`, `npm run build` and `npm run setup` ran clean, and
`timeout 600 <orca cli> plugin check .` exited 0. That command mounts the panel in Node against a
stand-in host and draws it once per scenario in `dev/panel.check.ts`, then statically checks the
team editor's HTML. It printed four rendered panels, of 8, 47, 17 and 10 elements, and
`team (dist/team-editor.html): ok, 1 file(s) load`.

That is real rendering, with a narrow reach, so each entry below says which kind of evidence
stands behind it.

**Seen rendered** means the element appears in the tree the check printed, in one of the four
scenarios: a file that reads, the same file with no document beside it, a file the shape rules
declined, and no team file at all.

**Read in code** means the behaviour follows from the source but no scenario draws it. The check
cannot show much, and the gap is worth stating plainly. It answers only the four hand-written
scenarios, so the six answer states it never draws (`unchecked`, `unlistable`, `unreadable`,
`invalid`, `ambiguous`, `checkFailed`) were never seen on screen. No scenario presses a button, so
Save, Create team, Open, Refresh and Check again were never followed through. The "New team"
section is closed in all four scenarios, so its picker, its box and its button were never drawn at
all. No scenario holds a value long enough to reach the 1,024 character limit, and no scenario
draws a team carrying a problem, a reported entry or a held entry, so the lines inside the Problems
card and the Held card were never drawn either. The answers in `dev/panel.check.ts` are written by
hand, and its own header says the status bar's sentence is the fixture's and not the worker's, so a
passing check says the panel draws, not that the panel matches what the worker says about a real
file. The suites in `tests/` (`panel-save.test.ts`, `panel-new-team.test.ts`, `panel.test.ts` and
the others) do press controls and open that section, against mocks, which is where those gestures
are held; they are not host renders.

Nothing was opened in Orca. The plugin is never loaded, installed, enabled or approved, so no claim
here describes pixels, scrolling or how the host paints a disabled control.

## The ten

### 1. The panel cannot build a team: no member is added or removed, and eleven keys have no control

**Roster editing and eleven of the file's keys exist only in the JSON.** The whole form is the
three arrays in `src/panel/team-form.ts:67`, `src/panel/team-form.ts:74` and
`src/panel/team-form.ts:86`, which is sixteen field definitions in all; `memberSchema` at
`src/shared/schema.ts:95-117`, `leadSchema` at `src/shared/schema.ts:119-141` and the file's own
keys at `src/shared/schema.ts:152-160` carry far more. Nothing on screen controls a member's
`folders`, `selection`, `fallback`, `icon` or `color`, the lead's `dispatchSkill`,
`defaults.projectMode`, `icon` or `color`, or the file's `preset` and `fallbacks`, and nothing adds
or removes a member, although `src/cli/team-cli.ts:116` already offers
`member add|set|remove|enable|disable`. The rendered "readable-team" tree draws twenty-five
controls for two members and no roster control, and the missing keys are read in code against the schema.
is the job itself: `selection`, `folders` and `fallback` decide who the lead may pick and what a
member may write on the owner's disk, and none of them can be set from the panel. One fix: add the
missing entries to those three arrays and one add and remove row per member block, since the form
is data-driven and a field is one entry.

### 2. A field that holds more than 1,024 characters cannot be read or edited, and nothing says why

**A value the panel cannot carry is drawn cut short and its control is disabled, with no line on
the screen explaining the freeze.** The three lines are `src/panel/panel.tsx:966` for the length
test, `src/panel/panel.tsx:970` for `disabled: tooLong || read(busy)` and
`src/panel/panel.tsx:975` for the cut, against `MAX_PROP = 1_024` at `src/panel/panel.tsx:183`;
`src/panel/panel.tsx:979` also puts `maxLength: MAX_PROP` on every box, so the same ceiling stops
the owner typing past it. The behaviour is read in code, and no scenario draws it: the longest
value the check fixture's document holds is 47 characters, and the longest string in the shipped
presets is 207.
The cost lands on `instructions`, `when to use` and `not for`, the three fields whose whole purpose
is to hold a paragraph or two, so a real team eventually shows the owner a box they cannot use and
no reason for it, and the JSON gets hand-edited. One fix: draw a muted line under a disabled
control that names the 1,024 limit and points at the file to edit instead.

### 3. After Save the screen says nothing about the write, and a write looks exactly like a no-op

**A save never tells the owner what happened, and a write and a no-op are said in the same words.**
`saveEdits` reads the answer's status only far enough to decide whether to clear the held edits, at
`src/panel/panel.tsx:454`, where `saved` and `unchanged` take one branch, then re-reads the document
at `src/panel/panel.tsx:456` and the bind command at `src/panel/panel.tsx:460`. The worker hands
over the word that tells the two apart (`SetMemberResult` at `src/shared/protocol.ts:503`) and the
panel drops it, so the only words after a press are the line at `src/panel/panel.tsx:1000-1002` falling
back to "Nothing is held: the fields show what the file says." This is read in code, and the check
presses no button, so no scenario has ever followed a save. The cost sits at the one moment the
owner needs to trust the panel: they press Save at the top of a long form and read the outcome off
the disappearance of a list, and a file that already held those bytes looks exactly like a file the
press just wrote. One fix: keep the answer's status and draw one line under the Save row naming
which of the two it was.

### 4. A late preset answer can leave one preset on screen while the create writes another

**The "New team" section keeps the last preview that arrives, not the one the picker names.**
`choosePreset` at `src/panel/new-team.tsx:256` sets the chosen id, clears the preview and fires the
request, and whichever answer arrives last fills the screen at `src/panel/new-team.tsx:263`; the
press at `src/panel/new-team.tsx:273` gates on the preview that happens to be on screen and sends
the id in the picker at `src/panel/new-team.tsx:279`. The race is read in code, and nothing holds
it: no case in `tests/panel-new-team.test.ts` answers the first preset after the second, and the
check never opens the section. It needs two quick picks or one busy worker, so it is rare, and that
rarity is the only reason it sits fourth: it puts a team file on disk that the owner never saw,
opens it as though it were the one previewed, and leaves the next panel opening on it. One fix:
keep the requested preset id with its answer and drop a preview whose id is not the one chosen.

### 5. The panel lists the team files it will not open, and Enter does nothing

**The team file rows carry no press, so a file switch means typing its whole path.** The list is
built at `src/panel/panel.tsx:756` and the `ListItem` at `src/panel/panel.tsx:758` is given a
title, a description and `current`, and no `onPress`, although the host supports one
(`ListItemProps` in the host typings `npm run setup` writes to
`.orca/types/orca/index.d.ts:303`), and no `onSubmit` is passed anywhere in `src/panel/`,
although `InputProps` has one at `.orca/types/orca/index.d.ts:315`. Both facts are
read in code and visible in the rendered tree, where the row is a plain row. The cost is paid every
time the owner changes file: a long path is read off the screen and typed into a box, a mistype
becomes a refusal, and Enter, the key every search box answers, does nothing. One fix: pass
`onPress={() => openTeamFile(path)}` on the row, since that function at
`src/panel/panel.tsx:354` already moves the box, the requests and the remembered path together, and
give the Team file box an `onSubmit` that runs the same Open press.

### 6. The first screen the owner sees sends them to a chat agent and buries the button that makes a team

**An empty panel states the same absence three times and points at the agent, while its own create
box sits closed at the bottom.** The rendered "no-team-file" scenario is eight elements: the status
line "no team file", the Team files card sentence "No team file was found at or above ... Type the
path of a .team.json file into the Team file box and press Open, or keep one there."
(`src/panel/panel.tsx:753`), the empty state "No agent team file yet. Ask your agent about Agent
Profiles - say: \"create my first agent team.\"" (`src/panel/panel.tsx:869`), and below all of them
the closed "New team" section drawn last at `src/panel/panel.tsx:553`. This is the strongest
evidence in this list, because the strings were read off the rendered tree. The empty state's words
are the owner's own approved wording, so the finding is the route rather than the sentence: a first
time owner obeys it, leaves Orca, and never learns that the panel makes teams. One fix: put a
button in that empty state that opens the section below, and let one of the three lines own the
advice.

### 7. The screen still speaks the plugin's private words

**Four headings and one bare tag use vocabulary the owner never chose, and one of them names two
features that do not exist.** The rendered tree carries the collapsible "Held back from Import and
Install" with its description "0 this host could not answer, counted as no problem"
(`src/panel/panel.tsx:1219`), the Problems card "the rules had nothing to report about this file"
with the callout "Nothing the rules reported" and "This file holds no entry the rules had a word
against" (`src/panel/panel.tsx:1181-1197`), and the body "The team file was refused by the shape
rules" (`src/panel/panel.tsx:819`). Beside every counted line the panel prints the validator's raw
layer word (`src/panel/panel.tsx:1129`, read in code, since no scenario draws a counted line), which
for a counted entry is always `structure`
(`src/shared/protocol.ts:134`). "Import" and "Install" name paths this build does not offer, since
`dev-docs/plan.md` defers them, so a clean team is greeted by a heading about absent features. The
owner already had to stop and ask what one of these words meant, and each of these costs the same
pause. One fix: name those four headings in the owner's words and replace the bare layer word with
the sentence it grades.

### 8. Every member has an effort field and the lead has none, with nothing on screen to say so

**The panel gives every member an `effort` box and gives the lead none, the one entry that runs the team,
and it never says whether that is by design.** The member list `src/panel/team-form.ts:86` carries
`effort` at `src/panel/team-form.ts:92`, the lead list `src/panel/team-form.ts:74` does not, and the
team editor repeats the split (`Effort` at `src/editor/declared-fields.ts:145`, absent from its lead
list). The reason is below the surface: `leadSchema` at `src/shared/schema.ts:119-141` declares no
effort key at all, so a control there would write a key the shape rules decline, and
`src/cli/team-cli.ts:116` takes `--effort` for members only. The split is seen rendered, in the
"readable-team" tree, which draws "Member 1 effort" and "Member 2 effort" with no lead counterpart;
the schema reason is read in code. The owner expected a control there and found none, which reads as a
broken panel or a wrong file, and it is neither. One fix: draw one line in the Lead block saying the
file holds no effort for a lead, or, if the owner decides a lead should have one, add `effort` to
`leadSchema` and one entry to the lead array.

### 9. Save sits only above the fields, and so does the list of what it would write

**The only Save button on the screen is the first row of the fields card, and nothing repeats it
after the last control.** `src/panel/panel.tsx:989` opens the card, the Save row and the "What Save
would write" list (`src/panel/panel.tsx:1007`) come first, and the field blocks follow from
`src/panel/panel.tsx:1015` with nothing after them. The rendered "readable-team" tree shows the
order: Save, then twenty-five controls across Team, Lead and two members. Scrolling was not
observed, because no panel was opened in Orca, so the claim is the drawn order and not the paint.
The owner who edits the last member's instructions must leave that field, scroll the whole roster,
and press a button they cannot see while they type, and the list that is supposed to let them check
the change is never on screen with the field they changed. One fix: repeat the Save row and the
held list once more after `src/panel/panel.tsx:1015`.

### 10. The team file's own editor never says it only displays, and its folds follow a name across every file

**Opening a `.team.json` gives a page with one kind of button and no word about editing.** The
frame's only control is the Show or Hide button built at `src/editor/team-editor.ts:197`, its
header comment at `src/editor/team-editor.ts:8` states that the frame never writes a team file,
and the clean file's headline is "Nothing was counted and nothing was reported."
(`src/editor/team-status.ts:129`). The fold state is kept by member name at
`src/editor/team-editor.ts:328` under one persisted key (`DURABLE_KEYS`,
`src/editor/team-editor.ts:57`), so two members sharing a name fold together and a fold made in
one team file folds the same-named member in every other one. The editor was never rendered: the
check only reports `ok, 1 file(s) load`, which is the static check on
`dist/team-editor.html` named in `orca-plugin.json`, so all of this is read in code. The cost is at
the natural first move, opening the file itself: the owner finds nothing to press, no line saying
where editing happens, and a fold made in one team file applied to this one. One fix: draw one
line under the heading naming the Agent Profiles panel as where a team is edited, and key the fold
by the member's position in the file.

## What the owner hit on 2026-12-10, checked against this branch

1. Save at the bottom of a long form is **fixed**: the Save row is now the first row of the fields
   card (`src/panel/panel.tsx:989-1005`), seen in the rendered "readable-team" tree. What is left of
   it is entry 9, the absence of a Save at the end.
2. The panel forgetting the opened file is **fixed**: the path of the last Open is kept under
   `openedTeamFile` (`src/panel/panel.tsx:166-167`) and read back when a panel opens
   (`src/panel/panel.tsx:483-487`). Two residuals remain and both are already on the "Later" list in
   `dev-docs/plan.md`: a press keeps the typed path whether or not the worker accepted it
   (`src/panel/panel.tsx:523`), and the value lives in plugin storage, which every Orca window
   shares.
3. The word "cards" is **gone from the owner's view**: it now appears only in source comments, from
   a search over `src/panel/`. The same complaint stays open for the words that remain, in entry 7.
4. The lead's effort field is **still absent**, and the schema has no such key, so entry 8 is a
   decision before it is a control.

## What could not be checked

- Nothing was opened in Orca, because the plugin is never loaded, installed, enabled or approved.
  Real layout, scrolling, focus, and how the host paints a disabled or clipped control are therefore
  not observed by anything on this page.
- The team editor frame was never rendered, only statically checked, so entry 10 rests on source
  and manifest alone.
- The six answer states the check does not draw are unseen on screen, and no scenario holds a
  counted problem, a reported entry or a held entry, which is the ground entry 7 describes.
- Entry 3 describes what follows a press of Save, and the check presses no button, so no rendered
  scenario covers it. The panel suites in `tests/` drive that press against mocks, and I read those
  assertions rather than running a host render of them.
- The preset race in entry 4 and the long-value freeze in entry 2 were not reproduced on screen;
  both are read from the source paths named above.
- Whether a lead should carry an effort is the owner's call, and this page takes no side beyond
  reporting what the code holds.

# Agent Profiles panel: UI redesign and build plan

Written 2026-12-10 for the owner and the build team. It replaces the quick-fix list in
`dev-docs/ui-plan.md`: that list's findings are folded in below, but the goal is now a redesign.
The local model builds every slice except where a slice says Sonnet. `dev-docs/plan.md`'s Rules
(one slice at a time, about 300 lines, no wording tests, delete what you replace) still apply.

## What the owner said is wrong

1. The panel is one long list of fields with no grouping.
2. Every label repeats "Member 3 ...".
3. Buttons blend into the background.
4. Writes and Enabled each take a full line.
5. The page is far too long. Members should be picked and edited one at a time.
6. New team and Problems sit at the bottom, with no colour.
7. The top of the panel, the most valuable space, shows a file path.

Decisions on 2026-12-10: the lead gets an effort setting, and the import/export code is deleted.

## What the host gives us

Orca >= 1.4.276 (our `engines`) has everything this needs, all in `.orca/types/orca/index.d.ts`:
`Tabs`/`Tab`, `Box` (border, radius, padding, and `background` as a surface or a tone tint),
`Grid` with `minItemWidth` (columns fold away in a narrow panel), `Callout` with tones, `Badge`,
`ListItem` with `onPress` and `current`, `Select`, `Button` with `variant`/`tone`, `IconButton`,
`Collapsible`, `Field`, `Code`, and `Input`/`Textarea` with `onSubmit`. Colour comes only from
`tone` (`accent`, `success`, `warning`, `danger`, `neutral`). The panel owns no CSS.

## The new layout

```
+--------------------------------------------------------------+
| [header Box, background="muted", padding md]                 |
|  Code review team          (Badge: Valid | 2 problems)       |
|  [Save 3 changes] solid/accent   (reload) (folder) icon btns |
+--------------------------------------------------------------+
| Callout danger "2 problems": one line each      (only if any) |
| Callout success "Saved" / neutral "No change" (after a Save)  |
+--------------------------------------------------------------+
| Tabs:  Team  |  Members (4)  |  File & setup                 |
|  [New team Collapsible, closed]  (top of Team tab)           |
|  [Team box]   [Lead box]                                     |
+--------------------------------------------------------------+
```

### Header (always on top)

- Team name as `Heading level 2`, and one `Badge` beside it: `success` "Valid",
  `danger` "N problems", `warning` "Not checked" / "Could not check". The path is not here.
- Primary action: `Button variant="solid" tone="accent"` reading "Save" or "Save N changes",
  disabled with nothing held. It is the only solid button on the screen, so it stands out.
- One `IconButton` (`refresh`) "Reload", tooltip "Re-read the team file and re-check it". It runs the
  check and then re-reads the file, so one press leaves the badge, the problem lines and the fields
  all describing the file as it now stands. Starting a team is not pressed from the header: the
  section that does it sits at the top of the Team tab, where the file being started is the file the
  tab goes on to read.
- File switching lives in the File & setup tab; the header has a `folder` `IconButton` that selects
  that tab.
- After a Save, one `Callout` under the header: `success` "Saved to <file name>" or
  `neutral` "No change: the file already said this". It clears on the next edit.
- Problems: a `Callout tone="danger"` (or `warning` for held/unverified-only) directly under
  the header, one line per problem, in the owner's words. More than 3 lines go into a
  `Collapsible` inside it. A clean file shows no card at all: the green badge says it.

### Tab "Team"

Two bordered groups (`Box border radius="md" padding="md"`, each with a `Heading level 3`):
The section that starts a team (`Collapsible` title "New team", closed at first) sits at the top of
this tab, above the two groups: the header no longer carries a "New team" button, and the tab is
drawn whatever the file is, so the section is reachable with no team file at all. Below it sit two
bordered groups (`Box border radius="md" padding="md"`, each with a `Heading level 3`):
- **Team**: Name (`Input`), Description (`Textarea rows=2`).
- **Lead**: the one-line boxes a row at a time in `Grid minItemWidth="sm"` - Name and Bot together,
  Agent and Effort (`Select`) together, and Model on a row of its own,
  full width, because a model id is the longest value on the screen and a folded column cut it off.
  Then a `Switch` "Use the dispatch skill" on its own row, then Role prompt (`Textarea rows=6`) full
  width, described "Read by the lead bot".

Labels are short ("Name", "Agent"). Whatever stands over them says whose they are: the group heading
for the team and the lead, and the roster row just pressed for a member.

### Tab "Members (N)"

Top: a `List` of members, one `ListItem` each: title = name, description = when to use (cut to
one line), `current` on the selected one, `onPress` selects it. A disabled member shows
"(off)" in its title. Under the list, a `Row`: "Add member" (`outline accent`, `add` icon) and,
for the selected member, "Remove" (`ghost danger`, `delete` icon).

Below: **one** member's editor in a bordered `Box`:

- Top row: the two switches "Enabled" and "Can write files" together on one `Row`. The block carries
  no heading of its own, because the roster row that was pressed already named the member and the
  Name box below holds those words as the value a person edits.
- The one-line boxes a row at a time in `Grid minItemWidth="sm"`: Name alone, Agent with Effort
  (`Select`), and Model alone, full width.
- When to use (`Textarea rows=3`), Not for (`Textarea rows=2`), and Role prompt (`Textarea rows=6`)
  described "Put at the top of every task this member is given". The key written to the file stays
  `instructions`, which is what the plugin's reader and the team CLI both use.
- `Collapsible title="Fallback"` (closed), built in U4b: Agent, Effort and Model as the same pickers
  the member's own block carries, following the fallback's own agent, and `When` as a sentence box.
  Its Agent picker holds a "None" that takes the whole `fallback` key out, so a member can end the way
  it started, and `When` has to say something for a fallback to save. The team-level `fallbacks` list
  has no control.
- `Collapsible` for the rest of the advanced fields (closed): Selection (`Select`: the schema's
  `SELECTIONS`) and Folders (`Input`, comma-separated relative paths).

The selected member is an atom (memory scope), clamped to the member count, and defaults to
the first member. The page is now as long as one member, whatever the team's size. That also
retires the "about 100 members refuses to draw" item on the Later list.

### Tab "File & setup"

- **Team file**: the open path in `Code`. An `Input` with `onSubmit`, plus an Open button. The
  found team files as a `List` whose rows have `onPress` (opens the file).
- **Bind the lead**: the two commands in `Code block`, with one line saying the panel runs neither.
- **Held back**: the held/unverified entries (today's "Held back from Import and Install",
  renamed "Not checked on this computer").

### Effort `Select`

Options: "Agent default" (no key), low, medium, high, xhigh, max. If the file holds a value
not in that list, it is added as an extra option so nothing is lost. The same control is used
for the lead, members, and fallbacks.

### Empty and error states

- No team file: an `EmptyState` titled "No team yet" with one solid accent button,
  "Create a team", that moves the screen to the Team tab and opens the New team section there.
  The section is also reachable by pressing the Team tab itself, which stays open whatever the
  file turns out to be.
  card text and the "ask your agent" sentence becomes the description's second line.
- File unreadable / invalid JSON / refused by the shape rules: one `Callout tone="danger"`
  under the header in place of the tabs, with the reason, and the File & setup tab still
  reachable so the owner can open another file.

### Wording

Owner words only. "Shape rules" becomes "this file doesn't match the team format", "layer" words
are replaced by the sentence they grade, and no heading names Import or Install.

## Build slices

| # | Slice | Model | Done when |
| --- | --- | --- | --- |
| U0 | **Delete import/export.** Remove `src/shared/scrubber.ts`, `model-sources.ts`, `host-facts.ts`, `secret-rules.ts`, `locators.ts` if nothing else imports them, the team CLI verbs that use them, their tests (`scrubber`, `model-sources`, `privacy`, and the affected cases in `cli`, `team-cli`, `paths`, `worker`), and `dev/privacy-gate.ts` if it is now dead. Thin `src/shared/flags.ts` to what `src/` calls. | local | Build, typecheck, full suite green. Suite count noted in plan.md. |
| U1 | **Truthful panel check.** `dev/panel.check.ts` draws from answers the real worker gives for fixture files in `dev/fixtures.ts`, not hand-written ones. Add scenarios: Members tab with the second member selected, New team open, a file with 2 problems, and after a Save. | local | `plugin check .` passes and prints those scenarios. Every later slice is checked with it. |
| U2 | **Draft document.** Replace the held-edits list with a draft: a parsed copy of the opened document that every control edits. "Changes" = a diff of the draft against the file (fields plus members added or removed). Save sends the draft, and the panel keeps the answer's `saved`/`unchanged` for the Save callout. Add `addMember()` (appends `{name: "New member", whenToUse: "", agent: "", writes: false}`) and `removeMember(i)` (refused for the last member, since the schema needs one). | **Sonnet** | `panel-save` and `panel-editor` tests rewritten against the draft and passing; a test adds, edits and removes a member and saves. |
| U3 | **Shell.** Header, Save callout, problems callout, the three Tabs, and moving the file box, file list, bind command and held entries into File & setup. Files list rows get `onPress`; the box gets `onSubmit`. No field changes yet. | local | Panel tests pass; U1 check shows the header and tabs. |
| U4 | **Team tab and Members tab.** Short labels, the grouped Team/Lead boxes, the member list with selection, the one-member editor with the switches on one row, Add and Remove. | local | Tests select a member by pressing its row and edit it by its short label. **Owner live check 1.** |
| U5 | **Effort everywhere.** Built in U4b: `leadSchema` carries an optional `effort`, which needs no model beside it because the lead bot's model is Orca's to set, and the Effort `Select` stands beside the Agent for the lead, a member and a member's `fallback`. What is left here: `--effort` for the lead in the team CLI, and the dispatch skill reading the lead's stored effort. Check whether the bind command or the lead's launch can carry an effort. If one can, wire it. If not, the lead's effort is stored and the dispatch skill reads it, and plan.md says so. | local | CLI and dispatch-skill tests for a lead effort round trip; the panel and schema cases are U4b's. |
| U6 | **Advanced fields.** Selection, folders, lead project mode, dispatch skill. A member's `fallback` is U4b's already, and the team-level `fallbacks` list stays without a control. | local | Each field round-trips through Save in a test, and the saved file validates. |
| U7 | **New team, and empty states.** The section now lives at the top of the Team tab and the empty state's "Create a team" button opens it there (U4b), so what is left here is the box: it drops a preview whose preset id isn't the one now chosen (the preset race). | local | `panel-new-team` tests incl. the out-of-order answer. **Owner live check 2.** |
| U8 | **Polish.** The 1,024-character note under a frozen field, the wording pass above, and a line in the team editor frame naming the panel as the place to edit. | local | Tests for the frozen-field note; check run clean. |
| R | **Review** of U2 and of the finished round, as `dev-docs/plan.md` Rules assign it. | Sonnet | Findings fixed or put on Later. |

Order: U0 and U1 first (either order), then U2, U3, U4. Then U5 to U8 in any order. U2 is the
only slice that changes how saving works, which is why it goes to Sonnet. Everything after it
is layout on top of a settled data model, which the local model can do.

## Risks

- **Tests that find controls by "Member 1 ..." labels.** About 100 references across the panel
  tests. U4 changes them to "select the member, then find by short label". Budget for it in U4,
  not as a separate slice.
- **Nothing here has been seen in Orca.** The redesign assumes `Box` tones and `Tabs` paint the
  way the typings describe. Owner live check 1 (after U4) is the first real look. If the tints
  are too faint, the fallback is `Callout` and `Badge` for colour.
- **Narrow panels.** `Grid minItemWidth="sm"` should fold to one column. Owner live check 1
  confirms it.

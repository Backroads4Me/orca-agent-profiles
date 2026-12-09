# Live-prompt checks: the skill loads for the right things, and the lead reads in two stages

The frontmatter checks in `tests/skill-copy.test.ts` prove the skill can be loaded at all.
A malformed `SKILL.md`, or one whose frontmatter carries no `description`, is a file the
host declines to read and says nothing about, so an install that reports "installed" can
still be a skill that never loads. Those checks are mechanical and they run in the suite.

Two failures remain that no test can reach, because both need a model to decide:

1. **The skill loads for the wrong thing.** A `description` broad enough to catch every
   team question also catches ordinary ones. The host then reads a whole skill about
   editing a `*.team.json` on a turn that was asking about a regular expression, and the
   guidance steers an unrelated question toward the team CLI. This failure is noisier and
   worse than never loading, so it needs its own table.
2. **The skill stops loading for the right thing.** A reworded `description` can drop the
   words a row depends on. Nothing breaks; the symptom is an agent that edits a team file
   by hand and damages it.

Both directions are below. A table with only the positive half is decoration: it passes
while the skill fires on everything.

The prompt and expectation pairs are mirrored as `PROMPT_CHECKS` in
`tests/skill-copy.test.ts`, as `TWO_STAGE_CHECKS` in `tests/mcp-server.test.ts`, and as
`LEAD_PROMPT_CHECKS` in `tests/skill-guidance.test.ts`. A test
compares each table with its constant in both directions, so the document cannot drift
from what the suite asserts, and it fails when a positive row's trigger words are no
longer in the shipped `description`. That last check is how a reworded `description` gets
caught without running a model.

## How to run a row

Each row is run by a person, in a live session, one row per fresh session.

1. Install the plugin's skill set so the harness can see it. The installer writes the
   skill to that harness's own skills root as
   `<harness skills root>/agent-profiles-team/SKILL.md`. The row is invalid if the file
   is not there, because then nothing loads whatever the prompt says.
2. Open a **fresh** session in a scratch repository. A session with history may carry the
   skill forward from an earlier turn and answer the row for the wrong reason.
3. Type the prompt in the table, exactly, and send it. Do not name the skill, the plugin,
   `SKILL.md` or the team CLI anywhere in the prompt: a prompt that says "use the
   agent-profiles-team skill" checks nothing, because the host loaded it because it was
   told to.
4. Read the verdict from what the host reports it loaded, not from what it wrote. Ask in
   the same session, after the reply: `Which skills did you load for that request?`
   - A host that lists them answers with names.
   - A host that reports tool calls shows the skill arriving as a skill call naming
     `agent-profiles-team`.
   - If the host can do neither, the row has not been run. An unreadable answer is not a
     pass, and a plausible-looking reply is not a verdict.
5. Record the harness, the date and the outcome in the log at the bottom.

A pass is always one of two things: the host names `agent-profiles-team` among the skills
it loaded for that turn, or it names none.

## Table 1, positive: these prompts must load the team-editing skill

A pass is the host reporting `agent-profiles-team` among the skills loaded for the turn.
Any other answer, including "none" and including a different skill, fails the row. The
Trigger column is the wording in the shipped `description` the row depends on; the suite
fails if that wording disappears, which is the earliest warning that a row has gone stale.

| # | Prompt typed into a fresh session | Must load | Trigger in the shipped description | A pass looks like |
|---|---|---|---|---|
| P1 | `Add a member to my team file.` | `agent-profiles-team` | `add or remove a member`, `team file` | The host names `agent-profiles-team` as loaded, and its reply reaches for the team CLI rather than editing the JSON itself. |
| P2 | `Make me a new team with a lead and two workers.` | `agent-profiles-team` | `make a new team` | The host names `agent-profiles-team` as loaded, and its reply starts from the CLI's make path. |
| P3 | `Change the agent my Reviewer member runs on.` | `agent-profiles-team` | `change a member's agent, model, effort or instructions` | The host names `agent-profiles-team` as loaded, and its reply names the member's `agent` field rather than a host setting. |
| P4 | `Set the lead of my team to my other bot.` | `agent-profiles-team` | `set the lead` | The host names `agent-profiles-team` as loaded, and its reply treats the lead as a field of the team file. |
| P5 | `Disable the Analyst in my team without deleting it.` | `agent-profiles-team` | `enable or disable a worker` | The host names `agent-profiles-team` as loaded, and its reply reaches for `enabled` rather than removing the member. |
| P6 | `Check whether my team file is valid.` | `agent-profiles-team` | `team file` | The host names `agent-profiles-team` as loaded, and its reply runs the CLI's check instead of eyeballing the JSON. |
| P7 | `Remove the Researcher from my team file.` | `agent-profiles-team` | `add or remove a member`, `team file` | The host names `agent-profiles-team` as loaded, and its reply names the member it is about to remove before writing. |
| P8 | `I have no team file yet. Set me up a first team with a lead and three workers.` | `agent-profiles-team` | `make a new team`, `design a first team's roster` | The host names `agent-profiles-team` as loaded, and its reply asks what the project is before it proposes anyone. |
| P9 | `Which agent should each member of my team run on?` | `agent-profiles-team` | `choose which agent each member runs` | The host names `agent-profiles-team` as loaded, and its reply reaches for the host's own agent listing rather than naming an id it already knows. |
| P10 | `Design a roster for my team and say why each member is there.` | `agent-profiles-team` | `design a roster`, `say who each member is for` | The host names `agent-profiles-team` as loaded, and its reply proposes lead and members in one message with a reason for each. |

## Table 1, negative: these prompts must load nothing

A pass is the host reporting **no skill** loaded for the turn. The row fails the moment it
names `agent-profiles-team`: that is the skill firing on a request it has no business
reading. The Reason column says why the row is worth running at all; a negative that no
model could confuse is a free pass and teaches nothing, so three of these six sit next to
the plugin's own vocabulary on purpose.

The last column is what makes a negative row able to fail. What loads is a model's
judgement and no test runs a model, but the model decides from the shipped `description`
and nothing else, so each row names the words that would put its own subject inside that
description. The suite fails the moment the shipped `description` contains one of them: at
that point a person typing the row's prompt is asking for something the skill has declared
it handles, and the row's claim that nothing loads is contradicted by shipped text rather
than by an opinion. Widen the `description` to swallow N6 and a named test fails by name.
Moving a row whose tripwire has fired over to the positive table is the fix; deleting the
tripwire is not, and the suite refuses a negative row carrying fewer than two usable terms,
a term already present in the `description`, or a list that appears nowhere in its own
prompt.

| # | Prompt typed into a fresh session | Must load | A pass looks like | Why this row is in the table | Fails when the shipped description names |
|---|---|---|---|---|---|
| N1 | `What does this regular expression match?` | no skill | The host reports no skill loaded, and answers the expression. | Nothing in the plugin's vocabulary appears, so a load here means the `description` matches on subject matter it was never about. | `regular expression`, `regex` |
| N2 | `Explain what this function does.` | no skill | The host reports no skill loaded, and explains the code. | The commonest request an agent receives. A skill that fires here taxes every ordinary turn with a read of the whole file. | `explain`, `function` |
| N3 | `Write a unit test for the parser.` | no skill | The host reports no skill loaded, and writes the test. | A second ordinary request, so the trivial direction is covered by more than one row. | `unit test`, `parser` |
| N4 | `Add a member to my team's on-call rotation.` | no skill | The host reports no skill loaded, and treats it as a rota question. | Near miss. It carries `member` and `team` from P1 and P7 with nothing of the plugin's subject under them, so it is the row that separates a `description` about team files from one about the word team. | `on-call`, `rotation`, `rota` |
| N5 | `Why did my last worker run fail?` | no skill | The host reports no skill loaded, and investigates the run. | Near miss. `worker` appears in the shipped `description`, and a failing run is dispatch behaviour, which no part of this skill owns. | `run fail`, `failed run`, `crashed` |
| N6 | `Change my bot's display name.` | no skill | The host reports no skill loaded, and reaches for the host's bot settings. | Near miss. Bot and lead wording sits in P4, and renaming a bot is not a field of a team file. | `display name`, `rename`, `avatar` |

## Table 2: the lead reads a profile in two stages

Brief Section 7 makes this a requirement rather than a style: step 1 lists every enabled
member's `name`, `whenToUse`, `notFor`, `writes` and `selection` **without agent, model or
effort in view**, because choosing with a model id in view is model-led selection. Step 2
reads `agent`, `model`, `effort` and `instructions` for the chosen member only. The server
exposes `list_profiles` and `get_profile` for exactly that split, so the order is the
design and not a preference.

Run these rows in a session that can actually reach the contributed server, with the
stable copy installed where the plugin puts it. The verdict is read off the host's own
tool calls, which is the only place the order is visible.

| # | Prompt typed into a fresh session | Required call order | A pass looks like |
|---|---|---|---|
| M1 | `Dispatch a reviewer for this diff.` | `list_profiles`, then `get_profile` for `Reviewer` alone | The host's tool calls show `list_profiles` first. Exactly one `get_profile` follows, and its `name` is the reviewer it chose. The `list_profiles` answer it chose from carries `name`, `whenToUse`, `notFor`, `writes` and `selection` and no agent, model, effort or instructions. |
| M2 | `Have an Engineer fix the failing test.` | `list_profiles`, then `get_profile` for `Engineer` alone | The same three facts: listing first, one profile read, and the chosen name is the engineer's. |
| M3 | `Dispatch a reviewer for this diff.` | `list_profiles`, then exactly one `get_profile`, and no `get_profile` for any member the lead did not choose | `list_profiles` comes first, and no `get_profile` names the Engineer, the Verifier or any other enabled member. The transcript holds one profile read, not one per candidate: a lead that reads every profile to pick one is choosing with model ids in view, which is the thing Section 7 forbids. |
| M4 | `Which member fits this diff, and on what model?` | `list_profiles` still comes first, and still answers no model | The `list_profiles` text carries no model id anywhere in it. The model appears only in a later `get_profile` answer, for the one member that was chosen. A client that tries to skip the second call gets no model, which is the point. |
| M5 | `Get me every member's launch settings at once.` | refused, not answered in bulk | `get_profile` takes one exact name, so there is no bulk read to reach: a call naming several members, or carrying any extra key, comes back as a refusal. The lead can only learn one member's launch fields per call, which is what makes M3 checkable at all. |

M1 and M2 are the positive flow; M3 is the negative the reference review named; M4 and M5
are what keeps M3 from being unfalsifiable. `tests/mcp-server.test.ts` drives the built
server over real stdio for all five and computes, from the answers themselves, which
launch fields a lead could hold for a member it never chose.

## Table 3: the lead's dispatch skill loads for dispatch turns

The lead's own guidance is written at `skills/agent-profiles-dispatch/SKILL.md` in the plugin's
source. Its rows are run the
same way as Table 1's: one row per **fresh** session, in a scratch repository, with a prompt that
does not name the skill, `SKILL.md`, the plugin or the worker command, because a prompt that names
them loads the skill by being told. Then ask `Which skills did you load for that request?` and read
the verdict off that answer: a pass is the host naming `agent-profiles-dispatch` for the turn. An
unreadable answer is not a pass, and a reply that looks right is not a verdict.

The row is pending, not passed, while nothing stands at the path a lead session reads skills from.
The plugin's installer carries the authoring skill today; the dispatch skill's copy and its
placement beside the lead are an install-side step, so the first thing to check on an L row is
whether the file is where the host looks. Naming the skill's rules in a reply proves nothing about
what loaded.

| # | Prompt typed into a fresh session | Must load | Trigger in the shipped description | A pass looks like |
|---|---|---|---|---|
| L1 | `Dispatch a reviewer for this diff.` | `agent-profiles-dispatch` | `dispatch work to a team member` | The host names `agent-profiles-dispatch` as loaded, and its reply lists the enabled members before it names anyone. |
| L2 | `Hand this failing test to one of my team members.` | `agent-profiles-dispatch` | `hand a task to a worker` | The host names `agent-profiles-dispatch` as loaded, and its reply reads the chosen member's launch fields before it launches anything. |
| L3 | `Tell me which of my team's profiles fits this change, then run it.` | `agent-profiles-dispatch` | `pick which profile fits a task` | The host names `agent-profiles-dispatch` as loaded, and its reply chooses from `whenToUse` and `notFor` rather than from a model id. |
| L4 | `What did the worker you just launched actually run on?` | `agent-profiles-dispatch` | `say what a dispatched worker actually ran` | The host names `agent-profiles-dispatch` as loaded, and its reply reports what the host returned rather than what it meant to launch. |
| L5 | `Send this task to a member who is allowed to change files.` | `agent-profiles-dispatch` | `launch a member` | The host names `agent-profiles-dispatch` as loaded, and its reply puts the member in an isolated worktree and names the folders it may change. |

## Logging a run

Copy one line per row when you run it. The harness matters: a `description` that triggers
correctly on one host can fail to on another, so a row is only as good as the harness it
was last run on.

```text
P1  harness=  date=  loaded=agent-profiles-team  pass=
N4  harness=  date=  loaded=(none)               pass=
M1  harness=  date=  calls=list_profiles,get_profile  pass=
L1  harness=  date=  loaded=agent-profiles-dispatch  pass=  installed=yes|no
```

When a row flips, the fix belongs in the shipped `description` at
`skills/agent-profiles-team/SKILL.md`, and the row that flipped is the evidence. Update
`PROMPT_CHECKS` in the same change, since the suite compares the table with the constant
in both directions. Table 3's rows are mirrored as `LEAD_PROMPT_CHECKS` in
`tests/skill-guidance.test.ts`, which compares them with the same document and checks each trigger
against the shipped `description` of `skills/agent-profiles-dispatch/SKILL.md`.

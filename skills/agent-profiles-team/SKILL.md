---
name: agent-profiles-team
description: Create, edit and check an Orca agent-profiles team file with the plugin's team CLI, and design a first team's roster. Use when asked to make a new team, design a roster and say who each member is for, add or remove a member, change a member's agent, model, effort or instructions, set the lead, choose which agent each member runs, enable or disable a worker, or validate a `*.team.json` file.
---

# Editing an agent-profiles team

A team file is one JSON document that names the bot a lead runs as and the members that lead can
dispatch work to. The lead has no agent of its own: Orca runs a bot on the agent in the bot's own
`bot.json`. The Agent Profiles plugin ships a command that makes and edits these files, and this
skill tells you how to use it without damaging the file or the person's work in it.

The command is installed with the plugin:

```sh
node "$HOME/.orca/scripts/agent-profiles/team-cli.mjs" <verb> ...
```

Every run reports which file it chose and why. Nothing is written unless the command ends with
`--yes`.

## The loop

1. **Read** the current state:

   ```sh
   node "$HOME/.orca/scripts/agent-profiles/team-cli.mjs" validate --file <path>
   ```

   `validate` prints one line per finding: `field.path: message` for something wrong,
   `! field.path: message` for a value that is still blank, `? field.path: message` for a rule
   the machine was never asked about. The command asks no host question, so those rules stay
   open and are never a failure.
   `--json` prints the same report as one object when you need to filter it.

2. **Change** what was asked, with the matching verb. Every change verb works the same way: it
   reads the file, makes the change in memory, checks it, and shows you the difference.

3. **Show the person the diff and ask.** Do not add `--yes` until they have said yes.

4. **Apply** it, once, with `--yes`:

   ```sh
   node "$HOME/.orca/scripts/agent-profiles/team-cli.mjs" member set reviewer \
     --agent <agent id> --model <model id> --yes
   ```

5. **Repeat**: run `validate` again. It exits 0 when nothing refused the file. A file you leave failing
   the save gate is a file the plugin will refuse to dispatch from.

## The verbs

| Want | Command |
| --- | --- |
| See the file as the validator read it | `show --file <path>` (`--json` for the parsed team) |
| Check it | `validate --file <path>` (`--json`) |
| Start from a shipped preset | `create --preset <preset id> --file <path> [--yes]` |
| Copy a team that already exists | `create --from <source path> --file <path> [--team-name <name>] [--yes]` |
| Add a member | `member add <member name> --agent <agent id> --whenToUse "<text>" --writes true [fields] [--yes]` |
| Change a member | `member set <member name> [fields] [--yes]` |
| Remove a member | `member remove <member name> [--index <n>] [--yes]` |
| Hide or show a member | `member disable <member name> [--yes]` / `member enable <member name> [--yes]` |
| Change the lead | `lead set [--name <name>] [--bot <bot id>] [--instructions "<text>"] [--yes]` |

Fields a member verb accepts: `--whenToUse`, `--notFor`, `--agent`, `--model`, `--effort`,
`--instructions`, `--writes`, `--folders`, `--selection`, `--enabled`, `--icon`, `--color`.
`--folders` takes a comma-separated list; naming an optional field with an empty value clears
it. A disabled member stays in the file and simply is not offered to the lead.

A copy needs a new name: give `--team-name` when copying a team into a second one, or the two
files describe the same team.

## Designing a roster before you write

A member exists to be chosen, and the lead chooses it by reading its `whenToUse` and `notFor` and
nothing else. Two members whose `whenToUse` would read the same are one member written twice, and a
member nobody would pick is a line the lead reads every time it reaches for someone. A member earns
its place with something the others do not have: different tools, a different model tier, a
different write scope, or independence from whoever wrote the change.

Ask for what no file can tell you, once, in one message, before you propose anything:

- what the project is, and what kind of work the members will actually be handed;
- whether members may change files at all, and which folders;
- how much review they want, and whether a reviewer has to be a different agent from the writer;
- how many members they will realistically use. A first team the lead cannot read is worse than a
  small one: five roles is the ceiling for a first team, not the floor.

Then propose the whole team in one message: the lead, and each member with its `name`, `whenToUse`,
`notFor`, `writes`, `folders` and `selection`. Say for each one what work it takes, and which other
member it is distinct from and on what grounds. A proposal that arrives a member at a time is a run
of guesses the person has to hold in their head; one proposal is one thing they can refuse.

Start from the shipped preset rather than inventing roles: `create --list` names it and what it
is for, and a copy records the preset it came from, so a later change to the preset never reaches
back into the person's file.

Three fields the proposal decides rather than leaves for later:

- **`whenToUse`**, in a real sentence. The validator refuses one under 12 characters, a placeholder
  such as `TBD`, or one still wearing its angle brackets (`MIN_WHEN_TO_USE_LENGTH`,
  `PLACEHOLDER_WORDS` and `PLACEHOLDER_PATTERNS` in `src/shared/schema.ts`).
- **`writes`**, and with it **`folders`**. Exactly one member has to be allowed to change anything:
  `validateTeam` in `src/shared/schema.ts` refuses a team with no enabled `auto` member who writes.
  `writes: false` means the member makes no change to a tracked file, commits nothing and pushes
  nothing; installing dependencies, building and running setup into ignored paths are allowed, but
  only in the member's own worktree (`new-child`), never in a checkout someone else is using, and
  a member that needs no install or build may still run on an existing checkout (`path:<repo>`).
  Anything beyond that, the lead stops and asks the owner. Name which member owns which paths,
  because that sentence is what the post-run check reads.
- **`selection`**. `auto` means the lead may pick the member; `named-only` means only the owner may,
  and only by naming it. Silence means `auto`.

## Choosing an agent for each slot, and never for guessing

An `agent` value names a program installed on this machine, so this machine is the only honest
source for one.

- Take the ids from the host's own listing, never from memory. If the listing is not reachable, ask
  the person to run their Orca command that lists installed agents and to paste what it printed, or
  leave the slot blank and say it is blank.
- Never copy an id out of an example, a document, or a team file from another machine. A plausible
  id that is not installed here is worse than a blank: the lead cannot start that member, and the
  person has been handed a team that cannot run. A blank is a gap you named; an invented id is a
  failure nobody sees until a dispatch comes back with nothing done.
- When more than one installed agent fits a slot, list the candidates and let the person choose. Do
  not pick for them, not even the obvious one: which runtime they run on is their decision, not a
  fact you can read off the job. Offer the one shortcut that keeps a first team down to a single
  question, which is the same agent for every slot still blank; it is still their answer, given once.
- Leave `model` and `effort` alone, except where the install asks for one. A member with no model runs
  its agent's own default, which is what the shipped preset does. The one gap an install refuses is a
  member whose agent is `pi` with no model: the plugin ships no model id for pi to fall back on, so ask
  the person which model that member runs and write down the one they name. Otherwise put a model in
  only when the person names one, and then only one that agent's own listing printed. `effort` travels
  with a model and never on its own.

## What the host can answer

The team command reads no host facts of its own, so nothing it prints can tell you what this
machine has installed.

| You need | Where it comes from |
| --- | --- |
| Which agents are installed here | The person's own Orca command that lists installed agents; in this repository that is `sh dev/orca-cli.sh agent installed --json`. Ask them to run it and paste what printed. |
| Which models one agent offers | That agent's own listing, through the same Orca command. No verb of the team command lists models. |
| Whether what you wrote can run | Nothing answers it. `validate` reports the file's own shape and leaves every host rule open, so you name the slots you could not fill and why. |

Where a fact is not reachable, treat it as unanswerable and say so: a blank you named is a smaller
failure than a value you guessed, and the plugin's own preset ships blank for exactly this reason.

## Proposing a whole team, then writing it

For a new team the person approves one proposal, not a run of commands:

1. Write the proposal out as text before you run anything: the file it will create and the preset
   it comes from, then the lead, then one line per member with every field you mean to set and every
   slot you mean to leave blank with the reason. That text and the diff the command prints hold the
   same change; where they disagree, the diff is right.
2. Name the commands that will run, in order. Where `help` lists a verb that applies a whole
   proposal through the same save path the panel uses, one preview, one backup, one write and
   one read-back, use that verb. Where it does not exist yet, the same proposal goes in with `create` and
   one verb per member, and you say so before they approve it: a run that stops at the fourth
   command leaves a partial team on disk, and that is their risk to accept, not yours to take
   quietly.
3. Wait for their yes to that proposal. `--yes` is their answer and belongs only on the commands you
   have just shown them. If anything in the proposal moves after they said yes, show what moved and
   ask again.
4. Apply it, then run `validate --file <path>` once and read back the verdict it gives you.

## Reporting what actually happened

The last message is a report, not a pitch. It says:

- **What is configured**: the file's path, the lead's agent or the fact that it is blank, each
  member's agent or the fact that it is blank, which members are switched on, who may write and in
  which folders, and which members are `named-only`.
- **What the check answered and what it did not**: quote the verdict line `validate` printed.
  The command never asks the host, so a team with its agents chosen is answered `is not verified`:
  every rule about an installed agent or a listed model is left open, which is a fact about the
  check rather than a pass or a failure. A member whose agent, model and effort are all blank
  dispatches on the host's own defaults, so its blanks hold nothing back. A team whose lead has
  no agent, or that has no switched-on member at all, is answered `is not clean`, and the
  sentence names which of the two it is. Exit 0 by itself means only that nothing refused the
  file, which is equally true of a team nobody can run.
- **What did not happen**: nothing was installed, no bot folder was touched, no worker was started.
  If you did not run a dispatch and did not see one come back, do not say a worker ran.

A team with a blank lead, or with no member switched on, is never reported as ready whatever
its exit code. Say in one breath what it can do and what it cannot.

## How the lead gets these settings

You write the file a lead reads; you are not the lead. Two things reach a lead, and both of them
answer questions rather than act: the plugin's MCP server, and the team file itself. The server
answers `list_profiles` and `get_profile` and nothing else, and it answers guidance and settings
only: it never starts a worker and never writes a team file, and nothing in this skill asks it to.

The lead's own steps (list the enabled profiles first, read the launch fields for the one it chose,
then call the host's worker-start itself, naming in the brief the checkout and commit it will run
on and reporting them the same way) are written up in the plugin's dispatch skill, at
`skills/agent-profiles-dispatch/SKILL.md` in the plugin's source. The plugin's installer carries
that file into the shared skills root beside the one you are reading, along with the team command
and the server it runs from: `~/.agents/skills/agent-profiles-team/` and
`~/.agents/skills/agent-profiles-dispatch/`, one `SKILL.md` in each. An agent loads that guidance
only where it reads the shared root. pi reads `~/.agents/skills` after its own
`~/.pi/agent/skills`, and an Orca agent session reads the same root, so a lead running on pi or on
an Orca agent loads the dispatch skill. claude reads only `~/.claude/skills`, so the install
carries the dispatch skill into that folder as a second copy of the shared file's bytes, and
antigravity reads only `~/.gemini/config/skills`, where this plugin creates nothing at all.

Say that in the report, next to what is configured: name the order the lead has to follow (list the
enabled profiles, then read the launch fields for the one it chose, then launch), and name the
skill that carries that guidance. An install leaves a file it cannot prove it wrote exactly as it
found it, so when a lead cannot find its guidance, say what stands at that path rather than sending
the person to look for a file this install never wrote.

## When the command refuses

It exits 2 and says why, on one line, and it has written nothing. Match the reason to what to
do next:

| The line says | Do this |
| --- | --- |
| `holds more than one team file ... nothing was guessed` | Ask which file was meant, then pass it with `--file`. Never pick one yourself. |
| `is not valid JSON` | Report the file and the reason. Do not repair JSON by hand. |
| `is not readable as a team` | The file is JSON but not a team. Report it; do not guess at fields. |
| `no member is named <name>; the team holds: ...` | Read the names it lists and ask which one was meant. |
| `<name> is held by <n> members ... Name the member with --index` | Read the indexes it lists and ask which one was meant. |
| `changed since it was read` | Something else saved the file while you were working. Run again against the current file; do not force it. |
| `create names its target with --file` / `already exists; create never overwrites` | Name a new file, or edit the existing one with a change verb. |

Exit 1 means the file or the change fails validation: the findings are printed on stdout and the
file was not written. Fix what they name and run again.

## Rules that do not bend

- **Never touch a file the person did not name.** If you cannot point at the path they asked
  for, ask. `--file` names the file for every verb.
- **Never guess between two team files.** A folder with more than one is a question for the
  person, not a coin toss.
- **Always let it back up first.** A write copies the file it is replacing to
  `<file>.bak-<timestamp>` beside it before replacing it, and prints where. If the backup cannot
  be taken, nothing is written, and that is the correct outcome.
- **Show the diff, get a yes, then write.** The dry run is the review step. `--yes` is the
  person's answer, not your own. Never add `--yes` to a command you have not shown them.
- **Re-read before applying.** The command reads the file again immediately before it writes and
  stops if anything changed underneath it. Do not work around that by editing the file with a
  text editor in between: the write is refused for a reason.
- **Never put a secret in a team file.** Not a credential, not a token value, not a private key,
  not a path that identifies a person or one machine. Team files are shared through git and read
  by every agent on the host. Describe work in plain words instead.
- **Do not write the file yourself.** No text editor, no `>` redirection, no scripted patch.
  The command validates what it writes and refuses what it would not accept; a hand-written file
  can be saved in a state the plugin will refuse to dispatch from.
- **Do not run it against a folder of teams.** One file per command, named with `--file`.

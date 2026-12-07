---
name: agent-profiles-team
description: Create, edit and check an Orca agent-profiles team file with the plugin's team CLI. Use when asked to make a new team, add or remove a member, change a member's agent, model, effort or instructions, set the lead, enable or disable a worker, or validate a `*.team.json` file.
---

# Editing an agent-profiles team

A team file is one JSON document that names a lead agent and the members it can dispatch work
to. The Agent Profiles plugin ships a command that makes and edits these files, and this skill
tells you how to use it without damaging the file or the person's work in it.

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
   the machine could not answer. Add `--host` to check the agents and models against what is
   installed here; without it, those rules stay unverified and are never a failure.
   `--json` prints the same report as one object when you need to filter it.

2. **Change** what was asked, with the matching verb. Every change verb works the same way: it
   reads the file, makes the change in memory, checks it, and shows you the difference.

3. **Show the person the diff and ask.** Do not add `--yes` until they have said yes.

4. **Apply** it, once, with `--yes`:

   ```sh
   node "$HOME/.orca/scripts/agent-profiles/team-cli.mjs" member set reviewer \
     --agent <agent id> --model <model id> --yes
   ```

5. **Repeat**: run `validate` again. It exits 0 when the file is clean. A file you leave failing
   the save gate is a file the plugin will refuse to dispatch from.

## The verbs

| Want | Command |
| --- | --- |
| See the file as the validator read it | `show --file <path>` (`--json` for the parsed team) |
| Check it | `validate --file <path>` (`--host`, `--json`) |
| Start from a shipped preset | `create --preset <preset id> --file <path> [--yes]` |
| Copy a team that already exists | `create --from <source path> --file <path> [--team-name <name>] [--yes]` |
| Add a member | `member add <member name> --agent <agent id> --whenToUse "<text>" --writes true [fields] [--yes]` |
| Change a member | `member set <member name> [fields] [--yes]` |
| Remove a member | `member remove <member name> [--index <n>] [--yes]` |
| Hide or show a member | `member disable <member name> [--yes]` / `member enable <member name> [--yes]` |
| Change the lead | `lead set [--name <name>] [--bot <bot name>] [--agent <agent id>] [--model <model id>] [--instructions "<text>"] [--yes]` |

Fields a member verb accepts: `--whenToUse`, `--notFor`, `--agent`, `--model`, `--effort`,
`--instructions`, `--writes`, `--folders`, `--selection`, `--enabled`, `--icon`, `--color`.
`--folders` takes a comma-separated list; naming an optional field with an empty value clears
it. A disabled member stays in the file and simply is not offered to the lead.

A copy needs a new name: give `--team-name` when copying a team into a second one, or the two
files describe the same team.

## When the command refuses

It exits 2 and says why, on one line, and it has written nothing. Match the reason to what to
do next:

| The line says | Do this |
| --- | --- |
| `holds more than one team file ... nothing was guessed` | Ask which file was meant, then pass it with `--file`. Never pick one yourself. |
| `is not valid JSON` | Report the file and the reason. Do not repair JSON by hand. |
| `is not readable as a team` | The file is JSON but not a team. Report it; do not guess at fields. |
| `matches <class>; rewrite the field and run again` | Something that reads like a home folder, a bot folder, a host name, a user name or a secret is in a field. Ask the person to reword it. |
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

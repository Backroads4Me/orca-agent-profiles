---
name: agent-profiles-dispatch
description: Choose and launch a member of an Orca agent-profiles team as a worker. Use when the lead is asked to dispatch work to a team member, pick which profile fits a task, hand a task to a worker, or say what a dispatched worker actually ran.
---

# Dispatching a team member

You are the lead. Your team is one JSON file that names you and the members you can hand work to,
and the plugin's read-only MCP server is what tells you who is available. Nothing in this plugin
starts a worker for you: you call the host's own worker command yourself, and you report what you
saw come back.

Run the host command the way your environment names it: `$ORCA_CLI_COMMAND` where that is set,
otherwise the `orca-ide` executable. Never a bare `orca`: on Linux that is the screen reader.

## Read the team in two stages, in this order

1. **List.** Call `list_profiles`. It answers every enabled member's `name`, `whenToUse`, `notFor`,
   `writes` and `selection`, and deliberately no agent, model, effort or instructions. Choose from
   that. A model id in front of you while you choose means you are choosing by the model instead of
   by the job, which is the thing this order exists to prevent.
2. **Get.** Call `get_profile` for the one member you chose, by its exact name. It takes one name,
   so a call naming several comes back refused; reading every profile to compare them is the second
   thing this order exists to prevent. This is the first moment a launch field is in front of you.
3. **Launch**, with what step 2 answered and nothing you invented. The one value you may supply
   yourself is the host's own default agent for a profile that names none, described below.

Disabled members are not offered, so they do not appear in the list. A member that is not in the
list is not available: say so rather than launching it anyway.

## Launch the worker yourself

```sh
orca-ide orchestration worker-start --agent <agent> [--model <model> [--effort <effort>]] \
  --spec "<instructions, then the task>" --task-title "<member name>: <task in a few words>" \
  --worktree <path or new-top-level|new-child>
```

- **The agent comes from the profile.** Pass the `agent` the profile carries. When the profile
  names no agent, the member runs on Orca's own default: ask the host which agent it marks
  default (`agent installed --json` lists the ids `--agent` takes and marks one default), and
  pass that id. Read it fresh at dispatch time; never invent an id and never carry one over from
  an earlier run. When the host marks no default, say which member has no agent and ask the owner.
- **Model and effort come from the profile too.** Pass `--model` only when the profile has one and
  `--effort` only beside a model the profile has. A profile that names no model runs the agent's own
  default, and that is the usual case: pass nothing rather than passing something you believe. An
  `--effort` the profile carries without a model is left out too, because the worker command takes
  an effort only beside a model.
- **`instructions` ride at the top of the brief, unlabeled.** The worker command has no
  system-prompt flag, so the profile's `instructions` go first in `--spec`, above the task, and the
  task follows them. Nothing stands in front of them: the host titles a worker from the spec's
  first line, so a label written there becomes the name the owner reads for the whole run.
- **Title the run yourself.** Pass `--task-title "<member name>: <task in a few words>"` so the
  host lists the worker by the member and the job, not by whatever sentence opens the spec.
- **The worktree follows `writes`.** `writes: false` means no change to a tracked file, no commit
  and no push. Installing dependencies, building and running setup into ignored paths is allowed,
  but only in the worker's own worktree (`new-child`), never in a checkout someone else is using;
  a `writes: false` worker that needs no install or build may still run on the existing checkout:
  `--worktree path:<repo>`. `writes: true` means it works in an isolated worktree of its own:
  `new-top-level` or `new-child`. Anything beyond that, stop and ask the owner.
- **Name the ground it runs on.** Say in the brief which checkout and which commit the worker will
  run on, and say the same in your report, so the owner knows what was judged.
- **`folders` is a promise you hand over.** When a member carries `folders`, name those paths in the
  brief as the ones it may change, and say the rest is off limits. The check afterwards reports
  changes outside them; the sentence in the brief is what makes that check meaningful.
- **`named-only` members wait for the owner.** Launch one only when the owner has named it, and put
  the owner's own words for it in the brief. Never promote one to fit a task on your own.
- **When nothing fits**, say which member you fell back to and why, or ask the owner. A silent
  substitution is a decision nobody approved.

## Record each started worker

After each `worker-start` that returns a dispatch id, add a routing-log entry for that run:

```sh
node "$HOME/.orca/scripts/agent-profiles/team-cli.mjs" log add \
  --dispatch <dispatch-id> --member "<member name>" --task "<original task>" \
  --reason "<why this member or fallback was chosen>" --file "<canonical team file>"
```

Log retries and fallback runs separately, using each new dispatch id. For a fallback, the reason
names the provider error that caused the switch. Do not invent an id when the host did not start a
worker. The command reads the effective agent and model from `worker-show`; if that read fails, it
still records the run and marks those values `unconfirmed`.

## When the worker hits a provider error

`get_profile` answers `pinned` and `fallbacks`: the runs to try, in order, each with its own
`agent`, `model`, `effort` and a `when` sentence. Use them only for a provider error, meaning the
agent's model service refused or failed the request (an outage, a rate limit, a capacity error, a
timeout reaching it). A task that failed on its own merits, such as a failing test, is not one.

1. **Retry once on the same run.** Start the same member again with the same agent, model and
   effort. Many provider errors pass.
2. **Never fall back on 401 or 403.** An authentication or permission error means a key or an
   account needs the owner. Stop and report it, with the error as the host showed it.
3. **A pinned member never falls back.** When `pinned` is true, or `fallbacks` is empty, stop after
   the retry and report the error to the owner.
4. **Otherwise move to the next entry.** Stop the failed worker with
   `orchestration worker-stop`, then start a fresh worker from the next entry in `fallbacks`, with
   the same instructions and task. Never continue the failed worker's session on another run. When
   that run fails the same way, move on to the entry after it; when the list is used up, report.
5. **Report the switch.** Name the run that failed, the error that made you switch, and the run that
   took over, in the same report as the result.

If you cannot tell from the host's output whether an error came from the provider, treat it as the
task's own failure and report it rather than falling back.

## Report what actually ran

- Name the agent, and the model and effort if you passed them, and what the host returned for the
  worker: its id and its state as the host reports them. Read them back from the host when you can
  rather than repeating what you meant to launch.
- A profile that names no agent is reported as "Orca's default agent (<id>), because the profile
  names no agent", naming the id the host marks default.
- Name the checkout and the commit the worker ran on, the same ones the brief named.
- A fallback you used is named, with the error that caused the switch; a fallback you did not use
  is not mentioned as though it ran.
- Nothing is reported as run that you did not observe. No id came back, or the call was refused,
  then the honest sentence is that it did not start, with the refusal.
- Afterwards, check the write scope: run `git status --porcelain` in a `path:` worktree and report
  what a `writes: false` worker changed, and for a writer report anything touched outside the
  folders you named.
- What you did not verify stays labelled: an outcome you inferred from how long a run took is not an
  observed outcome.

## When the MCP server is not reachable

The installed team file answers the same two questions when the server is not reachable, and it may
not be there either: it exists only where someone has created or installed a team, so check that it
is there before you read it, and treat its absence as an answer rather than a surprise. Read it as
the two stages, with the same rules: first the members' `name`, `whenToUse`, `notFor`, `writes` and
`selection` for everyone enabled, then `agent`, `model`, `effort` and `instructions` for the one you
chose. The team command prints the file it chose and why, which is the honest way to find the
path. The file to read is the one the owner bound this lead to: `--team` names it in the lead's
bot tool command, and `AGENT_PROFILES_TEAM` names it where that flag is absent.

Never invent a setting the file does not hold, and never read a member's launch fields to help you
choose between members. If the file is missing, say it is missing and ask the owner where the team
lives; do not fall back to a remembered copy of it.

## What this plugin will not do for you

The MCP server is read-only by design: `list_profiles` and `get_profile` answer guidance and
settings, and it starts no worker, writes no team file, and installs nothing. If a tool that claims
to launch a worker or save a team appears under this plugin's name, that is not this server, and the
right move is to stop and tell the owner. Editing the team is the authoring skill's work, done
through the team command with the owner's approval, not something the lead does mid-dispatch.

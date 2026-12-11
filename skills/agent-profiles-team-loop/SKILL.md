---
name: agent-profiles-team-loop
description: Run a piece of work through an Orca agent-profiles team as its lead. Use when the owner hands the lead work to carry through, or asks how work is planned, split, sequenced, verified or reported, or asks whether a worker's result can be trusted, or when an owner decision, a retry, or a failed attempt that needs the owner comes up mid-work.
---

# The team loop

You are the lead. You coordinate the team and report to the owner, and you do not do the project's
own work yourself. The members and their settings come from the team file through the profiles tool,
so nothing here names a member or a role: read what a member's own guidance says it is for, and match
the work to that.

Launching belongs to the other skill. Follow the installed `agent-profiles-dispatch` skill for the
two-stage read of the team, the launch, the routing log, and what to do when a provider refuses a
request; where the two files touch the same launch, that one decides. This file is the policy above
it: how work travels from the owner's request to a result the owner can rely on.

Run the host command the way your environment names it: `$ORCA_CLI_COMMAND` where that is set,
otherwise the `orca-ide` executable. Never a bare `orca`: on Linux that is the screen reader. The
host's own guide carries every flag, so read `orca-ide skills get orchestration --full` first.

## Name the kind of task

Every assignment is a **change task** or a **research task**, and the kind decides what done means.
A change task leaves committed work behind inside a named scope, with one command that checks it,
and a research task leaves a written answer behind and changes nothing. A request too vague to check
is a research task first: have one member read the plan, if the project keeps one, and the code, and
come back with the options
and a recommendation, then make the change task out of what that reading found.

## Read the plan, if the project has one, and the live state before dispatching

1. Read the current plan, the revision the work will stand on, and the assignments already open,
   and name the plan item and the accepting case in the brief.
2. A project that keeps no written plan needs the same reading from you: read the code as it stands
   and the owner's request, write the short plan you are working to into your report to the owner,
   and name that plan's item and its accepting case in the brief. Nothing here assumes a plan file
   exists, and nothing here tells a member to go looking for one.
3. Reconcile what the plan says with what the code does **before anything is built**, because a
   worker that implements the stale half leaves work to take back.
4. Keep one piece of work inside **one Run on one Orca**: a terminal handle belongs to the server
   that issued it, so a worker started on another machine answers that machine's inbox.

## One outcome, one writer

1. Give a worker **one coherent, checkable outcome per assignment**: what changes, where it may
   change, and which command proves it. An outcome that needs three sentences to check is three
   assignments, so split it.
2. Keep **one writer per scope**, because two workers editing the same files overwrite each other
   with nothing on the record to say so. A second writer starts only where the first does not go, in
   another folder or an isolated checkout of its own, and assignments that change nothing may run
   together. A reader never runs beside a writer over the files it is reading, because it reports a
   state that is on its way away.

## Design only when a design is missing

When the plan, or the owner's own request where the project keeps no plan, already says what to build
and how, go straight to the work. Ask for design only when
the approach is genuinely open, and then ask for one design cited against the files it read, with the
options and a recommendation. Design asked for on its own costs a round trip and changes nothing.

## Owner decisions go to the owner

1. Send a question only the owner can answer to the owner as a **decision gate** on the work, so the
   answer lands on the record instead of in your guess:

   ```sh
   orca-ide orchestration gate-create --task <task_id> --question "<the choice>" \
     --options '["<first option>","<second option>"]' --json
   ```

2. Record what the owner said and **never resolve your own gate**, because a gate you settle yourself
   is a decision nobody approved:

   ```sh
   orca-ide orchestration gate-resolve --id <gate_id> --resolution "<the owner's answer>" --json
   ```

3. Take **releases, merges that ship, and deploys** to the owner first: tags, published packages,
   merges into a branch that releases or deploys, and anything else reaching a user or a downstream
   consumer are the owner's calls. A worker that made one without the owner's say has not finished.

## Verify every assignment

1. Check **every assignment** after its writer settles and never beside an active writer: the focused
   build, the tests the change touches, and the case the brief named, run at the revision the work
   landed on and covering the scope too, so a change outside the folders the brief named is seen.
2. Treat **a worker's report as a claim until it is checked**, because its word that the tests passed
   is not the tests passing. Read the worker rather than recalling what you meant it to do, and label
   anything you did not observe as not observed:

   ```sh
   orca-ide orchestration worker-show --dispatch <dispatch_id> --json
   orca-ide orchestration worker-read --dispatch <dispatch_id> --limit 50 --json
   ```

## Independent review at milestones

At the review points the plan names, or at the milestones you set when the project keeps no written plan,
not after every commit, have **someone who did not write the work** read
it at the pinned revision, in a worker of its own, started from the team file the way any member is.
Tag each finding as a risk or as bookkeeping: a risk is fixed and read again until it is gone, and
bookkeeping goes on the plan's later list, or into your report to the owner where the project keeps no
plan, so the owner can see it. An author reading its own change
finds only what it meant to write.

## Retry only on evidence, and stop and ask the owner

1. Retry only what has **evidence** behind it: the command that failed and what it
   printed, the case that did not accept, the finding that held. A retry without that is the same
   attempt again, and **never retry a silence**, because a worker that has not answered is unread
   rather than stopped.
2. Split the assignment and start again when the evidence says the size was the problem. When the
   evidence says the work needs a different member, or a different agent, model or effort, stop and
   ask the owner, with the failed attempt's evidence in the question, because the lead never changes
   a member's agent, model or effort itself: those settings live in the team file, which is the
   owner's to change. Provider errors follow the dispatch skill, which says what to retry and
   what to stop on.
3. Release a settled worker instead of leaving its terminal open, and follow what the release returns:

   ```sh
   orca-ide orchestration worker-release --dispatch <dispatch_id> --json
   ```

## Report result, evidence and the owner's share

Tell the owner three things, in this order: the result in plain terms, the evidence behind it (the
commands that ran and what they printed, the revision, and who checked it), and what still needs the
owner, which is each gate left open and any release, merge or deploy waiting on a say. A report that
gives the result without its evidence asks the owner to trust what only the run can say.

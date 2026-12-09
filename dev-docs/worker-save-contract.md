# The worker save contract

Team-file writes a surface asks the worker to make use the shared logic in
`src/worker/save-contract.ts`. `previewTeamWrite` and `saveTeamWrite` form the
preview/save route; `setMember` uses the validation and write stages without
that preview. The wire types are in `src/shared/protocol.ts`, and nothing in
`src/panel/` or `src/editor/` opens a team file for writing.

The command line writes team files too, from a process with no worker in it. It is
not a second set of rules: `src/cli/team-cli.ts` judges its proposal with the same
`validateTeam` and `gateIssues`, scans it with the same `scrubFields`, and locates a
member and sets a field with the same `locateMember` and `setField` from
`src/shared/proposal.ts`. A change verb writes an existing file with the same
`saveTeamFile`, temp file and rename; `create` writes with `createTeamFile`, which
creates the file with `O_EXCL` so a file that appeared after the command looked is
refused rather than replaced. What differs is how it
reaches that point: a person types flags instead of sending a `TeamChange`, so the
edit is built from the flags, and there is no preview round trip to carry a token.
What it promises about a write is the sentence below, which is the worker's
sentence; where it needs a refusal of its own, it prints the scoped one that says
the command wrote nothing.

## The guarantee

This is the sentence a surface prints about what a save guarantees. It is the
product's claim, approved by the owner on 2026-12-08, and `SAVE_GUARANTEE` in
`src/worker/save-contract.ts` holds the identical string so a screen cannot
paraphrase it into a stronger claim:

> Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.

The same sentence is the Phase 3 acceptance line in
`dev-docs/recovery-build-plan.md`. The two are checked character for character by
`tests/save-contract.test.ts`.

What that leaves out is deliberate. Between the final pre-write check and the
rename another process can replace the file, and the rename overwrites it with
nothing said. Bytes-plus-rename is not a compare-and-swap against a writer that
does not cooperate with it, and no lockfile is kept: a lock that another process
never takes guards nothing, and a team file is an ordinary file a person edits in
their own editor and checks out with git. A caller that needs certainty against
an external writer needs one that participates in the same protocol, and there is
no such writer here.

## Operations

| Operation | Request name | Writes |
| --- | --- | --- |
| `previewTeamWrite(deps, request)` | `agent-profiles.proposalPreview` | never |
| `saveTeamWrite(deps, request)` | `agent-profiles.proposalSave` | only with a preview this worker signed |

For `proposalSave`, the worker trusts callers that can reach its registered
handler to decide whether to save: it verifies a matching preview issued by this
worker and checks the file and the proposal, but does not verify that a person
saw or approved the preview. The registered names are an allowlist of methods,
not of authenticated callers. Every handler here is registered as a function of the
input alone and reads no caller identity from the host, and for an approved
development plugin the documented
`plugin dev request` reaches the same handler with no panel open and sets the
reported panel id with `--panel`, which is why no panel-id check stands in this
contract. A control that can be spoofed without being stated is worth less here
than the sentence above.

`setMember` writes through the validation and write stages without requiring
`proposalPreview` or `proposalSave`; the separate team CLI also writes outside
this worker protocol. Neither is a second set of rules, because both reach the
checks named in this document, but neither passes through the preview round
trip. A caller that needs "a preview was answered before this write" gets that
only from `proposalPreview` and `proposalSave`.

They are listed in `TEAM_WRITE_REQUESTS`, kept apart from `PANEL_REQUESTS` (whose
exact contents the panel's own tests pin) until a surface asks them.
`WORKER_REQUESTS` joins the two into the whole vocabulary, and worker registration is
driven from it: `assertAnswerable` refuses a name outside the list at the moment
someone registers it, and activation fails if a listed name has no handler. The
list is the boundary rather than a description of one, so a request cannot become
reachable by someone adding a handler alone.

The member switch (`agent-profiles.setMember`) is not a second set of rules. It
composes the same two halves, `buildProposal` and `writeProposal`, so there is
one set of rules about what may be saved, and it skips the preview half: no
`readToken` is issued for it and none is asked for. That is the check the switch
used to lack: it mutated the document and saved it without ever asking whether
the result was a team, which let it switch off the last member the lead can send
work to.

## The request

```ts
type ProposalRequest = {
  target?: { path: string };              // the file, named by the caller
  change?: TeamChange;                    // an edit to the file on disk
  document?: unknown;                     // a create: the whole document
  base?: { kind: "bytes"; token: string } | { kind: "absent"; token: string };  // the preview's readToken; a save needs it
  approved?: { path: string; digest: string };
  accepted?: readonly ScrubAcceptance[];  // findings the owner decided are not private
};
```

A change is data, never whole file bytes:

```ts
type TeamChange = readonly (
  | { kind: "member field"; member: { name?: string; index?: number }; field: string; value: ProposalValue }
  | { kind: "member enabled"; member: { name?: string; index?: number }; enabled: boolean }
  | { kind: "member add"; member: Record<string, ProposalValue> }
  | { kind: "member remove"; member: { name?: string; index?: number } }
  | { kind: "lead field"; field: string; value: ProposalValue }
  | { kind: "team field"; field: string; value: string }
)[];
```

A caller sends a change and the worker applies it to the document it read, so a
save that changes one field leaves every other key, and the order of every other
key, exactly as the person wrote it. A renderer that built the next file itself
would need the schema to know which keys exist, which is the second schema the
plan forbids; a caller that sent whole bytes would have a save that silently
dropped whatever it had not loaded into a form.

`src/shared/proposal.ts` applies a change. It is the same module the command line
uses, and it refuses a change that names no member, names a field a member does
not have, or leaves the file without a member.

## Naming the target

The caller names the file. The worker never picks one:

- A `target.path` is used as given, resolved against the worker's working
  directory. A path on the routes a person names (`panel`, `argument`,
  `environment`) must end in `.team.json`; a write to any other name is refused
  with `not a team file name`, and reading it stays allowed.
- With no `target`, the worker resolves in the one order every surface uses
  (`src/shared/team-target.ts`). When that search finds more than one candidate
  the answer is `ambiguous`, with the directory and the names, and the worker
  chooses neither.
- A `target` that disagrees with the file the surface is showing is refused with
  `target is not the file on screen`, because the switch and the roster have to
  describe one file.

## Tokens, and what a save is bound to

A save is authorized by a credential the worker issued, not by a value the caller
computed. The credential proves that this worker answered a matching preview; it
says nothing about who asked for it, who saw it, or whether anyone agreed. This
is the difference between a check and a courtesy: a digest is
computable by anyone who can read the file, so a save bound to a caller-supplied
digest is a save that can arrive with no preview behind it, and a save whose `base`
is simply left out compares against nothing.

The preview signs a `readToken` with a key drawn once per worker process, over three
things the preview actually saw: the file, the bytes it read there, and the bytes
those were previewed into. A save carries it back as `base.token`, and:

- no token, or one this worker did not sign for that file, is `refused` with
  `no read token` or `unknown read token`. A restart draws a new key, so tokens
  issued before it are retired rather than honoured again.
- a token whose bytes are no longer on disk is `stale`, carrying `current` with what
  is there now, so the screen can reload or merge instead of guessing.
- a token belonging to a different proposal for that file is `refused` with
  `approval is not for this write`.

`base` therefore has no optional form on a save. A create is the one request that
declares itself without a token, by carrying the whole `document`; the preview reads
the path, finds nothing there, and signs the `{kind: "absent"}` token that makes the
save refuse to replace a file that appeared in the meantime.

`approved` is the preview the save is bound to: the path and the `sha256:` digest
of the bytes the preview produced. A save recomputes the proposal and refuses unless
both match, so a save cannot quietly apply the change to newer content. Every answer
still carries `current.token` and `intended.token` as plain `sha256:` digests, for
display and for `approved`; they report content, and only `readToken` authorizes.

## Order of checks

1. Settle the target, and refuse rather than choose one.
2. Read the file, keeping the bytes that read returned.
3. Verify the read token the save carries against those bytes. Unsigned or from
   another file is `refused`; bytes that have moved are `stale`.
4. Apply the change to the file's own parsed document.
5. Validate the whole proposal at the save gate - structure only.
6. Scan the proposal for private locators.
7. On a save, bind the answer to the approval.
8. Re-read once more; a mismatch is `stale`. This is the final pre-write check
   the guarantee names, and the last moment at which a write can honestly be
   refused. A read that comes back with nothing is two different facts, and the boundary asks the
   filesystem which one it has before it words the answer: a name that holds nothing was removed while
   the change was being prepared, and a name holding something this run cannot open says so instead, so
   a person is not sent looking for whatever deleted their file. The word comes from `readCause`, the
   same question the rest of the boundary asks of an empty read, and it travels as `cause`.
9. Write through `src/worker/fs-writer.ts`, the one module with the fs write
   APIs: a temp file in the target's own directory plus a rename, with the
   existing file's mode carried across. A create is one `O_EXCL` open and nothing else: the
   bytes, the sync and the permission bits all go to the descriptor that open returned, and no
   step after the open looks the name up again, because a process that can write the directory
   can turn the name into a link to somebody else's file at any moment and a `chmod` by pathname
   would change that file. A create also removes nothing, for the same reason in reverse: which
   file the name points at now is not knowable, so the file a failed create leaves stays where a
   person can see it, and the answer describes it and names the remedy.
10. Open the final path without following a final-component symlink, check that
    the opened descriptor is a regular file, and compare its freshly read bytes. The read-back asks one
    question of the file when it has bits to attest, `WriteFs.observeFile`, which answers the bytes and
    the permission bits off the descriptor that single open took; it asks the byte question alone when it
    has no bits to attest. It never assembles a pair from two opens, because the name can be pointed at
    another file between them. If the platform cannot supply the no-follow flags, the read-back fails
    closed, because a follow-the-link look would attest a file this run never opened. The result is a
    point-in-time observation of the opened file, not proof that the path still names it afterwards.
    Parent path components may still be links.

Steps 3, 8 and 10 are three checks, not one. Step 3 catches a file that moved
between the caller's read and this call. Step 8 catches a file that moved while
the proposal was being built. Step 10 is after the rename, where a refusal is no
longer available.

## The observation an install writes under

The plugin's own three files, the stable server copy, the shared skill and the team CLI, are written by
`installOwnedFile` in `src/worker/mcp-copy.ts`. It asks the three-way question once with `preWriteState`
in `src/worker/fs-writer.ts`, judges the ownership header from the bytes that answer returned, and writes
under that same answer through `writeObservedFile`. An answer is an object this module issued and recorded
with its path, the adapter that answered, and whether it has settled a decision. Nothing a caller
constructs, clones or round-trips counts as one, and the bytes stay behind the handle, reachable through
`observedBytes` alone.

One answer settles one decision. A write spends the answer it decided on, including a write that throws at
the temp file or at the rename and a write stopped by a blocked answer, and a settled answer afterwards
supplies neither a second write's decision nor a new judgement's bytes. Two consequences follow, and both
are what the wording leans on: an answer cannot be reused to make a later call believe the file already
holds these bytes, and an answer cannot buy a write and then be read again to decide whose file the path
is.

An answer settles one question put to the adapter that answered it. A view of the path from another
`WriteFs` answers a different question, so it neither decides a write going through the first adapter nor
settles a no-op in the second. This is a rule about whose view an answer is, not a trust model for
adapters: one that lies on the answer and on the write is untrusted either way, and no observation
available afterwards tells the two apart.

The two doors differ in what a mismatch costs. `writeFileIfChanged` serves a caller that claims no
ownership policy, and an answer it cannot honour is answered with a fresh question, so the right bytes
still land. `writeObservedFile` serves a write that carries policy, and `installOwnedFile` is that caller:
an answer that is not the current one for this path and this adapter throws `WriteStalePairing` before the
folder is made, before any temp file is opened and before any rename, and the operations recorded across
such a refusal are empty. `installOwnedFile` then retakes the whole decision from a fresh observation, up
to `PAIRING_ATTEMPTS` rounds, and reports `blocked` if it still cannot pair; it never falls through to a
write on a judgement it has retired. That refusal has no trigger reachable from the installers as they
stand, which is the point: it is what a later caller that caches an answer, retries around a blocked path,
or routes a write through a second adapter will meet, instead of quietly mixing two looks at one name.

Every `WriteOutcome` says whose look at the path it rests on, in `reobserved`: `false` when the write
decided from the answer it was handed, `true` when it asked the filesystem again. The byte-equal no-op's
sentence, `the file already holds these bytes`, is a claim about one look at the path, and the field is
what makes it checkable rather than generous. A no-op makes nothing, the parent folder included.

`D75` in `dev-docs/decisions.md` holds all of this as a decision with the tests that pin it, beside the three
limits this contract already states: the observation and the rename are separate operations, a read-back
attests to byte equality at one moment rather than to the identity of a file, and the probe opens the path
again afterwards.

The save gate is structure only. Host findings, unverified classes and the fields a
person has still to fill in are reported beside the save in `hostFindings`,
`unverified` and `incompleteFindings`, and never gate it: a team written on one
machine has to stay savable on another that has no such agent installed, or the
file could not travel through git at all.
Those findings come from host facts the worker gathers through `SaveContractDeps.teamHostFacts()`; a request carries no host field, so a caller cannot supply them.

## Outcomes

`outcome` is the discriminator. `wrote` is stated on every answer, because the
question a refusal leaves is exactly whether anything happened to the file.

| `outcome` | `wrote` | What happened |
| --- | --- | --- |
| `previewed` | false | The proposal is ready and nothing was written. |
| `saved` | true | The bytes landed and the read-back matched them, of a file that carries the permission bits this run settled on. |
| `unchanged` | false | The file already held those bytes and the read-back matched them, of a file that carries the permission bits this run settled on; nothing was written. A byte-equal run that settled on no bits gets neither this word nor `saved`: it is `written-but-readback-failed`, on a reason that says the bytes came back and the bits never did. |
| `stale` | false | The bytes differ from what the caller approved, at step 3 or step 8, or the step-8 read came back with nothing at all. Carries `current` with the bytes and the token now on disk, and carries `cause` when that read was empty: `no file at this path` says the name was removed while the change was being prepared, `not readable` says something stands there that this run cannot open. |
| `invalid` | false | The file, or the proposal, is refused by the save gate. Carries `issues`, and `unknownKeys` when the strict schema refused. |
| `ambiguous` | false | More than one team file could be meant. Carries `candidates`. Nothing is chosen. |
| `missing` | false | Nothing is at that path. |
| `unreadable` | false | The path is there and could not be read. Carries `cause`. |
| `refused` | false | A rule declined the write. Carries `refusal`, one of `SAVE_REFUSAL_NAMES`. |
| `write-failed` | false | The write threw. The old file is whole: a rename that failed replaced nothing. The temp file stays where it is and the answer names it, because clearing that name means resolving it, and a name this call does not own may hold somebody else's file. A create belongs here only when the path never got its bytes. |
| `written-but-readback-failed` | the writer's | The bytes this run meant to leave could not be verified. `wrote` is the writer's own answer, not a constant: `true` when this run renamed its bytes into place, `false` when the writer's look found the intended bytes already there and renamed nothing. Carries `current` only when the descriptor yielded bytes. |
| `written-but-unfinished` | true | A create put bytes on the file and then failed. The entry stays: a create removes nothing. The answer says what the path holds - the promised bytes, other bytes, or nothing readable - and tells the person to remove that file or create the team under another name. |

`created` and `saved` are claims about an action and a look, never about identity. `created`
says this call opened the name under `O_EXCL`, wrote the bytes to that descriptor, and set its
mode there; it says nothing about which file the name points at afterwards, because nothing
available can tell that - a name can be unlinked and the filesystem hands the same inode to the
next file. `saved` adds the separate look: a file opened at the path supplied the intended
bytes and the permission bits this run settled on, both from that one open, because a run that could
not settle on bits never reaches `saved`. A create is held to the same two questions: it carries out the
mode its `O_EXCL` descriptor was given with `fchmod`, and `writeProposal` hands that mode to the read-back,
so `saved` from a create means bytes and bits in the same way `saved` from an edit does, and a create whose
bits do not come back is `written-but-readback-failed` instead. The path can
change again before the answer is displayed, and neither answer proves that the file at the path
is the one the plugin made.

`wrote` and `reobserved` are the writer's words, kept rather than reconstructed. `writeProposal`
holds on to the `WriteOutcome` the writer returned and reports its `wrote` and `reobserved`
unchanged, and that same answer decides `saved` against `unchanged`: a run whose writer renamed
nothing is `unchanged` whatever the preview expected to have to do, and a run whose writer renamed
is `saved` even when the bytes it renamed happened to match what the preview had read. An answer
that came through a create carries `wrote: true` and no `reobserved` at all, because the exclusive
open is what proved the name free and no question was asked beforehand. A door that answered either
claim from the proposal's snapshot would be answering a question it never asked.

A proposal whose bytes already match the file is written by the writer too, not compared against the
preview's copy of the file: the guard that keeps a plugin check from writing stands aside for it because
a byte-equal no-op leaves no byte behind whatever the environment says, and the staleness check and the
writer's three questions still run. So `reobserved` is present on `unchanged`, and both halves of what
that word claims come from a look this run took after the approval.

That bypass is why the check's promise is kept twice. A run under a plugin check hands the writer its rule
as well as refusing at the door, and the writer is asked that rule after its own observation has decided a
write is needed and before it makes the folder, opens the temp file, takes the exclusive create or renames.
A file that moved between the door's read and the writer's look is therefore answered `refused` with
`plugin check`, `wrote: false` and nothing on the disk, rather than written by a run that had promised not
to. A byte-equal save never reaches the rule at all, because the writer that found the bytes already there
needed no write to refuse.

`saved` and `unchanged` are the two words that attest, and they attest the same two things: the bytes the
read-back matched and the bits the writer settled on. A byte-equal run that settled on no bits has
nothing for the read-back to measure, so it is answered `written-but-readback-failed` with `wrote` false
and a reason that says the bytes came back and the bits never did.

One `unchanged` is spoken from outside this door. The member switch answers a press that asks for the
value the member already has before the save contract is entered, from the team this run read and
validated, and it asks the file nothing at all. That answer is the switch's claim about a field, not this
contract's attestation of the file behind it; a surface that shows it has to say so in its own words.

The rows that report bytes on the disk are the ones a caller must not smooth over. None of
them is a refusal, and `written-but-unfinished`, along with a
`written-but-readback-failed` whose `wrote` is `true`, says nothing was left as it is, because
by then a rename has already happened or bytes have already landed. A surface that displayed
any of them as a save would be showing a success the worker never observed.

`stale` and `written-but-readback-failed` are deliberately different answers, and
a caller can tell them apart without reading prose: the first has `wrote: false`
and is a refusal; the second carries the writer's own `wrote` and is a report about a write,
`true` after a rename and `false` after a byte-equal look that could not then be confirmed.

### Refusal names

`refused` carries `refusal`, and a caller branches on the name rather than on the
sentence. From `SAVE_REFUSAL_NAMES` in `src/shared/protocol.ts`:

| Name | When it fires |
| --- | --- |
| `no target` | Nothing resolved and the caller named no file. |
| `not a team file name` | The named path does not end in `.team.json`. |
| `target is not the file on screen` | The named path is not the file the surface is showing. |
| `already holds a file` | A create read nothing and found a file, at the check or at the `O_EXCL`. |
| `approval is not for this write` | No preview produced these bytes for this file. |
| `privacy finding is unresolved` | The proposal carries a definite private locator. |
| `plugin check` | Orca is checking the plugin, where nothing is written. The door says it for a write it can see coming, and the writer says it for a write its own observation has just decided on, which is the case a file that moved between the two reads produces. |
| `no document` | A create sent no document. |
| `nothing to change` | The change named no field. |
| `not a team object` | The file holds JSON that is not an object. |
| `no read token` | A save carried no credential, so nothing here previewed that file. |
| `unknown read token` | The credential is not one this worker signed for that file, including one from before a restart. |

An edit that cannot be applied is refused with a name from `EDIT_REFUSALS` in
`src/shared/proposal.ts` - `no member of that name`, `several members hold that
name`, `member index out of range`, `unknown field`, `value of the wrong kind`
among them. Both lists reach the caller through the same `refusal` field.

## Reading the answer

| Field | Carried by | What it is |
| --- | --- | --- |
| `path`, `origin` | every answer that settled on a file | Where the write was aimed, and how it was arrived at. |
| `current` | `stale`, `saved`, `unchanged`, `written-but-readback-failed`, and a preview | The bytes on disk and their token. |
| `intended` | a preview and anything that reached the write | The bytes written or to be written, and their digest. |
| `readToken` | a preview | The credential its save has to carry back as `base.token`. Signed by this worker; not computable by a caller. |
| `summary` | a preview and a write | What the change does, in one clause. |
| `issues`, `unknownKeys` | `invalid` | What the save gate refused on, and any key the strict schema did not recognise, by name. |
| `candidates` | `ambiguous` | The directory and the names a person must choose between. |
| `cause` | `missing`, `unreadable`, and a `stale` whose last read came back with nothing | What the filesystem said, from `READ_CAUSES`: no file at this path, not readable, a directory, not a file. |
| `hostFindings`, `unverified` | beside the outcome | What this host could not confirm. Never a gate. |
| `incompleteFindings` | beside the outcome | Fields a person has still to fill in. A field left blank, not a field wrong, so it reports and never gates. |
| `warnings`, `unavailable` | beside the outcome | Possible privacy findings, and the classes this host could not check. |

`unknownKeys` is what makes the strict schema usable: a file carrying a key this
version does not know is refused with the key named, and the file is left
untouched, because the editor that cannot read the file cannot fix it either.

## What is exempt

Plugin activation artifacts are outside this contract. The MCP server
registration, the stable copy of the server, the skill installation and the
status item are activation state, not team files, and they are written by their
own modules under the same single-writer rule (`src/worker/fs-writer.ts` holds
the fs write APIs and nothing else under `src/**` imports them). Nothing in this
document governs them, and nothing in them may write a team file.

## For the UI slice

- Ask `agent-profiles.proposalPreview`, show `summary`, `intended` and any
  `warnings`, `hostFindings` and `unverified`, then send the person's action as
  `agent-profiles.proposalSave` with the same `target` and `change`, `base` set to
  the preview's `readToken`, and the preview's `approved`. A save sent without that
  token is refused by name: within this pair, no write reaches the disk without a
  preview this worker answered. Which preview a person was shown is the panel's
  business, not the worker's. The two requests carry no evidence that anyone read
  the first one, so an explicit confirmation is a panel behavior: the worker
  neither requires one nor has any way to check for one.
- Print `SAVE_GUARANTEE`, not a sentence of your own about losing an edit.
- Add the two names to `PANEL_REQUESTS` when a surface starts asking them, so the
  scenario fixtures and the state table cover them as they cover the reads; that
  change belongs to the panel slice, whose tests pin the exact list.

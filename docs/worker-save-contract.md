# The worker save contract

Every team-file write in this plugin goes through one pair of worker operations:
`previewTeamWrite`, then `saveTeamWrite`. This document is the boundary a caller
builds against. The implementation is `src/worker/save-contract.ts`; the wire
types are in `src/shared/protocol.ts`. A surface that writes a team file does it
through here, and nothing in `src/panel/` or `src/editor/` opens a team file for
writing.

## The guarantee

This is the sentence a surface prints about what a save guarantees. It is the
product's claim, approved by the owner on 2026-12-08, and `SAVE_GUARANTEE` in
`src/worker/save-contract.ts` holds the identical string so a screen cannot
paraphrase it into a stronger claim:

> Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.

The same sentence is the Phase 3 acceptance line in
`docs/recovery-build-plan.md`. The two are checked character for character by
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
| `saveTeamWrite(deps, request)` | `agent-profiles.proposalSave` | only after an approval |

They are registered with the worker and are listed in `TEAM_WRITE_REQUESTS`, kept
apart from `PANEL_REQUESTS` (whose exact contents the panel's own tests pin) until
a surface asks them.

The member switch (`agent-profiles.setMember`) is not a third path. It composes
the same two halves, `buildProposal` and `writeProposal`, so there is one set of
rules about what may be saved. That is the check the switch used to lack: it
mutated the document and saved it without ever asking whether the result was a
team, which let it switch off the last member the lead can send work to.

## The request

```ts
type ProposalRequest = {
  target?: { path: string };              // the file, named by the caller
  change?: TeamChange;                    // an edit to the file on disk
  document?: unknown;                     // a create: the whole document
  base?: { kind: "bytes"; token: string } | { kind: "absent" };
  approved?: { path: string; digest: string };
  accepted?: readonly ScrubAcceptance[];  // findings the owner decided are not private
  host?: HostFacts;                       // findings beside the save, never a gate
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

Two opaque values carry what the caller saw. Both are `sha256:<hex>` over the
exact bytes; neither is a version number a caller computes.

- `base` says what the caller read. `{kind: "bytes", token}` is the token from a
  preview or an earlier read; `{kind: "absent"}` is the token for a file the
  caller read and found not there, and it is what makes a create refuse to
  overwrite a file that appeared in the meantime.
- `approved` is the preview the person said yes to: the path and the digest of
  the bytes the preview produced. A save recomputes the proposal and refuses
  with `approval is not for this write` unless both match, so a save cannot
  quietly apply the change to newer content.

Every answer carries `current.token`, the token to pass back as `base` on the
next save, and `intended.token`, the digest to pass back as `approved`.

## Order of checks

1. Settle the target, and refuse rather than choose one.
2. Read the file, keeping the bytes that read returned.
3. Compare those bytes with `base`. A mismatch is `stale`.
4. Apply the change to the file's own parsed document.
5. Validate the whole proposal at the save gate - structure only.
6. Scan the proposal for private locators.
7. On a save, bind the answer to the approval.
8. Re-read once more; a mismatch is `stale`. This is the final pre-write check
   the guarantee names, and the last moment at which a write can honestly be
   refused.
9. Write through `src/worker/fs-writer.ts`, the one module with the fs write
   APIs: a temp file in the target's own directory plus a rename, with the
   existing file's mode carried across. A create goes through `O_EXCL`.
10. Read the file back and compare. The answer reports what the disk holds.

Steps 3, 8 and 10 are three checks, not one. Step 3 catches a file that moved
between the caller's read and this call. Step 8 catches a file that moved while
the proposal was being built. Step 10 is after the rename, where a refusal is no
longer available.

The save gate is structure only. Host and incomplete findings are reported beside
the save in `hostFindings` and `unverified` and never gate it: a team written on
one machine has to stay savable on another that has no such agent installed, or
the file could not travel through git at all.

## Outcomes

`outcome` is the discriminator. `wrote` is stated on every answer, because the
question a refusal leaves is exactly whether anything happened to the file.

| `outcome` | `wrote` | What happened |
| --- | --- | --- |
| `previewed` | false | The proposal is ready and nothing was written. |
| `saved` | true | The bytes landed and the read-back matched them. |
| `unchanged` | false | The file already held those bytes; nothing was written. |
| `stale` | false | The bytes differ from what the caller approved, at step 3 or step 8. Carries `current` with the bytes and the token now on disk. |
| `invalid` | false | The file, or the proposal, is refused by the save gate. Carries `issues`, and `unknownKeys` when the strict schema refused. |
| `ambiguous` | false | More than one team file could be meant. Carries `candidates`. Nothing is chosen. |
| `missing` | false | Nothing is at that path. |
| `unreadable` | false | The path is there and could not be read. Carries `cause`. |
| `refused` | false | A rule declined the write. Carries `refusal`, one of `SAVE_REFUSAL_NAMES`. |
| `write-failed` | false | The write threw. The old file is whole: the temp file is removed on the way out. |
| `written-but-readback-failed` | true | A rename happened and the bytes could not be verified. Carries `current` with what is actually there. |

The last row is the one a caller must not smooth over. It is not a refusal, and
it does not say the file was left as it is, because by then a rename has already
happened. A surface that displayed it as a save would be showing a success the
worker never observed.

`stale` and `written-but-readback-failed` are deliberately different answers, and
a caller can tell them apart without reading prose: the first has `wrote: false`
and is a refusal; the second has `wrote: true` and is a report about a write.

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
| `plugin check` | Orca is checking the plugin, where nothing is written. |
| `no document` | A create sent no document. |
| `nothing to change` | The change named no field. |
| `not a team object` | The file holds JSON that is not an object. |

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
| `summary` | a preview and a write | What the change does, in one clause. |
| `issues`, `unknownKeys` | `invalid` | What the save gate refused on, and any key the strict schema did not recognise, by name. |
| `candidates` | `ambiguous` | The directory and the names a person must choose between. |
| `cause` | `missing`, `unreadable` | What the filesystem said. |
| `hostFindings`, `unverified` | beside the outcome | What this host could not confirm. Never a gate. |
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
  `agent-profiles.proposalSave` with the same `target`, `change`, `base` and the
  preview's `approved`.
- Print `SAVE_GUARANTEE`, not a sentence of your own about losing an edit.
- Add the two names to `PANEL_REQUESTS` when a surface starts asking them, so the
  scenario fixtures and the state table cover them as they cover the reads; that
  change belongs to the panel slice, whose tests pin the exact list.

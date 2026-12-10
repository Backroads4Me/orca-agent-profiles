// The panel: the owner's view of the team file the plugin resolves, and the one place
// every problem in it is listed.
//
// The panel holds no copy of the team. Every fact on screen came from a worker request, and
// where nothing has answered the screen says so, rather than claiming a state nobody established.
// The only change it can make is the one its Save button sends: the edits the person
// holds go back to the worker as one document, which revalidates and writes. A panel that
// kept its own editable team would be a second copy of a file that is shared through git,
// and the two would disagree (brief 251-255, design part 4).
//
// The editable fields beside the cards keep the same rule. The document the worker
// handed over is the source of every value, and what the person types is held
// beside it as a field path and a value, tied to the hash those bytes were read
// under; the panel never rebuilds a document from its own form. A value longer
// than the 1,024 characters a control may carry is drawn cut short and disabled,
// so a half of it can never be what a save writes back.
//
// One answer, two surfaces. The worker answers `agent-profiles.teamStatus` with a `TeamAnswer`
// and this panel switches on `answer.state`, one renderer per variant, so the words on screen
// follow from a tag the worker chose instead of from a shape the panel had to interpret. The
// status bar renders the same answer through `statusFrom`; neither surface prints the other's
// sentences. That separation is what five review rounds kept asking for: every rejection was a
// surface stating something the answer had not established, and a switch over a union cannot
// guess, because a variant that carries no path has no path to draw.
//
// Four claim classes are the ones that were got wrong, and each is now owned by exactly one
// state: absence may be claimed only in `none`, cleanliness only in a `team` with nothing
// counted, the problem count only from `WorkerStatus.problems` - the lines this panel lists and
// the bar numbers - and installation by no state at all, because nothing here installs anything.
// `tests/state-table.ts` is the table that holds every row of it, and the panel's own check
// scenarios are generated from that table rather than hand-written beside it.
//
// What the owner decides about privacy - that a `possible` finding is not private after all -
// lives in this panel's memory for as long as the panel is open, and nowhere else. It is never
// written to plugin storage, and the worker treats it as an unauthenticated claim: it
// recomputes the report from the file and matches each acceptance by path, class and digest
// (amendments 63, 70, 74). Whether an export may go ahead is the worker's answer, never this
// panel's arithmetic.
//
// Display-only state - the member sort and which sections were last open - is the panel's own
// and lives in plugin storage under its own keys (brief 304-306). The panel's bundle stays a
// panel's bundle: it asks the worker to validate and to scrub, which is what keeps
// `dist/panel.mjs` well inside the 1 MiB one file may take in the browser sandbox
// (amendment 53).
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  Heading,
  Input,
  KeyValue,
  List,
  ListItem,
  Row,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  Toolbar,
  plugin,
  read,
  set,
  update,
} from "orca";
import type { OrcaNode, PanelContext, TableColumn, Tone } from "orca";
import {
  FILE_LEFT_AS_IT_IS,
  isAimedPathRefusal,
  UNVERIFIED_WORD,
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  SCRUB_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  entryGroup,
  heldCount,
  reportedCount,
  reportedIssues,
  statusTone,
  type AimedPathRefusal,
  type Readiness,
  type ScrubAnswer,
  type SaveDocumentInput,
  type StatusTone,
  type TeamAnswer,
  type TeamList,
  type TargetedRequest,
  type TeamRequestTarget,
  type TeamStatusIssue,
  type TeamDocumentAnswer,
  type WorkerStatus,
} from "../shared/protocol.ts";
import { TEAM_FILE_SUFFIX } from "../shared/paths.ts";

import {
  MEMBER_SORT_KEY,
  type MemberSort,
  type MemberSortColumn,
  type PanelSections,
  SECTIONS_KEY,
} from "./display-state.ts";
import { applyEdit, fieldsFor, type FieldKind, type TeamField } from "./team-form.ts";
import {
  acceptFinding,
  acceptPossible,
  type ScrubAcceptance,
  type ScrubFinding,
  type ScrubReport,
} from "../shared/scrubber.ts";
// The two defaults come from `defaults.ts`, not from the schema: importing the schema module here
// would put zod in the bundle the renderer loads. The type is a type-only import, which leaves no
// code behind.
import { DISPATCH_SKILL_DEFAULT, PROJECT_MODE_DEFAULT, SELECTION_DEFAULT, defaultedText } from "../shared/defaults.ts";
import type { ValidationLayer } from "../shared/schema.ts";

// ---------------------------------------------------------------------------
// State. Persisted keys are the panel's own display state; `accepted` is deliberately
// not persisted at all (amendment 70).
// ---------------------------------------------------------------------------
/**
 * A line the panel has to say about a request, and which of the two things happened. A worker
 * that did not answer and a worker that answered and refused are different facts about the
 * plugin, and a person deciding what to do next needs them kept apart.
 */
type Notice = { kind: "unanswered" | "refused" | "dropped"; line: string };

const status = atom<WorkerStatus | null>(null);
const listing = atom<TeamList | null>(null);
const detail = atom<TeamAnswer | null>(null);
/**
 * The document the worker handed over for the file on screen, kept as it came:
 * `state: "document"` carries the file's own text and the hash of the bytes it was
 * read from, and the fields below are filled from that text. `unavailable` is what
 * the panel draws nothing from, and an unanswered request keeps the atom null.
 */
const document = atom<TeamDocumentAnswer | null>(null);
/**
 * What the person typed that the file does not hold yet, kept as a field path and
 * a value, and tied to the document it was made against. The file stays the
 * source of every field an edit does not name, so the screen can be redrawn from
 * the bytes and the edits without the panel ever holding a second copy of the
 * team. It is not persisted: an edit nobody saved is not a preference, and a
 * remembered one would be an act repeated without anyone doing it.
 */
let stash: { against: string; edits: Record<string, string | boolean> } | null = null;
/**
 * Whether a save is out with the worker. The panel's own `busy` says a request is
 * outstanding, and a second press has to send nothing while the first is being answered,
 * which is a fact about one gesture rather than about the screen being busy.
 */
let saving = false;
const scan = atom<ScrubAnswer | null>(null);
const readiness = atom<Readiness | null>(null);
const accepted = atom<readonly ScrubAcceptance[]>([]);
const notice = atom<Notice[]>([]);
/**
 * The lines the panel has to say about edits it dropped. A field the person changed
 * is their own work, and a screen that quietly refills it from new bytes would lose
 * that work without a word, so the count is said once, above the body.
 */
const droppedEdits = atom<Notice[]>([]);
/** Whether the team-file request has come back, answered or not. It is what keeps "I have heard
 * nothing about a team file" from quietly becoming "there is no team file". */
const asked = atom(false);
const busy = atom(false);
const memberSort = atom<MemberSort>(MEMBER_SORT_KEY, { column: "member", direction: "asc" }, { persist: "storage" });
const sections = atom<PanelSections>(SECTIONS_KEY, { held: true, export: true }, { persist: "storage" });
// The path the person typed and the path actually in force are kept apart on purpose.
// `targetDraft` is what the box shows, which changes under every keystroke; `target` is what the
// last press of Open settled on, and it is the only one requests carry. A screen that asked
// after the draft would answer a question half-typed, and a person editing the box would watch
// the roster change under their cursor with no way to tell which file the lines described.
//
// Neither is persisted, and that is a rule rather than an omission. `load()` runs at startup on
// whatever was last typed, so a remembered aim means a panel opening weeks later is reading a
// file nobody chose today, and one that has since moved or gone is reported as a problem in
// somebody's team. An old sort order is a preference; an old target is an act being repeated
// without anyone doing it.
const targetDraft = atom("");
const target = atom<TeamRequestTarget | undefined>(undefined);

/** Aborts the panel's outstanding requests when Orca closes it. */
let signal: AbortSignal | undefined;

/**
 * Two host limits, two different failures, both reached only by a person typing a long value
 * into a team file. A text node over 16 KiB refuses the whole render ("text is too long"), so
 * every text child is clipped here at 3000 characters, which is under the limit even where one
 * character costs four bytes. A string a component *carries as a prop* has a far tighter limit
 * of 1,024 characters, and it fails worse: an oversized cell is not dropped on its own, the
 * whole Table row set is discarded and Orca draws a placeholder, and an oversized ListItem key
 * refuses the render outright. So props - cells, labels, keys, titles, descriptions, values -
 * go through `clipProp`, and nothing may assume a length it did not measure.
 */
const MAX_TEXT = 3_000;
const MAX_PROP = 1_024;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A text child: 3,000 characters, under the 16 KiB a node may carry. */
function clip(text: string): string {
  return cut(text, MAX_TEXT);
}

/** A prop the host validates: 1,024 characters, or Orca discards more than the one string. */
function clipProp(text: string): string {
  return cut(text, MAX_PROP);
}

/**
 * Keys for rows the panel draws out of a team file. Positional on purpose: none of these rows
 * carries state or takes focus, so a key reused at the same position simply re-renders from the
 * props it was given. A key built from file content would be a second host-validated prop, and a
 * long team value then takes the whole render off the screen, roster and toggles included, which
 * is what `tests/panel.test.ts`'s long-text test exists to catch.
 */
function positionKey(prefix: string, index: number): string {
  return `${prefix}.${String(index)}`;
}

/** The team variant of the answer, which is the only one that has a roster to draw. */
type TeamView = Extract<TeamAnswer, { state: "team" }>;

function teamOf(answer: TeamAnswer | null): TeamView | null {
  return answer !== null && answer.state === "team" ? answer : null;
}

/**
 * One request, answered or named. A panel that swallowed a failure would show a team that
 * is simply missing from the screen, which is the worse of the two outcomes: every request
 * puts its failure into `notice` instead. The answer comes back to the caller as well, so a
 * gesture that has to act on what the worker said can tell an answer apart from silence.
 */
async function ask<T>(name: string, run: () => Promise<T>, put: (value: T) => void): Promise<T | undefined> {
  try {
    const answer = await run();
    put(answer);
    return answer;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const line = clip(`${name}: ${reason}`);
    update(
      notice,
      (lines) =>
        lines.some((each) => each.kind === "unanswered" && each.line === line)
          ? lines
          : [...lines, { kind: "unanswered" as const, line }],
    );
    return undefined;
  }
}

const options = () => (signal === undefined ? undefined : { signal });

/**
 * The aim as a request carries it: a `target` field on the input, absent rather than empty when
 * the person has named nothing. Absent matters - an input that always carried the field would
 * make every request on this screen an aimed one, and the search the worker runs when nobody
 * aims it would never happen.
 */
function requested(): TargetedRequest | undefined {
  const typed = read(target);
  return typed === undefined ? undefined : { target: typed };
}

/**
 * The document answer the panel keeps, and the one place the edits are dropped.
 *
 * Fields the person changed belong to the bytes they were read from. Another file,
 * or the same file as it now stands under a different hash, is another document,
 * and its own text is what the fields must hold: the edits go, and their count is
 * said, because work lost quietly is work nobody can recover. The same document
 * again - a refresh of bytes nobody rewrote - keeps them exactly where they were.
 */
function keepDocument(next: TeamDocumentAnswer): void {
  const had = read(document);
  const changed =
    had !== null
    && (had.state !== "document" || next.state !== "document" || had.path !== next.path || had.hash !== next.hash);
  const lost = changed && stash !== null ? Object.keys(stash.edits).length : 0;
  set(document, next);
  if (lost === 0) {
    if (changed) stash = null;
    return;
  }
  stash = null;
  set(droppedEdits, [
    ...read(droppedEdits),
    {
      kind: "dropped",
      line: `${String(lost)} ${lost === 1 ? "edit was" : "edits were"} dropped: the screen now holds what the file says, not what you typed.`,
    },
  ]);
}

/**
 * One field the person changed, held as a path and a value against the document it
 * was read from. The edit joins nothing else: the file stays the source of every
 * field it does not name, and a value the panel had to cut short is never offered,
 * so no half of a value can ever be what a save writes back.
 */
function recordEdit(document: TeamDocumentAnswer & { state: "document" }, path: string, value: string | boolean): void {
  const against = `${document.path}|${document.hash}`;
  const own = stash !== null && stash.against === against ? stash.edits : {};
  stash = { against, edits: { ...own, [path]: value } };
}

/**
 * Drop every held edit. The edits belong to the panel run that made them, so they exist only
 * while that run is open: a panel that opens has been shown nothing and typed into nothing, and
 * a panel that closes takes nothing with it. This is not the drop a person is told about, which
 * `keepDocument` says when the bytes under an open panel changed; a run that held no edit has no
 * work of its own to lose. `load()` never calls it, which is what keeps an edit on screen across
 * a refresh of bytes nobody rewrote.
 */
function forgetHeldEdits(): void {
  stash = null;
}

/**
 * What one control shows: the person's own value if they gave one against these
 * very bytes, and the file's own value otherwise. A value too long for a control
 * is handed over cut short, and its control is disabled, so the cut is never an
 * edit and a save can never be offered half a value.
 */
function fieldValue(document: TeamDocumentAnswer & { state: "document" }, path: string, fileValue: unknown): string | boolean {
  const held = heldEdit(document, path);
  if (held !== undefined) return held;
  return typeof fileValue === "boolean" ? fileValue : typeof fileValue === "string" ? fileValue : "";
}

async function load(): Promise<void> {
  const grants = [...read(accepted)];
  // The one target every request on this screen is made against, read once. Read per request
  // and the status line, the roster, the card, the scan and the export would answer for
  // whatever the box happened to hold as each of them happened to fire. Wrapped once here,
  // because a request asks for a target as a field of its input and not as the input itself.
  const aimed = requested();
  // An aim is part of the question, so asking again with one is asking the same question again:
  // the lines naming a request that failed are about a request now retried, and whatever still
  // fails re-adds its own line as it fails.
  set(notice, []);
  set(droppedEdits, []);
  set(busy, true);
  try {
    await Promise.all([
      ask(STATUS_REQUEST, () => plugin.request(STATUS_REQUEST, aimed, options()), (next) => set(status, next)),
      ask(TEAM_LIST_REQUEST, () => plugin.request(TEAM_LIST_REQUEST, aimed, options()), (next) => set(listing, next)),
      ask(TEAM_STATUS_REQUEST, () => plugin.request(TEAM_STATUS_REQUEST, aimed, options()), (next) => set(detail, next)),
      ask(TEAM_DOCUMENT_REQUEST, () => plugin.request(TEAM_DOCUMENT_REQUEST, aimed, options()), keepDocument),
      ask(SCRUB_REQUEST, () => plugin.request(SCRUB_REQUEST, aimed, options()), (next) => set(scan, next)),
      ask(
        READINESS_REQUEST,
        () => plugin.request(READINESS_REQUEST, { accepted: grants, ...aimed }, options()),
        (next) => set(readiness, next),
      ),
    ]);
  } finally {
    // Every request has come back by now, answered or not, which is what lets the body tell
    // "still waiting" apart from "asked and got nothing".
    set(asked, true);
    set(busy, false);
  }
}

/**
 * The value the person holds for one field of these very bytes, or nothing when they left
 * the field alone. The bytes are part of the key: an edit belongs to the text it was made
 * against, and the same path in another document is a different question.
 */
function heldEdit(opened: TeamDocumentAnswer & { state: "document" }, path: string): string | boolean | undefined {
  return stash !== null && stash.against === `${opened.path}|${opened.hash}` ? stash.edits[path] : undefined;
}

/** Every field of this document the person changed, in the order the panel draws them. */
function heldEdits(
  opened: TeamDocumentAnswer & { state: "document" },
  fields: readonly TeamField[],
): { field: TeamField; value: string | boolean }[] {
  const changes: { field: TeamField; value: string | boolean }[] = [];
  for (const field of fields) {
    const value = heldEdit(opened, field.path);
    if (value !== undefined) changes.push({ field, value });
  }
  return changes;
}

/**
 * The document one press would send: the file's own text, parsed, with every held edit put
 * where its field says it belongs. The bytes are taken from the text the edits were made
 * against rather than rebuilt from the controls, so a key the form draws no control for and
 * a value too long for one go back exactly as the file holds them. Text that does not read
 * as an object gives no document, and with no document there is nothing to send.
 */
function documentWithEdits(
  opened: TeamDocumentAnswer & { state: "document" },
  changes: readonly { field: TeamField; value: string | boolean }[],
): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(opened.text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const doc = parsed as Record<string, unknown>;
  for (const each of changes) applyEdit(doc, each.field, each.value);
  return doc;
}

/** One held value as a person reads it in the list of changes: a switch by its word, and an
 * emptied field by the fact that its key will be gone. */
function describeValue(value: string | boolean): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === "" ? "(cleared)" : value;
}

/**
 * The one mutation the panel offers, and the only thing that establishes the `write` claim class.
 *
 * One press sends one `saveDocument`: the file on screen as its aim, the hash the edits were
 * read under, and that text parsed with only the edited fields changed. The hash is the one
 * the person was looking at and never one taken at the press, because the save is an answer
 * about the bytes they read. `saved` and `unchanged` confirm the worker put those bytes
 * through the one write path and read the file back from disk, so the held edits have done
 * their work: they leave the screen and the fields refill from what the worker found.
 * `refused` is the worker answering and declining, which is an answer and not a breakdown:
 * every edit stays where it was made and the worker's own reason is what a person reads.
 * Nothing more is confirmed: whether the lead will now see a member is bot wiring this
 * branch does not have, and the read validates without host facts, so no badge here may
 * claim an agent exists.
 */
async function saveEdits(opened: TeamDocumentAnswer & { state: "document" }, fields: readonly TeamField[]): Promise<void> {
  // A press while a save is out with the worker sends nothing. The file is already being
  // replaced by the bytes the person meant, and writing them again would be one act done
  // twice, with two answers to show for it.
  if (saving) return;
  const changes = heldEdits(opened, fields);
  if (changes.length === 0) return;
  const doc = documentWithEdits(opened, changes);
  if (doc === null) return;
  // The write is addressed to the file on screen. Sent wherever the worker's own search
  // lands, it would edit a file this person is not looking at and bring back that other
  // file's roster to prove it.
  const aimed = read(target);
  const input: SaveDocumentInput = { baseHash: opened.hash, doc, ...(aimed === undefined ? {} : { target: aimed }) };
  set(busy, true);
  saving = true;
  try {
    const result = await ask(SAVE_DOCUMENT_REQUEST, () => plugin.request(SAVE_DOCUMENT_REQUEST, input, options()), (answer) => {
      set(detail, answer.team);
      // A refusal is an answer, so it does not join the lines that say nobody answered; lines
      // from an earlier attempt at the same change are replaced, and nothing else is.
      const kept = read(notice).filter((each) => each.kind !== "refused");
      set(notice, answer.status === "refused" ? [...kept, { kind: "refused" as const, line: clip(answer.reason ?? "the worker refused the save") }] : kept);
    });
    // The file holds those bytes now, so the screen stops calling them a change and asks the
    // worker what the file says. A refusal keeps every edit: the file is as it was.
    if (result !== undefined && result.status !== "refused") {
      stash = null;
      await ask(TEAM_DOCUMENT_REQUEST, () => plugin.request(TEAM_DOCUMENT_REQUEST, requested(), options()), keepDocument);
    }
  } finally {
    saving = false;
    set(busy, false);
  }
}

/**
 * Grant acceptances for findings the owner has decided are not private. The list is sent to
 * the worker, which recomputes the report from the file and answers what is left: the panel's
 * own view decides which rows read "accepted" and never whether an export may go ahead.
 */
function grant(more: readonly ScrubAcceptance[]): void {
  const next = [...read(accepted)];
  for (const each of more) {
    if (!next.some((had) => had.path === each.path && had.rule === each.rule && had.digest === each.digest)) next.push(each);
  }
  set(accepted, next);
  void ask(READINESS_REQUEST, () => plugin.request(READINESS_REQUEST, { accepted: next }, options()), (answer) =>
    set(readiness, answer),
  );
}

/** The worker's scan as the report shape the scrubber's own gestures take. */
function reportOf(answer: ScrubAnswer): ScrubReport {
  return { findings: answer.findings, counts: answer.counts, clean: answer.clean, summary: () => answer.lines };
}

// ---------------------------------------------------------------------------
// Member badges. Each is the validator's own entry for the member's slot, so this panel
// adds no rules of its own and shows one line per slot (amendment 55).
// ---------------------------------------------------------------------------
import { BADGE_TONE, badgeFor, type BadgeTone, type SlotEntry } from "../shared/badges.ts";

/**
 * The badge vocabulary is the shared table in `src/shared/badges.ts`, which the viewer's frame reads
 * as well, so one validator entry cannot be called one thing on this screen and another thing on
 * that one. The panel adds no rules and no facts of its own. The two things it does supply are the
 * reading the shared table has no room for - a member the lead is never shown - and the colour
 * Orca's `Badge` wears for a tone the table names, which is a mapping at the panel's edge rather
 * than a second table of what each layer means.
 */
const ORCA_TONE: Record<BadgeTone, Tone> = { problem: "danger", warning: "warning", neutral: "neutral" };

/** The colour a layer's own name wears in a problem row, read from the same table. */
function layerTone(layer: ValidationLayer | "unverified"): Tone {
  return ORCA_TONE[BADGE_TONE[layer]];
}

type PanelBadge = { tone: Tone; label: string };

function memberBadge(path: string, enabled: boolean): PanelBadge {
  const entries: SlotEntry[] = (teamOf(read(detail))?.issues ?? []).map((issue) => ({ path: issue.path, layer: issue.layer }));
  const badge = badgeFor(path, entries);
  if (badge !== undefined) return { tone: ORCA_TONE[badge.tone], label: badge.label };
  // A member the lead is not shown is the one case the shared table cannot speak for: nothing is
  // wrong with the profile, and it is not a profile that does anything either, so it is neither the
  // green of a profile that was checked and passed nor the amber of one that did not.
  if (!enabled) return { tone: "neutral", label: "hidden from the lead" };
  return { tone: "success", label: "OK" };
}

// The roster's own columns. The agent and the model a member is meant to run on are not
// columns: a missing or refused one is a status, and the badge on the member's control row
// says which slot it is, in the validator's own terms (amendment 55).
const MEMBER_COLUMNS: readonly TableColumn[] = [
  { key: "member", label: "Member", minWidth: "sm", sortable: true },
  { key: "whenToUse", label: "Chooses it when", hideBelow: "sm", sortable: true },
  { key: "writes", label: "Writes", width: "sm", align: "center", sortable: true },
  { key: "selection", label: "Selection", width: "md", align: "center", hideBelow: "sm", sortable: true },
];

const SORT_COLUMNS: readonly MemberSortColumn[] = ["member", "whenToUse", "writes", "selection"];

/** Orca reports a header click as a column key; one the panel does not sort by reads as the file's order. */
function sortColumn(reported: string): MemberSortColumn {
  return SORT_COLUMNS.includes(reported as MemberSortColumn) ? (reported as MemberSortColumn) : "member";
}

/** Sorting is the panel's, so the order the owner chose survives the next request. */
function sortedRows(): { key: string; cells: Record<string, string | boolean | null> }[] {
  const members = teamOf(read(detail))?.members ?? [];
  const { column, direction } = read(memberSort);
  const rows = members.map((member, index) => ({
    key: positionKey("members", index),
    order: index,
    name: member.name,
    whenToUse: member.whenToUse,
    writes: member.writes ? "yes" : "no",
    selection: member.selection,
  }));
  const by: Record<MemberSortColumn, (row: (typeof rows)[number]) => string | number> = {
    member: (row) => row.name,
    whenToUse: (row) => row.whenToUse,
    writes: (row) => row.writes,
    // Sorted on the value the lead actually gets, so a file that never mentioned `selection` sorts
    // with the members the schema puts in the same place, while the cell still says who decided it.
    selection: (row) => row.selection ?? SELECTION_DEFAULT,
  };
  const read0 = by[column];
  const ranked = [...rows].sort((a, b) => {
    const left = read0(a);
    const right = read0(b);
    const each = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
    return direction === "asc" ? each || a.order - b.order : each || b.order - a.order;
  });
  return ranked.map((row) => ({
    key: row.key,
    cells: {
      member: clipProp(row.name),
      whenToUse: clipProp(row.whenToUse),
      writes: row.writes,
      selection: clipProp(row.selection ?? defaultedText(SELECTION_DEFAULT)),
    },
  }));
}

// ---------------------------------------------------------------------------
// The drawing.
// ---------------------------------------------------------------------------

export function setup(ctx: PanelContext): () => void {
  signal = ctx.signal;
  // A run starts with no edits and ends with no edits, so the panel that opens next is never
  // the panel that was closed still holding what somebody typed into it.
  forgetHeldEdits();
  // The worker writes a team file and posts this; the panel re-reads rather than keeping the
  // answer it already had, so two panels and the MCP server all see one file.
  ctx.subscriptions.push(plugin.on(TEAM_CHANGED_EVENT, () => void load()));
  void load();
  return forgetHeldEdits;
}

export default function Panel(): OrcaNode {
  return (
    <Stack gap="md">
      <Toolbar label="Team">
        {/* The one way this surface can be aimed. Orca gives a panel a focused workspace's id,
            branch and display name and no path of its own, there is no document to read a file
            from, and there is no picker to choose one with, so a path has to be something a
            person types and presses. It travels with the requests; the worker is never told it
            exists, so no other panel and no status line inherits it. */}
        <Input
          label="Team file"
          placeholder="an absolute path to a .team.json file"
          value={read(targetDraft)}
          disabled={read(busy)}
          maxLength={MAX_PROP}
          onChange={(value) => set(targetDraft, value)}
        />
        <Button
          icon="search"
          variant="ghost"
          disabled={read(busy)}
          onPress={() => {
            // The box decides what is in force, in both directions: typed text becomes the
            // aim, and clearing the box and pressing is how a person gets the search back.
            const typed = read(targetDraft).trim();
            set(target, typed === "" ? undefined : { path: typed });
            void load();
          }}
        >
          Open
        </Button>
        <Button icon="refresh" variant="ghost" disabled={read(busy)} onPress={() => void load()}>
          Refresh
        </Button>
        <Button
          icon="gauge"
          variant="ghost"
          disabled={read(busy)}
          onPress={() => {
            // Re-checking runs the check against the file on screen, so the bar the check
            // repaints and this screen describe the same file.
            const aimed = read(target);
            void ask(RECHECK_REQUEST, () => plugin.request(RECHECK_REQUEST, aimed === undefined ? undefined : { target: aimed }, options()), (next) => set(status, next));
          }}
        >
          Check again
        </Button>
      </Toolbar>
      {statusLine()}
      {notices()}
      {teamList()}
      {bodySlot()}
    </Stack>
  );
}

/**
 * The panel's own line about the check, built from the facts the worker shares: the answer, the
 * counted lines and the classes it could not check here. The bar's tooltip is deliberately not
 * read - it addresses someone looking at the status bar, and the sentence that tells them where
 * to click would tell a person already inside this panel to open this panel. The tone comes from
 * the one rule in the protocol, so the two surfaces cannot colour the same answer differently.
 */
function statusLine(): OrcaNode {
  const line = read(status);
  if (line === null) return <Text muted>Waiting for the worker.</Text>;
  const facts = statusFacts(line);
  return (
    <Row gap="sm" align="center" wrap>
      <Badge tone={panelTone(line)}>{panelWords(line)}</Badge>
      {facts === "" ? null : <Text muted>{clip(facts)}</Text>}
    </Row>
  );
}

function panelTone(line: WorkerStatus): StatusTone {
  return statusTone(line.team, line.problems);
}

/** The state's own name, in this panel's words. A digit appears only where a line was counted. */
function panelWords(line: WorkerStatus): string {
  const count = line.problems.length;
  const counted = `${String(count)} ${count === 1 ? "problem" : "problems"}`;
  switch (line.team.state) {
    case "unchecked":
      return "checking";
    case "none":
      return "no team file";
    case "unlistable":
      return counted;
    case "unreadable":
    case "invalid":
    case "refused":
      return counted;
    case "ambiguous":
      return "choose a team file";
    case "checkFailed":
      return "the check failed";
    case "team": {
      if (count !== 0) return counted;
      // Nothing is counted, so no digit may be printed as if something were; and "no problems"
      // is a clean bill of health the answer has not earned while the rules' own entries are
      // listed under it. The badge names those entries and numbers them, so the word above the
      // list and the list are one quantity.
      const reported = reportedCount(line.team);
      if (reported !== 0) return `${String(reported)} reported`;
      // The bar's sentence at the card's length, with the validator's own word for the entries: the
      // check refusing nothing is not the slots having passed, and the entries behind them were
      // never examined.
      const held = heldCount(line.team);
      if (held !== 0) return `The check ran and refused nothing; ${String(held)} ${held === 1 ? "entry" : "entries"} ${held === 1 ? "is" : "are"} ${UNVERIFIED_WORD}, for a host that could not be asked.`;
      return "no problems";
    }
  }
}

/** What the check can say about itself beyond its state: only the classes it could not test. */
function statusFacts(line: WorkerStatus): string {
  if (line.team.state === "checkFailed") return "the check did not finish, so what it found is unknown";
  if (!line.checked) return "the first check has not finished";
  return line.hostFactsUnavailable.length === 0 ? "" : `these could not be checked here: ${line.hostFactsUnavailable.join(", ")}`;
}

function notices(): OrcaNode {
  const lines = read(notice);
  if (lines.length === 0 && read(droppedEdits).length === 0) return null;
  // Three titles, because three different things happened. Lines in the first callout are
  // requests nobody answered; lines in the second are the worker answering and declining,
  // which is an answer and must not read as a breakdown (`tests/panel.test.ts` drives
  // both); lines in the third are the panel's own account of edits it dropped, which is
  // neither a breakdown nor a refusal, and says nothing about the file.
  const stalled = lines.filter((each) => each.kind === "unanswered");
  const declined = lines.filter((each) => each.kind === "refused");
  const dropped = read(droppedEdits);
  return (
    <Stack gap="sm">
      {stalled.length === 0 ? null : (
        <Callout tone="danger" title="The worker could not answer" icon="warning">
          <Stack gap="xs">
            {stalled.map((each, index) => (
              <Text key={positionKey("stalled", index)}>{each.line}</Text>
            ))}
          </Stack>
        </Callout>
      )}
      {dropped.length === 0 ? null : (
        <Callout tone="warning" title="Your edits were dropped" icon="warning">
          <Stack gap="xs">
            {dropped.map((each, index) => (
              <Text key={positionKey("dropped", index)}>{each.line}</Text>
            ))}
          </Stack>
        </Callout>
      )}
      {declined.length === 0 ? null : (
        <Callout tone="danger" title="The worker refused the change" icon="error">
          <Stack gap="xs">
            {declined.map((each, index) => (
              <Text key={positionKey("declined", index)}>{each.line}</Text>
            ))}
          </Stack>
        </Callout>
      )}
    </Stack>
  );
}

/**
 * The card's sentence for the reason the worker gave for not listing the path a person aimed at.
 *
 * The worker owns the reason and this screen owns the sentence: a panel that guessed why would be
 * stating a fact about the owner's disk that nothing had checked, which is the failure these cards
 * were rebuilt to stop. Each branch is one thing that was measured, and no branch borrows the
 * search's sentence about finding nothing. With no reason given the card says the worker did not
 * say, rather than choosing a cause.
 */
function aimedSentence(aimed: { path: string; listed: boolean; reason?: AimedPathRefusal }): string {
  // The union is the worker's and the check is this screen's: a reason that is not one of the
  // measured values - from a worker this panel was not built beside, or a field that arrived from
  // somewhere else - is refused here rather than drawn, and the card falls back to saying the
  // worker did not say.
  const said = aimed.reason;
  const reason = said !== undefined && isAimedPathRefusal(said) ? said : undefined;
  switch (reason) {
    case "a directory":
      return `${aimed.path} is a directory. A team file is a file whose name ends in ${TEAM_FILE_SUFFIX}, so it was not read and nothing here is listed.`;
    case "not readable":
      return `${aimed.path} is there and could not be read. Nothing was opened, so the worker cannot say what it holds.`;
    case "no file at this path":
      return `Nothing is at ${aimed.path}. Check the name in the Team file box and press Open.`;
    case "not a file":
      return `${aimed.path} could not be read, because it is not a file.`;
    case "not a team file name":
      return `${aimed.path} does not end in ${TEAM_FILE_SUFFIX}, so it is not listed as a team file. What it holds is read and shown below.`;
    default:
      // Two different facts, and the card says which one it is holding: nothing was measured, or
      // what was measured is not a reason this screen knows how to say. Neither is answered with a
      // cause chosen here.
      return said === undefined
        ? `${aimed.path} is not listed as a team file, and the worker did not say why.`
        : `${aimed.path} is not listed as a team file, and the reason the worker gave is not one this screen knows.`;
  }
}

function teamList(): OrcaNode {
  const known = read(listing);
  if (known === null) return <Text muted>Asking the worker which team files it knows of.</Text>;
  // The list is what the worker resolved and listed, read from the file system by the one
  // resolution rule every surface uses (D15). It is not a switcher: choosing a different
  // file here would put the panel out of step with the status line and the MCP server,
  // which answer for the file the plugin resolves.
  if (known.unreadableDir !== undefined) {
    // A directory the search could not open has no listing, and "no team file was found" would
    // be a claim about it that nobody is in a position to make.
    return (
      <Card title="Team files" description={clipProp(known.unreadableDir)}>
        <Text muted>The worker could not read this directory, so it cannot say what team files it holds.</Text>
      </Card>
    );
  }
  const aimed = known.aimed;
  const refused = aimed !== undefined && !aimed.listed;
  if (refused && known.files.length === 0) {
    // The path a person typed was not a team file the worker could list, and the reason is the
    // worker's, never this screen's. The listing is withheld with it: what the directory above a
    // path holds is not an answer about that path, and drawing those files here reads as though
    // the aimed path itself had been read. The search's sentence about finding nothing belongs to
    // a search, and no search ran.
    return (
      <Card title="Team files" description={clipProp("the path you typed in the Team file box")}>
        <Text muted>{clip(aimedSentence(aimed))}</Text>
      </Card>
    );
  }
  return (
    <Card
      title="Team files"
      // The listing says how it got the file it is listing. "The plugin's own resolution" is
      // true of a search and false of a path a person typed, and using it for the second case
      // would dress their own file in the plugin's authority.
      description={clipProp(known.origin === "panel" ? "the path you typed in the Team file box" : (known.dir ?? "the plugin's own resolution"))}
    >
      <Stack gap="xs">
        {/* A readable file under the wrong name is still a file in this directory, so its reason
            is said above the directory's own team files rather than instead of them. */}
        {refused ? <Text muted>{clip(aimedSentence(aimed))}</Text> : null}
        {known.files.length === 0 ? (
          // The one screen allowed to say there is no team file, and it says where it looked.
          // Naming the directory is the difference between advice and a dead end: an environment
          // variable and a command flag are both levers this surface cannot pull, so the two
          // things a person standing here can actually do are name a path above, or put a file
          // in the one directory named below.
          <Text muted>
            {known.searchedFrom === undefined
              ? `No team file was found. Type the path of a ${TEAM_FILE_SUFFIX} file into the Team file box and press Open.`
              : `No team file was found at or above ${known.searchedFrom}. Type the path of a ${TEAM_FILE_SUFFIX} file into the Team file box and press Open, or keep one there.`}
          </Text>
        ) : (
        <List label="Team files">
          {known.files.map((path, index) => (
            <ListItem
              key={positionKey("team-file", index)}
              title={clipProp(path.slice(path.lastIndexOf("/") + 1))}
              description={clipProp(path)}
              current={path === known.current}
            />
          ))}
        </List>
      )}
      </Stack>
    </Card>
  );
}

/**
 * The body: one renderer per state the answer can be in, and the answer's tag is the only thing
 * that chooses between them.
 *
 * This replaced a function that inferred the state from which optional fields were present, and
 * that inference is where every false claim in this panel's history came from - two team files in
 * one directory and no team file at all both arrived as an empty object, and the screen drew the
 * second over the first. Each variant below carries what that state established, so a renderer
 * cannot reach for a path, a name or a count its answer never had.
 */
function bodySlot(): OrcaNode {
  const answer = read(detail);
  if (answer === null) return read(asked) ? <NoAnswer /> : <Asking />;
  switch (answer.state) {
    case "unchecked":
      return <NotCheckedYet />;
    case "none":
      return <NoTeamFile />;
    case "unlistable":
      return (
        <Callout tone="danger" title="The search could not read a directory" icon="error">
          <Stack gap="xs">
            <CountedLines lines={countedLines()} />
            <Text muted>The worker cannot say what that directory holds, so it cannot say the search found nothing.</Text>
          </Stack>
        </Callout>
      );
    case "unreadable":
      return (
        <Callout tone="danger" title="The team file could not be read" icon="error">
          <Stack gap="xs">
            <CountedLines lines={countedLines()} />
            <LeftAsItIs />
          </Stack>
        </Callout>
      );
    case "invalid":
      return (
        <Callout tone="danger" title="The team file is not valid JSON" icon="error">
          <Stack gap="xs">
            <CountedLines lines={countedLines()} />
            <LeftAsItIs />
          </Stack>
        </Callout>
      );
    case "refused":
      return (
        <Callout tone="danger" title="The team file was refused by the shape rules" icon="error">
          <Stack gap="xs">
            <CountedLines lines={countedLines()} />
            <Text muted>Nothing from this file is drawn, because nothing in it has been read as a team.</Text>
            <LeftAsItIs />
          </Stack>
        </Callout>
      );
    case "ambiguous":
      return <MoreThanOneTeamFile dir={answer.dir} names={answer.names} />;
    case "checkFailed":
      return (
        <Callout tone="warning" title="The check did not finish" icon="warning">
          <Text>{clip(answer.failure)}</Text>
        </Callout>
      );
    case "team":
      return <TeamBody team={answer} />;
  }
}

/** The panel has asked and heard nothing back yet. This is the panel's own state, not the file's. */
function Asking(): OrcaNode {
  return <EmptyState title="Asking the worker" description="The panel has asked which team file the plugin resolves. What the worker answers appears here." icon="bot" />;
}

/** The request went out and did not answer. Absence is still not claimable here. */
function NoAnswer(): OrcaNode {
  return (
    <EmptyState
      title="No answer about the team file"
      description="The panel asked which team file the plugin resolves, and that request did not answer. The reason is named above, and Refresh asks again."
      icon="bot"
    />
  );
}

/** The worker has not finished its first check, so it has said nothing about any file. */
function NotCheckedYet(): OrcaNode {
  return <EmptyState title="The first check has not finished" description="The worker has not yet said which team file the plugin resolves, so this panel has nothing to draw about it." icon="bot" />;
}

/**
 * The one sentence this panel says when there is no team file, exported so the test can hold the
 * rendered description to it by string equality instead of forbidding the readings somebody
 * thought to ban: equality is where that check stops (main:dev-docs/decisions.md:1000, D72), and one
 * constant per owned sentence is the shape the bar's `OPEN_TEAM_SENTENCE` set (main:dev-docs/decisions.md:941,
 * D27). It states an absence and names an action; it is not a status and claims nothing about a
 * file, a count or a check. The owner approved these words as written.
 */
export const NO_TEAM_FILE_SENTENCE = "No agent team file yet. Ask your agent about Agent Profiles - say: \"create my first agent team.\"";

/**
 * The only screen allowed to say there is no team file. The worker reached it by walking from the
 * working directory up to the root, listing every directory it could, and finding no
 * `.team.json` in any of them. Any other state - a directory it could not open, a file it could
 * not read, two files it would not choose between - says something else, and this EmptyState must
 * not appear there.
 *
 * `none` is the only state that may say there is no team file (main:dev-docs/decisions.md:958, D56), and
 * advice here belongs to this surface because this surface is the one that searched
 * (main:dev-docs/decisions.md:1082, D61). The Team files card beside this body keeps its own sentence
 * naming the directory the walk ran up from; the body's sentence is the owner's, and it names the
 * agent as the thing to ask, which a person standing at this panel can do.
 */
function NoTeamFile(): OrcaNode {
  return <EmptyState title="No team file" description={NO_TEAM_FILE_SENTENCE} icon="bot" />;
}

/**
 * Two or more `.team.json` files in the directory the search reached. This is not absence - the
 * worker found candidates, which is the opposite - and it is not a team: the plugin will not pick
 * one, because installing a team whose name happened to sort first is acting on a choice nobody
 * made. So the names are shown, sorted, and nothing is counted about any of them.
 */
function MoreThanOneTeamFile({ dir, names }: { dir: string; names: readonly string[] }): OrcaNode {
  return (
    <Card title="More than one team file" description={clipProp(dir)}>
      <Stack gap="sm">
        <List label="Candidates">
          {[...names].sort((left, right) => left.localeCompare(right)).map((name, index) => (
            <ListItem key={positionKey("candidate", index)} title={clipProp(name)} description={clipProp(`${dir}/${name}`)} />
          ))}
        </List>
        <Text muted>
          The plugin will not choose between these. Keep one `.team.json` file in this directory, or type the path of the one you
          mean into the Team file box and press Open.
        </Text>
      </Stack>
    </Card>
  );
}

function TeamBody({ team }: { team: TeamView }): OrcaNode {
  const held = team.issues.filter((issue) => issue.layer === "unverified");
  const enabled = team.members.filter((member) => member.enabled).length;
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Heading level={1}>{clip(team.team)}</Heading>
        <Text muted>{clip(team.path)}</Text>
        {team.description === undefined ? null : <Text>{clip(team.description)}</Text>}
      </Stack>
      <LeadCard team={team} />
      <MembersCard team={team} enabled={enabled} />
      <EditorCard />
      <ProblemCard entries={team.issues} />
      <HeldCard held={held} />
      <PrivacyCard />
    </Stack>
  );
}

/**
 * What the file declares about the lead. No installation vocabulary appears here, in any state:
 * nothing in this branch installs, checks, or can check a dispatch skill, and the host's
 * `agents.list` lists running agents, which is not a fact about what is installed.
 *
 * A field the file leaves out travels as absent and is rendered as absent beside the default it
 * falls back to. The default is a schema fact and is read from the schema module, so this panel
 * does not hold a second copy of it, and the read does not rewrite silence into a value the
 * person never wrote.
 */
function LeadCard({ team }: { team: TeamView }): OrcaNode {
  const lead = team.leadProfile;
  const skill = lead.dispatchSkill === undefined ? defaultedText(DISPATCH_SKILL_DEFAULT) : lead.dispatchSkill ? "enabled" : "disabled";
  const mode = lead.projectMode === undefined ? defaultedText(PROJECT_MODE_DEFAULT) : lead.projectMode;
  return (
    <Card title="Lead" description={clipProp(lead.name)}>
      <KeyValue
        label="Lead"
        items={[
          { label: "Bot", value: clipProp(lead.bot), code: true },
          { label: "Agent", value: clipProp(lead.agent === "" ? "not chosen" : lead.agent) },
          { label: "Model", value: clipProp(lead.model ?? "not chosen") },
          { label: "Dispatch skill", value: clipProp(skill) },
          { label: "Project mode", value: clipProp(mode) },
        ]}
      />
      <Text muted>These are what the file declares. Nothing here installs a skill or confirms a model.</Text>
    </Card>
  );
}

function MembersCard({ team, enabled }: { team: TeamView; enabled: number }): OrcaNode {
  return (
    <Card title="Members" description={`${String(enabled)} of ${String(team.members.length)} shown to the lead`}>
      {/* `Table` cells hold text only (`TableCell`), so the status badge for each member
          rides in the row under the table rather than in a cell. The roster writes nothing:
          turning a member on or off is the "Member n enabled" switch in the form below,
          which is held until that form's Save is pressed. */}
      <Table
        label="Team members"
        columns={MEMBER_COLUMNS}
        rows={sortedRows()}
        sort={read(memberSort)}
        onSortChange={(next) => set(memberSort, { column: sortColumn(next.column), direction: next.direction })}
      />
      <Stack gap="xs">
        {team.members.map((member, index) => {
          const badge = memberBadge(`members.${String(index)}`, member.enabled);
          return (
            <Row key={positionKey("control.members", index)} gap="sm" align="center" wrap>
              <Badge tone={badge.tone}>{badge.label}</Badge>
              {/* The member's own line, wrapped and whole. The column above ellipsises it because a
                  column is one line wide; this is where a person reads what the member is for. */}
              <Text muted>
                {member.whenToUse === "" ? "no whenToUse yet" : clip(member.whenToUse)}
              </Text>
            </Row>
          );
        })}
      </Stack>
    </Card>
  );
}

/**
 * The file's own text, drawn as one control per editable field.
 *
 * The document the worker handed over is the only source: the controls are filled
 * from the file's text, the members are numbered in the file's order (which is not
 * the order the roster above sorts them into), and what the person types is held
 * beside it as a path and a value rather than written back into a copy of the
 * document. What the person changed is listed by label with the value each holds, and one
 * press of "Save" hands the whole set to the worker as one document: putting bytes on disk
 * is the worker's work, and nothing goes there before that press. With nothing held there
 * is no list, and the button cannot be pressed. A field whose value is longer than a
 * control may carry is shown cut short and disabled, because a save of half a value would
 * write a file nobody wrote.
 */
function EditorCard(): OrcaNode {
  const answer = read(detail);
  const opened = read(document);
  if (answer === null || answer.state !== "team" || opened === null || opened.state !== "document") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(opened.text);
  } catch {
    // The worker read bytes this screen cannot read as a team: nothing here can say
    // what they hold, so no field is offered and the cards above stay the account.
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const doc = parsed as Record<string, unknown>;
  const fields = fieldsFor(doc);
  const drawn: Record<FieldKind, TeamField[]> = { text: [], multiline: [], switch: [] };
  for (const field of fields) drawn[field.kind].push(field);
  const changes = heldEdits(opened, fields);
  const control = (field: TeamField): OrcaNode => {
    const fileValue = field.read(doc);
    const tooLong = typeof fileValue === "string" && fileValue.length > MAX_PROP;
    const value = fieldValue(opened, field.path, fileValue);
    const props = {
      label: clipProp(field.label),
      disabled: tooLong || read(busy),
      onChange: (next: string | boolean) => recordEdit(opened, field.path, next),
    };
    // A value the panel cut short is shown as the file's own, never as an edit: it
    // stays out of the stash because its control is disabled and never answers back.
    const shown = tooLong ? clipProp(fileValue) : value;
    // A box a person types into stops them at `MAX_PROP`, the very length the panel stops
    // drawing at, so nobody is left holding an edit the screen cannot show them whole. The
    // value an edit holds therefore never exceeds what a control may carry as a prop.
    const typedProps = { ...props, maxLength: MAX_PROP };
    return field.kind === "switch" ? (
      <Switch key={positionKey(`editor.${field.path}`, 0)} {...props} checked={shown === true} />
    ) : field.kind === "multiline" ? (
      <Textarea key={positionKey(`editor.${field.path}`, 0)} {...typedProps} rows={3} value={String(shown)} />
    ) : (
      <Input key={positionKey(`editor.${field.path}`, 0)} {...typedProps} value={String(shown)} />
    );
  };
  return (
    <Card title="Team file fields" description={clipProp("one control per field the file holds; nothing is written until Save is pressed")}>
      <Stack gap="sm">
        {drawn.text.map(control)}
        {drawn.multiline.map(control)}
        {drawn.switch.map(control)}
      </Stack>
      {changes.length === 0 ? null : (
        <Stack gap="xs">
          <Text muted>What Save would write:</Text>
          {changes.map((each, index) => (
            <Row key={positionKey("editor.change", index)} gap="sm" align="start">
              <Text>{clip(`${each.field.label}: ${describeValue(each.value)}`)}</Text>
            </Row>
          ))}
        </Stack>
      )}
      <Row gap="sm" align="center" wrap>
        <Button
          variant="outline"
          disabled={changes.length === 0 || read(busy) || saving}
          onPress={() => void saveEdits(opened, fields)}
        >
          Save
        </Button>
        <Text muted>
          {changes.length === 0
            ? "Nothing is held: the fields show what the file says."
            : `${String(changes.length)} ${changes.length === 1 ? "field is" : "fields are"} held, and the file is written only when Save is pressed.`}
        </Text>
      </Row>
    </Card>
  );
}

/**
 * The lines the worker counted, listed in the order it counted them.
 *
 * The status badge's digit is this list's length, so wherever the panel numbers problems it also
 * shows them: a digit with no lines under it is a number the answer never surfaced, which is what
 * ruling §7.2 refuses ("the bar's count equals the panel's listed problem lines"). The rows are
 * keyed by position for the same reason every other list here is, and `tests/panel.test.ts` holds
 * the digit and these rows to be one quantity in every state that numbers.
 */
function CountedLines({ lines, layers }: { lines: readonly string[]; layers?: Map<string, TeamStatusIssue["layer"] | undefined> }): OrcaNode {
  if (lines.length === 0) return null;
  return (
    <Stack gap="xs">
      {lines.map((line, index) => {
        const layer = layers?.get(line);
        // No `wrap` on the row: a wrapping row puts the layer badge on a line of its own, away
        // from the message it grades. The badge keeps its place and the line wraps beside it.
        return (
          <Row key={positionKey("blocking", index)} gap="sm" align="start">
            {layer === undefined ? null : <Badge tone={layerTone(layer)}>{layer}</Badge>}
            <Text>{clip(line)}</Text>
          </Row>
        );
      })}
    </Stack>
  );
}

/**
 * What a refusal did to the person's file.
 *
 * The sentence is the worker's (`FILE_LEFT_AS_IT_IS`) rather than this screen's, because only the
 * worker holds the write path: a panel that promised nothing had changed would be claiming an act
 * it cannot see. Every card that refuses a file carries it, and no refusal in this plugin writes -
 * the three read paths only ever read, and the one write returns before a byte is asked for.
 */
function LeftAsItIs(): OrcaNode {
  return <Text muted>{`${FILE_LEFT_AS_IT_IS}.`}</Text>;
}

/** What the worker counted, as it worded it. Empty until a check has said there is anything. */
function countedLines(): string[] {
  return read(status)?.problems ?? [];
}

/**
 * The problems the worker counted, listed in full.
 *
 * `WorkerStatus.problems` is the single list: the status line's digit is its length and this card
 * draws every line of it, so one screen cannot show four problems while the bar shows three. The
 * layer badges come from the validator's entries for the same paths, which is what keeps the card
 * from grading a problem the validator did not grade.
 */
function ProblemCard({ entries }: { entries: readonly TeamStatusIssue[] }): OrcaNode {
  const lines = read(status)?.problems ?? [];
  const counted = new Set(lines);
  const count = lines.length;
  // The validator's entries the bar does not number: a host rule this machine could not answer,
  // and a slot the file left for somebody to choose. They are reported, and the rules refuse
  // nothing on their account. They keep a heading of their own because they are not counted, and
  // they stay on the card because a screen that dropped them would be quieter about the file than
  // the file is. The card's digit is their length, so the word above this list and the list are
  // one quantity, exactly as the counted lines and their digit are.
  const reported = reportedIssues(entries).filter((issue) => !counted.has(`${issue.path}: ${issue.message}`));
  const layerOf = new Map(lines.map((line) => [line, entries.find((issue) => `${issue.path}: ${issue.message}` === line)?.layer]));
  // The entries this host could not answer. They are counted by neither of the two lists above, and
  // they are drawn on this screen as a list of their own, so a card with nothing to count can still
  // sit above entries the answer carries. A green tick there is a verdict of clean on a check that
  // did not finish, which is the claim this branch exists to take away; the tone is the claim, so the
  // tone is what waits for the list to be empty, and not only the words beside it.
  const held = entries.filter((issue) => entryGroup(issue.layer) === "held");
  const clean = count === 0 && reported.length === 0 && held.length === 0;
  return (
    <Card
      title="Problems"
      description={
        count !== 0
          ? `${String(count)} counted, the same lines the status line numbers`
          : reported.length !== 0
            ? `${String(reported.length)} reported by the rules, none of them refused`
            : held.length !== 0
              ? `${String(held.length)} ${held.length === 1 ? "entry is" : "entries are"} ${UNVERIFIED_WORD}, and nothing was counted against the file`
              : "the rules had nothing to report about this file"
      }
    >
      {clean ? (
        <Callout tone="success" title="Nothing the rules reported" icon="check">
          <Text>This file holds no entry the rules had a word against.</Text>
        </Callout>
      ) : null}
      <CountedLines lines={lines} layers={layerOf} />
      {reported.length === 0 ? null : (
        <Stack gap="xs">
          <Text muted>Reported by the rules, and refused by none of them.</Text>
          {reported.map((issue, index) => (
            <Row key={positionKey("reported", index)} gap="sm" align="start" wrap>
              <Badge tone={layerTone(issue.layer)}>{issue.layer}</Badge>
              <Text>{clip(`${issue.path}: ${issue.message}`)}</Text>
            </Row>
          ))}
        </Stack>
      )}
    </Card>
  );
}

function HeldCard({ held }: { held: readonly TeamStatusIssue[] }): OrcaNode {
  return (
    <Collapsible
      title="Held back from Import and Install"
      description={`${String(held.length)} this host could not answer, counted as no problem`}
      open={read(sections).held}
      onChange={(open) => set(sections, { ...read(sections), held: open })}
    >
      {held.length === 0 ? (
        <Text muted>Nothing is waiting on a fact this host cannot supply.</Text>
      ) : (
        <Stack gap="xs">
          {held.map((issue, index) => (
            <Row key={positionKey("held", index)} gap="sm" align="start" wrap>
              <Badge tone="neutral">{UNVERIFIED_WORD}</Badge>
              <Text>{clip(`${issue.path}: ${issue.message}`)}</Text>
            </Row>
          ))}
        </Stack>
      )}
    </Collapsible>
  );
}

function PrivacyCard(): OrcaNode {
  const answer = read(scan);
  const decided = read(readiness);
  const grants = read(accepted);
  const possible = answer?.findings.filter((finding) => finding.tier === "possible").length ?? 0;
  return (
    <Collapsible
      title="Privacy before export"
      description={
        answer === null
          ? "not scanned yet"
          : `${String(answer.findings.length)} finding${answer.findings.length === 1 ? "" : "s"} in ${String(answer.fields)} field${answer.fields === 1 ? "" : "s"}`
      }
      open={read(sections).export}
      onChange={(open) => set(sections, { ...read(sections), export: open })}
    >
      {answer === null ? (
        <Text muted>Asking the worker to scan the text an export would carry.</Text>
      ) : answer.findings.length === 0 ? (
        <Callout tone="success" title="Nothing private found" icon="check">
          <Text>
            {String(answer.fields)} field{answer.fields === 1 ? "" : "s"} scanned
            {answer.unavailable.length === 0 ? "." : `, and these could not be checked here: ${clip(answer.unavailable.join(", "))}.`}
          </Text>
        </Callout>
      ) : (
        <Stack gap="sm">
          <List label="Privacy findings">
            {answer.findings.map((finding, index) => (
              <ListItem
                key={positionKey("finding", index)}
                title={clipProp(answer.lines[index] ?? `${finding.path}: ${String(finding.count)} ${finding.tier === "possible" ? "possible " : ""}${finding.rule}`)}
                description={
                  finding.tier === "possible"
                    ? "possible: a shape that is sometimes innocent. Accept it when this file may carry it."
                    : "This one is a credential format or a fact about this machine."
                }
              >
                {isGranted(grants, finding) ? (
                  <Badge tone="success">accepted</Badge>
                ) : (
                  <Button variant="ghost" size="sm" onPress={() => grant([acceptFinding(finding)])}>
                    Accept
                  </Button>
                )}
              </ListItem>
            ))}
          </List>
          {possible === 0 ? null : (
            <Button variant="outline" disabled={read(busy)} onPress={() => grant(acceptPossible(reportOf(answer)))}>
              Accept all possible findings
            </Button>
          )}
          <Text tone={decided === null ? undefined : decided.allowed ? "success" : "warning"}>
            {decided === null
              ? "The worker has not said whether an export may go ahead."
              : decided.allowed
                ? "The worker says every finding is accepted or removed: an export would be allowed."
                : `${String(decided.unresolved.length)} finding${decided.unresolved.length === 1 ? "" : "s"} still to decide.`}
          </Text>
          {answer.unavailable.length === 0 ? null : <Text muted>These could not be checked here: {clip(answer.unavailable.join(", "))}.</Text>}
        </Stack>
      )}
    </Collapsible>
  );
}

/** Whether the panel's own memory holds this finding's acceptance. Display only. */
function isGranted(grants: readonly ScrubAcceptance[], finding: ScrubFinding): boolean {
  return grants.some((each) => each.path === finding.path && each.rule === finding.rule && each.digest === finding.digest);
}

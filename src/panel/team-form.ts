// The fields the panel offers for a team file's own text, as data: one entry per
// editable field, naming its path in the document, the label on its control, and
// how its value is read.
//
// This module holds no drawing and no state. The panel maps over `teamBlock`, `leadBlock` and
// `memberEntries`, so a control and the path it edits cannot be written down twice and disagree.
// The paths are the document's own (`team.name`, `members.0.model`). A member's entry carries the
// position its member holds in the file's own order, which is the order the roster lists them in,
// and it is that position - never a name - that ties a control to the member it edits.
//
// A field's label names the field and nothing else, because the heading over its block says whose
// it is: "Name" under "Lead" is the lead's name, and "Name" inside one member's block is that
// member's. Where a list has no heading beside it - the account of what Save would write - the
// block's own heading goes back in front of the label, so the same field stays recognisable there.
//
// The file is the source of every value. A key the file does not carry reads as
// absent, and no default is invented here: the panel shows the empty value, and
// the schema keeps deciding what an absent field means. A module that filled in
// defaults would hand a later save bytes nobody wrote. This file is in the
// panel's bundle, so it imports no schema and no validator.
//
// `applyEdit` puts one edited value into a parsed document where its field's path says it
// belongs, through `setField` in `src/shared/proposal.ts`, so the panel's Save and the command
// line's write verbs cannot drift apart on what clearing a field means, or on `enabled`. That
// module's schema import is a type, so no validator comes into this bundle with it.
//
// `changesFor` is the panel's list of changes: the draft the controls edit, set against the
// file's own parse.

import { setField } from "../shared/proposal.ts";

/** What a control is: a one-line box, a multi-line box, or a switch. */
export type FieldKind = "text" | "multiline" | "switch";

export type TeamField = {
  /** The field's path in the document. */
  path: string;
  /** The label on the control: the field's own name, with nothing saying whose field it is. */
  label: string;
  kind: FieldKind;
  /** Whether the schema lets this key be absent, which is what decides what an empty
   * value means: an optional field cleared loses its key, as `setField` rules. */
  optional: boolean;
  /** The lines a multi-line box shows; nothing on any other control. How many lines a sentence
   * needs is a fact about that sentence, so it is written down once here. */
  rows?: number;
  /** The value as the file holds it. Absent, null, and a value of another type all read as absent. */
  read: (document: Record<string, unknown>) => unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textAt = (holder: Record<string, unknown>, key: string): string => {
  const value = holder[key];
  return typeof value === "string" ? value : "";
};

/** The file's member list, which may be absent or hold entries that are not objects. */
function memberList(document: Record<string, unknown>): readonly Record<string, unknown>[] {
  const members = document["members"];
  if (!Array.isArray(members)) return [];
  return members.map((entry) => (isRecord(entry) ? entry : {}));
}

/** One row of a field table: the key inside its holder, the label, the control, whether the schema
 * lets the key be absent, and the lines a multi-line box shows. */
type Entry = readonly [key: string, label: string, kind: FieldKind, optional: boolean, rows?: number];

/** One block of the form: the heading a person reads and the controls under it, sorted into the
 * three places the panel puts them. A block whose row holds the heading - one member's - is the
 * only one with switches, which is why `switches` is empty for the team and the lead. */
export type FieldBlock = {
  /** The words over the block: "Team", "Lead", or one member's own name as the file spells it. */
  heading: string;
  /** The switches, drawn on the same row as the heading. */
  switches: readonly TeamField[];
  /** The one-line boxes, drawn in a grid that folds away in a narrow panel. */
  cells: readonly TeamField[];
  /** The boxes a person writes sentences into, drawn one to a row in this order. */
  sentences: readonly TeamField[];
};

/** The team's own fields. `description` is the one the schema lets be absent, so clearing it takes
 * the key out. */
const TEAM_CELLS: readonly Entry[] = [["name", "Name", "text", false]];
const TEAM_SENTENCES: readonly Entry[] = [["description", "Description", "multiline", true, 2]];

/** The lead's fields. Its `model` and `instructions` are the ones the schema leaves out when the
 * file has nothing to say about them. */
const LEAD_CELLS: readonly Entry[] = [
  ["name", "Name", "text", false],
  ["bot", "Bot", "text", false],
  ["agent", "Agent", "text", false],
  ["model", "Model", "text", true],
];
const LEAD_SENTENCES: readonly Entry[] = [["instructions", "Instructions", "multiline", true, 6]];

/** The member fields, in the order a person reads one member. A member
 * cannot be written without its name, its whenToUse, its agent and its writes; the rest the
 * schema leaves out when the file has nothing to say. What a member is for and what it is not for
 * are sentences, so both are boxes a person writes several lines into. A switch the file says
 * nothing about is on: that is the schema's answer to an absent `enabled` or `writes`, and the form
 * shows the member as it holds it. */
const MEMBER_SWITCHES: readonly Entry[] = [
  ["enabled", "Enabled", "switch", false],
  ["writes", "Can write files", "switch", false],
];
const MEMBER_CELLS: readonly Entry[] = [
  ["name", "Name", "text", false],
  ["agent", "Agent", "text", false],
  ["model", "Model", "text", true],
  ["effort", "Effort", "text", true],
];
const MEMBER_SENTENCES: readonly Entry[] = [
  ["whenToUse", "When to use", "multiline", false, 3],
  ["notFor", "Not for", "multiline", true, 2],
  ["instructions", "Instructions", "multiline", true, 6],
];

/** The fields of one object the document holds, each read out of that object and rooted at `prefix`
 * in the document. */
function fieldsOf(
  holder: Record<string, unknown>,
  prefix: readonly string[],
  entries: readonly Entry[],
): TeamField[] {
  return entries.map(([key, label, kind, optional, rows]) => ({
    path: [...prefix, key].join("."),
    label,
    kind,
    optional,
    ...(rows === undefined ? {} : { rows }),
    read: () => (kind === "switch" ? holder[key] !== false : textAt(holder, key)),
  }));
}

/** Every field the form draws, in the order the panel draws them: the heading's switches, the grid,
 * then the sentences. */
function blockOf(
  heading: string,
  holder: Record<string, unknown>,
  prefix: readonly string[],
  switches: readonly Entry[],
  cells: readonly Entry[],
  sentences: readonly Entry[],
): FieldBlock {
  return {
    heading,
    switches: fieldsOf(holder, prefix, switches),
    cells: fieldsOf(holder, prefix, cells),
    sentences: fieldsOf(holder, prefix, sentences),
  };
}

/** The team's own block: its name and description. */
export function teamBlock(document: Record<string, unknown>): FieldBlock {
  const team = isRecord(document["team"]) ? document["team"] : {};
  return blockOf("Team", team, ["team"], [], TEAM_CELLS, TEAM_SENTENCES);
}

/** The lead's block: the bot the lead runs as, the agent and model it runs on, and its
 * instructions. */
export function leadBlock(document: Record<string, unknown>): FieldBlock {
  const lead = isRecord(document["lead"]) ? document["lead"] : {};
  return blockOf("Lead", lead, ["lead"], [], LEAD_CELLS, LEAD_SENTENCES);
}

/** One member as the roster lists it, together with the block that edits it. The panel draws the
 * list and the editor from the same entry, so the row a person presses and the fields that appear
 * under it cannot describe two different members. */
export type MemberEntry = {
  /** The list row's title and the heading over the block: the member's own name as the file spells
   * it, or its place in the file when the file leaves it unnamed. */
  heading: string;
  /** The list row's second line: the sentence that says when to use this member. */
  whenToUse: string;
  /** Whether the file has this member on; an absent `enabled` is on, as the schema rules. */
  enabled: boolean;
  /** The block that edits this member. */
  block: FieldBlock;
};

/**
 * Every member of one document, in the file's own order and numbered from 1. Each entry carries both
 * what the roster shows and the fields that edit it, read out of the same member object.
 */
export function memberEntries(document: Record<string, unknown>): readonly MemberEntry[] {
  return memberList(document).map((member, index) => {
    const name = textAt(member, "name");
    const heading = name === "" ? `Member ${String(index + 1)}` : name;
    return {
      heading,
      whenToUse: textAt(member, "whenToUse"),
      enabled: member["enabled"] !== false,
      block: blockOf(heading, member, ["members", String(index)], MEMBER_SWITCHES, MEMBER_CELLS, MEMBER_SENTENCES),
    };
  });
}

/** Every field of one document, in the order the panel draws them: the team's, then the lead's, then
 * each member's. This is what a caller that only needs to name a field asks for. */
export function fieldsFor(document: Record<string, unknown>): readonly TeamField[] {
  const members = memberEntries(document).flatMap((entry) => [
    ...entry.block.switches,
    ...entry.block.cells,
    ...entry.block.sentences,
  ]);
  const team = teamBlock(document);
  const lead = leadBlock(document);
  return [
    ...team.switches,
    ...team.cells,
    ...team.sentences,
    ...lead.switches,
    ...lead.cells,
    ...lead.sentences,
    ...members,
  ];
}

/**
 * The object one field's path names inside the document, or nothing when the file holds
 * no such object. A path the file cannot answer is left alone rather than built: an
 * invented container would be a key nobody declared, and the shape rules would refuse
 * the file for it.
 */
function holderFor(document: Record<string, unknown>, path: string): Record<string, unknown> | null {
  const parts = path.split(".");
  const [root, middle] = parts;
  if (root === "members") {
    if (parts.length !== 3) return null;
    const at = Number(middle);
    const members = document["members"];
    if (!Number.isInteger(at) || at < 0 || !Array.isArray(members)) return null;
    const member = members[at];
    return isRecord(member) ? member : null;
  }
  if ((root === "team" || root === "lead") && parts.length === 2) {
    const holder = document[root];
    return isRecord(holder) ? holder : null;
  }
  return null;
}

/**
 * Put one edited value into a parsed document, in place.
 *
 * The document is the file's own text, parsed, so every key the form draws no control for
 * and every value too long for a control is already where the file put it; this moves only
 * the field the person touched. `setField` decides what the value means: an optional field cleared
 * loses its key rather than holding `""`, and `enabled` follows the one rule the
 * command line's `member enable|disable` follows, so the two surfaces cannot drift apart
 * on it. A path whose holder the file does not hold changes nothing, because there is
 * nothing there to change.
 */
export function applyEdit(document: Record<string, unknown>, field: TeamField, value: string | boolean): void {
  const holder = holderFor(document, field.path);
  if (holder === null) return;
  const key = field.path.slice(field.path.lastIndexOf(".") + 1);
  setField(holder, key, value, field.optional ? [] : [key]);
}

/** One difference between the draft and the file: what changed, and the value it now holds. */
export type Change = { label: string; value: string };

/** A value as a person reads it in the list of changes: a switch by its word, and an emptied
 * field by the fact that its key will be gone. */
function describeValue(value: string | boolean): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === "" ? "(cleared)" : value;
}

/**
 * The words one change is listed under. A control's label names only the field, because the heading
 * over its block says whose it is; this list has no heading beside it, so the heading goes in front
 * and the label's own first letter follows in lower case: "Team name", "Lead bot",
 * "Verifier when to use".
 */
function changeLabel(heading: string, label: string): string {
  return `${heading} ${label.slice(0, 1).toLowerCase()}${label.slice(1)}`;
}

/** The fields of one block, in the order the panel draws them. */
function blockFields(block: FieldBlock): readonly TeamField[] {
  return [...block.switches, ...block.cells, ...block.sentences];
}

/**
 * What the draft holds that the file does not: every field whose value differs, plus the members
 * added and removed. `origin` says which member of the file each member of the draft is, or
 * `null` for one added, so a member is compared with itself however the list was reordered by
 * adds and removes. A value typed and then put back is no change.
 */
export function changesFor(
  file: Record<string, unknown>,
  draft: Record<string, unknown>,
  origin: readonly (number | null)[],
): Change[] {
  const beforeTeam = teamBlock(file);
  const afterTeam = teamBlock(draft);
  const beforeLead = leadBlock(file);
  const afterLead = leadBlock(draft);
  const beforeMembers = memberEntries(file);
  const afterMembers = memberEntries(draft);
  const changes: Change[] = [];
  const compare = (before: FieldBlock | undefined, after: FieldBlock): void => {
    blockFields(after).forEach((field, at) => {
      const value = field.read(draft);
      const was = before === undefined ? undefined : blockFields(before)[at]?.read(file);
      if (was !== value) changes.push({ label: changeLabel(after.heading, field.label), value: describeValue(value as string | boolean) });
    });
  };
  compare(beforeTeam, afterTeam);
  compare(beforeLead, afterLead);
  const kept = new Set<number>();
  afterMembers.forEach((entry, index) => {
    const was = origin[index] ?? null;
    if (was === null) {
      changes.push({ label: entry.heading, value: "added" });
      return;
    }
    kept.add(was);
    compare(beforeMembers[was]?.block, entry.block);
  });
  beforeMembers.forEach((entry, index) => {
    if (!kept.has(index)) changes.push({ label: entry.heading, value: "removed" });
  });
  return changes;
}

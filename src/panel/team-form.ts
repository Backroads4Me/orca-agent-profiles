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
// A field's label names the field and nothing else, because whatever stands over it says whose
// field it is: "Name" under "Lead" is the lead's name, and the "Name" box of one member is that
// member's, which is why a member's block carries no heading of its own - the member the picker names
// already said which one is meant, and the Name box holds the same words again. Where a list has
// nothing standing over it - the account of what Save would write - the owner's name goes back in
// front of the label, so the same field stays recognisable there.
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

/**
 * What a field is chosen from when it is not typed. `agent` answers to the agents this
 * computer has installed; `model` answers to the models the chosen agent offers; `effort`
 * answers to the effort levels it takes. A field with no kind is typed into a box.
 */
export type ChoiceKind = "agent" | "model" | "effort";

export type TeamField = {
  /** The field's path in the document. */
  path: string;
  /** The label on the control: the field's own name, with nothing saying whose field it is. */
  label: string;
  kind: FieldKind;
  /** Set when the field is chosen from a list the host answered rather than typed. */
  choice?: ChoiceKind;
  /** Whether the schema lets this key be absent, which is what decides what an empty
   * value means: an optional field cleared loses its key, as `setField` rules. */
  optional: boolean;
  /** The lines a multi-line box shows; nothing on any other control. How many lines a sentence
   * needs is a fact about that sentence, so it is written down once here. */
  rows?: number;
  /** The sentence saying what the field is for, drawn under the control; nothing on a field that
   * needs no saying. It is written down once here because it belongs to the field, not to the
   * screen that happens to draw it. */
  description?: string;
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
 * lets the key be absent, the lines a multi-line box shows, and the sentence under the control. */
type Entry = readonly [
  key: string,
  label: string,
  kind: FieldKind,
  optional: boolean,
  rows?: number,
  description?: string,
  /** Set when the control is the host-list picker for this key rather than a typed box. */
  choice?: ChoiceKind,
];

/**
 * One block of the form: what stands over it, and the controls under it, sorted into the three
 * places the panel puts them. The team's and the lead's blocks are headed by whose fields they are;
 * a member's block is not, because the picker named the member and the Name box below holds those
 * words again.
 */
export type FieldBlock = {
  /** The words over the block - "Team" or "Lead" - or nothing for a member's own block. */
  heading: string | null;
  /** The switches, drawn together on the block's own top row. */
  switches: readonly TeamField[];
  /** The one-line boxes, one entry per row. The controls of a row share it in a grid that folds
   * away in a narrow panel, and a row holding one control gives that control the whole width -
   * which is where a long value such as a model id gets the room it needs. */
  rows: readonly (readonly TeamField[])[];
  /** The boxes a person writes sentences into, drawn one to a row in this order. */
  sentences: readonly TeamField[];
};

/** The team's own fields. `description` is the one the schema lets be absent, so clearing it takes
 * the key out. The name holds a row to itself: it is the value the header and the roster both show,
 * and a box beside nothing would be a narrower box than the screen has room for. */
const TEAM_ROWS: readonly (readonly Entry[])[] = [[["name", "Name", "text", false]]];
const TEAM_SENTENCES: readonly Entry[] = [["description", "Description", "multiline", true, 2]];

/** The lead's fields. Its `model` and `instructions` are the ones the schema leaves out when the
 * file has nothing to say about them. The model holds a row to itself: a model id is the longest
 * value on this screen, and a narrow column cut a real one off where it could not be read. The row
 * holding the agent is where an effort joins it when the lead grows one - `leadSchema` has no
 * `effort` yet - because both say how the lead runs and neither of them is long. */
const LEAD_ROWS: readonly (readonly Entry[])[] = [
  [["name", "Name", "text", false], ["bot", "Bot", "text", false]],
  [["agent", "Agent", "text", false, undefined, undefined, "agent"]],
  [["model", "Model", "text", true, undefined, undefined, "model"]],
];
/** The lead's role prompt. The key in the file stays `instructions`, which is what the plugin's own
 * reader and the command line both use; these are the words a person at this panel reads. */
const LEAD_SENTENCES: readonly Entry[] = [["instructions", "Role prompt", "multiline", true, 6, "Read by the lead bot"]];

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
/** The one-line boxes, a row at a time. The agent and the effort share a row: both say how the host
 * runs this member and neither is long. The model holds a row alone, for the same reason the lead's
 * does - a model id is the longest value on this screen. */
const MEMBER_ROWS: readonly (readonly Entry[])[] = [
  [["name", "Name", "text", false]],
  [["agent", "Agent", "text", false, undefined, undefined, "agent"], ["effort", "Effort", "text", true, undefined, undefined, "effort"]],
  [["model", "Model", "text", true, undefined, undefined, "model"]],
];
/** The sentences of one member. The `instructions` box is that member's role prompt - the words put
 * at the top of every task the lead hands it - while the key in the file stays `instructions`. */
const MEMBER_SENTENCES: readonly Entry[] = [
  ["whenToUse", "When to use", "multiline", false, 3],
  ["notFor", "Not for", "multiline", true, 2],
  ["instructions", "Role prompt", "multiline", true, 6, "Put at the top of every task this member is given"],
];

/** The fields of one object the document holds, each read out of that object and rooted at `prefix`
 * in the document. */
function fieldsOf(
  holder: Record<string, unknown>,
  prefix: readonly string[],
  entries: readonly Entry[],
): TeamField[] {
  return entries.map(([key, label, kind, optional, rows, description, choice]) => ({
    path: [...prefix, key].join("."),
    label,
    kind,
    ...(choice === undefined ? {} : { choice }),
    optional,
    ...(rows === undefined ? {} : { rows }),
    ...(description === undefined ? {} : { description }),
    read: () => (kind === "switch" ? holder[key] !== false : textAt(holder, key)),
  }));
}

/** Every field the form draws, in the order the panel draws them: the switches on the block's top
 * row, the one-line boxes a row at a time, then the sentences. */
function blockOf(
  heading: string | null,
  holder: Record<string, unknown>,
  prefix: readonly string[],
  switches: readonly Entry[],
  rows: readonly (readonly Entry[])[],
  sentences: readonly Entry[],
): FieldBlock {
  return {
    heading,
    switches: fieldsOf(holder, prefix, switches),
    rows: rows.map((row) => fieldsOf(holder, prefix, row)),
    sentences: fieldsOf(holder, prefix, sentences),
  };
}

/** The team's own block: its name and description. */
export function teamBlock(document: Record<string, unknown>): FieldBlock {
  const team = isRecord(document["team"]) ? document["team"] : {};
  return blockOf("Team", team, ["team"], [], TEAM_ROWS, TEAM_SENTENCES);
}

/** The lead's block: the bot the lead runs as, the agent and model it runs on, and the role prompt
 * the lead bot reads. */
export function leadBlock(document: Record<string, unknown>): FieldBlock {
  const lead = isRecord(document["lead"]) ? document["lead"] : {};
  return blockOf("Lead", lead, ["lead"], [], LEAD_ROWS, LEAD_SENTENCES);
}

/** One member as the roster names it, together with the block that edits it. The panel draws the
 * picker and the editor from the same entry, so the member a person picks and the fields that appear
 * under it cannot describe two different members. */
export type MemberEntry = {
  /** The picker's label for this member, and the words the list of changes puts in front of its
   *  fields: the member's own name as the file spells it, or its place in the file when the file
   *  leaves it unnamed. The editor itself carries no heading, because the picker already said which
   *  member is meant and the Name box below holds the same words again. */
  heading: string;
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
      enabled: member["enabled"] !== false,
      block: blockOf(null, member, ["members", String(index)], MEMBER_SWITCHES, MEMBER_ROWS, MEMBER_SENTENCES),
    };
  });
}

/** Every field of one document, in the order the panel draws them: the team's, then the lead's, then
 * each member's. This is what a caller that only needs to name a field asks for. */
export function fieldsFor(document: Record<string, unknown>): readonly TeamField[] {
  const members = memberEntries(document).flatMap((entry) => [
    ...entry.block.switches,
    ...entry.block.rows.flat(),
    ...entry.block.sentences,
  ]);
  const team = teamBlock(document);
  const lead = leadBlock(document);
  return [
    ...team.switches,
    ...team.rows.flat(),
    ...team.sentences,
    ...lead.switches,
    ...lead.rows.flat(),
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
export function holderFor(document: Record<string, unknown>, path: string): Record<string, unknown> | null {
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
 * The words one change is listed under. A control's label names only the field, because whatever
 * stands over it on the screen says whose it is - the heading of the team's or the lead's group, or
 * the member the picker was stood on; this list has neither beside it, so the owner's name
 * goes in front and the label's own first letter follows in lower case: "Team name", "Lead bot",
 * "Verifier when to use".
 */
function changeLabel(owner: string, label: string): string {
  return `${owner} ${label.slice(0, 1).toLowerCase()}${label.slice(1)}`;
}

/** The fields of one block, in the order the panel draws them. */
function blockFields(block: FieldBlock): readonly TeamField[] {
  return [...block.switches, ...block.rows.flat(), ...block.sentences];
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
  const compare = (owner: string, before: FieldBlock | undefined, after: FieldBlock): void => {
    blockFields(after).forEach((field, at) => {
      const value = field.read(draft);
      const was = before === undefined ? undefined : blockFields(before)[at]?.read(file);
      if (was !== value) changes.push({ label: changeLabel(owner, field.label), value: describeValue(value as string | boolean) });
    });
  };
  compare("Team", beforeTeam, afterTeam);
  compare("Lead", beforeLead, afterLead);
  const kept = new Set<number>();
  afterMembers.forEach((entry, index) => {
    const was = origin[index] ?? null;
    if (was === null) {
      changes.push({ label: entry.heading, value: "added" });
      return;
    }
    kept.add(was);
    compare(entry.heading, beforeMembers[was]?.block, entry.block);
  });
  beforeMembers.forEach((entry, index) => {
    if (!kept.has(index)) changes.push({ label: entry.heading, value: "removed" });
  });
  return changes;
}

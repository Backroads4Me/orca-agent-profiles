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
// field it is: the "Name" box of one member is that member's name, which is why a member's block
// carries no heading of its own - the member the picker names already said which one is meant,
// and the Name box holds those words again. The lead's group has no Name box at all: the shipped
// preset names the lead nothing, and the bot the owner binds is who the lead is. Where a list has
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
import { nameKey } from "../shared/slots.ts";

/** What a control is: a one-line box, a multi-line box, or a switch. */
export type FieldKind = "text" | "multiline" | "switch";

/**
 * What a field is chosen from when it is not typed. `agent` answers to the agents this
 * computer has installed; `model` answers to the models the chosen agent offers; `effort`
 * answers to the effort levels it takes; `bot` answers to the bots this Orca install has,
 * where the words on the choice are the bot's name and the value it writes is the bot's id.
 * A field with no kind is typed into a box.
 */
export type ChoiceKind = "agent" | "model" | "effort" | "bot";

export type TeamField = {
  /** The field's path in the document. */
  path: string;
  /** The label on the control: the field's own name, with nothing saying whose field it is. */
  label: string;
  kind: FieldKind;
  /** Set when the field is chosen from a list the host answered rather than typed. */
  choice?: ChoiceKind;
  /** Set on a field the block draws inside a nested object. It names that object to the list of
   *  changes, which has nothing above it; the screen needs nothing, because the section the field
   *  sits in says where it is. */
  group?: string;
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
  /** The word naming the object a nested field sits in. Only the list of changes reads it: the
   *  section above the control already says where the field is, and the list has no such word
   *  beside it, where "agent" alone would name two fields of one member at once. */
  group?: string,
  /** The switch value when the file does not carry the key. */
  defaultWhenAbsent?: boolean,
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
  /** The closed sections below the block, one per object the entry nests. Orca keeps a closed
   *  section's contents out of the tree, so a field inside one is on the screen only after
   *  somebody opens it; the list of changes holds them whatever the section's state, because an
   *  edit is a fact about the draft and not about what is drawn. */
  sections: readonly FieldSection[];
};

/** One closed section of a block: the words on its handle, and the fields it holds. */
export type FieldSection = {
  title: string;
  /** The one line saying what the fields inside are for, drawn on the section's own handle so a
   *  person decides whether to open it without opening it. */
  description?: string;
  /** The block of fields the section holds. */
  block: FieldBlock;
  /** The document path of the object the section edits - `members.0.fallback` - which is what
   *  tells one member's open section from another's. */
  path: string;
};

/** The team's own fields. `description` is the one the schema lets be absent, so clearing it takes
 * the key out. The name holds a row to itself: it is the value the header and the roster both show,
 * and a box beside nothing would be a narrower box than the screen has room for. */
const TEAM_ROWS: readonly (readonly Entry[])[] = [[["name", "Name", "text", false]]];
const TEAM_SENTENCES: readonly Entry[] = [["description", "Description", "multiline", true, 2]];

/**
/**
 * The lead's fields. There is no Name control: the shipped preset names the lead nothing, and the
 * bot the owner binds is who the lead is, so a name is nothing the panel asks for. A file that
 * already carries `lead.name` keeps it untouched, because the form moves only the fields it draws.
 * The Bot control lists the owner's Orca bots by name and writes the chosen bot's id, because the
 * id is what ties the file to the bot's folder. A team made from the preset carries no bot, so
 * that picker starts with nothing chosen and shows its placeholder until one is picked. The lead
 * has no agent of its own: Orca runs a bot on the agent in the bot's own `bot.json`, and the
 * bot's settings choose its model and effort, so the form draws no Agent picker for the lead and
 * a file that carries `lead.agent` keeps it untouched. `instructions` is the one the schema
 * leaves out when the file has nothing to say about it.
 */
const LEAD_ROWS: readonly (readonly Entry[])[] = [
  [["bot", "Bot", "text", true, undefined, undefined, "bot"]],
];
/** The lead's role prompt. The key in the file stays `instructions`, which is what the plugin's own
 * reader and the command line both use; these are the words a person at this panel reads. */
const LEAD_SENTENCES: readonly Entry[] = [["instructions", "Role prompt", "multiline", true, 6, "Read by the lead bot"]];

/** The member fields, in the order a person reads one member. A member
 * cannot be written without its name, its whenToUse, its agent and its writes; the rest the
 * schema leaves out when the file has nothing to say. What a member is for and what it is not for
 * are sentences, so both are boxes a person writes several lines into. An absent `enabled` means
 * on, while an absent `pinned` means off; each switch shows the schema's answer for its own key. */
const MEMBER_SWITCHES: readonly Entry[] = [
  ["enabled", "Enabled", "switch", false],
  ["pinned", "Pinned", "switch", true, undefined, undefined, undefined, undefined, false],
  ["writes", "Can write files", "switch", false],
];
/** The one-line boxes, a row at a time. The agent and the effort share a row: both say how the host
 * runs this member and neither is long. The model holds a row alone: a model id is the longest value
 * on this screen. */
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

/** The run a member falls back to, read and written under that member's `fallback` key. The same
 * four answers about a host the member's own block carries, so they keep the same controls and the
 * same layout: the agent and its effort share a row and the model takes the width to itself. The
 * schema needs `when` to say something, because it is the sentence that tells the lead when this
 * run takes over, so it is a sentence box with the member's own sentences. */
const FALLBACK_ROWS: readonly (readonly Entry[])[] = [
  [["agent", "Agent", "text", false, undefined, undefined, "agent", "fallback"], ["effort", "Effort", "text", true, undefined, undefined, "effort", "fallback"]],
  [["model", "Model", "text", true, undefined, undefined, "model", "fallback"]],
];
const FALLBACK_SENTENCES: readonly Entry[] = [
  ["when", "When", "multiline", false, 2, "When the lead should run this member on this other agent instead", undefined, "fallback"],
];

/** The objects a member's block edits in a closed section of their own: the member's key that
 * holds the object, the words on the section's handle, and the fields drawn under it. A section
 * carries what the schema declares for one member; the team-level `fallbacks` list is drawn by
 * `fallbackEntries` instead, because each of its entries names the members it covers. */
const MEMBER_SECTIONS: readonly {
  key: string;
  title: string;
  description: string;
  rows: readonly (readonly Entry[])[];
  sentences: readonly Entry[];
}[] = [
  {
    key: "fallback",
    title: "Fallback",
    description: "the other agent, model and effort to run this member on, and when the lead should reach for them",
    rows: FALLBACK_ROWS,
    sentences: FALLBACK_SENTENCES,
  },
];

/** The sections by the member key they edit, which is the third part of such a field's path. */
const MEMBER_SECTION_BY_KEY: Readonly<Record<string, (typeof MEMBER_SECTIONS)[number]>> = Object.fromEntries(
  MEMBER_SECTIONS.map((section) => [section.key, section]),
);

/** Every key one section holds, in the order its entries list them. */
function sectionKeys(section: (typeof MEMBER_SECTIONS)[number]): readonly string[] {
  return [...section.rows.flat(), ...section.sentences].map(([key]) => key);
}

/** The fields of one object the document holds, each read out of that object and rooted at `prefix`
 * in the document. */
function fieldsOf(
  holder: Record<string, unknown>,
  prefix: readonly string[],
  entries: readonly Entry[],
): TeamField[] {
  return entries.map(([key, label, kind, optional, rows, description, choice, group, defaultWhenAbsent]) => ({
    path: [...prefix, key].join("."),
    label,
    kind,
    ...(choice === undefined ? {} : { choice }),
    ...(group === undefined ? {} : { group }),
    optional,
    ...(rows === undefined ? {} : { rows }),
    ...(description === undefined ? {} : { description }),
    read: () => {
      if (kind !== "switch") return textAt(holder, key);
      if (holder[key] === undefined) return defaultWhenAbsent ?? true;
      return holder[key] !== false;
    },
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
  /** The closed sections below the sentences, empty for every block that nests nothing. */
  sections: readonly FieldSection[] = [],
): FieldBlock {
  return {
    heading,
    switches: fieldsOf(holder, prefix, switches),
    rows: rows.map((row) => fieldsOf(holder, prefix, row)),
    sentences: fieldsOf(holder, prefix, sentences),
    sections,
  };
}

/** The object one member holds under `key`, or an empty one where the file holds no such object.
 * Reading the section of a member that has no fallback shows every field of it blank, which is the
 * file's own silence; putting the object in the file is `applyEdit`'s, and only a value does that. */
function nestedHolder(holder: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = holder[key];
  return isRecord(value) ? value : {};
}

/** The closed sections of one member: each edits the object the member holds under its key, read
 * out of that object and rooted below the member in the document. */
function sectionsOf(member: Record<string, unknown>, prefix: readonly string[]): FieldSection[] {
  return MEMBER_SECTIONS.map((section) => {
    const at = [...prefix, section.key];
    return {
      title: section.title,
      description: section.description,
      block: blockOf(null, nestedHolder(member, section.key), at, [], section.rows, section.sentences),
      path: at.join("."),
    };
  });
}

/** The team's own block: its name and description. */
export function teamBlock(document: Record<string, unknown>): FieldBlock {
  const team = isRecord(document["team"]) ? document["team"] : {};
  return blockOf("Team", team, ["team"], [], TEAM_ROWS, TEAM_SENTENCES);
}

/** The lead's block: the bot the lead runs as, and its role prompt. */
export function leadBlock(document: Record<string, unknown>): FieldBlock {
  const lead = isRecord(document["lead"]) ? document["lead"] : {};
  return blockOf("Lead", lead, ["lead"], [], LEAD_ROWS, LEAD_SENTENCES);
}

/** One entry of the team-level `fallbacks` list: the run a group of members falls back to. The
 * same agent, model and effort controls a member's own fallback carries, in the same layout. The
 * members it covers are not a box: `fallbackCovers` lists them and `setFallbackCover` changes
 * them, one member at a time, so a name is only ever one the roster holds or one the file holds. */
const TEAM_FALLBACK_ROWS: readonly (readonly Entry[])[] = [
  [["agent", "Agent", "text", false, undefined, undefined, "agent"], ["effort", "Effort", "text", true, undefined, undefined, "effort"]],
  [["model", "Model", "text", true, undefined, undefined, "model"]],
];
const TEAM_FALLBACK_SENTENCES: readonly Entry[] = [
  ["when", "When", "multiline", false, 2, "When the lead should run the members ticked above on this other agent instead"],
];

/** The file's team-level fallback list, which may be absent or hold entries that are not objects. */
function fallbackList(document: Record<string, unknown>): readonly Record<string, unknown>[] {
  const fallbacks = document["fallbacks"];
  if (!Array.isArray(fallbacks)) return [];
  return fallbacks.map((entry) => (isRecord(entry) ? entry : {}));
}

/** One team-level fallback, numbered from 1 in the file's own order, with the block that edits it. */
export type FallbackEntry = {
  heading: string;
  block: FieldBlock;
};

export function fallbackEntries(document: Record<string, unknown>): readonly FallbackEntry[] {
  return fallbackList(document).map((entry, index) => ({
    heading: `Fallback ${String(index + 1)}`,
    block: blockOf(null, entry, ["fallbacks", String(index)], [], TEAM_FALLBACK_ROWS, TEAM_FALLBACK_SENTENCES),
  }));
}

/** One name a team-level fallback can cover, and whether it does. */
export type FallbackCover = {
  name: string;
  covered: boolean;
  /** Set on a name the fallback holds that no member of the draft carries, so it can be unticked. */
  unknown?: true;
};

/** The names one team-level fallback's `for` holds. */
function coveredNames(entry: Record<string, unknown>): string[] {
  const names = entry["for"];
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
}

/**
 * Every member of the draft, in the roster's order, with whether the fallback at `index` covers
 * it; then every name the fallback holds that no member carries. Names are compared the way the
 * validator compares them, trimmed and ignoring case.
 */
export function fallbackCovers(document: Record<string, unknown>, index: number): readonly FallbackCover[] {
  const entry = fallbackList(document)[index];
  if (entry === undefined) return [];
  const held = coveredNames(entry);
  const heldKeys = new Set(held.map((name) => nameKey(name)));
  const memberKeys = new Set<string | undefined>();
  const covers: FallbackCover[] = [];
  for (const member of memberList(document)) {
    const name = textAt(member, "name");
    const key = nameKey(name);
    if (key === undefined || memberKeys.has(key)) continue;
    memberKeys.add(key);
    covers.push({ name, covered: heldKeys.has(key) });
  }
  for (const name of held) {
    if (!memberKeys.has(nameKey(name))) covers.push({ name, covered: true, unknown: true });
  }
  return covers;
}

/** Put one name into the `for` of the fallback at `index`, or take it out. */
export function setFallbackCover(document: Record<string, unknown>, index: number, name: string, covered: boolean): boolean {
  const fallbacks = document["fallbacks"];
  if (!Array.isArray(fallbacks)) return false;
  const entry: unknown = fallbacks[index];
  if (!isRecord(entry)) return false;
  const key = nameKey(name);
  if (key === undefined) return false;
  const held = coveredNames(entry);
  const has = held.some((each) => nameKey(each) === key);
  if (has === covered) return false;
  entry["for"] = covered ? [...held, name.trim()] : held.filter((each) => nameKey(each) !== key);
  return true;
}

/** Put a new team-level fallback on the end of the list, starting the list when the file has none.
 *  It covers nobody and names no agent or when, which the schema refuses until they are filled in. */
export function appendFallback(document: Record<string, unknown>): number | null {
  const held = document["fallbacks"];
  if (held !== undefined && !Array.isArray(held)) return null;
  const fallbacks: unknown[] = Array.isArray(held) ? held : [];
  document["fallbacks"] = fallbacks;
  return fallbacks.push({ for: [], agent: "", when: "" }) - 1;
}

/** Take the team-level fallback at `index` out, and the list with it when it was the last. */
export function deleteFallback(document: Record<string, unknown>, index: number): boolean {
  const fallbacks = document["fallbacks"];
  if (!Array.isArray(fallbacks) || !Number.isInteger(index) || index < 0 || index >= fallbacks.length) return false;
  fallbacks.splice(index, 1);
  if (fallbacks.length === 0) delete document["fallbacks"];
  return true;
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
      block: blockOf(
        null,
        member,
        ["members", String(index)],
        MEMBER_SWITCHES,
        MEMBER_ROWS,
        MEMBER_SENTENCES,
        sectionsOf(member, ["members", String(index)]),
      ),
    };
  });
}

/** Every field of one document, in the order the panel draws them: the team's, then the lead's, then
 * each member's. This is what a caller that only needs to name a field asks for. */
export function fieldsFor(document: Record<string, unknown>): readonly TeamField[] {
  const members = memberEntries(document).flatMap((entry) => blockFields(entry.block));
  const team = teamBlock(document);
  const lead = leadBlock(document);
  const fallbacks = fallbackEntries(document).flatMap((entry) => blockFields(entry.block));
  return [...blockFields(team), ...blockFields(lead), ...members, ...fallbacks];
}

/** One of the panel's own lists at the position a validator path names, or nothing when it names none. */
function entryAt<T>(entries: readonly T[], segment: string | undefined): T | undefined {
  return segment !== undefined && /^\d+$/.test(segment) ? entries[Number(segment)] : undefined;
}

/**
 * The words one validator path is read by on this screen: whose field it is, then the label the
 * control itself carries - "Verifier fallback: Agent", "Engineer: Model". The heading and the label
 * are the ones the form draws, so a line about a problem can only name a field a person can see and
 * fill in, and never the validator's own dotted path. A path this form holds no control for comes
 * back as the validator wrote it, because this screen invents no field names of its own.
 */
export function fieldWords(document: Record<string, unknown>, path: string): string {
  const field = fieldsFor(document).find((entry) => entry.path === path);
  if (field === undefined) return path;
  const parts = path.split(".");
  const whose = parts[0] === "members"
    ? entryAt(memberEntries(document), parts[1])?.heading
    : parts[0] === "fallbacks"
      ? entryAt(fallbackEntries(document), parts[1])?.heading
      : undefined;
  if (whose === undefined) return path;
  return `${whose}${field.group === undefined ? "" : ` ${field.group}`}: ${field.label}`;
}

/**
 * The object one field's path names inside the document, or nothing when the file holds
 * no such object. A path the file cannot answer is left alone rather than built: an
 * invented container would be a key nobody declared, and the shape rules would refuse
 * the file for it.
 */
/** The member one path's position names, or nothing when the file holds no member there. */
function memberAt(document: Record<string, unknown>, position: string | undefined): Record<string, unknown> | null {
  const at = Number(position);
  const members = document["members"];
  if (!Number.isInteger(at) || at < 0 || !Array.isArray(members)) return null;
  const member = members[at];
  return isRecord(member) ? member : null;
}

/** Whether a value a nested object holds says nothing: the key being gone, or text with no words. */
function holdsNothing(value: unknown): boolean {
  return value === undefined || value === "";
}

export function holderFor(document: Record<string, unknown>, path: string): Record<string, unknown> | null {
  const parts = path.split(".");
  const [root, middle] = parts;
  if (root === "members") {
    const member = memberAt(document, middle);
    if (member === null) return null;
    if (parts.length === 3) return member;
    // A field of one member's nested object, such as `members.0.fallback.agent`: the object is the
    // file's to hold or not to hold, and a file that holds none has no such field to read.
    if (parts.length === 4) {
      const nested = member[parts[2] ?? ""];
      return isRecord(nested) ? nested : null;
    }
    return null;
  }
  if (root === "fallbacks" && parts.length === 3) {
    const entry: unknown = Array.isArray(document["fallbacks"]) ? document["fallbacks"][Number(middle)] : undefined;
    return isRecord(entry) ? entry : null;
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
 * nothing there to change. A field of a nested object such as a member's `fallback` is written
 * into that object, which arrives with the first value left in it and leaves when every key of it
 * is empty again, so a person who fills the section in and clears it again hands back the file's
 * original silence rather than an empty object.
 */
export function applyEdit(document: Record<string, unknown>, field: TeamField, value: string | boolean): void {
  const key = field.path.slice(field.path.lastIndexOf(".") + 1);
  const parts = field.path.split(".");
  // A field of one member's nested object. The object is the file's to hold or not to hold, so
  // this is the one place that decides when it appears and when it goes: the first value a person
  // leaves behind puts it there, and the last one taken out takes it with the value, which is the
  // same silence as never having had it. Clearing a field of an object the file never held has
  // nothing to clear, and writes nothing.
  if (parts.length === 4 && parts[0] === "members") {
    const member = memberAt(document, parts[1]);
    const section = parts[2] === undefined ? undefined : MEMBER_SECTION_BY_KEY[parts[2]];
    if (member === null || section === undefined) return;
    const held = member[section.key];
    const nested = isRecord(held) ? held : null;
    if (nested === null && value === "") return;
    const holder: Record<string, unknown> = nested ?? {};
    if (nested === null) member[section.key] = holder;
    setField(holder, key, value, field.optional ? [] : [key]);
    if (sectionKeys(section).every((each) => holdsNothing(holder[each]))) delete member[section.key];
    return;
  }
  const holder = holderFor(document, field.path);
  if (holder === null) return;
  setField(holder, key, value, field.optional ? [] : [key]);
}

/**
 * Take the object one nested field's section edits out of a parsed document.
 *
 * This is what the "None" of a nested field's agent picker means. The schema needs that object to
 * name both an agent and a sentence, so an agent taken out of it leaves nothing a save could write:
 * the choice that clears the agent has to take the object with it, and the member ends holding no
 * `fallback` at all rather than one the rules refuse. A member that holds no such object has
 * nothing to take out, and this reports that, which is what keeps the choice from putting an empty
 * key on a member that never had one.
 */
export function dropSection(document: Record<string, unknown>, field: TeamField): boolean {
  const parts = field.path.split(".");
  if (parts.length !== 4 || parts[0] !== "members") return false;
  const member = memberAt(document, parts[1]);
  const section = parts[2] === undefined ? undefined : MEMBER_SECTION_BY_KEY[parts[2]];
  if (member === null || section === undefined || !isRecord(member[section.key])) return false;
  delete member[section.key];
  return true;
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
function changeLabel(owner: string, field: TeamField): string {
  // A field inside a nested object is named by that object first: the section above the control
  // says where it sits, and this list has no such word beside it, where two "agent" entries of one
  // member would be indistinguishable.
  const words = field.group === undefined ? field.label : `${field.group} ${field.label.toLowerCase()}`;
  return `${owner} ${words.slice(0, 1).toLowerCase()}${words.slice(1)}`;
}

/** The fields of one block, in the order the panel draws them. */
function blockFields(block: FieldBlock): readonly TeamField[] {
  return [
    ...block.switches,
    ...block.rows.flat(),
    ...block.sentences,
    // A section's fields belong to the block as much as a row's do: an edit inside a closed
    // section is still held by the draft, and still has to be listed.
    ...block.sections.flatMap((section) => blockFields(section.block)),
  ];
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
      if (was !== value) changes.push({ label: changeLabel(owner, field), value: describeValue(value as string | boolean) });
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
  // Team-level fallbacks have no identity but their place, so they are compared place by place.
  const beforeFallbacks = fallbackEntries(file);
  const afterFallbacks = fallbackEntries(draft);
  const beforeLists = fallbackList(file);
  const afterLists = fallbackList(draft);
  afterFallbacks.forEach((entry, index) => {
    const was = beforeFallbacks[index];
    if (was === undefined) {
      changes.push({ label: entry.heading, value: "added" });
      return;
    }
    const covers = coveredNames(afterLists[index] ?? {}).join(", ");
    if (coveredNames(beforeLists[index] ?? {}).join(", ") !== covers) {
      changes.push({ label: `${entry.heading} for`, value: covers === "" ? "(nobody)" : covers });
    }
    compare(entry.heading, was.block, entry.block);
  });
  beforeFallbacks.slice(afterFallbacks.length).forEach((entry) => changes.push({ label: entry.heading, value: "removed" }));
  return changes;
}

// The one place a proposed change to a team file is computed.
//
// A caller never sends a whole file. It sends a named target and a change, and the worker
// applies that change to the document it just read from disk. A renderer that built the next
// file itself would need the schema to know which keys exist, which is the second schema the
// plan forbids; a caller that sent whole bytes would have a save that silently dropped
// whatever it had not loaded into a form. So the change is data, it is applied here, and it
// is applied to the file's own parsed object rather than to the validator's output, so a save
// that changes one field leaves every other key and its order exactly as the person wrote it.
//
// Nothing here touches the filesystem or the validator: this module says what the next
// document would be, and `src/worker/save-team.ts` refuses it or writes it.
// The names and the refusals are shared with the command line, whose write verbs apply the
// same rules through `locateMember` and `setField`.

import { nameKey } from "./slots.ts";
import type { TeamFile } from "./schema.ts";

/** What a field may be set to: text, a switch, or a list of relative folder paths. */
export type ProposalValue = string | boolean | readonly string[];

/** Which member a change means: by position when one is given, by name otherwise. */
export type MemberSelector = { name?: string; index?: number };

/** The member keys, in the order the schema declares them, that a new member is written with. */
export const MEMBER_KEY_ORDER = [
  "name",
  "whenToUse",
  "notFor",
  "agent",
  "model",
  "effort",
  "instructions",
  "writes",
  "folders",
  "selection",
  "enabled",
  "pinned",
  "icon",
  "color",
] as const;

/**
 * The member fields a change may set.
 *
 * The list is the schema's own member keys minus `fallback`, which is an object a form does
 * not edit as one value. A field outside it is refused by name rather than passed through:
 * the strict schema would refuse the written file anyway, and refusing the request says so
 * at the field the caller named instead of at the file the caller never sent.
 */
export const MEMBER_FIELDS = MEMBER_KEY_ORDER;

/** The lead fields a change may set. A lead has no `whenToUse` and no `writes` (brief 39-40). */
export const LEAD_FIELDS = [
  "name",
  "bot",
  "agent",
  "instructions",
  "dispatchSkill",
  "icon",
  "color",
] as const;

/** The team fields a change may set. */
export const TEAM_FIELDS = ["name", "description"] as const;

/** A member cannot be written without these, so clearing one is refused rather than blanked. */
export const REQUIRED_MEMBER_FIELDS = ["name", "whenToUse", "agent", "writes"] as const;

/** The same for the lead. */
export const REQUIRED_LEAD_FIELDS = ["name", "bot", "agent"] as const;

/** Why an edit stopped before a proposal existed. Each is a different caller error. */
export const EDIT_REFUSALS = [
  "no members",
  "member index out of range",
  "no member name given",
  "no member of that name",
  "several members hold that name",
  "member add names no field",
  "member add is missing a required field",
  "member add names no member",
  "member remove leaves no member",
  "change names nothing",
  "unknown field",
  "value of the wrong kind",
] as const;

export type EditRefusal = (typeof EDIT_REFUSALS)[number];

/** One field change on one member. */
export type MemberEdit =
  | { kind: "member field"; member: MemberSelector; field: string; value: ProposalValue }
  | { kind: "member enabled"; member: MemberSelector; enabled: boolean }
  | { kind: "member add"; member: Record<string, ProposalValue> }
  | { kind: "member remove"; member: MemberSelector };

/** One field change on the lead, or on the team itself. */
export type LeadEdit = { kind: "lead field"; field: string; value: ProposalValue };
export type TeamEdit = { kind: "team field"; field: string; value: string };

/** Any change a caller may send. A change is a list, so one save carries a coherent set. */
export type TeamChange = readonly (MemberEdit | LeadEdit | TeamEdit)[];

/** The proposal one change produced, or the reason no proposal exists yet. */
export type Proposal =
  | { ok: true; proposed: Record<string, unknown>; summary: string }
  | { ok: false; refusal: EditRefusal; reason: string };

/** The object a value must be read off, or an empty one when it is not an object at all. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * The member a change means.
 *
 * Names are compared trimmed and case-folded (`nameKey`), because that is how the validator
 * compares them and a difference in case is not a different member. Two members holding the
 * name is refused rather than guessed at: the validator already treats a duplicate name as a
 * broken file, and picking one of two indistinguishable members by position would be a coin
 * toss on which one the lead loses.
 */
/**
 * What a caller needs in order to say why a member was not found, in its own words:
 * the name and the position as they were given, how many members there are, the names
 * the team holds, and the positions that hold the ambiguous one. The `reason` above is
 * the worker's sentence; a surface with pinned wording composes its own from this.
 */
export type MemberLocateDetail = {
  name: string;
  index?: number;
  count: number;
  names: readonly string[];
  indexes?: readonly number[];
};

export function locateMember(
  members: readonly unknown[],
  selector: MemberSelector,
): { at: number } | { refusal: EditRefusal; reason: string; detail: MemberLocateDetail } {
  const names = members.map((member) => String(asRecord(member)["name"] ?? ""));
  if (selector.index !== undefined) {
    const detail: MemberLocateDetail = { name: selector.name ?? "", index: selector.index, count: members.length, names };
    if (!Number.isInteger(selector.index) || selector.index < 0 || selector.index >= members.length) {
      return {
        refusal: "member index out of range",
        reason: `there is no member at index ${String(selector.index)}; the team holds ${String(members.length)}`,
        detail,
      };
    }
    return { at: selector.index };
  }
  const key = nameKey(selector.name ?? "");
  if (key === undefined) {
    return {
      refusal: "no member name given",
      reason: "the change names no member to change",
      detail: { name: selector.name ?? "", count: members.length, names },
    };
  }
  const hits: number[] = [];
  members.forEach((member, at) => {
    if (nameKey(asRecord(member)["name"]) === key) hits.push(at);
  });
  if (hits.length === 1) return { at: hits[0] ?? -1 };
  if (hits.length === 0) {
    return {
      refusal: "no member of that name",
      reason: `no member is named ${JSON.stringify(selector.name ?? "")}; the team holds: ${names.length === 0 ? "(none)" : names.join(", ")}`,
      detail: { name: selector.name ?? "", count: members.length, names },
    };
  }
  return {
    refusal: "several members hold that name",
    reason: `${JSON.stringify(selector.name ?? "")} is held by ${String(hits.length)} members (indexes ${hits.join(", ")}); name the member by index`,
    detail: { name: selector.name ?? "", count: members.length, names, indexes: hits },
  };
}

/**
 * Set one field of one object, in place.
 *
 * Naming an optional field with an empty value removes the key rather than writing `""`: an
 * absent `model` means "the agent's own default", where an empty one is a model called
 * nothing. `enabled` has the one rule both the panel's switch and the command line's
 * `member enable|disable` go through, because two implementations of "enabled" could drift
 * into disagreeing about it.
 */
export function setField(
  target: Record<string, unknown>,
  name: string,
  value: ProposalValue,
  required: readonly string[],
): void {
  if (name === "enabled") {
    if (value === false) target["enabled"] = false;
    else delete target["enabled"];
    return;
  }
  // `pinned` is the mirror of `enabled`: absent means false, so only `true` is written.
  if (name === "pinned") {
    if (value === true) target["pinned"] = true;
    else delete target["pinned"];
    return;
  }
  if (isEmptyValue(value) && !required.includes(name)) {
    delete target[name];
    return;
  }
  target[name] = Array.isArray(value) ? [...value] : value;
}

/** Whether a value says nothing: the blank text and the empty list that mean "no value". */
function isEmptyValue(value: ProposalValue): boolean {
  if (typeof value === "string") return value === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Whether a value is of a kind a team file field can hold. */
function valueProblem(field: string, value: ProposalValue): string | undefined {
  if (typeof value === "boolean") return undefined;
  if (typeof value === "string") return undefined;
  if (Array.isArray(value)) {
    return value.every((entry) => typeof entry === "string")
      ? undefined
      : `${field} is a list of paths, so every entry has to be a path`;
  }
  return `${field} was given a value of a kind a team file cannot hold`;
}

/**
 * Apply one change to the file's own parsed object.
 *
 * The edits run in the order they were sent, so a change that adds a member and then sets a
 * field on it reads as the caller wrote it. The object is the caller's, mutated in place, and
 * nothing is validated here: the caller's proposal is judged whole by `validateTeam` at the
 * save gate, which is what keeps one set of rules over it.
 */
export function applyChange(
  source: Record<string, unknown>,
  team: TeamFile,
  change: TeamChange,
): Proposal {
  const rawMembers = source["members"];
  if (!Array.isArray(rawMembers)) return { ok: false, refusal: "no members", reason: "the team holds no members to change" };

  const summary: string[] = [];
  for (const edit of change) {
    if (edit.kind === "team field") {
      if (!TEAM_FIELDS.includes(edit.field as (typeof TEAM_FIELDS)[number])) {
        return { ok: false, refusal: "unknown field", reason: `a team has no ${edit.field} to change; it has ${TEAM_FIELDS.join(", ")}` };
      }
      const problem = valueProblem(`team.${edit.field}`, edit.value);
      if (problem !== undefined) return { ok: false, refusal: "value of the wrong kind", reason: problem };
      source["team"] = { ...asRecord(source["team"]), [edit.field]: edit.value };
      summary.push(`set team ${edit.field}`);
      continue;
    }

    if (edit.kind === "lead field") {
      if (!LEAD_FIELDS.includes(edit.field as (typeof LEAD_FIELDS)[number])) {
        return { ok: false, refusal: "unknown field", reason: `a lead has no ${edit.field} to change; it has ${LEAD_FIELDS.join(", ")}` };
      }
      const problem = valueProblem(`lead.${edit.field}`, edit.value);
      if (problem !== undefined) return { ok: false, refusal: "value of the wrong kind", reason: problem };
      source["lead"] = { ...asRecord(source["lead"]), [edit.field]: edit.value };
      summary.push(`set lead ${edit.field}`);
      continue;
    }

    if (edit.kind === "member add") {
      const name = String(edit.member["name"] ?? "");
      if (nameKey(name) === undefined) {
        return { ok: false, refusal: "member add names no member", reason: "adding a member names it" };
      }
      for (const required of ["whenToUse", "agent", "writes"] as const) {
        if (edit.member[required] === undefined) {
          return {
            ok: false,
            refusal: "member add is missing a required field",
            reason: `adding a member needs ${required}`,
          };
        }
      }
      const member: Record<string, unknown> = {};
      for (const key of MEMBER_KEY_ORDER) {
        if (key === "name") member["name"] = name;
        else if (edit.member[key] !== undefined) {
          const problem = valueProblem(`members.${name}.${key}`, edit.member[key] as ProposalValue);
          if (problem !== undefined) return { ok: false, refusal: "value of the wrong kind", reason: problem };
          member[key] = Array.isArray(edit.member[key]) ? [...(edit.member[key] as readonly string[])] : edit.member[key];
        }
      }
      rawMembers.push(member);
      summary.push(`added member ${name}`);
      continue;
    }

    const found = locateMember(rawMembers, edit.member);
    if ("refusal" in found) return { ok: false, ...found };

    if (edit.kind === "member remove") {
      if (rawMembers.length <= 1) {
        return { ok: false, refusal: "member remove leaves no member", reason: "a team needs a member, so the last one cannot be removed" };
      }
      const removed = rawMembers.splice(found.at, 1);
      const label = String(asRecord(removed[0])["name"] ?? found.at);
      summary.push(`removed member ${label}`);
      continue;
    }

    const member = asRecord(rawMembers[found.at]);
    const label = String(member["name"] ?? found.at);
    if (edit.kind === "member enabled") {
      setField(member, "enabled", edit.enabled, REQUIRED_MEMBER_FIELDS);
      summary.push(`${edit.enabled ? "enabled" : "disabled"} member ${label}`);
      continue;
    }

    if (!MEMBER_FIELDS.includes(edit.field as (typeof MEMBER_FIELDS)[number])) {
      return {
        ok: false,
        refusal: "unknown field",
        reason: `a member has no ${edit.field} to change; it has ${MEMBER_FIELDS.join(", ")}`,
      };
    }
    const problem = valueProblem(`members.${label}.${edit.field}`, edit.value);
    if (problem !== undefined) return { ok: false, refusal: "value of the wrong kind", reason: problem };
    setField(member, edit.field, edit.value, REQUIRED_MEMBER_FIELDS);
    summary.push(`set ${edit.field} on member ${label}`);
  }

  if (summary.length === 0) return { ok: false, refusal: "change names nothing", reason: "the change names no field to change" };
  return { ok: true, proposed: source, summary: `${summary.join(", ")} in a team of ${String(team.members.length)}` };
}

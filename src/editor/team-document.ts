// The document the team viewer reads: one team, exactly as its file holds it.
//
// `decodeTeam` is `JSON.parse` and nothing else. What the viewer prints is what the author wrote, so
// it never takes zod's parsed output in its place: that output would add whatever default the schema
// grows next, and a viewer that printed a default would be describing a key the file does not hold -
// one the person would then ask their agent to change. Validation is a separate call
// (`validateTeam`), which is what lets a broken team open and show its problems by path instead of
// going blank.
//
// A document that cannot be read is a refusal, and the refusal names the key. The alternative, an
// empty team, is a viewer saying "no members" about a file it never read.
//
// Browser-safe: it imports no runtime code.

import type { EditorContent } from "orca/frame";
import type { TeamFile } from "../shared/schema.ts";

/** The keys the viewer draws; without them there is nothing on the page but a reason. */
const REQUIRED_OBJECT_FIELDS = ["team", "lead"] as const;

/** A document the editor will not open. Nothing is written, and the file on disk is untouched. */
export class UnrepresentableDocument extends Error {
  constructor(reason: string) {
    super(`this is not a team file: ${reason}`);
    this.name = "UnrepresentableDocument";
  }
}

function reasonFor(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


/** The open document as a team. Throws `UnrepresentableDocument` rather than answering empty. */
export function decodeTeam(content: EditorContent): TeamFile {
  if (content.kind !== "text") throw new UnrepresentableDocument("a team file is text");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.text);
  } catch (error) {
    throw new UnrepresentableDocument(`it is not valid JSON (${reasonFor(error)})`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UnrepresentableDocument("the top level is not an object");
  }
  const record = parsed as Record<string, unknown>;
  for (const field of REQUIRED_OBJECT_FIELDS) {
    const value = record[field];
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new UnrepresentableDocument(`${field} is missing or is not an object`);
    }
  }
  if (!Array.isArray(record.members)) throw new UnrepresentableDocument("members is missing or is not an array");
  for (const [index, member] of record.members.entries()) {
    if (member === null || typeof member !== "object" || Array.isArray(member)) {
      throw new UnrepresentableDocument(`members.${index} is not an object`);
    }
  }
  // The author's object, key order and all: the page prints what the file holds, not what a schema
  // would fill in for it.
  return parsed as TeamFile;
}

// Evaluates the admin-editable conditions used by visibility, compatibility and recommendation rules.
import type { Condition, ConditionList } from "./types";

export type Ctx = Record<string, unknown>;

/** Reads "a.b" paths from the context ("choice.structure", "answers.roofType"). */
export function readField(ctx: Ctx, field: string): unknown {
  let cur: unknown = ctx;
  for (const part of field.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const norm = (v: unknown) => (typeof v === "string" ? v.toUpperCase() : v);

/** One condition. An unset field (undefined / null) passes: rules never hide options for missing answers. */
export function test(ctx: Ctx, c: Condition): boolean {
  const v = readField(ctx, c.field);
  if (v === undefined || v === null || v === "") return true;
  const a = norm(v);
  const b = c.value;
  switch (c.op) {
    case "eq": return a === norm(b);
    case "neq": return a !== norm(b);
    case "gt": return Number(a) > Number(b);
    case "gte": return Number(a) >= Number(b);
    case "lt": return Number(a) < Number(b);
    case "lte": return Number(a) <= Number(b);
    case "in": return Array.isArray(b) && b.map(norm).includes(a);
    case "nin": return Array.isArray(b) && !b.map(norm).includes(a);
    default: return false;
  }
}

/**
 * Strict variant for "when" rules (recommend / not needed / incompatible): an unset field fails,
 * so a rule only fires when the facts it is about are known.
 */
export function testKnown(ctx: Ctx, c: Condition): boolean {
  const v = readField(ctx, c.field);
  if (v === undefined || v === null || v === "") return false;
  return test(ctx, c);
}

export function all(ctx: Ctx, list: ConditionList | undefined, strict: boolean): boolean {
  if (!list || list.length === 0) return true;
  const one = strict ? testKnown : test;
  return list.every((c) => ("any" in c ? c.any.some((x) => one(ctx, x)) : one(ctx, c)));
}

/** True when the list is non-empty and every condition holds on known facts. */
export const fires = (ctx: Ctx, list: ConditionList | undefined) => !!list && list.length > 0 && all(ctx, list, true);

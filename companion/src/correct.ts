/**
 * Corrections from the GM (through Georgios Scribbler's assistant, or anyone else): a misheard name or a
 * wrong detail, fixed in every Nemesis record. The same rules as the Scribbler's: a name is replaced where
 * it stands as a whole word, in its own case or in capitals ("Alys" -> "Alice", never inside "Alyssum");
 * a detail is an exact phrase. Preview first; applying returns the records as they were, for undo.
 */

import type { Kind } from "./schema";
import { KINDS } from "./schema";
import type { NemesisStore, NRecord } from "./store";

export interface CorrectRules {
  names: Array<{ from: string; to: string }>;
  details: Array<{ before: string; after: string }>;
}

/** Ids, Foundry links, art paths and where a record came from: never touched. */
const SKIP_KEYS = new Set(["id", "actor", "journal", "art", "origin", "post", "source"]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The rules, trimmed and checked (at most 20 of each). Throws when there is nothing to do. */
export function parseRules(names: unknown, details: unknown): CorrectRules {
  const pairs = <A extends string, B extends string>(xs: unknown, a: A, b: B, limit: number) =>
    (Array.isArray(xs) ? xs : []).slice(0, 20).flatMap((x) => {
      const src = String((x as Record<string, unknown>)?.[a] ?? "").trim();
      const dst = String((x as Record<string, unknown>)?.[b] ?? "").trim();
      return src && src !== dst && src.length <= limit && dst.length <= limit ? [{ [a]: src, [b]: dst } as Record<A | B, string>] : [];
    });
  const rules = { names: pairs(names, "from", "to", 80), details: pairs(details, "before", "after", 400) };
  if (!rules.names.length && !rules.details.length) throw new Error("a correction needs a name (from, to) or a detail (before, after)");
  return rules;
}

/** The text with every rule applied, and how many replacements were made. */
export function applyRules(text: string, rules: CorrectRules): { text: string; count: number } {
  let count = 0;
  for (const { from, to } of rules.names) {
    const forms = [...new Set([from, from.toUpperCase()])].sort((x, y) => y.length - x.length).map(escapeRe);
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${forms.join("|")})(?![\\p{L}\\p{N}_])`, "gu");
    text = text.replace(re, (m) => {
      count++;
      return m === from.toUpperCase() && from !== from.toUpperCase() ? to.toUpperCase() : to;
    });
  }
  for (const { before, after } of rules.details) {
    const n = text.split(before).length - 1;
    if (n) {
      text = text.split(before).join(after);
      count += n;
    }
  }
  return { text, count };
}

export interface FieldChange {
  path: string;
  before: string;
  after: string;
}

/** A record with the rules applied to its text, and each field that changed. */
export function correctRecord(rec: NRecord, rules: CorrectRules): { record: NRecord; changes: FieldChange[] } {
  const changes: FieldChange[] = [];
  const walk = (v: unknown, path: string, key: string): unknown => {
    if (typeof v === "string") {
      const { text, count } = applyRules(v, rules);
      if (count) changes.push({ path, before: v, after: text });
      return text;
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}.${i}`, key));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SKIP_KEYS.has(k) ? x : walk(x, path ? `${path}.${k}` : k, k)]));
    }
    return v;
  };
  const record = walk(rec, "", "") as NRecord;
  // An alias that now is the name itself has nothing left to say.
  if (Array.isArray(record.aliases)) record.aliases = [...new Set(record.aliases as string[])].filter((a) => a !== record.name);
  return { record, changes };
}

export interface RecordChange {
  kind: Kind;
  id: string;
  name: string;
  changes: FieldChange[];
}

/**
 * Every record the rules change, with its changes. apply: writes them (each checked like any GM edit),
 * only those listed in `only` ("kind:id") when given, and returns the records as they were for undo.
 */
export async function correctRecords(store: NemesisStore, rules: CorrectRules, o: { apply?: boolean; only?: string[] } = {}): Promise<{ records: RecordChange[]; undo: Array<{ kind: Kind; record: NRecord }> }> {
  const records: RecordChange[] = [];
  const writes: Array<{ kind: Kind; record: NRecord }> = [];
  const undo: Array<{ kind: Kind; record: NRecord }> = [];
  for (const kind of KINDS) {
    for (const rec of store.list(kind)) {
      const { record, changes } = correctRecord(rec, rules);
      if (!changes.length) continue;
      records.push({ kind, id: rec.id, name: String(record.name ?? rec.id), changes });
      if (o.apply && (!o.only || o.only.includes(`${kind}:${rec.id}`))) {
        writes.push({ kind, record });
        undo.push({ kind, record: rec });
      }
    }
  }
  if (writes.length) {
    const problems = writes.flatMap((w) => store.check(w.kind, w.record).map((e) => `${w.record.name ?? w.record.id}: ${e}`));
    if (problems.length) throw new Error(`the correction would break these records: ${problems.join("; ")}`);
    await store.putMany(writes);
  }
  return { records, undo };
}

/**
 * The fight book: how each kind of townsperson fights, per culture. Claude writes it once per
 * culture (one call) beside the folk book, and every background token's sheet comes from it with
 * no Claude call in play: a worshipper, an acolyte, a guard or a thug of that culture has its own
 * attacks, a trait it can use, an innate power from the guard rank up, how it fights and when it
 * breaks; each species adds its body's weapon and one trait. The numbers come from the rank table
 * (balance.ts), never from Claude. The GM may edit the book in folk.json.
 */

import { actorData, type StatBlock, type StatTrait } from "./actor";
import { buildStatBlock, kitFor, type Rank } from "./balance";
import { AREAS, DAMAGE_TYPES, POWER_EFFECTS, SAVES, type Card } from "./card";
import type { ClaudeRunner } from "./claude";
import { folkHp, hashSeed, INVADER, type FolkCulture, type FolkSpecies } from "./folk";
import { slug } from "./import";
import { tokenPath } from "./tokens";
import type { WorldLore } from "./world";

/** Map Maker's kinds of person (its SRD stat blocks), each on a rung of the rank ladder. */
export const FIGHT_KINDS = ["commoner", "noble", "minstrel", "apprentice", "acolyte", "guard", "thug", "priest", "mage", "veteran", "knight"] as const;
export type FightKind = (typeof FIGHT_KINDS)[number];

export const KIND_RANK: Record<FightKind, Rank> = {
  commoner: "villager", noble: "villager", minstrel: "villager", apprentice: "villager", acolyte: "villager",
  guard: "guard", thug: "guard", priest: "guard", mage: "guard",
  veteran: "veteran", knight: "veteran",
};

/**
 * Who carries an innate power (GM, 2026-12-22: some guards have one, not all). Priests and mages of the
 * guard rank do; the watch and the toughs fight with what they carry. A power an older book gave to a
 * kind not listed here is left out of the stat block.
 */
export const POWER_KINDS: ReadonlySet<FightKind> = new Set(["priest", "mage", "veteran", "knight"]);
export const kindHasPower = (k: FightKind) => POWER_KINDS.has(k) && kitFor(KIND_RANK[k]).powers > 0;

/** Where Map Maker puts each kind, so Claude knows whom it is writing for. */
const KIND_USE: Record<FightKind, string> = {
  commoner: "ordinary townsfolk: workers, shoppers, patrons, worshippers on the pews, patients, beggars",
  noble: "the well-off: house heads, rich worshippers, gamblers, moneylenders and jewellers",
  minstrel: "tavern musicians and street performers",
  apprentice: "alchemists' and craftsmen's apprentices",
  acolyte: "temple helpers, healers' aides, novices in the vestry",
  guard: "the watch, house guards, gaolers, barracks soldiers",
  thug: "dockside toughs, thieves, smugglers, fences, gamblers' muscle",
  priest: "the priests behind the altar, healers",
  mage: "alchemists, wizards' hands, anyone who works with reagents",
  veteran: "watch sergeants, armourers, old soldiers",
  knight: "a lord's sworn guards, captains in the guard office",
};

export const TRAIT_WHEN = ["passive", "reaction", "bonus"] as const;

export interface KindKit {
  /** What this culture calls them in a fight, lowercase ("temple novice", "dock hook"). */
  called: string;
  /** Six abilities, strongest first. */
  abilities: Card["abilities"];
  attacks: Card["attacks"];
  /** An innate power (only the kinds in POWER_KINDS have one). */
  power?: Card["powers"][number];
  trait: StatTrait;
  /** How they fight, one line for the GM. */
  style: string;
  /** When they break, flee or give up. */
  breaks: string;
}

export interface SpeciesKit {
  /** The body's own weapon (horns, claws, a bite); damageType "none" when the body has none. */
  natural: { name: string; damageType: (typeof DAMAGE_TYPES)[number] | "none"; text: string };
  trait: StatTrait;
}

export interface FightBook {
  kinds: Partial<Record<FightKind, KindKit>>;
  species: Record<string, SpeciesKit>;
  made?: string;
}

const str = (description: string) => ({ type: "string", description });
const TRAIT = {
  type: "object", additionalProperties: false, required: ["name", "when", "text"],
  properties: {
    name: str("Short"),
    when: { enum: [...TRAIT_WHEN], description: "passive (always on), reaction (once a round, on a trigger) or bonus (a bonus action)" },
    text: str("One or two sentences of what it does at the table. No damage numbers; if it calls for a save, write \"against their DC\" and the sheet fills in the number"),
  },
};
const ATTACK = {
  type: "object", additionalProperties: false, required: ["name", "kind", "damageType", "text"],
  properties: { name: str("e.g. Censer Chain, Boat Hook, Gore"), kind: { enum: ["melee", "ranged"] }, damageType: { enum: [...DAMAGE_TYPES] }, text: str("One sentence of how it looks") },
};
const POWER = {
  type: "object", additionalProperties: false, required: ["name", "save", "effect", "damageType", "area", "text"],
  properties: { name: str("Short"), save: { enum: [...SAVES] }, effect: { enum: [...POWER_EFFECTS] }, damageType: { enum: [...DAMAGE_TYPES, "none"] }, area: { enum: [...AREAS] }, text: str("One or two sentences") },
};

export const FIGHT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kinds", "species"],
  properties: {
    kinds: {
      type: "array",
      description: "Every kind of townsperson given, once each, in the order given",
      items: {
        type: "object", additionalProperties: false, required: ["kind", "called", "abilities", "attacks", "trait", "style", "breaks"],
        properties: {
          kind: { enum: [...FIGHT_KINDS] },
          called: str("What this culture calls them when it comes to blows, lowercase, one to three words"),
          abilities: { type: "array", items: { enum: [...SAVES] }, maxItems: 6, description: "str, dex, con, int, wis, cha from strongest to weakest, each once" },
          attacks: { type: "array", items: ATTACK, description: "One or two attacks with what this kind carries or knows" },
          power: { ...POWER, description: "Only for the kinds marked (power): one innate power that calls for a save" },
          trait: TRAIT,
          style: str("How they fight, one line the GM reads mid-fight"),
          breaks: str("When and how they break, flee, beg or give up, one line"),
        },
      },
    },
    species: {
      type: "array",
      description: "Every species given, once each, in the order given",
      items: {
        type: "object", additionalProperties: false, required: ["name", "natural", "trait"],
        properties: {
          name: str("The species' name exactly as given"),
          natural: {
            type: "object", additionalProperties: false, required: ["name", "damageType", "text"],
            properties: { name: str("The body's weapon: Gore, Claws, Bite, Tail Lash"), damageType: { enum: [...DAMAGE_TYPES, "none"], description: "none when the body has no weapon of its own" }, text: str("One sentence") },
          },
          trait: TRAIT,
        },
      },
    },
  },
} as const;

export const FIGHT_SYSTEM = `You write the fight book for a Game Master's D&D campaign world: how the ordinary townsfolk of one culture fight when a scene turns violent. The world is Ogeia, a dark gothic fantasy land inside Dracula's castle; its people call Dracula "the Lord". The party are very strong heroes; these are the people around them, and the GM wants each kind to play differently at the table without improvising.

Rules you never break:
- Write for the culture and kinds given. A kind is who they are in town (a worshipper, a dock tough), not their species: any species of the culture may be any kind.
- Attacks come from what that kind carries or knows (a censer, a boat hook, a ledger-weighted cane, a crossbow). One or two attacks.
- Each kind gets one trait that changes how a fight goes: a reaction, a bonus action or something always on. Make it concrete and usable at once ("when an ally within 5 ft is hit, they step in and take the hit"). No damage numbers; a save is "against their DC".
- Only the kinds marked (power) get an innate power with a save. Nobody here works dynamic magic.
- Each species gets the weapon its body has (damageType none when it has none) and one trait its body gives (a troll mends, a harpy flies off, merfolk drag foes under water).
- Style and breaks are one line each, plain and specific: the GM reads them mid-fight.
- Invent nothing about the wider world (no realms, wars, gods or history).

Answer only with the structured output.`;

function fightPrompt(culture: string, folk: FolkCulture, lore: WorldLore | undefined): string {
  const c = lore?.cultures?.[culture];
  return [
    culture === INVADER ? "The culture: the invader's townsfolk (its machines, its fused soldiers and made creatures, and the conquered folk who serve them)." : `The culture: ${culture} (${c?.way ?? "a way of life"}).`,
    "\n## Kinds of townsperson (rank; where they are found)",
    ...FIGHT_KINDS.map((k) => `- ${k} (${KIND_RANK[k]}${kindHasPower(k) ? ", power" : ""}): ${KIND_USE[k]}`),
    "\n## Species",
    ...folk.species.map((s) => `- ${s.name}: ${s.anatomy}${s.biology?.limits ? ` Their body: ${s.biology.limits}` : ""}`),
  ].join("\n");
}

interface FightAnswer {
  kinds: Array<KindKit & { kind: FightKind }>;
  species: Array<SpeciesKit & { name: string }>;
}

const blank = (s: unknown) => typeof s !== "string" || !s.trim();

/** What is wrong with Claude's fight book for a culture (empty when it is fine). */
export function fightProblems(folk: FolkCulture, a: FightAnswer): string[] {
  const out: string[] = [];
  const kinds = a.kinds ?? [];
  for (const k of FIGHT_KINDS) {
    const all = kinds.filter((x) => x.kind === k);
    if (all.length !== 1) {
      out.push(`${k}: give this kind once (got ${all.length})`);
      continue;
    }
    const x = all[0]!;
    if (blank(x.called)) out.push(`${k}: say what the culture calls them`);
    const abl = x.abilities ?? [];
    if (abl.length !== 6 || SAVES.some((s) => !abl.includes(s))) out.push(`${k}: list str, dex, con, int, wis and cha once each, strongest first`);
    if (!x.attacks?.length || x.attacks.length > 2) out.push(`${k}: one or two attacks (got ${x.attacks?.length ?? 0})`);
    for (const at of x.attacks ?? []) if (blank(at.name) || blank(at.text)) out.push(`${k}: every attack needs a name and a text`);
    const wantsPower = kindHasPower(k);
    if (wantsPower && (!x.power || blank(x.power.name) || blank(x.power.text))) out.push(`${k}: give this kind its innate power`);
    if (!x.trait || blank(x.trait.name) || blank(x.trait.text) || !TRAIT_WHEN.includes(x.trait.when)) out.push(`${k}: give it one trait with a name, when (passive, reaction or bonus) and a text`);
    if (blank(x.style)) out.push(`${k}: style is empty`);
    if (blank(x.breaks)) out.push(`${k}: breaks is empty`);
  }
  for (const s of folk.species) {
    const all = (a.species ?? []).filter((x) => x.name?.trim().toLowerCase() === s.name);
    if (all.length !== 1) {
      out.push(`${s.name}: give this species once (got ${all.length})`);
      continue;
    }
    const x = all[0]!;
    if (!x.natural || blank(x.natural.name) || blank(x.natural.text)) out.push(`${s.name}: give the body's weapon (damageType none when it has none)`);
    if (!x.trait || blank(x.trait.name) || blank(x.trait.text) || !TRAIT_WHEN.includes(x.trait.when)) out.push(`${s.name}: give it one trait with a name, when and a text`);
  }
  return out;
}

const tidyTrait = (t: StatTrait): StatTrait => ({ name: t.name.trim(), when: t.when, text: t.text.trim() });

/** Claude writes one culture's fight book; checked, with up to `tries` attempts. */
export async function writeFightBook(o: { claude: ClaudeRunner; culture: string; folk: FolkCulture; lore?: WorldLore; model?: string; tries?: number }): Promise<FightBook> {
  const base = fightPrompt(o.culture, o.folk, o.lore);
  let prompt = base;
  let last: string[] = [];
  for (let n = 1; n <= (o.tries ?? 3); n++) {
    const a = (await o.claude.structured({ prompt, system: FIGHT_SYSTEM, schema: FIGHT_SCHEMA, model: o.model, timeoutMs: 600_000 })) as FightAnswer;
    last = fightProblems(o.folk, a);
    if (!last.length) {
      const kinds: FightBook["kinds"] = {};
      for (const k of a.kinds) {
        const wantsPower = kindHasPower(k.kind);
        kinds[k.kind] = {
          called: k.called.trim().toLowerCase(), abilities: k.abilities, attacks: k.attacks.map((x) => ({ ...x, name: x.name.trim(), text: x.text.trim() })),
          ...(wantsPower && k.power ? { power: { ...k.power, name: k.power.name.trim(), text: k.power.text.trim() } } : {}),
          trait: tidyTrait(k.trait), style: k.style.trim(), breaks: k.breaks.trim(),
        };
      }
      const species: FightBook["species"] = {};
      for (const s of a.species) species[s.name.trim().toLowerCase()] = { natural: { ...s.natural, name: s.natural.name.trim(), text: s.natural.text.trim() }, trait: tidyTrait(s.trait) };
      return { kinds, species, made: new Date().toISOString() };
    }
    prompt = `${base}\n\n## Your last answer broke these rules; write it again and fix them\n${last.map((e) => `- ${e}`).join("\n")}`;
  }
  throw new Error(`Claude's fight book for ${o.culture} broke the rules ${o.tries ?? 3} times: ${last.join("; ")}`);
}

export const isFightKind = (k: unknown): k is FightKind => (FIGHT_KINDS as readonly string[]).includes(k as string);

/** A kind Map Maker may not have had when the book was written falls back to a commoner. */
export const fightKindOf = (kind: string | undefined): FightKind => (isFightKind(kind) ? kind : "commoner");

/** The shared actor of one species and kind of a culture whose fight book is written. */
export const fightActorKey = (culture: string, species: string, kind: FightKind) => `${slug(culture)}-${slug(species)}-${kind}`;

/** The ladder the numbers come from: a new one makes every shared actor stale, like an edited book. */
export const LADDER = "2026-12-22";

/** A short mark of the book's contents and the ladder: the shared actors are made again when either changes. */
export const fightVersion = (book: FightBook) => hashSeed(JSON.stringify({ kinds: book.kinds, species: book.species, ladder: LADDER })).toString(36);

/** A trait's text with the kind's DC put in where Claude wrote "their DC". */
export const withDc = (text: string, dc: number) => text.replace(/\b(?:against )?their DC\b/gi, (m) => (/^against/i.test(m) ? `against DC ${dc}` : `DC ${dc}`));

/** The stat block of one species and kind: the rank's numbers, the kind's kit and the body's weapon and trait. */
export function fightStatBlock(o: { book: FightBook; species: FolkSpecies; kind: FightKind }): StatBlock {
  const kk = o.book.kinds[o.kind];
  const sk = o.book.species[o.species.name];
  const rank = KIND_RANK[o.kind];
  const kit = kitFor(rank);
  const natural = sk && sk.natural.damageType !== "none" ? [{ name: sk.natural.name, kind: "melee" as const, damageType: sk.natural.damageType, text: sk.natural.text }] : [];
  const card = {
    species: o.species.name, toughness: "average", resistances: [], abilities: kk?.abilities,
    attacks: [...(kk?.attacks ?? [{ name: "Strike", kind: "melee", damageType: "bludgeoning", text: "A fist, a tool, a horn or a claw." }]), ...natural].slice(0, 3),
    powers: kk?.power && kindHasPower(o.kind) ? [kk.power] : [],
  } as unknown as Card;
  const stat = buildStatBlock(card, kit, () => 0.5);
  stat.hp = folkHp(rank);
  stat.traits = [kk?.trait, sk?.trait].filter((t): t is StatTrait => !!t).map((t) => ({ ...t, text: withDc(t.text, kit.dc) }));
  stat.powers = stat.powers.map((p) => (p.text ? { ...p, text: withDc(p.text, p.dc) } : p));
  return stat;
}

/** The shared actor of one species and kind: unlinked tokens, each keeping its own name and HP. */
export function fightActorData(o: { world: string; culture: string; book: FightBook; species: FolkSpecies; kind: FightKind }) {
  const kk = o.book.kinds[o.kind];
  const key = fightActorKey(o.culture, o.species.name, o.kind);
  const stat = fightStatBlock(o);
  const token = tokenPath(o.species.token);
  const name = `${o.species.name.replace(/^\w/, (c) => c.toUpperCase())}, ${kk?.called ?? o.kind}`;
  const data = actorData({ id: `folk-${key}`, name, species: o.species.name, look: o.species.anatomy, static: stat, dynamic: {} } as never, { world: o.world, img: token, token });
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const who = o.culture === INVADER ? "the invader" : `the ${o.culture} culture`;
  return {
    ...data,
    system: {
      ...data.system,
      details: {
        ...data.system.details,
        biography: {
          value: [
            kk ? `<h3>How they fight</h3><ul><li><strong>Style:</strong> ${esc(kk.style)}</li><li><strong>Breaks:</strong> ${esc(kk.breaks)}</li></ul>` : "",
            `<p>${esc(o.species.anatomy)}</p>`,
            `<p>Background townsfolk (${esc(o.kind)}) of ${esc(who)}. Each token keeps its own name, look and manner: the Nemesis button on the token shows them.</p>`,
          ].join(""),
          public: "",
        },
      },
    },
    prototypeToken: { ...data.prototypeToken, actorLink: false, disposition: 0, displayName: 30, displayBars: 0 },
    flags: { "georgios-nemesis": { world: o.world, folk: key, kind: o.kind, v: fightVersion(o.book) } },
  };
}

/**
 * Crews: who fights when a scene turns violent, and how, as one overview the GM can run at once.
 * Claude reads the place, its faction and culture, and the people there (or makes up people who
 * walk in) and gives each a stance and a line of what they do; it may lift a few into standouts
 * (a lieutenant, a mini boss, a hidden mage, or nobody: no fixed structure). The numbers come from
 * the rank table and the culture's fight book, never from Claude, and the overview adds them up.
 * Crews are kept in <world>/crews.json: the crew of a place ("here") is written once and kept
 * while its people are still the same people.
 */

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { actorData, average, formula, successLine, trickGuide, type StatBlock, type StatTrait, type Trick } from "./actor";
import { buildStatBlock, kitFor, type Rank } from "./balance";
import { AREAS, DAMAGE_TYPES, POWER_EFFECTS, SAVES, type Card } from "./card";
import { placeName } from "./cast";
import type { ClaudeRunner } from "./claude";
import { FIGHT_KINDS, fightActorKey, fightKindOf, fightStatBlock, KIND_RANK, kindHasPower, TRAIT_WHEN, withDc, type FightKind } from "./fight";
import { folkActorKey, folkStatBlock, pickFolkOf, type FolkCulture } from "./folk";
import { slug } from "./import";
import { hasRole } from "./rules";
import { COMBAT_ROLES, INTENSITIES, SIZES, SPHERES } from "./schema";
import type { NRecord } from "./store";
import { tokenPath } from "./tokens";

export const STANCES = ["fights", "shields", "calls for help", "flees", "hides", "stands aside"] as const;
export type Stance = (typeof STANCES)[number];
/** Standouts are at most captains: a crew's mini boss, not a general. */
export const STANDOUT_RANKS = ["villager", "guard", "soldier", "veteran", "captain"] as const;
type StandoutRank = (typeof STANDOUT_RANKS)[number];
/** Most walk-ins Claude writes in one crew. */
export const MAX_WALK_INS = 16;
/** Most people of a place Claude reads (a busy street has more; the rest stay background). */
export const MAX_HERE = 40;

/** Someone on the scene, as the module sends them. */
export interface CrewPerson {
  /** Stable per person: Map Maker's placeholder seed, or the token's id. */
  seed: string;
  name: string;
  species: string;
  /** Map Maker's kind (commoner, acolyte, guard...). */
  kind: string;
  role: string;
  /** Their Nemesis record, when they are written. */
  person?: string;
}

interface Standout {
  ref: string;
  title: string;
  rank: StandoutRank;
  /** Their role in a fight (tank, damage, healer); it leans their numbers from veteran up. */
  combatRole?: Card["combatRole"];
  attacks: Card["attacks"];
  power?: Card["powers"][number];
  moves: StatTrait[];
  trick?: Pick<Trick, "name" | "sphere" | "size" | "intensity" | "text" | "vsMages">;
  tactic: string;
}

export interface CrewAnswer {
  name: string;
  who: string;
  spark: string;
  members: Array<{ ref: string; kind?: FightKind; species?: string; stance: Stance; does: string }>;
  standouts: Standout[];
  opening: string;
  turns: string;
  breaks: string;
  lines: string[];
}

/** A sheet in one line's worth of numbers, for the overview. */
export interface StatLine {
  ac: number;
  hp: number;
  toHit: number;
  dc: number;
  attacksPerRound: number;
  /** Damage a round when every attack hits (the best attacks, as many as they make). */
  perRound: number;
  attacks: Array<{ name: string; kind: string; type: string; avg: number; dice: string }>;
  power?: { name: string; save: string; dc: number; effect: string; area: string; avg?: number; dice?: string; recharge?: number; text?: string };
  traits: StatTrait[];
  trick?: { name: string; sphere: string; size: string; intensity: string; text: string; line: number; guide: string };
}

export interface CrewMember {
  ref: string;
  seed: string;
  name: string;
  species: string;
  kind: FightKind;
  /** What the culture calls their kind in a fight (the fight book's word). */
  called?: string;
  role: string;
  rank: Rank;
  person?: string;
  stance: Stance;
  does: string;
  /** Their token figure (the species', from the folk book); walk-ins also get a look. */
  token?: string;
  look?: string;
  /** The shared actor of background folk (absent for standouts and written people). */
  actorKey?: string;
  standout?: { title: string; tactic: string; combatRole?: string };
  stat: StatLine;
}

export interface Crew {
  id: string;
  world: string;
  mode: "here" | "arrive";
  place: string;
  scene?: string;
  town?: { id: number; name: string };
  faction?: string;
  factionName?: string;
  culture: string;
  note?: string;
  made: string;
  name: string;
  who: string;
  spark: string;
  opening: string;
  turns: string;
  breaks: string;
  lines: string[];
  members: CrewMember[];
  /** What the fighters (and shields) deal in a round if every attack hits. */
  total: number;
  /** Standouts' data, kept so their actors can be made again. */
  standouts: Standout[];
}

const str = (description: string) => ({ type: "string", description });
const TRAIT = {
  type: "object", additionalProperties: false, required: ["name", "when", "text"],
  properties: {
    name: str("Short"), when: { enum: [...TRAIT_WHEN] },
    text: str("What it does at the table, one or two sentences. No damage numbers; a save is \"against their DC\""),
  },
};

export const CREW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "who", "spark", "members", "standouts", "opening", "turns", "breaks", "lines"],
  properties: {
    name: str("What the crew is called, by themselves or the street; a few words"),
    who: str("Who they are and what binds them, one or two sentences"),
    spark: str("What turns them violent here, and what they want out of the fight"),
    members: {
      type: "array",
      description: "Every person: each one listed (by ref), or each walk-in you write (refs n1, n2, ...)",
      items: {
        type: "object", additionalProperties: false, required: ["ref", "stance", "does"],
        properties: {
          ref: str("p0, p1, ... for the people listed; n1, n2, ... for walk-ins"),
          kind: { enum: [...FIGHT_KINDS], description: "Walk-ins only: which kind of townsperson they are" },
          species: str("Walk-ins only: one of the species given"),
          stance: { enum: [...STANCES] },
          does: str("What they do once it starts, one line, naming their attacks or traits"),
        },
      },
    },
    standouts: {
      type: "array",
      description: "The few who are more than their kit, or none: a lieutenant, a mini boss, a zealot, a hidden mage. Never a written person",
      items: {
        type: "object", additionalProperties: false, required: ["ref", "title", "rank", "combatRole", "attacks", "moves", "tactic"],
        properties: {
          ref: str("The member's ref"),
          title: str("What they are in this fight: mini boss, lieutenant, the zealot, the hidden mage..."),
          rank: { enum: [...STANDOUT_RANKS], description: "How strong they are: a mini boss is usually veteran or captain" },
          combatRole: { enum: [...COMBAT_ROLES], description: "What they are in this fight: tank (takes the blows), damage (hits hard, falls sooner) or healer (keeps the others going)" },
          attacks: {
            type: "array", description: "One to three attacks",
            items: { type: "object", additionalProperties: false, required: ["name", "kind", "damageType", "text"], properties: { name: str("Short"), kind: { enum: ["melee", "ranged"] }, damageType: { enum: [...DAMAGE_TYPES] }, text: str("One sentence") } },
          },
          power: {
            type: "object", additionalProperties: false, required: ["name", "save", "effect", "damageType", "area", "text"], description: "Guard rank and up only: one innate power with a save",
            properties: { name: str("Short"), save: { enum: [...SAVES] }, effect: { enum: [...POWER_EFFECTS] }, damageType: { enum: [...DAMAGE_TYPES, "none"] }, area: { enum: [...AREAS] }, text: str("One or two sentences") },
          },
          moves: { type: "array", items: TRAIT, description: "One to three moves that make them more than their kit" },
          trick: {
            type: "object", additionalProperties: false, required: ["name", "sphere", "size", "intensity", "text", "vsMages"],
            description: "Only for one who works dynamic magic: one working. Personal and at most Moderate for villager, guard and soldier; up to Area and Major for veteran and captain",
            properties: { name: str("Short"), sphere: { enum: [...SPHERES] }, size: { enum: [...SIZES] }, intensity: { enum: [...INTENSITIES], description: "How hard it hits" }, text: str("What it does, one or two sentences"), vsMages: str("How it reaches a mage through the world") },
          },
          tactic: str("How they fight, one line"),
        },
      },
    },
    opening: str("The first round or two, one or two lines"),
    turns: str("What changes as it goes: when someone falls, when the crew is at half, one or two lines"),
    breaks: str("When the crew as a whole breaks, flees or gives up"),
    lines: { type: "array", items: { type: "string" }, description: "Two or three things they shout" },
  },
} as const;

export const CREW_SYSTEM = `You set up a fight for a Game Master's D&D campaign. The world is Ogeia, a dark gothic fantasy land inside Dracula's castle; its people call Dracula "the Lord", and nearly everyone is not human. The party are very strong heroes. When a scene turns violent the GM wants a fast overview with solid fundamentals: who fights, how, who runs, and who stands out, so nothing has to be improvised.

Rules you never break:
- No fixed structure. A crew may be villagers thugging it out, a gang with a lieutenant or two, a mob around a mini boss, a room hiding one real danger, or nobody special at all. Fit the place, the faction and the people; follow the GM's note when there is one.
- Give every person a stance and one line of what they do, using their kit: name their attacks and traits.
- Standouts are few (none to three unless the GM asks for more) and are someone in the crew. A standout gets a title, a rank (villager, guard, soldier, veteran or captain), one to three attacks, an innate power only from the guard rank up (most guards have none: give a guard one only when who they are calls for it), one to three moves (no damage numbers; a save is "against their DC"), a dynamic-magic working only if they work magic (Personal and at most Moderate for villager, guard and soldier; up to Area and Major for veteran and captain), and a line of tactic. Some villagers work magic without knowing it is magic: name and describe such a working as they understand it (a tradition, a knack, a discipline), never as magic. People marked "written" have their own card and are never standouts.
- The numbers (AC, HP, to-hit, damage, DCs) come from the GM's tables, never from you.
- Plain, specific lines the GM reads mid-fight. Invent nothing about the wider world (no new realms, wars, gods or history).

Answer only with the structured output.`;

export interface CrewInput {
  mode: "here" | "arrive";
  place: string;
  scene?: string;
  town?: { id: number; name: string };
  faction?: NRecord;
  culture: string;
  way?: string;
  folk: FolkCulture;
  people: CrewPerson[];
  persons: NRecord[];
  count?: number;
  note?: string;
}

/** What a kind of this culture fights with, in brief, for the prompt. */
function kitLine(folk: FolkCulture, kind: FightKind): string {
  const k = folk.fight?.kinds[kind];
  if (!k) return `${kind}: a plain Strike`;
  return `"${k.called}" (${kind}): ${k.attacks.map((a) => a.name).join(", ")}${k.power && kindHasPower(kind) ? `; power ${k.power.name}` : ""}; ${k.trait.when} ${k.trait.name}`;
}

function speciesLine(folk: FolkCulture, species: string): string {
  const s = folk.fight?.species[species];
  return s ? `${s.natural.damageType === "none" ? "" : `${s.natural.name}; `}${s.trait.when} ${s.trait.name}` : "";
}

export function crewPrompt(i: CrewInput): string {
  const where = placeName(i.scene, i.town?.name) ?? i.place;
  const out = [
    `The place: ${where}${i.town ? ` in ${i.town.name}` : ""}${i.faction ? `, held by the ${i.faction.name}` : ""}. The ${i.culture === "invader" ? "invader's" : `${i.culture}`} folk${i.way ? ` (${i.way})` : ""}.`,
    i.note ? `The GM's note: ${i.note}` : "",
  ];
  const here = i.people.slice(0, MAX_HERE);
  if (i.mode === "here") {
    out.push("\n## Who is here (ref: name, species, what they are doing; how they fight)");
    here.forEach((p, n) => out.push(`- p${n}: ${personLine(i, p)}`));
    if (i.people.length > here.length) out.push(`(and ${i.people.length - here.length} more townsfolk: leave them out)`);
  } else {
    out.push(
      `\n## Who walks in\nWrite ${i.count ? `${i.count} people` : "the people (three to eight usually)"} who come into this place. Refs n1, n2, ...; give each a kind and a species from the lists below.`,
      "Kinds of townsperson here:",
      ...FIGHT_KINDS.map((k) => `- ${kitLine(i.folk, k)}`),
      `Species: ${i.folk.species.map((s) => s.name).join(", ")}`,
    );
    if (here.length) out.push(`\nAlready here (they are not in the crew): ${here.map((p) => `${p.name} (${p.species}, ${p.role})`).join("; ")}`);
  }
  return out.filter(Boolean).join("\n");
}

function personLine(i: CrewInput, p: CrewPerson): string {
  const rec = p.person ? i.persons.find((x) => x.id === p.person) : undefined;
  if (rec) {
    const s = rec.static as StatBlock | undefined;
    const tricks = ((rec.dynamic?.tricks ?? []) as Trick[]).map((t) => t.name);
    return `${rec.name}, ${rec.species ?? p.species}, ${p.role} (written, ${rec.rank ?? "villager"}): ${(s?.attacks ?? []).map((a) => a.name).join(", ") || "no attacks"}${tricks.length ? `; workings ${tricks.join(", ")}` : ""}`;
  }
  const extra = speciesLine(i.folk, p.species);
  return `${p.name}, ${p.species}, ${p.role}; ${kitLine(i.folk, fightKindOf(p.kind))}${extra ? `; ${extra}` : ""}`;
}

const blank = (s: unknown) => typeof s !== "string" || !s.trim();

/** What is wrong with Claude's crew (empty when it is fine). */
export function crewProblems(i: CrewInput, a: CrewAnswer): string[] {
  const out: string[] = [];
  for (const k of ["name", "who", "spark", "opening", "turns", "breaks"] as const) if (blank(a[k])) out.push(`${k} is empty`);
  if (!a.lines?.length || a.lines.length > 3) out.push("give two or three lines they shout");
  const members = a.members ?? [];
  const refs = new Map<string, number>();
  for (const m of members) refs.set(m.ref, (refs.get(m.ref) ?? 0) + 1);
  for (const [r, n] of refs) if (n > 1) out.push(`member ${r} is listed ${n} times`);
  if (i.mode === "here") {
    const given = i.people.slice(0, MAX_HERE).map((_, n) => `p${n}`);
    const missing = given.filter((r) => !refs.has(r));
    if (missing.length) out.push(`give these people a stance too: ${missing.join(", ")}`);
    const foreign = [...refs.keys()].filter((r) => !given.includes(r));
    if (foreign.length) out.push(`these refs are not among the people listed: ${foreign.join(", ")}`);
  } else {
    if (!members.length || members.length > MAX_WALK_INS) out.push(`write one to ${MAX_WALK_INS} walk-ins (got ${members.length})`);
    if (i.count && members.length !== i.count) out.push(`write exactly ${i.count} walk-ins (got ${members.length})`);
    for (const m of members) {
      if (!/^n\d+$/.test(m.ref)) out.push(`walk-in ref "${m.ref}" must be n1, n2, ...`);
      if (!m.kind || !(FIGHT_KINDS as readonly string[]).includes(m.kind)) out.push(`${m.ref}: give a kind from the list`);
      if (!i.folk.species.some((s) => s.name === String(m.species ?? "").trim().toLowerCase())) out.push(`${m.ref}: species "${m.species ?? ""}" is not one of the species given`);
    }
  }
  for (const m of members) {
    if (!STANCES.includes(m.stance)) out.push(`${m.ref}: stance must be one of ${STANCES.join(", ")}`);
    if (blank(m.does)) out.push(`${m.ref}: say what they do`);
  }
  const seen = new Set<string>();
  for (const s of a.standouts ?? []) {
    if (seen.has(s.ref)) out.push(`standout ${s.ref} is listed twice`);
    seen.add(s.ref);
    if (!refs.has(s.ref)) out.push(`standout ${s.ref} is not a member`);
    const p = /^p\d+$/.test(s.ref) ? i.people[Number(s.ref.slice(1))] : undefined;
    if (p?.person) out.push(`standout ${s.ref} is a written person; they fight from their own card`);
    if (!STANDOUT_RANKS.includes(s.rank)) out.push(`standout ${s.ref}: rank must be villager, guard, soldier, veteran or captain`);
    if (blank(s.title) || blank(s.tactic)) out.push(`standout ${s.ref}: give a title and a tactic`);
    if (!s.attacks?.length || s.attacks.length > 3) out.push(`standout ${s.ref}: one to three attacks`);
    if (!s.moves?.length || s.moves.length > 3) out.push(`standout ${s.ref}: one to three moves`);
    for (const mv of s.moves ?? []) if (blank(mv.name) || blank(mv.text) || !TRAIT_WHEN.includes(mv.when)) out.push(`standout ${s.ref}: every move needs a name, when and a text`);
    if (s.trick) {
      const max = kitFor(s.rank).spheres.max;
      const needs: Record<string, number> = { Personal: 1, Area: 3, Environment: 4, Cataclysm: 5 };
      if ((needs[s.trick.size] ?? 9) > max) out.push(`standout ${s.ref}: a ${s.rank}'s working is ${max >= 3 ? "Area" : "Personal"} at most`);
      const top = INTENSITIES[Math.min(max, 3) - 1];
      if (!INTENSITIES.includes(s.trick.intensity as (typeof INTENSITIES)[number])) out.push(`standout ${s.ref}: give the working an intensity`);
      else if (INTENSITIES.indexOf(s.trick.intensity as (typeof INTENSITIES)[number]) > INTENSITIES.indexOf(top)) out.push(`standout ${s.ref}: a ${s.rank}'s working is ${top} at most`);
      if (blank(s.trick.vsMages)) out.push(`standout ${s.ref}: say how the working reaches a mage through the world`);
    }
  }
  return out;
}

/** A sheet in numbers: what the overview shows for someone. */
export function statLine(s: StatBlock): StatLine {
  const attacks = s.attacks.map((a) => ({ name: a.name, kind: a.kind, type: a.damageType, avg: average(a.dice), dice: formula(a.dice) }));
  const best = [...attacks].sort((x, y) => y.avg - x.avg);
  const perRound = Array.from({ length: s.attacksPerRound }, (_, n) => best[Math.min(n, best.length - 1)]?.avg ?? 0).reduce((x, y) => x + y, 0);
  const p = s.powers[0];
  return {
    ac: s.ac, hp: s.hp, toHit: s.attacks[0]?.toHit ?? 0, dc: s.trickDc ?? p?.dc ?? 0, attacksPerRound: s.attacksPerRound, perRound, attacks,
    ...(p ? { power: { name: p.name, save: p.save, dc: p.dc, effect: p.effect, area: p.area, ...(p.dice ? { avg: average(p.dice), dice: formula(p.dice) } : {}), ...(p.recharge ? { recharge: p.recharge } : {}), ...(p.text ? { text: p.text } : {}) } } : {}),
    traits: s.traits ?? [],
  };
}

/** A standout's stat block: their rank's numbers, their own attacks, power and moves. */
export function standoutStatBlock(s: Standout, species: string): StatBlock {
  const kit = kitFor(s.rank, s.combatRole);
  const card = { species, toughness: "average", resistances: [], attacks: s.attacks, powers: s.power ? [s.power] : [] } as unknown as Card;
  const stat = buildStatBlock(card, kit, () => 0.5);
  stat.traits = s.moves.map((m) => ({ ...m, text: withDc(m.text, kit.dc) }));
  stat.powers = stat.powers.map((p) => (p.text ? { ...p, text: withDc(p.text, p.dc) } : p));
  return stat;
}

/** The Sphere rating a standout's working needs (Personal 2, Area 3), within their rank. */
const trickRating = (s: Standout) => Math.min(kitFor(s.rank).spheres.max, s.trick?.size === "Area" ? 3 : 2);

function withTrick(line: StatLine, s: Standout, dc: number): StatLine {
  if (!s.trick) return line;
  const intensity = s.trick.intensity ?? "Moderate";
  return { ...line, trick: { name: s.trick.name, sphere: s.trick.sphere, size: s.trick.size, intensity, text: s.trick.text, line: successLine(s.trick.size, intensity), guide: trickGuide(s.trick.size, intensity, dc, line.perRound) } };
}

/** The sheet of a background person of a culture: the fight book's, else the plain one. */
function folkSheet(folk: FolkCulture, species: string, kind: FightKind): StatBlock {
  const sp = folk.species.find((s) => s.name === species);
  if (folk.fight && sp) return fightStatBlock({ book: folk.fight, species: sp, kind });
  return folkStatBlock(species, KIND_RANK[kind]);
}

export const hereId = (place: string) => `here-${slug(place).slice(0, 80) || "place"}`;

/** Claude's answer, put together with the numbers: the crew the GM sees. */
export function buildCrew(i: CrewInput & { world: string; id: string }, a: CrewAnswer): Crew {
  const standouts = new Map((a.standouts ?? []).map((s) => [s.ref, s]));
  const members: CrewMember[] = [];
  // Walk-ins never share a name with someone on record (or their first name), with anyone here, or with each other.
  const norm = (x: string) => x.normalize("NFKD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
  const taken = new Set([...i.persons.flatMap((p) => [p.name, String(p.name ?? "").split(/\s+/)[0]]), ...i.people.map((p) => p.name)].filter(Boolean).map((x) => norm(String(x))));
  for (const m of a.members) {
    let base: Omit<CrewMember, "stance" | "does" | "stat" | "rank"> & { rank?: Rank };
    if (i.mode === "here") {
      const p = i.people[Number(m.ref.slice(1))]!;
      const sp = i.folk.species.find((x) => x.name === p.species);
      base = { ref: m.ref, seed: p.seed, name: p.name, species: p.species, kind: fightKindOf(p.kind), role: p.role, ...(sp ? { token: tokenPath(sp.token) } : {}), ...(p.person ? { person: p.person } : {}) };
    } else {
      const species = String(m.species).trim().toLowerCase();
      let pick = pickFolkOf(i.folk, species, `${i.id}|${m.ref}`);
      const free = (x: string) => !taken.has(norm(x)) && !taken.has(norm(x.split(/\s+/)[0]!));
      for (let k = 1; k < 40 && !free(pick.name); k++) pick = pickFolkOf(i.folk, species, `${i.id}|${m.ref}#${k}`);
      taken.add(norm(pick.name));
      const kind = fightKindOf(m.kind);
      base = { ref: m.ref, seed: `${i.id}|${m.ref}`, name: pick.name, species, kind, role: i.folk.fight?.kinds[kind]?.called ?? kind, token: pick.token, look: pick.look };
    }
    const s = standouts.get(m.ref);
    const rec = base.person ? i.persons.find((x) => x.id === base.person) : undefined;
    let stat: StatLine;
    let rank: Rank;
    if (s) {
      rank = s.rank;
      stat = withTrick(statLine(standoutStatBlock(s, base.species)), s, kitFor(s.rank).dc);
    } else if (rec?.static?.ac) {
      rank = (rec.rank as Rank) ?? "villager";
      stat = statLine(rec.static as StatBlock);
    } else {
      rank = KIND_RANK[base.kind];
      stat = statLine(folkSheet(i.folk, base.species, base.kind));
    }
    const actorKey = s || rec ? undefined : i.folk.fight ? fightActorKey(i.culture, base.species, base.kind) : folkActorKey(i.culture, base.species, rank);
    const called = i.folk.fight?.kinds[base.kind]?.called;
    members.push({ ...base, ...(called ? { called } : {}), rank, stance: m.stance, does: m.does.trim(), stat, ...(actorKey ? { actorKey } : {}), ...(s ? { standout: { title: s.title.trim(), ...(s.combatRole && hasRole(rank) ? { combatRole: s.combatRole } : {}), tactic: s.tactic.trim() } } : {}) });
  }
  // Fighters in the overview's order: standouts first, then by stance.
  members.sort((x, y) => Number(!!y.standout) - Number(!!x.standout) || STANCES.indexOf(x.stance) - STANCES.indexOf(y.stance));
  const total = members.filter((m) => m.stance === "fights" || m.stance === "shields").reduce((n, m) => n + m.stat.perRound, 0);
  return {
    id: i.id, world: i.world, mode: i.mode, place: i.place, ...(i.scene ? { scene: i.scene } : {}), ...(i.town ? { town: i.town } : {}),
    ...(i.faction ? { faction: i.faction.id, factionName: i.faction.name } : {}), culture: i.culture, ...(i.note ? { note: i.note } : {}),
    made: new Date().toISOString(), name: a.name.trim(), who: a.who.trim(), spark: a.spark.trim(), opening: a.opening.trim(), turns: a.turns.trim(), breaks: a.breaks.trim(),
    lines: a.lines.map((l) => l.trim()).filter(Boolean), members, total, standouts: [...standouts.values()],
  };
}

/**
 * A kept crew's numbers again from today's tables (the ladder changed, a person was re-statted):
 * every stat line, rank, shared actor key and the total; Claude's words stay as they were.
 */
export function restatCrew(crew: Crew, folk: FolkCulture, persons: NRecord[]): Crew {
  const standouts = new Map((crew.standouts ?? []).map((s) => [s.ref, s]));
  const members = crew.members.map((m) => {
    const s = standouts.get(m.ref);
    const rec = m.person ? persons.find((x) => x.id === m.person) : undefined;
    let stat: StatLine;
    let rank: Rank;
    if (s) {
      rank = s.rank;
      stat = withTrick(statLine(standoutStatBlock(s, m.species)), s, kitFor(s.rank).dc);
    } else if (rec?.static?.ac) {
      rank = (rec.rank as Rank) ?? "villager";
      stat = statLine(rec.static as StatBlock);
    } else {
      rank = KIND_RANK[m.kind];
      stat = statLine(folkSheet(folk, m.species, m.kind));
    }
    const actorKey = s || rec ? undefined : folk.fight ? fightActorKey(crew.culture, m.species, m.kind) : folkActorKey(crew.culture, m.species, rank);
    const { actorKey: _old, ...rest } = m;
    return { ...rest, rank, stat, ...(actorKey ? { actorKey } : {}) } as CrewMember;
  });
  const total = members.filter((m) => m.stance === "fights" || m.stance === "shields").reduce((n, m) => n + m.stat.perRound, 0);
  return { ...crew, members, total };
}

/** Claude writes a crew; checked, with up to `tries` attempts. */
export async function writeCrew(o: { claude: ClaudeRunner; input: CrewInput; world: string; id: string; model?: string; tries?: number }): Promise<Crew> {
  const base = crewPrompt(o.input);
  let prompt = base;
  let last: string[] = [];
  for (let n = 1; n <= (o.tries ?? 3); n++) {
    const a = (await o.claude.structured({ prompt, system: CREW_SYSTEM, schema: CREW_SCHEMA, model: o.model, timeoutMs: 300_000 })) as CrewAnswer;
    last = crewProblems(o.input, a);
    if (!last.length) {
      // Powers only where the rank has them; Claude's extras are dropped, not argued over.
      for (const s of a.standouts ?? []) if (s.power && !kitFor(s.rank).powers) delete s.power;
      return buildCrew({ ...o.input, world: o.world, id: o.id }, a);
    }
    prompt = `${base}\n\n## Your last answer broke these rules; write it again and fix them\n${last.map((e) => `- ${e}`).join("\n")}`;
  }
  throw new Error(`Claude's crew broke the rules ${o.tries ?? 3} times: ${last.join("; ")}`);
}

/** The actor of a standout (one person: linked), from the crew. */
export function standoutActor(crew: Crew, ref: string) {
  const m = crew.members.find((x) => x.ref === ref);
  const s = crew.standouts.find((x) => x.ref === ref);
  if (!m || !s) return undefined;
  const stat = standoutStatBlock(s, m.species);
  const tricks = s.trick ? [{ ...s.trick }] : [];
  const spheres = s.trick ? { [s.trick.sphere]: trickRating(s) } : {};
  const token = m.token ?? "";
  const person = { id: `crew-${crew.id}-${ref}`, name: m.name, species: m.species, look: m.look ?? "", static: stat, dynamic: { tricks, spheres, worldview: "" } } as unknown as NRecord;
  const data = actorData(person, { world: crew.world, img: token, token });
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const bio = `<p><strong>${esc(s.title)}</strong> of ${esc(crew.name)}: ${esc(s.tactic)}</p><p>${esc(m.does)}</p>${m.look ? `<p>${esc(m.look)}</p>` : ""}`;
  return {
    ...data,
    system: { ...data.system, details: { ...data.system.details, biography: { value: bio, public: "" } } },
    prototypeToken: { ...data.prototypeToken, actorLink: true, displayName: 30, displayBars: 0 },
    flags: { "georgios-nemesis": { world: crew.world, crew: crew.id, ref } },
  };
}

/** Whether a kept crew of a place still fits the people there now (at least half of them are the same). */
export function stillFits(crew: Crew, people: CrewPerson[]): boolean {
  const now = new Set(people.map((p) => p.seed));
  const had = crew.members.map((m) => m.seed);
  return had.length > 0 && had.filter((s) => now.has(s)).length * 2 >= had.length;
}

interface CrewFile {
  crews: Crew[];
}

const crewFile = (worldDir: string) => join(worldDir, "crews.json");

export async function loadCrews(worldDir: string): Promise<Crew[]> {
  const f = crewFile(worldDir);
  return existsSync(f) ? ((JSON.parse(await readFile(f, "utf8")) as CrewFile).crews ?? []) : [];
}

/** Saves a crew in place of the one with its id; the 200 newest are kept. */
export async function saveCrew(worldDir: string, crew: Crew): Promise<void> {
  const all = (await loadCrews(worldDir)).filter((c) => c.id !== crew.id);
  all.push(crew);
  await writeFile(crewFile(worldDir), `${JSON.stringify({ crews: all.slice(-200) }, null, 2)}\n`, "utf8");
}


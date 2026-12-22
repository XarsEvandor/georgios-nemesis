/**
 * The companion's nemesis.* methods. Each world lives in <data>/worlds/<id>/: the records
 * (<kind>.json), meta.json, atlas.json (realm and town names) and seeds/.
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { actorData } from "./actor";
import { buildBoard } from "./board";
import { castScene, personAt, postKey, protectedNames, rankOfKind, roleKey, type Post } from "./cast";
import type { ClaudeRunner } from "./claude";
import { hereId, loadCrews, MAX_WALK_INS, saveCrew, standoutActor, stillFits, writeCrew, type Crew, type CrewPerson } from "./crew";
import { fightActorData, fightVersion, isFightKind, writeFightBook } from "./fight";
import { bodyOf, cultureOf, folkActorData, loadFolkBook, saveFolkBook, SEXES, writeBiology, writeCulture, type FolkBook, type FolkCulture } from "./folk";
import { reshapePerson } from "./reshape";
import { correctRecords, parseRules } from "./correct";
import { generatePerson, loadSeedTables, writeUpPerson, type Rank } from "./generate";
import { writeSketch, type Sketch } from "./sketch";
import type { PortraitQueue } from "./portraits";
import { nextNotes, revisePortrait } from "./reroll";
import { writeKeeperArt } from "./keeper-art";
import { slug } from "./import";
import { KINDS, RANKS, type Kind } from "./schema";
import { NemesisStore, type NRecord } from "./store";
import { speciesToken } from "./tokens";
import type { Atlas, WorldLore } from "./world";

export const WORLD_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ServiceDeps {
  /** Writes people (absent: generation is off). */
  claude?: ClaudeRunner;
  /** Paints portraits (absent or unavailable: people keep their species token). */
  portraits?: PortraitQueue;
  /** Claude model for generation. */
  model?: string;
  /** Claude model for sketches (fast: the GM introduces the person from it). */
  sketchModel?: string;
}

/** A Map Maker place's role, from an RPC's parameters. */
function postOf(p: Record<string, any>, town: number): Post {
  return { town, place: String(p.place ?? ""), role: roleKey(String(p.role ?? "")), n: Math.max(0, Math.floor(Number(p.n ?? 0))) || 0, ...(p.scene ? { scene: String(p.scene).slice(0, 200) } : {}) };
}

/** The sketch of someone already written: from their card. */
function sketchOf(person: NRecord): Sketch {
  const r = person.notes?.roleplay ?? {};
  return { look: person.look ?? "", mannerisms: r.mannerisms ?? "", voice: r.voice ?? "", lines: (r.lines ?? []).slice(0, 2) };
}

export class NemesisService {
  private readonly stores = new Map<string, NemesisStore>();
  /** Folk books being written, by world (one at a time per world). */
  private readonly folkWrites = new Map<string, Promise<FolkBook>>();
  /** Fight books being written, by world (one at a time per world). */
  private readonly fightWrites = new Map<string, Promise<FolkBook>>();
  /** Crews being written, by world and crew id, so two looks at a place write it once. */
  private readonly crewJobs = new Map<string, Promise<Crew>>();
  /** Townsfolk being written, by world and place, so two looks at a scene write them once. */
  private readonly keepers = new Map<string, Promise<{ person: NRecord; actor: unknown; job?: string }>>();
  /** Sketches of townsfolk whose full card is not written yet, by world and place. */
  private readonly sketches = new Map<string, Promise<Sketch>>();
  /** Portraits of townsfolk painted while their full card is written, by world and place. */
  private readonly keeperArt = new Map<string, Promise<{ job: string; description: string } | undefined>>();

  constructor(readonly dataDir: string, private readonly deps: ServiceDeps = {}) {}

  /**
   * The world's folk book with these cultures in it; Claude writes the missing ones (once, then
   * kept in folk.json). Without Claude, a missing culture is an error.
   */
  /**
   * Adds the biology (sexes, forms, lifespans, limits) to cultures of a folk book written before it
   * had any, or writes it again (rebuild). One Claude call per culture, in parallel. Returns the book.
   */
  async addBiology(world: string, cultures: string[], o: { rebuild?: boolean } = {}): Promise<FolkBook> {
    const claude = this.deps.claude;
    if (!claude) throw new Error("this companion cannot reach Claude, so it cannot write the folk's biology");
    const dir = this.worldDir(world);
    const book = await loadFolkBook(dir);
    if (!book) throw new Error(`no folk book for ${world} yet`);
    const todo = cultures.filter((c) => book.cultures[c] && (o.rebuild || book.cultures[c]!.species.some((s) => !s.biology)));
    const written = await Promise.all(todo.map(async (c) => [c, await writeBiology({ claude, culture: c, folk: book.cultures[c]!, model: this.deps.model })] as const));
    const fresh = (await loadFolkBook(dir))!;
    for (const [c, f] of written) fresh.cultures[c] = f;
    await saveFolkBook(dir, fresh);
    return fresh;
  }

  /**
   * Writes the fight book of these cultures (how each kind of townsperson fights) into the folk
   * book: the missing ones, or all again with rebuild. One Claude call per culture, in parallel,
   * one write at a time per world. Returns the book.
   */
  async addFightBook(world: string, cultures: string[], o: { rebuild?: boolean } = {}): Promise<FolkBook> {
    const claude = this.deps.claude;
    if (!claude) throw new Error("this companion cannot reach Claude, so it cannot write the fight book");
    const dir = this.worldDir(world);
    const pending = this.fightWrites.get(world);
    if (pending) await pending.catch(() => undefined);
    const job = (async () => {
      const book = await loadFolkBook(dir);
      if (!book) throw new Error(`no folk book for ${world} yet`);
      const lore = await this.lore(world);
      const todo = cultures.filter((c) => book.cultures[c] && (o.rebuild || !book.cultures[c]!.fight));
      const written = await Promise.all(todo.map(async (c) => [c, await writeFightBook({ claude, culture: c, folk: book.cultures[c]!, lore, model: this.deps.model })] as const));
      const fresh = (await loadFolkBook(dir))!;
      for (const [c, f] of written) if (fresh.cultures[c]) fresh.cultures[c]!.fight = f;
      if (written.length) await saveFolkBook(dir, fresh);
      return fresh;
    })();
    this.fightWrites.set(world, job);
    try {
      return await job;
    } finally {
      if (this.fightWrites.get(world) === job) this.fightWrites.delete(world);
    }
  }

  /**
   * A crew as the module needs it: the crew, its standouts' actors (by ref), the shared actors its
   * background people stand on (as folkActors wants), and the fight book's mark.
   */
  private crewOut(crew: Crew, folk: FolkCulture, existing: boolean) {
    const actors: Record<string, unknown> = {};
    for (const m of crew.members) if (m.standout) actors[m.ref] = standoutActor(crew, m.ref);
    const wants = new Map<string, { key: string; culture: string; species: string; rank: Rank; kind: string }>();
    for (const m of crew.members) if (m.actorKey && !wants.has(m.actorKey)) wants.set(m.actorKey, { key: m.actorKey, culture: crew.culture, species: m.species, rank: m.rank, kind: m.kind });
    return { crew, existing, actors, folk: [...wants.values()], ...(folk.fight ? { fightV: fightVersion(folk.fight) } : {}) };
  }

  /** A culture's folk from the folk book on disk (no Claude), when there is one. */
  async folkOf(world: string, culture: string | undefined): Promise<FolkCulture | undefined> {
    return culture ? (await loadFolkBook(this.worldDir(world)))?.cultures[culture] : undefined;
  }

  async folkBook(world: string, cultures: string[]): Promise<FolkBook> {
    const dir = this.worldDir(world);
    const pending = this.folkWrites.get(world);
    if (pending) await pending.catch(() => undefined);
    const book = (await loadFolkBook(dir)) ?? { cultures: {} };
    const missing = [...new Set(cultures)].filter((c) => !book.cultures[c]);
    if (!missing.length) return book;
    const claude = this.deps.claude;
    if (!claude) throw new Error(`no folk for ${missing.join(", ")} in folk.json, and this companion cannot reach Claude to write them`);
    const job = (async () => {
      const lore = await this.lore(world);
      const atlas = await this.atlas(world);
      const store = await this.store(world);
      const written = await Promise.all(missing.map(async (culture) => {
        const states = new Set(store.list("factions").filter((f) => cultureOf(f, lore) === culture).map((f) => f.state));
        const townNames = (atlas?.towns ?? []).filter((t) => states.has(t.state)).map((t) => t.name);
        const folk = await writeCulture({ claude, culture, lore, townNames, model: this.deps.model });
        // Then their bodies: sexes, the culture's word for each form, lifespans and limits.
        return [culture, await writeBiology({ claude, culture, folk, model: this.deps.model })] as const;
      }));
      const fresh = (await loadFolkBook(dir)) ?? { cultures: {} };
      for (const [c, f] of written) fresh.cultures[c] = f;
      fresh.made = new Date().toISOString();
      if (this.deps.model) fresh.model = this.deps.model;
      await saveFolkBook(dir, fresh);
      return fresh;
    })();
    this.folkWrites.set(world, job);
    try {
      return await job;
    } finally {
      this.folkWrites.delete(world);
    }
  }

  /** A town (by id, or by name as Map Maker's city scenes carry it) and the faction that holds it. */
  async placeOf(world: string, store: NemesisStore, p: { town?: unknown; townName?: unknown }) {
    const atlas = await this.atlas(world);
    const towns = atlas?.towns ?? [];
    const name = typeof p.townName === "string" ? p.townName.trim().toLowerCase() : "";
    const town = p.town !== undefined && p.town !== null ? towns.find((t) => t.id === Number(p.town)) : towns.find((t) => t.name.toLowerCase() === name);
    if (!town) throw new Error(`no town ${p.town ?? `"${p.townName}"`} in this world's atlas`);
    const ownerId = store.get("towns", `town-${town.id}`)?.owner;
    const faction = (ownerId ? store.get("factions", ownerId) : undefined) ?? store.list("factions").find((f) => f.state === town.state);
    return { town: { id: town.id, name: town.name }, faction };
  }

  async lore(world: string): Promise<WorldLore | undefined> {
    const file = join(this.worldDir(world), "lore.json");
    return existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as WorldLore) : undefined;
  }

  /** The actor for a person: the portrait the GM picked as its picture, and always the species token on the map. */
  actorFor(world: string, person: NRecord) {
    const token = speciesToken(person.species, person.rank);
    const picked = person.art?.picked ? person.art[person.art.picked] : undefined;
    return actorData(person, { world, img: picked ?? token, token });
  }

  worldDir(world: unknown): string {
    if (typeof world !== "string" || !WORLD_ID.test(world)) throw new Error("bad world id");
    return join(this.dataDir, "worlds", world);
  }

  /** The world's records, re-read on every call so an import made meanwhile shows at once. */
  async store(world: string): Promise<NemesisStore> {
    const dir = this.worldDir(world);
    if (!existsSync(join(dir, "meta.json"))) throw new Error(`no Nemesis records for world "${world}"; run the Nemesis import first`);
    let s = this.stores.get(world);
    if (!s) this.stores.set(world, (s = new NemesisStore(dir, world)));
    await s.load();
    return s;
  }

  async atlas(world: string): Promise<Atlas | undefined> {
    const file = join(this.worldDir(world), "atlas.json");
    return existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as Atlas) : undefined;
  }

  /** Worlds with Nemesis records. */
  async worlds(): Promise<Array<{ id: string; title?: string; source?: Atlas["source"]; counts: Partial<Record<Kind, number>> }>> {
    const root = join(this.dataDir, "worlds");
    if (!existsSync(root)) return [];
    const out = [];
    for (const d of await readdir(root, { withFileTypes: true })) {
      if (!d.isDirectory() || !WORLD_ID.test(d.name) || !existsSync(join(root, d.name, "meta.json"))) continue;
      const s = await this.store(d.name);
      out.push({ id: d.name, title: s.meta.title, source: (await this.atlas(d.name))?.source, counts: Object.fromEntries(KINDS.map((k) => [k, s.list(k).length])) });
    }
    return out;
  }

  async call(method: string, p: Record<string, any>): Promise<unknown> {
    const kind = (k: unknown): Kind => {
      if (!KINDS.includes(k as Kind)) throw new Error(`kind must be one of ${KINDS.join(", ")}`);
      return k as Kind;
    };
    switch (method) {
      case "nemesis.worlds":
        return this.worlds();
      case "nemesis.board":
        return buildBoard(await this.store(p.world), await this.atlas(p.world));
      case "nemesis.list":
        return (await this.store(p.world)).list(kind(p.kind));
      case "nemesis.get": {
        const r = (await this.store(p.world)).get(kind(p.kind), String(p.id));
        if (!r) throw new Error(`no ${p.kind} record "${p.id}"`);
        return r;
      }
      case "nemesis.put": {
        // A GM edit from Foundry: checked like every other write.
        if (!p.record || typeof p.record !== "object") throw new Error("record required");
        const s = await this.store(p.world);
        await s.put(kind(p.kind), { ...p.record, source: p.record.source ?? "gm" });
        return { ok: true };
      }
      case "nemesis.capabilities":
        return { generate: !!this.deps.claude, portraits: !!this.deps.portraits?.available, ranks: RANKS.filter((r) => r !== "unranked"), cast: true, crews: !!this.deps.claude };
      case "nemesis.folk": {
        // The folk book in brief (each culture's species and shares); build: true writes what is missing.
        const lore = await this.lore(p.world);
        const store = await this.store(p.world);
        const cultures = [...new Set(store.list("factions").map((f) => cultureOf(f, lore)).filter((c): c is string => !!c))];
        const book = p.build ? await this.folkBook(p.world, cultures) : (await loadFolkBook(this.worldDir(p.world))) ?? { cultures: {} };
        return {
          cultures: Object.fromEntries(Object.entries(book.cultures).map(([c, f]) => [c, f.species.map((s) => ({ name: s.name, weight: s.weight, token: s.token, ...(s.biology ? { forms: s.biology.forms.map((x) => ({ sex: x.sex, called: x.called })) } : {}) }))])),
          missing: cultures.filter((c) => !book.cultures[c]),
          made: book.made,
        };
      }
      case "nemesis.cast": {
        // Map Maker's placeholder townsfolk on one scene, recast from the town's culture.
        const store = await this.store(p.world);
        const { town, faction } = await this.placeOf(p.world, store, p);
        const lore = await this.lore(p.world);
        const culture = cultureOf(faction, lore);
        if (!culture) throw new Error(`Nemesis knows no culture for ${town.name}`);
        const place = String(p.place ?? "");
        if (!place) throw new Error("place required");
        const book = await this.folkBook(p.world, [culture]);
        const people = (Array.isArray(p.people) ? p.people : []).slice(0, 300).map((x: Record<string, unknown>) => ({
          kind: String(x?.kind ?? "commoner"), role: String(x?.role ?? "townsfolk"), seed: String(x?.seed ?? ""),
          ...(typeof x?.given === "string" ? { given: x.given.slice(0, 80) } : {}), ...(x?.renamed ? { renamed: true } : {}),
        }));
        // Names the table knows: Nemesis' people and, from Foundry, the Scribbler's entries.
        const persons = store.list("persons");
        const known = protectedNames(persons, (Array.isArray(p.known) ? p.known : []).slice(0, 2000).map((s: unknown) => String(s).slice(0, 120)));
        // The culture's fight book, the first time: written in the background (a minute or two), so this
        // look gives the plain sheets and the next one the culture's own.
        if (!book.cultures[culture]!.fight && this.deps.claude && !this.fightWrites.has(p.world)) {
          this.addFightBook(p.world, [culture]).catch((e) => console.warn(`Nemesis: the ${culture} fight book was not written: ${e.message}`));
        }
        const fight = book.cultures[culture]!.fight;
        return {
          town, faction: faction?.id, culture, ...(fight ? { fightV: fightVersion(fight) } : {}),
          people: castScene({ culture, folk: book.cultures[culture]!, town: town.id, place, scene: String(p.scene ?? ""), people, persons, known }),
        };
      }
      case "nemesis.crew": {
        // Who fights at a place and how: the people there ("here", kept while they are the same people;
        // again: true writes it anew), or people who walk in ("arrive"). Claude writes who and how; the
        // numbers come from the rank table and the fight book.
        const claude = this.deps.claude;
        if (!claude) throw new Error("this companion cannot reach Claude, so it cannot write crews");
        const store = await this.store(p.world);
        const lore = await this.lore(p.world);
        const mode = p.mode === "arrive" ? "arrive" : "here";
        const place = String(p.place ?? "").slice(0, 200);
        if (!place) throw new Error("place required");
        let town: { id: number; name: string } | undefined;
        let faction: NRecord | undefined;
        if ((p.town !== undefined && p.town !== null) || p.townName) ({ town, faction } = await this.placeOf(p.world, store, p));
        // The GM's pick (a crew that walks in from elsewhere, or a scene Map Maker did not make).
        if (p.faction) faction = store.get("factions", String(p.faction)) ?? faction;
        if (!faction) throw new Error("pick a faction: Nemesis needs to know whose people they are");
        const culture = cultureOf(faction, lore);
        if (!culture) throw new Error(`Nemesis knows no culture for the ${faction.name}`);
        const folk = (await this.folkBook(p.world, [culture])).cultures[culture]!;
        const text = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);
        const people: CrewPerson[] = (Array.isArray(p.people) ? p.people : []).slice(0, 300)
          .map((x: Record<string, unknown>) => ({
            seed: text(x?.seed, 200), name: text(x?.name, 120), species: text(x?.species, 120).toLowerCase(), kind: text(x?.kind, 40) || "commoner",
            role: text(x?.role, 120) || "townsperson", ...(x?.person ? { person: text(x.person, 120) } : {}),
          }))
          .filter((x: CrewPerson) => x.seed && x.name);
        if (mode === "here" && !people.length) throw new Error("nobody here to make a crew of");
        const dir = this.worldDir(p.world);
        const id = mode === "here" ? hereId(place) : `arrive-${Date.now().toString(36)}`;
        if (mode === "here" && !p.again) {
          const had = (await loadCrews(dir)).find((c) => c.id === id);
          if (had && stillFits(had, people)) return this.crewOut(had, folk, true);
        }
        const count = p.count ? Math.max(1, Math.min(MAX_WALK_INS, Math.floor(Number(p.count)) || 1)) : undefined;
        const key = `${p.world}|${id}`;
        let job = this.crewJobs.get(key);
        if (!job) {
          job = (async () => {
            const crew = await writeCrew({
              claude, model: this.deps.model, world: p.world, id,
              input: {
                mode, place, ...(p.scene ? { scene: text(p.scene, 200) } : {}), ...(town ? { town } : {}), faction, culture, way: lore?.cultures?.[culture]?.way, folk, people,
                persons: store.list("persons"), ...(count ? { count } : {}), ...(p.note ? { note: text(p.note, 2000) } : {}),
              },
            });
            await saveCrew(dir, crew);
            return crew;
          })();
          this.crewJobs.set(key, job);
          job.finally(() => this.crewJobs.delete(key)).catch(() => undefined);
        }
        return this.crewOut(await job, folk, false);
      }
      case "nemesis.crewGet": {
        // A kept crew, by id or by the place whose people it is, with its actors' data.
        const crews = await loadCrews(this.worldDir(p.world));
        const crew = crews.find((c) => c.id === String(p.id ?? "")) ?? (p.place ? crews.find((c) => c.id === hereId(String(p.place))) : undefined);
        if (!crew) return null;
        const folk = await this.folkOf(p.world, crew.culture);
        return this.crewOut(crew, folk ?? { species: [], manners: [] }, true);
      }
      case "nemesis.folkActors": {
        // The shared actors of background townsfolk: [{ culture, species, rank, kind }] -> { key: actor data }.
        // Of a species and kind when the culture has a fight book, else of a species and rank.
        const book = (await loadFolkBook(this.worldDir(p.world))) ?? { cultures: {} };
        const out: Record<string, unknown> = {};
        for (const w of (Array.isArray(p.wants) ? p.wants : []).slice(0, 100)) {
          const culture = book.cultures[String(w?.culture)];
          const species = culture?.species.find((s) => s.name === String(w?.species));
          if (species && culture?.fight && isFightKind(w?.kind)) {
            const a = fightActorData({ world: p.world, culture: String(w.culture), book: culture.fight, species, kind: w.kind });
            out[a.flags["georgios-nemesis"].folk] = a;
            continue;
          }
          const rank = String(w?.rank) as Rank;
          if (!species || !RANKS.includes(rank as (typeof RANKS)[number]) || rank === ("unranked" as Rank)) continue;
          const a = folkActorData({ world: p.world, culture: String(w.culture), species, rank });
          out[a.flags["georgios-nemesis"].folk] = a;
        }
        return out;
      }
      case "nemesis.writeup": {
        // The full card for someone already on record (a session's NPC, a seeded ruler), keeping what the table established.
        if (!this.deps.claude) throw new Error("this companion cannot reach Claude, so it cannot write people");
        const id = String(p.id ?? "");
        const key = `${p.world}|writeup|${id}`;
        let job = this.keepers.get(key);
        if (!job) {
          const claude = this.deps.claude;
          job = (async () => {
            const store = await this.store(p.world);
            const lore = await this.lore(p.world);
            const rec = store.get("persons", id);
            const folk = await this.folkOf(p.world, cultureOf(rec?.faction ? store.get("factions", rec.faction) : undefined, lore));
            const g = await writeUpPerson({ store, claude, atlas: await this.atlas(p.world), lore, id, note: p.note ? String(p.note).slice(0, 2000) : undefined, model: this.deps.model, folk });
            return { person: g.person, actor: this.actorFor(p.world, g.person) };
          })();
          this.keepers.set(key, job);
          job.finally(() => this.keepers.delete(key)).catch(() => undefined);
        }
        return await job;
      }
      case "nemesis.sketch": {
        // Seconds, not a minute: how a scene's person looks, moves and talks, for the GM to introduce them
        // while the full card is written. Someone already written gets theirs from the card.
        const store = await this.store(p.world);
        const { town, faction } = await this.placeOf(p.world, store, p);
        const post = postOf(p, town.id);
        if (!post.place || !post.role) throw new Error("place and role required");
        const had = personAt(store.list("persons"), post);
        if (had) return { sketch: sketchOf(had), existing: true };
        if (!this.deps.claude) throw new Error("this companion cannot reach Claude, so it cannot sketch people");
        const key = `${p.world}|${postKey(post)}`;
        let job = this.sketches.get(key);
        if (!job) {
          const claude = this.deps.claude;
          job = (async () => {
            const lore = await this.lore(p.world);
            const culture = cultureOf(faction, lore);
            const book = await loadFolkBook(this.worldDir(p.world));
            const species = String(p.species ?? "").slice(0, 120);
            const name = String(p.name ?? "").slice(0, 120);
            const folk = culture ? book?.cultures[culture] : undefined;
            return writeSketch({
              claude, model: this.deps.sketchModel ?? "opus",
              input: {
                name, species, role: post.role, scene: post.scene, town: town.name, faction: faction?.name,
                anatomy: folk?.species.find((s) => s.name === species)?.anatomy,
                ...(folk?.species.find((s) => s.name === species)?.biology ? { body: bodyOf(folk, species, { name }) } : {}),
                culture, way: culture ? lore?.cultures?.[culture]?.way : undefined,
              },
            });
          })();
          this.sketches.set(key, job);
          job.catch(() => this.sketches.delete(key));
        }
        return { sketch: await job, existing: false };
      }
      case "nemesis.keeper": {
        // One of a scene's main people: their record if Nemesis wrote them before, else Claude writes them now,
        // keeping the sketch the GM may already have read out.
        const store = await this.store(p.world);
        const { town, faction } = await this.placeOf(p.world, store, p);
        if (!faction) throw new Error(`no faction holds ${town.name}, so Nemesis cannot write its people`);
        const post = postOf(p, town.id);
        if (!post.place || !post.role) throw new Error("place and role required");
        const had = personAt(store.list("persons"), post);
        if (had) return { person: had, actor: had.static?.ac ? this.actorFor(p.world, had) : undefined, existing: true };
        if (!this.deps.claude) throw new Error("this companion cannot reach Claude, so it cannot write people");
        const key = `${p.world}|${postKey(post)}`;
        let job = this.keepers.get(key);
        if (!job) {
          const claude = this.deps.claude;
          const rank: Rank = RANKS.includes(p.rank) && p.rank !== "unranked" ? (p.rank as Rank) : rankOfKind(p.kind);
          const given = p.sketch && typeof p.sketch === "object" ? (p.sketch as Partial<Sketch>) : undefined;
          job = (async () => {
            const sketch = given ?? (await this.sketches.get(key)?.catch(() => undefined));
            const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 2000) : undefined);
            const lore = await this.lore(p.world);
            const folk = await this.folkOf(p.world, cultureOf(faction, lore));
            const species = p.species ? String(p.species).slice(0, 120) : undefined;
            const name = p.name ? String(p.name).slice(0, 120) : undefined;
            const hasBody = !!species && !!folk?.species.find((s) => s.name === species)?.biology;
            const g = await generatePerson({
              store, claude, atlas: await this.atlas(p.world), lore, tables: {}, folk,
              req: {
                faction: faction.id, rank, home: town.id, superior: null, post,
                pin: {
                  name, species, role: post.role,
                  look: text(sketch?.look), voice: text(sketch?.voice), mannerisms: text(sketch?.mannerisms),
                  ...(hasBody ? { body: bodyOf(folk, species!, { name }) } : {}),
                },
                note: p.note ? String(p.note).slice(0, 2000) : undefined,
              },
              model: this.deps.model,
            });
            this.sketches.delete(key);
            // Their portrait, already being painted from the sketch: theirs now, from that description.
            let person = g.person;
            const early = await this.keeperArt.get(key)?.catch(() => undefined);
            this.keeperArt.delete(key);
            if (early && (await this.deps.portraits?.claim(early.job, person.id))) {
              person = { ...person, art: { ...(person.art ?? {}), prompt: early.description } };
              await store.put("persons", person);
            }
            return { person, actor: this.actorFor(p.world, person), ...(early ? { job: early.job } : {}) };
          })();
          this.keepers.set(key, job);
          job.finally(() => this.keepers.delete(key)).catch(() => undefined);
        }
        return { ...(await job), existing: false };
      }
      case "nemesis.correct": {
        // A misheard name or a wrong detail, fixed in every record (preview unless apply).
        const store = await this.store(p.world);
        const rules = parseRules(p.names, p.details);
        const only = Array.isArray(p.only) ? p.only.map(String) : undefined;
        const out = await correctRecords(store, rules, { apply: p.apply === true, only });
        return { records: out.records, ...(p.apply === true ? { undo: out.undo } : {}) };
      }
      case "nemesis.restore": {
        // Undo of a correction: the records exactly as they were (each still checked).
        const store = await this.store(p.world);
        const items = (Array.isArray(p.records) ? p.records : []).filter((x: any) => KINDS.includes(x?.kind) && x?.record?.id);
        await store.putMany(items.map((x: any) => ({ kind: x.kind as Kind, record: x.record as NRecord })));
        return { restored: items.length };
      }
      case "nemesis.reshape": {
        // Someone written in a body their species does not have: their body lines rewritten to their form.
        if (!this.deps.claude) throw new Error("this companion cannot reach Claude, so it cannot rewrite people");
        const store = await this.store(p.world);
        const rec = store.get("persons", String(p.id));
        if (!rec) throw new Error(`no person "${p.id}"`);
        if (rec.flags?.plotLocked) throw new Error(`${rec.name} is plot-locked: the GM writes them, not Claude`);
        const folk = await this.folkOf(p.world, cultureOf(rec.faction ? store.get("factions", rec.faction) : undefined, await this.lore(p.world)));
        const species = String(rec.species ?? "").trim().toLowerCase();
        if (!folk?.species.find((s) => s.name === species)?.biology) throw new Error(`the folk book has no biology for "${rec.species}" yet`);
        const sex = SEXES.includes(p.sex) ? p.sex : rec.sex;
        const body = bodyOf(folk, species, { sex, name: rec.name });
        if (!body.sex) throw new Error(`say which form ${rec.name} is: ${folk.species.find((s) => s.name === species)!.biology!.forms.map((f) => f.sex).join(" or ")}`);
        const { person, changed } = await reshapePerson({ claude: this.deps.claude, rec, body, note: p.note ? String(p.note).slice(0, 1000) : undefined, model: this.deps.model });
        await store.put("persons", person);
        return { person, actor: person.static?.ac ? this.actorFor(p.world, person) : undefined, changed };
      }
      case "nemesis.warmArt":
        // The GM opened a scene with someone to paint: the art server starts now, not after the card.
        return { warming: !!this.deps.portraits?.available && this.deps.portraits.warmSoon() };
      case "nemesis.keeperPortrait": {
        // A scene's keeper, painted from the sketch while Claude writes the full card (nemesis.keeper
        // then claims the portrait). Someone already written keeps theirs.
        const q = this.deps.portraits;
        if (!q?.available) return { unavailable: true };
        const store = await this.store(p.world);
        const { town, faction } = await this.placeOf(p.world, store, p);
        const post = postOf(p, town.id);
        if (!post.place || !post.role) throw new Error("place and role required");
        if (personAt(store.list("persons"), post)) return { existing: true };
        const sketch = p.sketch && typeof p.sketch === "object" && typeof p.sketch.look === "string" && p.sketch.look.trim() ? (p.sketch as Sketch) : undefined;
        if (!sketch) throw new Error("the sketch is needed to paint them before their card");
        if (!this.deps.claude) throw new Error("this companion cannot reach Claude, so it cannot describe the portrait");
        const key = `${p.world}|${postKey(post)}`;
        let job = this.keeperArt.get(key);
        if (!job) {
          const claude = this.deps.claude;
          job = (async () => {
            const lore = await this.lore(p.world);
            const culture = cultureOf(faction, lore);
            const book = await loadFolkBook(this.worldDir(p.world));
            const species = String(p.species ?? "").slice(0, 120);
            const folk = culture ? book?.cultures[culture] : undefined;
            const sp = folk?.species.find((s) => s.name === species);
            const description = await writeKeeperArt({
              claude, model: this.deps.model,
              input: { species, role: post.role, scene: post.scene, town: town.name, sketch, anatomy: sp?.anatomy, ...(sp?.biology ? { body: bodyOf(folk, species, { name: String(p.name ?? "") }) } : {}) },
            });
            // A stand-in folder until the card is written and claims it.
            return { job: q.add(p.world, `pending-${slug(postKey(post))}`, description).id, description };
          })();
          this.keeperArt.set(key, job);
          job.catch(() => this.keeperArt.delete(key));
        }
        const out = await job;
        return out ? { job: out.job, description: out.description } : { unavailable: true };
      }
      case "nemesis.generate": {
        if (!this.deps.claude) throw new Error("this companion cannot reach Claude, so it cannot write people");
        const rank = String(p.rank) as Rank;
        if (!RANKS.includes(rank as (typeof RANKS)[number]) || rank === ("unranked" as Rank)) throw new Error(`rank must be one of ${RANKS.filter((r) => r !== "unranked").join(", ")}`);
        const store = await this.store(p.world);
        const lore = await this.lore(p.world);
        const folk = await this.folkOf(p.world, cultureOf(store.get("factions", String(p.faction)), lore));
        const g = await generatePerson({
          store, claude: this.deps.claude, atlas: await this.atlas(p.world), lore, tables: await loadSeedTables(this.dataDir), folk,
          req: { faction: String(p.faction), rank, home: p.home === undefined ? undefined : Number(p.home), superior: p.superior ? String(p.superior) : undefined, note: p.note ? String(p.note).slice(0, 2000) : undefined, seed: p.seed === undefined ? undefined : Number(p.seed) },
          model: this.deps.model,
        });
        return { person: g.person, actor: this.actorFor(p.world, g.person), tries: g.tries };
      }
      case "nemesis.actor": {
        const person = (await this.store(p.world)).get("persons", String(p.id));
        if (!person) throw new Error(`no person "${p.id}"`);
        // A plot character the GM keeps without numbers (Mairy) still gets a sheet; anyone else is written up first.
        if (!person.static?.ac && !person.flags?.plotLocked) throw new Error(`${person.name} has no stat block yet`);
        return this.actorFor(p.world, person);
      }
      case "nemesis.portrait": {
        const q = this.deps.portraits;
        if (!q?.available) throw new Error("artgen is not installed beside this companion, so it cannot paint portraits");
        const store = await this.store(p.world);
        let person = store.get("persons", String(p.id));
        if (!person) throw new Error(`no person "${p.id}"`);
        // A reroll with corrections (notes), or one that drops the earlier corrections (forget).
        const forget = p.forget === true;
        if ((typeof p.notes === "string" && p.notes.trim()) || forget) {
          const art = { ...(person.art ?? {}) };
          const base = art.base ?? art.prompt ?? person.look;
          if (!base) throw new Error(`${person.name} has no portrait prompt or look`);
          const notes = nextNotes(art.notes, p.notes, forget);
          let prompt = base;
          if (notes.length) {
            const claude = this.deps.claude;
            if (!claude) throw new Error("this companion cannot reach Claude, so it cannot read the corrections");
            const folk = await this.folkOf(p.world, cultureOf(person.faction ? store.get("factions", person.faction) : undefined, await this.lore(p.world)));
            const sp = folk?.species.find((s) => s.name === String(person!.species ?? "").trim().toLowerCase());
            const body = sp?.biology ? bodyOf(folk, sp.name, { sex: person.sex, name: person.name }) : undefined;
            prompt = await revisePortrait({ claude, model: this.deps.sketchModel ?? "opus", input: { base, species: person.species, look: person.look, notes, ...(body ? { body } : {}) } });
          }
          person = { ...person, art: { ...art, base, notes, prompt } };
          await store.put("persons", person);
        }
        const prompt = person.art?.prompt ?? person.look;
        if (!prompt) throw new Error(`${person.name} has no portrait prompt or look`);
        const job = q.add(p.world, person.id, prompt, p.seed === undefined ? undefined : Number(p.seed));
        return { job: job.id, state: job.state };
      }
      case "nemesis.job": {
        const job = this.deps.portraits?.get(String(p.id));
        if (!job) throw new Error("no such portrait job (the companion may have restarted)");
        return { id: job.id, world: job.world, person: job.person, state: job.state, files: job.files, error: job.error, last: job.log.at(-1) };
      }
      default:
        throw new Error(`unknown method ${method}`);
    }
  }
}

/**
 * Crews in Foundry: who fights when a scene turns violent, as one GM page with the math done.
 * - A crowded place Nemesis cast (three or more background townsfolk) gets its crew written in
 *   the background the first time the GM opens it, and kept while its people are the same.
 * - The Crew tool (Georgios' Modules) writes one on demand: from the people here (the selected
 *   tokens, else everyone Nemesis knows on the scene) or people who walk in, with a note.
 * Standouts get an actor of their own (their token points at it); walk-ins are placed in the middle
 * of the view as enemies. Everyone else keeps the sheet of their kind from the fight book.
 */

import { esc, pickWorld } from "./board-html.js";
import { crewHtml } from "./crew-html.js";
import { folder } from "./people.js";
import { track } from "./progress.js";

const MODULE_ID = "georgios-nemesis";
const MAP_MAKER = "georgios-map-maker";
const ROOT = "Georgios' Nemesis";

/** { rpc, t, NotRunning, folkActors, placeOf, worldFor } from main.js and cast.js. */
let api = null;
const writing = new Map();

const active = (id) => !!game.modules.get(id)?.active;

export function initCrew(deps) {
  api = deps;
  game.settings.register(MODULE_ID, "crewTrouble", { name: "GN.Crew.Setting", hint: "GN.Crew.SettingHint", scope: "world", config: true, type: Boolean, default: true });
}

/** The people Nemesis knows on a scene (or among these tokens), as the companion wants them. */
function peopleOf(tokens) {
  const out = [];
  for (const tk of tokens) {
    const c = tk.getFlag(MODULE_ID, "cast");
    if (c) {
      out.push({ seed: c.orig ?? tk.id, name: c.name, species: c.species, kind: c.kind ?? "commoner", role: c.label ?? c.role, ...(c.person ? { person: c.person } : {}) });
      continue;
    }
    const pid = tk.actor?.getFlag(MODULE_ID, "person");
    if (pid) out.push({ seed: `token:${tk.id}`, name: tk.actor.name, species: tk.actor.system?.details?.type?.subtype ?? "", kind: "commoner", role: "", person: pid });
  }
  return out;
}

/** The token on a scene that stands for a crew member (by Map Maker's seed, or the token id). */
function tokenOf(scene, seed) {
  if (seed.startsWith("token:")) return scene.tokens.get(seed.slice(6));
  return scene.tokens.find((tk) => tk.getFlag(MODULE_ID, "cast")?.orig === seed);
}

/** A place's name without Map Maker's asset pack: "Narkoc: Temple". */
const placeLabel = (scene) => String(scene.name ?? "").replace(/\s*\([^)]*\)\s*$/, "");

/** The same without its town when the crew's folder already names it: "Temple". */
const placeIn = (scene, town) => {
  const s = placeLabel(scene);
  return town && s.toLowerCase().startsWith(`${town.toLowerCase()}:`) ? s.slice(town.length + 1).trim() : s;
};

/**
 * After the cast of a Map Maker place: its crew, when it is crowded and the GM wants it. Kept
 * crews come back at once; a new one shows in the corner panel while Claude writes it.
 */
export function troubleAt(scene, { world, townName, place, after }) {
  if (!game.settings.get(MODULE_ID, "crewTrouble")) return;
  (async () => {
    // The place's keepers first (written by Claude on a first visit), so they are people on record.
    await after;
    const people = peopleOf(scene.tokens.filter((tk) => tk.getFlag(MODULE_ID, "cast")));
    if (people.filter((p) => !p.person).length < 3) return;
    await makeCrew(scene, { world, mode: "here", place, scene: scene.name, townName, people }, { quiet: true });
  })().catch((e) => report(e));
}

function report(e) {
  if (e instanceof api.NotRunning) return;
  console.error(`${MODULE_ID} | crew`, e);
  if (!e.inPanel) ui.notifications.warn(`${api.t("Crew.Failed")}: ${e.message}`);
}

/**
 * Asks the companion for a crew and puts it in Foundry. quiet: from the cast (the panel shows a
 * row only if Claude has to write it). Returns the journal.
 */
async function makeCrew(scene, req, { quiet = false } = {}) {
  const key = `${req.world}|${req.mode}|${req.place}`;
  if (req.mode === "here" && writing.has(key)) return writing.get(key);
  const title = req.mode === "here" ? api.t("Crew.TroubleAt", { place: placeLabel(scene) }) : api.t("Crew.WalkIns", { place: placeLabel(scene) });
  let row = quiet ? null : track({ title, detail: api.t("Crew.Writing") });
  const slow = quiet ? setTimeout(() => (row = track({ title, detail: api.t("Crew.Writing") })), 1500) : null;
  const job = (async () => {
    try {
      const res = await api.rpc("nemesis.crew", req);
      clearTimeout(slow);
      const journal = await applyCrew(scene, res);
      row?.done({ open: journal.uuid, title: res.crew.name, detail: api.t("Crew.Ready") });
      return journal;
    } catch (e) {
      clearTimeout(slow);
      if (row) {
        row.fail(e.message);
        e.inPanel = true;
      }
      throw e;
    }
  })();
  if (req.mode === "here") {
    writing.set(key, job);
    job.finally(() => writing.delete(key)).catch(() => undefined);
  }
  return job;
}

/** The crew's page: found by its flag, written again when it changed, or made. */
async function crewJournal(crew, scene) {
  const name = crew.mode === "here" ? api.t("Crew.TroubleAt", { place: placeIn(scene, crew.town?.name) }) : crew.name;
  const content = crewHtml(crew, api.t);
  const have = game.journal.find((j) => j.getFlag(MODULE_ID, "crew") === crew.id && j.getFlag(MODULE_ID, "world") === crew.world);
  if (have) {
    const page = have.pages.contents[0];
    if (page && (page.text?.content !== content || page.name !== name || page.title?.show)) await page.update({ name, "text.content": content, "title.show": false });
    if (have.name !== name) await have.update({ name });
    return have;
  }
  const dir = await folder("JournalEntry", crew.town?.name ?? api.t("Outside"), await folder("JournalEntry", api.t("Crew.Folder"), await folder("JournalEntry", ROOT)));
  return JournalEntry.create({
    name, folder: dir.id,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    // The entry's title already names it; the page's own title would say it again.
    pages: [{ name, type: "text", title: { show: false, level: 1 }, text: { content, format: 1 } }],
    flags: { [MODULE_ID]: { world: crew.world, crew: crew.id } },
  });
}

/** A standout's own actor: made once, its sheet replaced when the crew is written again. */
async function standoutActor(crew, ref, data) {
  const have = game.actors.find((a) => a.getFlag(MODULE_ID, "crew") === crew.id && a.getFlag(MODULE_ID, "ref") === ref);
  if (have) {
    await have.deleteEmbeddedDocuments("Item", have.items.map((i) => i.id));
    const { items, ...rest } = data;
    await have.update(rest);
    await have.createEmbeddedDocuments("Item", items ?? [], { keepId: true });
    return have;
  }
  const dir = await folder("Actor", crew.town?.name ?? api.t("Outside"), await folder("Actor", api.t("Crew.Folder"), await folder("Actor", ROOT)));
  return Actor.create({ ...data, folder: dir.id });
}

/** Puts a crew in Foundry: its page, its standouts' actors, and its tokens (pointed at them, or placed). */
async function applyCrew(scene, res) {
  const { crew } = res;
  const journal = await crewJournal(crew, scene);
  const standouts = new Map();
  for (const [ref, data] of Object.entries(res.actors ?? {})) if (data) standouts.set(ref, await standoutActor(crew, ref, data));
  if (crew.mode === "here") {
    const ups = [];
    for (const m of crew.members) {
      const tk = tokenOf(scene, m.seed);
      if (!tk) continue;
      const actor = standouts.get(m.ref);
      const mark = tk.getFlag(MODULE_ID, "crew");
      if (actor) {
        if (tk.actorId !== actor.id || !tk.actorLink || mark?.actor !== actor.id) ups.push({ _id: tk.id, actorId: actor.id, actorLink: true, [`flags.${MODULE_ID}.crew`]: { id: crew.id, ref: m.ref, actor: actor.id } });
      } else if (mark) {
        // No longer a standout: the cast gives them their kind's sheet again on the next look.
        await tk.unsetFlag(MODULE_ID, "crew");
      }
    }
    if (ups.length) await scene.updateEmbeddedDocuments("Token", ups);
    return journal;
  }
  // Walk-ins: the shared actors of their kinds, then their tokens in the middle of the view.
  const rows = (res.folk ?? []).map((w) => ({ actorKey: w.key, folk: { species: w.species }, rank: w.rank, kind: w.kind }));
  const shared = rows.length ? await api.folkActors(crew.world, crew.culture, rows, res.fightV) : new Map();
  const docs = [];
  for (const m of crew.members) {
    const actor = standouts.get(m.ref) ?? shared.get(m.actorKey);
    if (!actor) continue;
    const name = `${m.name}, ${m.standout?.title ?? m.role}`;
    const doc = await actor.getTokenDocument({
      name, disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE, actorLink: !!standouts.get(m.ref), displayName: 30,
      ...(m.token ? { texture: { src: m.token } } : {}),
      flags: { [MODULE_ID]: { crew: { id: crew.id, ref: m.ref, ...(standouts.get(m.ref) ? { actor: actor.id } : {}) } } },
    });
    docs.push(doc.toObject());
  }
  const g = scene.grid.size;
  const step = Math.max(1, ...docs.map((d) => d.width ?? 1)) * g;
  const cols = Math.ceil(Math.sqrt(docs.length));
  const c = canvas.stage.pivot;
  const x0 = c.x - (cols * step) / 2;
  const y0 = c.y - (Math.ceil(docs.length / cols) * step) / 2;
  docs.forEach((d, n) => {
    const at = { x: x0 + (n % cols) * step, y: y0 + Math.floor(n / cols) * step };
    const snap = canvas.grid.getSnappedPoint?.(at, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX }) ?? at;
    Object.assign(d, { x: snap.x, y: snap.y });
  });
  if (docs.length) {
    const made = await scene.createEmbeddedDocuments("Token", docs);
    // Each unlinked walk-in's own actor keeps their name too.
    const named = made.filter((tk) => !tk.actorLink).map((tk) => ({ _id: tk.id, "delta.name": tk.name }));
    if (named.length) await scene.updateEmbeddedDocuments("Token", named);
  }
  return journal;
}

/** The crew page of a token that belongs to one (a standout or a walk-in), opened; false if none. */
export async function openCrewOf(tk) {
  const mark = tk.getFlag(MODULE_ID, "crew");
  if (!mark?.id) return false;
  const j = game.journal.find((x) => x.getFlag(MODULE_ID, "crew") === mark.id);
  if (!j) return false;
  j.sheet?.render(true);
  return true;
}

/**
 * The Crew tool: who fights here (the selected tokens, else everyone Nemesis knows on the scene)
 * or who walks in (a faction, how many, a note). Claude writes it; the page opens when it is done.
 */
export async function crewDialog() {
  const t = api.t;
  const scene = canvas?.scene;
  if (!scene) return ui.notifications.warn(t("PlaceNoScene"));
  let world;
  let factions;
  try {
    const where = active(MAP_MAKER) && scene.getFlag(MAP_MAKER, "city") ? api.placeOf(scene) : null;
    world = await api.worldFor(where?.mapWorld);
    if (!world) {
      const worlds = await api.rpc("nemesis.worlds");
      world = pickWorld(worlds, [])?.id;
    }
    if (!world) return ui.notifications.warn(t("NoWorlds"));
    factions = await api.rpc("nemesis.list", { world, kind: "factions" });
    const selected = canvas.tokens.controlled.map((o) => o.document);
    const here = peopleOf(selected.length ? selected : scene.tokens.contents);
    const sceneFaction = scene.tokens.find((tk) => tk.getFlag(MODULE_ID, "cast")?.faction)?.getFlag(MODULE_ID, "cast")?.faction;
    const opts = factions.map((f) => `<option value="${esc(f.id)}" ${f.id === sceneFaction ? "selected" : ""}>${esc(f.name)}</option>`).join("");
    const form = await foundry.applications.api.DialogV2.prompt({
      window: { title: t("Crew.Title", { place: placeLabel(scene) }), icon: "fa-solid fa-people-group" },
      content: `<div class="gn-form gn-crew-form">
        <label class="gn-check"><input type="radio" name="mode" value="here" ${here.length ? "checked" : "disabled"}> ${esc(t(selected.length ? "Crew.HereSelected" : "Crew.HereAll", { n: here.length }))}</label>
        <label class="gn-check"><input type="radio" name="mode" value="arrive" ${here.length ? "" : "checked"}> ${esc(t("Crew.Arrive"))}</label>
        <label>${esc(t("Crew.Faction"))} <select name="faction">${opts}</select></label>
        <label>${esc(t("Crew.Count"))} <input type="number" name="count" min="1" max="16" placeholder="${esc(t("Crew.CountHint"))}"></label>
        <label>${esc(t("Note"))} <textarea name="note" rows="3" maxlength="2000" placeholder="${esc(t("Crew.NoteHint"))}"></textarea></label>
      </div>`,
      ok: { label: t("Crew.Go"), icon: "fa-solid fa-people-group", callback: (_e, button) => Object.fromEntries(new FormData(button.form)) },
      rejectClose: false,
    });
    if (!form?.mode) return;
    const where2 = where ?? { place: `scene:${scene.id}`, townName: null };
    const req = {
      world, mode: form.mode, place: where2.place, scene: scene.name, ...(where2.townName ? { townName: where2.townName } : {}),
      ...(form.faction ? { faction: form.faction } : {}), ...(form.note?.trim() ? { note: form.note.trim() } : {}),
      ...(form.mode === "arrive" && Number(form.count) > 0 ? { count: Number(form.count) } : {}),
      ...(form.mode === "here" ? { people: here, again: true } : { people: peopleOf(scene.tokens.contents) }),
    };
    const journal = await makeCrew(scene, req);
    journal?.sheet?.render(true);
  } catch (e) {
    if (e instanceof api.NotRunning) return ui.notifications.warn(t("NotRunning"));
    report(e);
  }
}

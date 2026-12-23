/**
 * A crew's overview page (pure HTML, no Foundry): who they are and what sets them off, what it
 * adds up to, how the fight goes, the standouts in full, everyone's stance and numbers in one
 * table, and each kit (kind and species) with its attacks and traits.
 */

import { esc } from "./board-html.js";

const WHEN = { reaction: "reaction", bonus: "bonus action", passive: "" };
const num = (n) => Number(n ?? 0).toLocaleString("en");

/** "AC 15 · HP 400 · +10 to hit · 1 attack a round, about 20 damage · DC 16" */
export function statText(s, t) {
  return t("Crew.Stat", { ac: s.ac, hp: num(s.hp), hit: s.toHit, n: s.attacksPerRound, dmg: num(s.perRound), dc: s.dc });
}

function attackLi(a) {
  return `<li><strong>${esc(a.name)}</strong> ${num(a.avg)} (${esc(a.dice)}) ${esc(a.type)}${a.kind === "ranged" ? ", ranged" : ""}</li>`;
}

function powerLi(p) {
  const dmg = p.dice ? `, ${num(p.avg)} (${esc(p.dice)}) damage, half on a save` : "";
  return `<li><strong>${esc(p.name)}</strong> (${esc(String(p.save).toUpperCase())} save DC ${p.dc}, ${esc(p.area)}${p.recharge ? `, recharge ${p.recharge >= 6 ? 6 : `${p.recharge}-6`}` : ""}): ${esc(p.effect)}${dmg}.${p.text ? ` ${esc(p.text)}` : ""}</li>`;
}

function traitLi(x) {
  const when = WHEN[x.when] ?? "";
  return `<li><strong>${esc(x.name)}</strong>${when ? ` (${esc(when)})` : ""}: ${esc(x.text)}</li>`;
}

function trickLi(x, t) {
  return `<li><strong>${esc(x.name)}</strong> (${esc(t("Crew.Trick", { sphere: x.sphere, intensity: x.intensity ?? "Moderate", size: x.size, line: x.line }))}): ${esc(x.text)} <em>${esc(x.guide)}</em></li>`;
}

function kitList(s, t) {
  return `<ul>${s.attacks.map(attackLi).join("")}${s.power ? powerLi(s.power) : ""}${s.traits.map(traitLi).join("")}${s.trick ? trickLi(s.trick, t) : ""}</ul>`;
}

/** The overview page of a crew. t: the module's translate. */
export function crewHtml(crew, t) {
  const members = crew.members ?? [];
  const fighters = members.filter((m) => m.stance === "fights" || m.stance === "shields");
  const standouts = members.filter((m) => m.standout);
  // One kit per kind and species among the background people: the sheet they share.
  const kits = new Map();
  for (const m of members) {
    if (m.standout || m.person) continue;
    const key = `${m.kind}|${m.species}`;
    if (!kits.has(key)) kits.set(key, { m, names: [] });
    kits.get(key).names.push(m.name);
  }
  const row = (m) => `<tr><td><strong>${esc(m.name)}</strong><br><small>${esc([m.species, m.standout ? m.standout.title : m.role].filter(Boolean).join(", "))}${m.person ? ` (${esc(t("Crew.OwnCard"))})` : ""}</small></td><td>${esc(m.stance)}</td><td>${m.stat.ac}</td><td>${num(m.stat.hp)}</td><td>+${m.stat.toHit}</td><td>${num(m.stat.perRound)}</td><td>${esc(m.does)}</td></tr>`;
  return [
    `<div class="gn-crew">`,
    `<p class="gn-crew-who"><em>${esc(crew.who)}</em></p>`,
    `<p><strong>${esc(t("Crew.Spark"))}:</strong> ${esc(crew.spark)}</p>`,
    `<p class="gn-crew-sum">${esc(t("Crew.Sum", { n: fighters.length, of: members.length, total: num(crew.total), half: num(Math.round(crew.total / 2)) }))}</p>`,
    `<h2>${esc(t("Crew.HowItGoes"))}</h2><ul><li><strong>${esc(t("Crew.Opening"))}:</strong> ${esc(crew.opening)}</li><li><strong>${esc(t("Crew.Turns"))}:</strong> ${esc(crew.turns)}</li><li><strong>${esc(t("Crew.Breaks"))}:</strong> ${esc(crew.breaks)}</li></ul>`,
    standouts.length
      ? `<h2>${esc(t("Crew.Standouts"))}</h2>${standouts.map((m) => `<h3>${esc(m.name)}, ${esc(m.standout.title)}</h3><p><em>${esc([m.species, t(`Rank.${m.rank}`), m.standout.combatRole ? t(`CombatRoles.${m.standout.combatRole}`) : ""].filter(Boolean).join(", "))}.</em> ${esc(m.standout.tactic)}</p><p>${esc(statText(m.stat, t))}</p>${kitList(m.stat, t)}`).join("")}`
      : "",
    `<h2>${esc(t("Crew.Who"))}</h2>`,
    `<table class="gn-crew-table"><thead><tr><th>${esc(t("Crew.Col.Who"))}</th><th>${esc(t("Crew.Col.Stance"))}</th><th>AC</th><th>HP</th><th>${esc(t("Crew.Col.Hit"))}</th><th>${esc(t("Crew.Col.Round"))}</th><th>${esc(t("Crew.Col.Does"))}</th></tr></thead><tbody>${members.map(row).join("")}</tbody></table>`,
    kits.size
      ? `<h2>${esc(t("Crew.Kits"))}</h2>${[...kits.values()].map(({ m, names }) => `<h3>${esc(m.called ? `${m.called} (${m.kind})` : m.kind)}, ${esc(m.species)}</h3><p><small>${esc(names.join(", "))}</small></p><p>${esc(statText(m.stat, t))}</p>${kitList(m.stat, t)}`).join("")}`
      : "",
    crew.lines?.length ? `<h2>${esc(t("Crew.Lines"))}</h2><ul>${crew.lines.map((l) => `<li><em>"${esc(l)}"</em></li>`).join("")}</ul>` : "",
    crew.note ? `<p class="gn-hint">${esc(t("Crew.FromNote", { note: crew.note }))}</p>` : "",
    `</div>`,
  ].filter(Boolean).join("\n");
}

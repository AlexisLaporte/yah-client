import { sessionConnection } from './connexions'
import type { Link } from './connexions'
import { groupOfRole, isManagerOf, loadGroups } from './groups'
import { TRANSVERSE, actorRows, addressOf, adoptedGroups, originOf, renamer, textOf, textsStamp } from './store'
import type { ActorRow, Text } from './store'
import { S } from './state'
import type { Entry, Fiche, Role } from './state'
import { key } from './util'

// ---------- Fiches des rôles ----------
// Les rôles que yah tient (store.ts), actifs ou archivés, avec leur fiche, pour les groupes adoptés
// ici et les rôles transverses. Le groupe d'un rôle est celui que yah lui donne (« _ » : transverse).

function roleOf(actor: ActorRow, groups: Awaited<ReturnType<typeof loadGroups>>): Role {
  const group = actor.group ?? ''
  const name = actor.name.normalize('NFC')
  const own = groups.find(one => one.name === group)
  const isInTree = !!own?.members.some(member => key(member) === key(name))
  return { name, group, path: addressOf(actor.group ?? TRANSVERSE, 'role', name), formerNames: actor.formerNames ?? [], isManager: isManagerOf(own, name), ...(group && !isInTree ? { isOutOfTree: true } : {}), ...(actor.team ? { team: actor.team } : {}), ...(actor.helps ? { helps: actor.helps } : {}) }
}

// Les rôles qui ont une fiche, actifs ou archivés (isArchived), par nom ; relus quand le cache change.
let rolesCache = { stamp: '', list: [] as Role[], archived: [] as Role[], cards: new Map<string, Text>() }

async function refreshRoles($: any, via: Link) {
  const stamp = await textsStamp($, via)
  if (stamp === rolesCache.stamp) return rolesCache
  const groups = await loadGroups($, via)
  const adopted = new Set(await adoptedGroups($, via))
  const shown: [ActorRow, Text][] = []
  for (const actor of await actorRows($, via)) {
    if (actor.group !== null && !adopted.has(actor.group)) continue
    const card = await textOf($, 'card', actor.name, via)
    if (card) shown.push([actor, card])
  }
  const byName = (list: [ActorRow, Text][]) => list.map(([actor]) => roleOf(actor, groups)).sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  rolesCache = {
    stamp,
    list: byName(shown.filter(([actor]) => actor.status === 'active')),
    archived: byName(shown.filter(([actor]) => actor.status === 'archived')),
    cards: new Map(shown.map(([actor, card]) => [addressOf(actor.group ?? TRANSVERSE, 'role', actor.name.normalize('NFC')), card])),
  }
  return rolesCache
}

export async function roles($: any, via: Link = sessionConnection()): Promise<Role[]> {
  return (await refreshRoles($, via)).list
}

// La fiche d'un rôle, par son adresse.
export async function roleDoc($: any, role: Role, via: Link = sessionConnection()): Promise<Text | undefined> {
  return (await refreshRoles($, via)).cards.get(role.path)
}

// Un rôle transverse (sa fiche est dans le groupe « _ » de yah) : la session n'a pas de groupe.
export function isTransverse(): boolean {
  return !!S.fiche && !S.fiche.group
}

// Le groupe dont /role montre les fiches : celui de la session, sinon celui du
// dossier, si des rôles en sont ; undefined sinon (tout est montré).
export function focusGroup(all: Role[]): string | undefined {
  if (isTransverse()) return undefined
  for (const wanted of [S.group, S.dirGroup]) {
    const found = wanted && all.find(one => one.group && key(one.group) === key(wanted))
    if (found) return found.group
  }
  return undefined
}

// Les fiches du groupe et les transverses ; toutes sans groupe.
export function rolesOf(all: Role[], focus: string | undefined): Role[] {
  return focus ? all.filter(one => !one.group || one.group === focus) : all
}

// Un rôle par son nom, actuel ou ancien ; yah ne tient qu'une fiche par nom, tous groupes confondus.
export async function findRole($: any, name: string | undefined, via: Link = sessionConnection()): Promise<Role | undefined> {
  if (!name) return undefined
  const wanted = key((await renamer($, via))(name))
  return (await roles($, via)).find(one => key(one.name) === wanted)
}

export async function readFiche($: any, name: string | undefined, via: Link = sessionConnection()): Promise<Fiche | null> {
  const role = await findRole($, name, via)
  const doc = role && (await roleDoc($, role, via))
  if (!role || !doc) return null
  // Le brief du groupe peut encore nommer sa section d'un ancien nom du rôle.
  const sections = (await groupOfRole($, role.name, via))?.extra
  const extra = [role.name, ...role.formerNames].map(one => sections?.get(key(one))).find(Boolean) ?? ''
  return { ...role, text: doc.body, version: doc.version, extra, origin: originOf(doc), teamRules: await teamRulesOf($, role, via) }
}

// ---------- Les règles communes d'une équipe ----------
// Un chef les écrit dans sa fiche, sous ce titre ; chaque rôle dont il est le chef les reçoit sous la sienne.
export const TEAM_SECTION = 'Pour toute l\'équipe'

// Le texte de la section, jusqu'au prochain titre « ## » ou la fin ; '' si elle manque.
export function teamSection(card: string): string {
  const lines = card.split('\n')
  const start = lines.findIndex(line => line.trimEnd().replace('’', '\'') === `## ${TEAM_SECTION}`)
  if (start < 0) return ''
  const end = lines.findIndex((line, at) => at > start && /^##\s/.test(line))
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim()
}

// Son chef direct, et celui de la seconde équipe où il intervient ; rien ne descend de plus haut. Un chef
// archivé, ou dont cette machine ne lit pas la fiche (groupe non adopté) : rien.
async function teamRulesOf($: any, role: Role, via: Link): Promise<string> {
  const rename = await renamer($, via)
  const row = (await actorRows($, via)).find(one => key(one.name) === key(role.name))
  const chiefs = [
    ...(row?.manager && row.team ? [{ lead: row.manager, team: row.team }] : []),
    ...(role.helps ? [{ lead: role.helps.lead, team: role.helps.team }] : []),
  ]
  const parts: string[] = []
  for (const { lead, team } of chiefs) {
    const chief = await findRole($, rename(lead), via)
    if (!chief || key(chief.name) === key(role.name)) continue
    const text = teamSection((await roleDoc($, chief, via))?.body ?? '')
    if (text) parts.push(`\n\n## Règles de ton équipe « ${team} », tenues par « ${chief.name} »\n${text}`)
  }
  return parts.join('')
}

// Ce rôle est-il chef d'une équipe, la sienne ou celle où d'autres interviennent ?
export async function isChief($: any, name: string, via: Link = sessionConnection()): Promise<boolean> {
  const me = key(name)
  return (await actorRows($, via)).some(one => one.status === 'active' && ((one.manager !== null && key(one.manager) === me) || (!!one.helps && key(one.helps.lead) === me)))
}

// ---------- Rôles archivés ----------
// Un rôle archivé garde sa fiche dans yah, mais il sort des rôles, de l'annuaire et de la recherche,
// sur toutes les machines, et sa session ne s'ouvre plus, ne se réveille plus, ne reçoit plus de messages.

export async function archivedRoles($: any, via: Link): Promise<Role[]> {
  const { list, archived } = await refreshRoles($, via)
  return archived.filter(one => !list.some(live => key(live.name) === key(one.name)))
}

export async function archivedNamed($: any, name: string | undefined, via: Link = sessionConnection()): Promise<Role | undefined> {
  if (!name) return undefined
  const wanted = key((await renamer($, via))(name))
  return (await archivedRoles($, via)).find(one => key(one.name) === wanted)
}

// Une session dont le rôle est archivé.
export async function archivedOf($: any, entry: Entry, via: Link): Promise<Role | undefined> {
  return archivedNamed($, entry.role, via)
}

// Le nom complet d'un rôle : le titre « # … » de sa fiche, sinon son identifiant.
export function titleOf(fiche: Fiche): string {
  return /^#\s+(.+?)\s*$/.exec(fiche.text.split('\n')[0] ?? '')?.[1] ?? fiche.name
}

export function roleLabel(role: Role) {
  if (!role.group) return `${role.name} (transverse)`
  return `${role.name} (${role.isManager ? 'manager du ' : ''}groupe ${role.group})`
}

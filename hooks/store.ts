import { sessionConnection, sourceOf, stateDir } from './connexions'
import type { Link } from './connexions'
import { MACHINE, SHORT } from './registry'
import { S } from './state'
import { key, kindOf, readJson, writeAtomic } from './util'

// ---------- Ce que cette machine a de yah ----------
// yah (yah.ts) tient les fiches de rôle, le brief et l'en cours des groupes, l'organigramme (chaque
// rôle, son groupe, son manager, son statut) et les groupes (statut, dossier de travail) ; aucun
// fichier n'en est la source. La session du bail les relève dans un cache privé (yah/releve.json) :
// les textes par GET /texts, les rôles par GET /actors, les groupes par GET /projects. Toutes les
// sessions de la machine le lisent ici, sans réseau : un tour n'attend jamais yah, et yah injoignable,
// le cache sert.
//
// Une machine ne lit que les groupes qu'elle a adoptés (yah/adopted.json), et les rôles transverses
// (sans groupe dans yah, « _ » pour le mod) : un groupe nouveau dans yah ne devient des consignes ici
// qu'avec l'accord de la personne (outil role, adopt). La première fois, la liste reprend les groupes
// qu'avait le dossier ~/.claude/groups de la machine, quand ces textes y étaient des fichiers.

// Un texte de yah : la fiche d'un rôle (card, owner : le rôle), le brief ou l'en cours d'un groupe
// (owner : le groupe). machine, role, at : qui a écrit cette version, et quand.
export type TextKind = 'card' | 'brief' | 'current'
export type Text = { kind: TextKind; owner: string; version: number; body: string; machine?: string; role?: string; at?: number }
// Un rôle de yah, actif ou archivé ; group null : transverse. manages : un rôle qui a des rôles actifs
// sous lui, ou qui n'a pas de manager (yah le calcule). formerNames : ses anciens noms, qu'aucun autre rôle ne reprend ;
// absent d'un cache écrit par un mod qui ne les lisait pas. groupAt : quand cette machine l'a vu dans ce groupe pour la
// première fois sans l'avoir vu ailleurs depuis (noteGroups). team : son équipe, dont le manager est le chef ; helps : celle
// où il intervient en plus de la sienne (helps.ts) ; null ou absent : aucune, ou un yah qui ne connaît pas les équipes.
// craft : une équipe de métier ; la mission du rôle décide du quoi, son chef de métier de la façon de travailler.
export type Helps = { team: string; lead: string; group: string | null; craft?: boolean }
export type ActorRow = { name: string; group: string | null; manager: string | null; status: 'active' | 'archived'; manages: boolean; formerNames?: string[]; groupAt?: number; team?: string | null; helps?: Helps | null }
export type ProjectRow = { name: string; status: 'active' | 'archived'; folder: string | null; color?: string }
// Une relève : le repère de yah (since), la dernière relève complète (fullAt), et ce qu'elle tient, par clé.
export type Feed<T> = { since: number; fullAt: number; items: Record<string, T> }
export type Releve = { source: string; texts: Feed<Text>; actors: Feed<ActorRow>; projects: Feed<ProjectRow> }

export const TRANSVERSE = '_'
export const GROUP = /^[a-z0-9][a-z0-9_-]{0,62}$/

export function relevePath(via: Link) {
  return `${stateDir(via)}/releve.json`
}

function adoptedPath(via: Link = sessionConnection()) {
  return `${stateDir(via)}/adopted.json`
}

export function textId(kind: TextKind, owner: string) {
  return `${kind}/${key(owner)}`
}

// L'adresse d'un texte, telle qu'une session la lit en tête de ce qu'elle reçoit : pas un fichier.
export function addressOf(group: string, kind: 'role' | 'chantier', name = '') {
  return `yah://${group}/${kind === 'role' ? `roles/${name}` : kind}`
}

// Qui a écrit une version : « version 3 de yah, écrite sur server-1 par « api lead » ».
export function originOf(text: Text) {
  const where = text.machine && MACHINE.test(text.machine) ? text.machine : undefined
  const who = text.role && SHORT.test(text.role) ? text.role : undefined
  return `version ${text.version} de yah${where ? `, écrite sur ${where}${who ? ` par « ${who} »` : ''}` : ''}`
}

// Chaque relève lue, par son chemin : une par organisation.
type Read = { mtimeMs: number; releve: Releve | null; renamed: Map<string, string> }
const caches = new Map<string, Read>()

// Le cache tel que la session du bail l'a écrit en dernier ; undefined avant la première relève complète
// (ou sans client), si la conversation n'a pas d'organisation, ou s'il vient d'une autre source que la sienne.
async function cacheOf($: any, via: Link): Promise<(Read & { releve: Releve }) | undefined> {
  if (!S.base || !via) return undefined
  const path = relevePath(via)
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat?.kind !== 'file') return undefined
  let cache = caches.get(path)
  if (!cache || stat.mtimeMs !== cache.mtimeMs) {
    const raw = await readJson($, path)
    const isReady = (feed: any) => feed && typeof feed.items === 'object' && feed.items
    const releve: Releve | null = raw && isReady(raw.texts) && isReady(raw.actors) && isReady(raw.projects) ? raw : null
    cache = { mtimeMs: stat.mtimeMs, releve, renamed: releve ? renamedOf(releve.actors.items) : new Map() }
    caches.set(path, cache)
  }
  // Relevé auprès d'un autre serveur, ou sous un autre nom de machine : il ne sert pas.
  const source = sourceOf(via)
  return cache.releve && (!source || cache.releve.source === source) ? { ...cache, releve: cache.releve } : undefined
}

export async function readReleve($: any, via: Link = sessionConnection()): Promise<Releve | null> {
  return (await cacheOf($, via))?.releve ?? null
}

// ---------- Un rôle renommé ----------
// yah garde les anciens noms d'un rôle (formerNames). Ce que cette machine a écrit sous l'un d'eux (les
// inscriptions des sessions, la mémoire des réveils, une liste de tâches) se lit sous le nom actuel.

// Ancien nom (key) → nom actuel. Le nom d'un rôle en place n'en désigne jamais un autre.
function renamedOf(actors: Record<string, ActorRow>): Map<string, string> {
  const renamed = new Map<string, string>()
  for (const one of Object.values(actors)) {
    for (const former of one.formerNames ?? []) if (key(former) === key(one.name) || !actors[key(former)]) renamed.set(key(former), one.name)
  }
  return renamed
}

// Le nom actuel d'un rôle, d'après la relève ; tel quel s'il n'a pas changé.
export async function renamer($: any, via: Link = sessionConnection()): Promise<<T extends string | null | undefined>(name: T) => T> {
  const renamed = (await cacheOf($, via))?.renamed
  return <T extends string | null | undefined>(name: T) => ((name && renamed?.get(key(name))) ?? name) as T
}

// Une relève reçue par morceaux, remise d'accord avec elle-même : la fiche d'un rôle renommé passe sous son nom
// actuel si yah ne l'a pas encore redonnée, et un manager ou un auteur renommé prend le sien.
export function followRenames(releve: Releve) {
  const { actors, texts } = releve
  const renamed = renamedOf(actors.items)
  if (!renamed.size) return
  for (const one of Object.values(actors.items)) {
    for (const former of one.formerNames ?? []) {
      if (key(former) === key(one.name)) continue
      const old = texts.items[textId('card', former)]
      if (old) texts.items[textId('card', one.name)] ??= { ...old, owner: one.name }
      delete texts.items[textId('card', former)]
    }
  }
  const current = (name: string) => renamed.get(key(name)) ?? name
  for (const [id, one] of Object.entries(actors.items)) {
    actors.items[id] = { ...one, manager: one.manager && current(one.manager), ...(one.helps ? { helps: { ...one.helps, lead: current(one.helps.lead) } } : {}) }
  }
  for (const [id, one] of Object.entries(texts.items)) if (one.role) texts.items[id] = { ...one, role: current(one.role) }
}

// Date chaque rôle dans son groupe : l'heure de la relève précédente s'il n'en a pas bougé, sinon maintenant.
export function noteGroups(before: Record<string, ActorRow>, releve: Releve, now: number) {
  const { items } = releve.actors
  for (const [id, one] of Object.entries(items)) {
    const known = [one.name, ...(one.formerNames ?? [])].map(name => before[key(name)]).find(Boolean)
    items[id] = { ...one, groupAt: known?.group === one.group && known.groupAt ? known.groupAt : now }
  }
}

// Change quand le cache ou la liste des groupes adoptés change : pour qui garde ce qu'il en a tiré.
export async function textsStamp($: any, via: Link): Promise<string> {
  if (!S.base || !via) return ''
  const one = async (path: string) => (await $.fs.stat(path).catch(() => undefined))?.mtimeMs ?? 0
  return `${relevePath(via)}|${await one(relevePath(via))}|${await one(adoptedPath(via))}`
}

// Les groupes adoptés par cette machine.
export async function adoptedGroups($: any, via: Link = sessionConnection()): Promise<string[]> {
  if (!S.base || !via) return []
  const raw = await readJson($, adoptedPath(via))
  if (Array.isArray(raw?.groups)) return raw.groups.filter((one: unknown) => typeof one === 'string' && GROUP.test(one))
  const seeded = via!.isFirst ? await formerGroups($) : []
  await writeAtomic($, adoptedPath(via), JSON.stringify({ groups: seeded }))
  return seeded
}

export async function setAdopted($: any, group: string, isAdopted: boolean) {
  const groups = new Set(await adoptedGroups($))
  if (isAdopted) groups.add(group)
  else groups.delete(group)
  await writeAtomic($, adoptedPath(), JSON.stringify({ groups: [...groups].sort() }))
}

// Les groupes qu'avait ici ~/.claude/groups (<g>.md ou <g>/), d'avant yah : la liste de départ.
async function formerGroups($: any): Promise<string[]> {
  const dir = `${S.home}/.claude/groups`
  if (!(await $.fs.exists(dir))) return []
  const names = new Set<string>()
  for (const one of await $.fs.list(dir)) {
    const kind = await kindOf($, dir, one)
    const name = kind === 'file' && one.name.endsWith('.md') ? one.name.slice(0, -3) : kind === 'dir' ? one.name : ''
    if (GROUP.test(name)) names.add(name)
  }
  return [...names].sort()
}

// Un texte du cache : la fiche d'un rôle, le brief ou l'en cours d'un groupe ; undefined s'il n'y est pas.
export async function textOf($: any, kind: TextKind, owner: string, via: Link = sessionConnection()): Promise<Text | undefined> {
  const wanted = kind === 'card' ? (await renamer($, via))(owner) : owner
  return (await readReleve($, via))?.texts.items[textId(kind, wanted)]
}

// Les rôles du cache, actifs et archivés, de tous les groupes.
export async function actorRows($: any, via: Link = sessionConnection()): Promise<ActorRow[]> {
  return Object.values((await readReleve($, via))?.actors.items ?? {})
}

// Un groupe du cache, actif ou archivé ; undefined s'il n'y est pas.
export async function projectRow($: any, group: string, via: Link = sessionConnection()): Promise<ProjectRow | undefined> {
  return (await readReleve($, via))?.projects.items[group]
}

// Les groupes que cette machine lit : adoptés, et actifs dans yah.
export async function shownGroups($: any, via: Link = sessionConnection()): Promise<string[]> {
  const releve = await readReleve($, via)
  if (!releve) return []
  return (await adoptedGroups($, via)).filter(group => releve.projects.items[group]?.status === 'active')
}

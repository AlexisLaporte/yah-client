import { MACHINE } from './registry'
import { S } from './state'
import type { Entry } from './state'
import { exec, readJson } from './util'
import { alertOnce, logLine } from './yah'

// ---------- Les connexions de la machine à yah ----------
// Une machine a une connexion par organisation : client.json, la première, et au besoin client-2.json, la seconde, du
// même format et avec organisation en plus, l'identifiant de l'organisation attendue. Chacune a son adresse, son jeton,
// et son dossier d'état : <état>/yah pour la première, <état>/yah/organisations/<identifiant> pour la seconde.
//
// Une organisation se reconnaît à son identifiant, jamais à son nom : celui que son serveur rend (GET /preferences,
// gardé dans reglages.json). La seconde ne sert qu'une fois ce que dit son serveur égal à ce que dit son fichier.
//
// Une conversation est d'une seule organisation, choisie quand elle prend son premier rôle, et n'en change jamais (S.org,
// gardé dans son inscription). La session du bail et le réveil servent toutes les connexions de la machine.
//
// Partagée : la machine a une seconde connexion, ou en a eu une. Sinon rien de tout cela ne joue : tout est de la
// première. Partagée, une connexion dont l'organisation n'est pas connue ne publie et ne réveille rien, et une inscription
// qui ne dit pas son organisation n'est que de la première.

const CONFIG_CHECK_MS = 30_000
// Ce qu'un toast ou le journal montre au plus de ce que dit le serveur.
export const DETAIL_MAX = 200
// accessId et accessSecret : le jeton de service de Cloudflare Access, les deux ou aucun.
const REQUIRED = ['url', 'machine', 'token', 'workspaceRoot'] as const
const ACCESS = ['accessId', 'accessSecret'] as const
const URL_FORM = /^(https:\/\/[A-Za-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:[0-9]{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/
export const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Config = { url: string; machine: string; token: string; workspaceRoot: string; access?: { id: string; secret: string }; organisation?: string }

export type Connection = {
  isFirst: boolean; file: string
  config: Config | null; isPresent: boolean; seen: string; told: string
  // L'organisation que son serveur dit être (said, son identifiant), la même une fois admise (org), et le nom à montrer ;
  // absente : pas encore connue, ou refusée.
  said?: string; org?: string; name?: string; prefsSeen: string
  // L'identifiant que son fichier attend, gardé quand le fichier devient illisible : il nomme son dossier.
  expected?: string
  // Ce que la session du bail retient de ses échanges avec elle (yah.ts) ; repart vide à un rechargement du mod.
  cycle: {
    retryAt: number; pulledAt: number; preferencesAt: number; published: { sig: string; at: number }
    trouble: string; troubleSince: number; isOutageTold: boolean; isRefusalTold: boolean
    // Ce yah sert les ouvertures demandées, et connaît donc startup : un plus ancien refuserait toute la liste.
    hasOpenings: boolean
  }
}

function connection(file: string, isFirst: boolean): Connection {
  return {
    isFirst, file, config: null, isPresent: false, seen: '', told: '', prefsSeen: '',
    cycle: { retryAt: 0, pulledAt: 0, preferencesAt: 0, published: { sig: '', at: 0 }, trouble: '', troubleSince: 0, isOutageTold: false, isRefusalTold: false, hasOpenings: false },
  }
}

export const FIRST = connection('client.json', true)
const SECOND = connection('client-2.json', false)

// hostname : le nom de la machine tant que celui de yah le remplace dans S.machine.
const M = { checkedAt: 0, isShared: false, hostname: undefined as string | undefined }

export function isShared(): boolean {
  return M.isShared
}

// Les connexions qui peuvent servir maintenant.
export function connections(): Connection[] {
  return [FIRST, SECOND].filter(one => one.config)
}

// Celles que la machine a, prêtes ou non.
export function presentConnections(): Connection[] {
  return [FIRST, SECOND].filter(one => one.isPresent)
}

// Celles pour lesquelles cette machine publie et réveille.
export function servedConnections(): Connection[] {
  return M.isShared ? connections().filter(isKnown) : [FIRST]
}

// ---------- Les dossiers d'état ----------

// Ce qui est à la machine entière : le bail, le verrou, les alertes.
export function machineDir() {
  return `${S.base}/yah`
}

function organisationsDir() {
  return `${machineDir()}/organisations`
}

function dirOf(one: Connection): string {
  if (one.isFirst) return machineDir()
  if (!one.expected) throw new Error(`${pathOf(one)} : organisation inconnue, pas de dossier d'état`)
  return `${organisationsDir()}/${one.expected}`
}

export function pathOf(one: Connection) {
  return `${S.home}/.config/yah/${one.file}`
}

// ---------- La connexion d'un appel ----------
// Ce qui parle à yah, ou lit son état, reçoit la connexion par où passer en dernier paramètre (via). Absente : celle de la
// conversation, prise une fois au début de l'appel, qui finit donc là où il a commencé même si la conversation change
// entre-temps (/resume). La session du bail, le réveil et le bandeau, qui agissent pour une autre, la donnent toujours.
// null : aucune, et rien n'est lu ni envoyé.

export type Link = Connection | null

// La connexion de la conversation ; null : elle n'a pas choisi son organisation, ou la machine n'y est plus reliée.
export function sessionConnection(): Link {
  return connectionFor(S.org)
}

export function connectionFor(org: string | undefined): Link {
  if (!M.isShared || org === undefined) return FIRST
  return org === '' ? null : [FIRST, SECOND].find(one => one.org === org) ?? null
}

// L'état d'une organisation sur ce poste (fils, rôles, réveils) ; rootDir : ce que la première range à côté de yah/ (les
// départs, les tâches d'un rôle). Une erreur tant que la conversation n'a pas d'organisation : rien ne va dans celle
// d'une autre.
export function stateDir(via: Link): string {
  if (!via) throw new Error(noConnection())
  return dirOf(via)
}

export function rootDir(via: Link): string {
  return via?.isFirst ? S.base : stateDir(via)
}

export function isSameOrg(a: string | undefined, b: string | undefined): boolean {
  return !M.isShared || (a ?? FIRST.org) === (b ?? FIRST.org)
}

// Cet appel parle-t-il pour la conversation, ou pour une autre organisation de la machine ?
export function isSessionOwn(via: Link): boolean {
  return via === sessionConnection()
}

export function isUnchosen(): boolean {
  return M.isShared && S.org === ''
}

export function noConnection(): string {
  return isUnchosen() ? 'cette conversation n\'a pas encore d\'organisation : elle la choisit en prenant un rôle' : 'cette conversation est d\'une organisation qui n\'a plus de connexion prête sur cette machine (client-2.json absent ou refusé) : remets ce fichier, ou ouvre une session neuve'
}

// Le nom que porte la machine dans cette organisation.
export function machineOf(via: Link): string {
  return via?.config?.machine ?? S.machine
}

// ---------- À quelle organisation est une inscription ----------

// L'organisation qu'une inscription dit : un identifiant ; '' : pas encore choisie ; undefined : elle ne la dit pas (une
// inscription d'avant la 0.111.0, qui n'en disait que le nom) : elle est de la première.
export function orgOf(entry: Entry): string | undefined {
  return entry.orgId === '' || ORG_ID.test(entry.orgId ?? '') ? entry.orgId : undefined
}

// L'organisation à inscrire pour la conversation en cours.
export function sessionOrg(): string | undefined {
  return S.org ?? sessionConnection()?.org
}

export function owns(one: Connection, entry: Entry): boolean {
  const org = orgOf(entry)
  if (org === '') return false
  if (!M.isShared) return !org || !one.org || org === one.org
  return !!one.org && (org === undefined ? one.isFirst : org === one.org)
}

export function ownerOf(entry: Entry): Link {
  return (M.isShared ? [FIRST, SECOND] : [FIRST]).find(one => owns(one, entry)) ?? null
}

// Ce que la conversation garde dans son état (une réponse de la personne pas encore partie) : est-ce de son
// organisation ? Elle a pu passer à la conversation d'une autre (/resume).
export function isOfSession(org: string | undefined): boolean {
  return isSameOrg(org, S.org)
}

// Une connexion peut publier et réveiller : seule sur la machine, ou son organisation connue.
export function isKnown(one: Connection): boolean {
  return !M.isShared || !!one.org
}

// ---------- Lecture des fichiers ----------

// Au démarrage, avant de lire l'identité de la conversation : les connexions, si la machine est partagée.
export async function prepareConnections($: any) {
  if (!((await $.fs.exists(pathOf(SECOND))) || (await $.fs.exists(organisationsDir())))) return
  await refreshConnections($, await $.clock.now(), true)
}

export async function refreshConnections($: any, now: number, isForced: boolean) {
  if (!isForced && M.checkedAt && now - M.checkedAt < CONFIG_CHECK_MS) return
  M.checkedAt = now
  // Vu d'abord : dès que la seconde existe, rien ne passe plus à la première par défaut.
  const hasSecond = await $.fs.exists(pathOf(SECOND))
  M.isShared = hasSecond || (await $.fs.exists(organisationsDir()))
  await refreshConfig($, FIRST)
  if (hasSecond) await refreshConfig($, SECOND)
  else forgetConfig(SECOND)
  for (const one of [FIRST, SECOND]) await refreshOrganisation($, one)
  followSession()
}

// L'organisation et la machine de la conversation, d'après les connexions du moment.
export function followSession() {
  if (!M.isShared) S.org = FIRST.org
  else if (S.org === undefined) S.org = FIRST.org
  // Le client actif, la machine porte le nom que yah lui connaît : « rôle@server-1 » désigne la même machine des deux
  // côtés, et les lettres d'ici disent ce nom.
  const config = sessionConnection()?.config
  if (config) {
    M.hostname ??= S.machine
    S.machine = config.machine
  } else if (M.hostname !== undefined) {
    S.machine = M.hostname
    M.hostname = undefined
  }
}

function forgetConfig(one: Connection) {
  Object.assign(one, { isPresent: false, config: null, seen: '', told: '' })
}

async function refreshConfig($: any, one: Connection) {
  const path = pathOf(one)
  let stat: any
  try {
    stat = await $.fs.stat(path)
  } catch (err: any) {
    if (/ENOENT$/.test(String(err?.message ?? err))) return forgetConfig(one)
    one.isPresent = true
    return refuseConfig($, one, `${path} illisible (${clip(err?.message ?? err, DETAIL_MAX)}) : le client yah reste coupé.`)
  }
  one.isPresent = true
  const seen = `${stat.mtimeMs}:${stat.size}`
  if (seen === one.seen && one.config) return
  try {
    const config = await readConfig($, one)
    Object.assign(one, { config, seen, told: '', expected: config.organisation })
  } catch (err: any) {
    await refuseConfig($, one, `${path} ${err?.message ?? err} : le client yah reste coupé.`)
  }
}

// Une configuration refusée est dite une fois (relue toutes les CONFIG_CHECK_MS : un chmod la répare).
async function refuseConfig($: any, one: Connection, text: string) {
  one.config = null
  one.seen = ''
  if (text === one.told) return
  one.told = text
  await logLine($, `yah : ${text}`)
  $.ui.toast(`yah : ${clip(text, 400)}`)
}

async function readConfig($: any, one: Connection): Promise<Config> {
  const path = pathOf(one)
  const required = one.isFirst ? REQUIRED : [...REQUIRED, 'organisation']
  const fields: string[] = [...required, ...ACCESS]
  // Le mode, et « + » quand une ACL l'ouvre peut-être à d'autres (« . » : un contexte SELinux).
  const listed = await exec($, ['ls', '-lLn', path])
  const mode = String(listed.stdout).split(/\s+/)[0] ?? ''
  if (listed.exitCode !== 0 || !/^-[r-][w-][x-]------[.+]?$/.test(mode)) {
    throw new Error(`doit être lisible de son seul propriétaire (mode ${mode || 'illisible'} ; chmod 600 ${path})`)
  }
  if (mode.endsWith('+')) throw new Error(`porte une ACL, qui l'ouvre peut-être à d'autres (mode ${mode} ; setfacl -b ${path})`)
  let raw: any
  try {
    raw = JSON.parse(await $.fs.read(path))
  } catch {
    throw new Error('n\'est pas du JSON lisible')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('doit être un objet JSON')
  const unknown = Object.keys(raw).filter(name => !fields.includes(name))
  if (unknown.length) throw new Error(`a des champs inconnus : ${clip(unknown.join(', '), DETAIL_MAX)} (attendus : ${fields.join(', ')})`)
  const missing = required.filter(name => typeof raw[name] !== 'string' || !raw[name])
  if (missing.length) throw new Error(`est incomplet : il manque ${missing.join(', ')}`)
  const access = ACCESS.filter(name => raw[name] !== undefined)
  if (access.length === 1) throw new Error(`accessId et accessSecret vont ensemble : il manque ${ACCESS.find(name => !access.includes(name))} (sans Cloudflare Access, retirer les deux)`)
  const empty = access.filter(name => typeof raw[name] !== 'string' || !raw[name])
  if (empty.length) throw new Error(`${empty.join(', ')} : un texte non vide attendu`)
  // Des valeurs d'en-tête HTTP : ASCII visible, sans espace.
  const bad = ['url', 'machine', 'token', ...access].filter(name => !/^[\x21-\x7e]+$/.test(raw[name]))
  if (bad.length) throw new Error(`a des valeurs hors de l'ASCII visible : ${bad.join(', ')}`)
  if (!URL_FORM.test(raw.url)) throw new Error(`url : https://<hôte>[/chemin] attendu (http seulement vers localhost), pas ${clip(JSON.stringify(raw.url), 100)}`)
  if (!MACHINE.test(raw.machine)) throw new Error(`machine : un nom comme « laptop » ou « server-1 », pas ${clip(JSON.stringify(raw.machine), 100)}`)
  const root = raw.workspaceRoot.replace(/\/+$/, '')
  if (!root.startsWith('/') || root.split('/').includes('..') || /[\x00-\x1f\x7f]/.test(root)) {
    throw new Error(`workspaceRoot : le dossier absolu où vivent les projets, le même que YAH_WORKSPACE_ROOT du serveur, autre que la racine, pas ${clip(JSON.stringify(raw.workspaceRoot), 100)}`)
  }
  if (!one.isFirst && !ORG_ID.test(raw.organisation)) throw new Error(`organisation : l'identifiant que rend GET /preferences (organisationId), pas ${clip(JSON.stringify(raw.organisation), 100)}`)
  return {
    url: raw.url.replace(/\/+$/, ''), machine: raw.machine, token: raw.token, workspaceRoot: root,
    ...(access.length ? { access: { id: raw.accessId, secret: raw.accessSecret } } : {}),
    ...(one.isFirst ? {} : { organisation: raw.organisation }),
  }
}

// ---------- L'organisation d'une connexion ----------

// Les fichiers d'état ne valent que pour un serveur et une machine.
export function sourceOf(one: Connection): string | undefined {
  return one.config ? `${one.config.url}|${one.config.machine}` : undefined
}

export function preferencesPath(one: Connection) {
  return `${dirOf(one)}/reglages.json`
}

// Ce que son serveur a dit être, d'après la dernière relève de ses réglages. Une connexion refusée garde la sienne : ses
// conversations gardent leur état, et rien ne part.
async function refreshOrganisation($: any, one: Connection) {
  if (!one.isPresent) return forgetOrganisation(one)
  if (!one.config) return
  const path = preferencesPath(one)
  const stat = await $.fs.stat(path).catch(() => undefined)
  const seen = `${sourceOf(one)}:${one.expected}:${stat?.mtimeMs}:${stat?.size}`
  if (seen === one.prefsSeen) return
  const kept = stat ? await readJson($, path) : undefined
  one.prefsSeen = seen
  await setOrganisation($, one, kept?.source === sourceOf(one) ? kept : {})
}

function forgetOrganisation(one: Connection) {
  Object.assign(one, { said: undefined, org: undefined, name: undefined, prefsSeen: '' })
}

// L'organisation qu'un serveur dit être. Celle de la seconde doit être celle que son fichier attend, et n'être pas celle
// de la première : sinon elle n'est pas admise, et rien n'y passe.
export async function setOrganisation($: any, one: Connection, given: { organisationId?: unknown; organisation?: unknown }) {
  one.said = typeof given.organisationId === 'string' && ORG_ID.test(given.organisationId) ? given.organisationId : undefined
  one.name = typeof given.organisation === 'string' && given.organisation ? given.organisation : undefined
  FIRST.org = FIRST.said
  const refusal = !SECOND.said ? '' : SECOND.said === FIRST.org ? 'cette connexion mène à la même organisation que client.json'
    : SECOND.said !== SECOND.expected ? `son serveur est l'organisation ${SECOND.said}, pas celle que dit le fichier` : ''
  SECOND.org = refusal ? undefined : SECOND.said
  if (refusal) await alertOnce($, `${pathOf(SECOND)} : ${refusal}. Rien ne passe par elle.`, SECOND)
}

// Son nom, pour la personne ; son adresse quand elle n'en a pas, ou que l'autre a le même.
export function labelOf(one: Connection): string {
  const twin = one.isFirst ? SECOND : FIRST
  const address = one.config?.url.replace(/^https?:\/\//, '') ?? one.file
  return one.name && one.name !== twin.name ? clip(one.name, 60) : one.name ? `${clip(one.name, 60)} (${address})` : address
}

// Devant une phrase du journal ou d'une alerte, quand la machine en a deux.
export function sayWhich(via: Link): string {
  return M.isShared && via ? `${labelOf(via)} : ` : ''
}

// Un texte d'ailleurs (ce que dit un serveur, une erreur) pour une ligne de journal ou un toast :
// sans caractère de contrôle ni de format, max caractères au plus.
export function clip(text: unknown, max: number) {
  const flat = [...String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()]
  return flat.length > max ? `${flat.slice(0, max - 1).join('')}…` : flat.join('')
}

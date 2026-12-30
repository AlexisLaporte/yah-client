import { FIRST, isKnown, machineDir, sessionConnection } from './connexions'
import type { Link } from './connexions'
import { LIMITS, LOCAL_FILE } from './local'
import { entries, isAlive, SID } from './registry'
import { S } from './state'
import type { Entry } from './state'
import { GROUP, readReleve, renamer } from './store'
import type { ActorRow } from './store'
import { forgetTalks, takeTalk } from './talks'
import { exec, key, readJson, writeAtomic } from './util'
import { WATCHED_STALE_MS } from './watched'
import { call, isLeaseHolder, isUnreachable, logOnce, yahMachine } from './yah'

// ---------- Copie de la conversation ----------
// Depuis le site de yah, la personne regarde la conversation d'une session (talks.ts), en lecture seule ; son écran
// part en direct par un programme à part (live/). Le poste seul le permet : coupée par défaut, elle ne part que pour
// les groupes que nomme talkCopy dans LOCAL_FILE ; yah ne le voit ni ne le change. La session qui tient le bail de la machine
// demande alors à chaque battement lesquelles elle regarde (GET /machines/{m}/talks) ; tant qu'il y en a, toutes
// les COPY_MS, elle prend la copie de chacune de cette machine et l'envoie (PUT /machines/{m}/talks/{sid}) ;
// 409 : plus personne ne la regarde. Une copie ne passe que par la mémoire : rien sur le disque, rien au journal,
// ni elle ni un extrait (elle peut porter un secret). Un yah qui ne la connaît pas (404) n'est redemandé que
// toutes les OLD_MS, sans le dire comme une panne. Les sessions dont la copie va partir sont notées d'abord dans
// le cache de la machine, et chacune le montre sous son invite tant qu'elle est regardée ; la note ratée, rien ne
// part.

const COPY_MS = 2500
const OLD_MS = 10 * 60_000

// ---------- Le réglage du poste ----------
// À côté de client.json, et que le poste seul décide : {"talkCopy": ["atelier"]}, les groupes permis ; live/ le lit
// aussi, et screenCopy. true, toutes les sessions, vaut pour live/ seul, qui masque les secrets : d'ici, rien ne
// part. Un fichier à part : client.json refuse un champ inconnu, et les versions en service s'y
// couperaient.
const LOCAL_FIELDS = ['screenCopy', 'talkCopy', ...Object.keys(LIMITS)]
const LOCAL = { seen: '', allowed: [] as string[], uid: '' }

// Ce que le poste permet de copier, d'après LOCAL_FILE. Absent, illisible, d'une autre forme, un fichier d'un autre
// propriétaire que la session ou que d'autres peuvent écrire : rien (dit une fois). Un champ
// inconnu est dit une fois sans rien couper, pour qu'un réglage d'une version plus récente n'arrête pas celle-ci.
// Seul ce que dit un contenu lu est gardé jusqu'au prochain changement du fichier ; un refus tenant au fichier
// lui-même est relu à chaque fois (chmod ne change ni sa date ni sa taille).
async function allowedGroups($: any, via: Link): Promise<string[]> {
  const path = `${S.home}/.config/yah/${LOCAL_FILE}`
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat?.kind !== 'file') {
    Object.assign(LOCAL, { seen: '', allowed: [] })
    return []
  }
  const seen = `${stat.mtimeMs}:${stat.size}`
  if (seen !== LOCAL.seen) {
    const allowed = await readLocal($, path, via)
    Object.assign(LOCAL, { seen: allowed ? seen : '', allowed: allowed ?? [] })
  }
  return LOCAL.allowed
}

// Le rôle d'une session tel que yah le range, d'après la relève.
async function actorOf($: any, role: string | undefined, via: Link): Promise<ActorRow | undefined> {
  return role ? (await readReleve($, via))?.actors.items[key((await renamer($, via))(role))] : undefined
}

// Depuis quand la session tient ce rôle dans ce groupe, d'après ce que la machine a vu ; undefined : inconnu.
async function heldSince($: any, entry: Entry, via: Link): Promise<number | undefined> {
  const groupAt = (await actorOf($, entry.role, via))?.groupAt
  return entry.roleAt && groupAt ? Math.max(entry.roleAt, groupAt) : undefined
}

// Les sessions dont la copie est permise. Le groupe est celui où yah range le rôle, d'après la relève, jamais celui
// que la session déclare : un rôle inconnu de yah, archivé ou transverse, une session sans rôle, n'en ont aucun.
async function permitted($: any, here: Entry[], via: Link): Promise<Entry[]> {
  const allowed = await allowedGroups($, via)
  if (!allowed.length) return []
  const kept: Entry[] = []
  for (const one of here) {
    const actor = await actorOf($, one.role, via)
    if (actor?.status === 'active' && actor.group && allowed.includes(actor.group)) kept.push(one)
  }
  return kept
}

// Ce que le contenu du fichier permet ; undefined, refusé pour le fichier lui-même.
async function readLocal($: any, path: string, via: Link): Promise<string[] | undefined> {
  const uid = await sessionUid($)
  const listed = await exec($, ['ls', '-lLn', path])
  const [mode = '', , owner = ''] = String(listed.stdout).split(/\s+/)
  if (listed.exitCode !== 0 || mode[5] !== '-' || mode[8] !== '-' || mode.endsWith('+')) {
    await logOnce($, `copie de la conversation coupée : ${path} ne doit être modifiable que par son propriétaire (mode ${mode || 'illisible'} ; chmod 644 ${path})`, via)
    return undefined
  }
  if (!uid || owner !== uid) {
    await logOnce($, `copie de la conversation coupée : ${path} doit appartenir à l'utilisateur de la session (propriétaire ${owner || 'illisible'}, session ${uid || 'illisible'})`, via)
    return undefined
  }
  const raw = await readJson($, path)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    await logOnce($, `copie de la conversation coupée : ${path} n'est pas un objet JSON lisible`, via)
    return undefined
  }
  const unknown = Object.keys(raw).filter(one => !LOCAL_FIELDS.includes(one))
  if (unknown.length) await logOnce($, `${path} : champs inconnus de cette version, ignorés : ${unknown.join(', ')}`, via)
  return talkGroups($, path, raw.talkCopy, via)
}

// Un champ d'une autre forme, ou un seul nom de groupe impossible, coupe la copie entière.
async function talkGroups($: any, path: string, value: unknown, via: Link): Promise<string[]> {
  if (value === undefined || typeof value === 'boolean') return []
  if (Array.isArray(value) && value.every(one => typeof one === 'string' && GROUP.test(one))) return value
  await logOnce($, `${path} : talkCopy : une liste de groupes attendue ; copie coupée`, via)
  return []
}

// L'utilisateur de la session, une fois lu ; vide s'il ne se lit pas.
async function sessionUid($: any): Promise<string> {
  if (!LOCAL.uid) {
    const out = await exec($, ['id', '-u'])
    LOCAL.uid = out.exitCode === 0 && /^\d+$/.test(String(out.stdout).trim()) ? String(out.stdout).trim() : ''
  }
  return LOCAL.uid
}

// ---------- Ce qui est regardé ----------

const TALKS = { watched: [] as string[], askedAt: 0, oldAt: 0, isAsking: false, isRunning: false, isShown: false }

// Les sessions regardées, dans le cache de la machine : { at, talks }.
export const WATCHED_FILE = 'regardees.json'

function watchedPath() {
  return `${machineDir()}/${WATCHED_FILE}`
}

async function noteWatched($: any, now: number, talks: string[]) {
  const isShown = talks.length > 0
  if (!isShown && !TALKS.isShown) return
  await writeAtomic($, watchedPath(), JSON.stringify({ at: now, talks }))
  TALKS.isShown = isShown
}

// Au battement, la session tenant le bail : qui regarde quoi, et la boucle des copies si quelqu'un regarde.
// La première connexion seulement : talkCopy nomme ses groupes.
export function copiesBeat($: any, now: number) {
  if (!isKnown(FIRST)) return
  if (TALKS.isAsking || (TALKS.oldAt && now - TALKS.oldAt < OLD_MS)) return
  TALKS.isAsking = true
  void askWatched($, now, FIRST)
    .catch((err: any) => (isUnreachable(err) ? undefined : logOnce($, `copie de la conversation : ${err?.message ?? err}`)))
    .finally(() => { TALKS.isAsking = false })
}

async function askWatched($: any, now: number, via: Link) {
  const machine = yahMachine(via)
  if (!machine) return
  if (!(await allowedGroups($, via)).length) {
    TALKS.watched = []
    return
  }
  const reply = await call($, 'GET', `/machines/${machine}/talks`, undefined, via)
  if (reply.status === 404) return stopCopies(now)
  TALKS.oldAt = 0
  if (reply.status !== 200 || !Array.isArray(reply.body?.watched)) throw new Error(`GET /machines/${machine}/talks : réponse inattendue (${reply.status})`)
  TALKS.watched = reply.body.watched.filter((one: unknown) => typeof one === 'string' && SID.test(one))
  TALKS.askedAt = now
  if (TALKS.watched.length && !TALKS.isRunning) {
    TALKS.isRunning = true
    void round($, via)
  }
}

function stopCopies(now: number) {
  TALKS.oldAt = now
  TALKS.watched = []
}

// ---------- La boucle ----------

type Taken = { sid: string; body: unknown }

async function round($: any, via: Link = sessionConnection()) {
  try {
    const now = await $.clock.now()
    if (now - TALKS.askedAt > WATCHED_STALE_MS || !(await isLeaseHolder($)) || !(await allowedGroups($, via)).length) TALKS.watched = []
    const talks = await takeAll($, now, via)
    forgetTalks(talks.map(one => one.sid))
    // Noter d'abord, envoyer ensuite : une copie ne part jamais sans que sa session le montre ; la note ratée
    // (une erreur), rien ne part.
    await noteWatched($, now, talks.map(one => one.sid))
    await sendAll($, now, talks, via)
    // Plus personne ne regarde (409) : le signe s'en va aussitôt, sans attendre que la note vieillisse.
    if (!TALKS.watched.length) await noteWatched($, now, [])
  } catch (err: any) {
    if (!isUnreachable(err)) await logOnce($, `copie de la conversation : ${err?.message ?? err}`, via).catch(() => undefined)
  }
  if (!TALKS.watched.length) {
    forgetTalks([])
    TALKS.isRunning = false
    return
  }
  $.clock.after(COPY_MS, () => void round($, via))
}

// Les copies des sessions regardées et permises de cette machine, prises en mémoire seulement.
async function takeAll($: any, now: number, via: Link): Promise<Taken[]> {
  const taken: Taken[] = []
  if (!TALKS.watched.length) return taken
  const here = (await entries($, undefined, via)).filter(one => isAlive(one, now) && one.closedAt === undefined && TALKS.watched.includes(one.sid))
  for (const entry of await permitted($, here, via)) {
    const body = await takeTalk($, entry, await heldSince($, entry, via))
    if (body) taken.push({ sid: entry.sid, body })
  }
  return taken
}

async function sendAll($: any, now: number, taken: Taken[], via: Link) {
  const machine = yahMachine(via)
  if (!machine) return
  for (const { sid, body } of taken) {
    const reply = await call($, 'PUT', `/machines/${machine}/talks/${sid}`, { body, isWrite: true }, via)
    if (reply.status === 409) TALKS.watched = TALKS.watched.filter(one => one !== sid)
    else if (reply.status === 404) return stopCopies(now)
    else if (reply.status !== 204) throw new Error(`PUT /machines/${machine}/talks/${sid} : réponse inattendue (${reply.status})`)
  }
}

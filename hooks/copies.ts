import { entries, isAlive, SID } from './registry'
import { S } from './state'
import type { Entry } from './state'
import { GROUP, readReleve, renamer, yahDir } from './store'
import type { ActorRow } from './store'
import { forgetTalks, takeTalk } from './talks'
import { exec, key, readJson, writeAtomic } from './util'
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
// La liste des regardées vieillit sans battement pour la redemander (le mod rechargé : la boucle de
// l'ancien chargement s'arrête d'elle-même).
const WATCHED_STALE_MS = 15_000

// ---------- Le réglage du poste ----------
// À côté de client.json, et que le poste seul décide : {"talkCopy": ["atelier"]}, les groupes permis ; screenCopy, lu
// par live/, accepte aussi true. talkCopy, non : une conversation peut porter ce qu'un masque de
// secrets ne reconnaît pas. Un fichier à part : client.json refuse un champ inconnu, et les versions en service s'y
// couperaient.
const LOCAL_FILE = 'local.json'
const LOCAL_FIELDS = ['screenCopy', 'talkCopy'] as const
const LOCAL = { seen: '', allowed: [] as string[], uid: '' }

// Ce que le poste permet de copier, d'après LOCAL_FILE. Absent, illisible, d'une autre forme, un fichier d'un autre
// propriétaire que la session ou que d'autres peuvent écrire : rien (dit une fois). Un champ
// inconnu est dit une fois sans rien couper, pour qu'un réglage d'une version plus récente n'arrête pas celle-ci.
// Seul ce que dit un contenu lu est gardé jusqu'au prochain changement du fichier ; un refus tenant au fichier
// lui-même est relu à chaque fois (chmod ne change ni sa date ni sa taille).
async function allowedGroups($: any): Promise<string[]> {
  const path = `${S.home}/.config/yah/${LOCAL_FILE}`
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat?.kind !== 'file') {
    Object.assign(LOCAL, { seen: '', allowed: [] })
    return []
  }
  const seen = `${stat.mtimeMs}:${stat.size}`
  if (seen !== LOCAL.seen) {
    const allowed = await readLocal($, path)
    Object.assign(LOCAL, { seen: allowed ? seen : '', allowed: allowed ?? [] })
  }
  return LOCAL.allowed
}

// Le rôle d'une session tel que yah le range, d'après la relève.
async function actorOf($: any, role: string | undefined): Promise<ActorRow | undefined> {
  return role ? (await readReleve($))?.actors.items[key((await renamer($))(role))] : undefined
}

// Depuis quand la session tient ce rôle dans ce groupe, d'après ce que la machine a vu ; undefined : inconnu.
async function heldSince($: any, entry: Entry): Promise<number | undefined> {
  const groupAt = (await actorOf($, entry.role))?.groupAt
  return entry.roleAt && groupAt ? Math.max(entry.roleAt, groupAt) : undefined
}

// Les sessions dont la copie est permise. Le groupe est celui où yah range le rôle, d'après la relève, jamais celui
// que la session déclare : un rôle inconnu de yah, archivé ou transverse, une session sans rôle, n'en ont aucun.
async function permitted($: any, here: Entry[]): Promise<Entry[]> {
  const allowed = await allowedGroups($)
  if (!allowed.length) return []
  const kept: Entry[] = []
  for (const one of here) {
    const actor = await actorOf($, one.role)
    if (actor?.status === 'active' && actor.group && allowed.includes(actor.group)) kept.push(one)
  }
  return kept
}

// Ce que le contenu du fichier permet ; undefined, refusé pour le fichier lui-même.
async function readLocal($: any, path: string): Promise<string[] | undefined> {
  const uid = await sessionUid($)
  const listed = await exec($, ['ls', '-lLn', path])
  const [mode = '', , owner = ''] = String(listed.stdout).split(/\s+/)
  if (listed.exitCode !== 0 || mode[5] !== '-' || mode[8] !== '-' || mode.endsWith('+')) {
    await logOnce($, `copie de la conversation coupée : ${path} ne doit être modifiable que par son propriétaire (mode ${mode || 'illisible'} ; chmod 644 ${path})`)
    return undefined
  }
  if (!uid || owner !== uid) {
    await logOnce($, `copie de la conversation coupée : ${path} doit appartenir à l'utilisateur de la session (propriétaire ${owner || 'illisible'}, session ${uid || 'illisible'})`)
    return undefined
  }
  const raw = await readJson($, path)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    await logOnce($, `copie de la conversation coupée : ${path} n'est pas un objet JSON lisible`)
    return undefined
  }
  const unknown = Object.keys(raw).filter(one => !(LOCAL_FIELDS as readonly string[]).includes(one))
  if (unknown.length) await logOnce($, `${path} : champs inconnus de cette version, ignorés : ${unknown.join(', ')}`)
  return talkGroups($, path, raw.talkCopy)
}

// Un champ d'une autre forme, ou un seul nom de groupe impossible, coupe la copie entière.
async function talkGroups($: any, path: string, value: unknown): Promise<string[]> {
  if (value === undefined || value === false) return []
  if (Array.isArray(value) && value.every(one => typeof one === 'string' && GROUP.test(one))) return value
  await logOnce($, `${path} : talkCopy : une liste de groupes attendue ; copie coupée`)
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
const WATCHED_FILE = 'regardees.json'

function watchedPath() {
  return `${yahDir()}/${WATCHED_FILE}`
}

// L'écran en direct (live/, un programme à part) : il note de même les sessions regardées, et n'envoie rien d'une
// session avant qu'elle ait dit, ici, qu'elle le montre sous son invite.
const LIVE_FILE = 'regardees-direct.json'
let isLiveSaid = false

// Ce que le site regarde de cette session en ce moment : sa conversation, dont la session du bail vient
// d'envoyer la copie ; son écran, que le programme du direct suit.
export async function watchedHere($: any): Promise<{ isLive: boolean; isTalk: boolean }> {
  const now = await $.clock.now()
  const holds = (seen: any, field: 'sids' | 'talks') =>
    typeof seen?.at === 'number' && now - seen.at < WATCHED_STALE_MS && Array.isArray(seen[field]) && seen[field].includes(S.sid)
  const [seen, live] = await Promise.all([readJson($, watchedPath()), readJson($, `${yahDir()}/${LIVE_FILE}`)])
  return { isLive: holds(live, 'sids'), isTalk: holds(seen, 'talks') }
}

// Le signe est sous l'invite (status.tsx) : le programme du direct peut envoyer. Redit à chaque battement, retiré ensuite.
export async function sayLiveShown($: any, isLive: boolean) {
  if (!isLive && !isLiveSaid) return
  const path = `${yahDir()}/regardees-vues/${S.sid}`
  if (isLive) await writeAtomic($, path, String(await $.clock.now()))
  else await $.fs.remove(path)
  isLiveSaid = isLive
}

async function noteWatched($: any, now: number, talks: string[]) {
  const isShown = talks.length > 0
  if (!isShown && !TALKS.isShown) return
  await writeAtomic($, watchedPath(), JSON.stringify({ at: now, talks }))
  TALKS.isShown = isShown
}

// Au battement, la session tenant le bail : qui regarde quoi, et la boucle des copies si quelqu'un regarde.
export function copiesBeat($: any, now: number) {
  if (TALKS.isAsking || (TALKS.oldAt && now - TALKS.oldAt < OLD_MS)) return
  TALKS.isAsking = true
  void askWatched($, now)
    .catch((err: any) => (isUnreachable(err) ? undefined : logOnce($, `copie de la conversation : ${err?.message ?? err}`)))
    .finally(() => { TALKS.isAsking = false })
}

async function askWatched($: any, now: number) {
  const machine = yahMachine()
  if (!machine) return
  if (!(await allowedGroups($)).length) {
    TALKS.watched = []
    return
  }
  const reply = await call($, 'GET', `/machines/${machine}/talks`)
  if (reply.status === 404) return stopCopies(now)
  TALKS.oldAt = 0
  if (reply.status !== 200 || !Array.isArray(reply.body?.watched)) throw new Error(`GET /machines/${machine}/talks : réponse inattendue (${reply.status})`)
  TALKS.watched = reply.body.watched.filter((one: unknown) => typeof one === 'string' && SID.test(one))
  TALKS.askedAt = now
  if (TALKS.watched.length && !TALKS.isRunning) {
    TALKS.isRunning = true
    void round($)
  }
}

function stopCopies(now: number) {
  TALKS.oldAt = now
  TALKS.watched = []
}

// ---------- La boucle ----------

type Taken = { sid: string; body: unknown }

async function round($: any) {
  try {
    const now = await $.clock.now()
    if (now - TALKS.askedAt > WATCHED_STALE_MS || !(await isLeaseHolder($)) || !(await allowedGroups($)).length) TALKS.watched = []
    const talks = await takeAll($, now)
    forgetTalks(talks.map(one => one.sid))
    // Noter d'abord, envoyer ensuite : une copie ne part jamais sans que sa session le montre ; la note ratée
    // (une erreur), rien ne part.
    await noteWatched($, now, talks.map(one => one.sid))
    await sendAll($, now, talks)
    // Plus personne ne regarde (409) : le signe s'en va aussitôt, sans attendre que la note vieillisse.
    if (!TALKS.watched.length) await noteWatched($, now, [])
  } catch (err: any) {
    if (!isUnreachable(err)) await logOnce($, `copie de la conversation : ${err?.message ?? err}`).catch(() => undefined)
  }
  if (!TALKS.watched.length) {
    forgetTalks([])
    TALKS.isRunning = false
    return
  }
  $.clock.after(COPY_MS, () => void round($))
}

// Les copies des sessions regardées et permises de cette machine, prises en mémoire seulement.
async function takeAll($: any, now: number): Promise<Taken[]> {
  const taken: Taken[] = []
  if (!TALKS.watched.length) return taken
  const here = (await entries($)).filter(one => isAlive(one, now) && one.closedAt === undefined && TALKS.watched.includes(one.sid))
  for (const entry of await permitted($, here)) {
    const body = await takeTalk($, entry, await heldSince($, entry))
    if (body) taken.push({ sid: entry.sid, body })
  }
  return taken
}

async function sendAll($: any, now: number, taken: Taken[]) {
  const machine = yahMachine()
  if (!machine) return
  for (const { sid, body } of taken) {
    const reply = await call($, 'PUT', `/machines/${machine}/talks/${sid}`, { body, isWrite: true })
    if (reply.status === 409) TALKS.watched = TALKS.watched.filter(one => one !== sid)
    else if (reply.status === 404) return stopCopies(now)
    else if (reply.status !== 204) throw new Error(`PUT /machines/${machine}/talks/${sid} : réponse inattendue (${reply.status})`)
  }
}

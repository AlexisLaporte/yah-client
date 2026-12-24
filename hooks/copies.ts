import { entries, isAlive, SID } from './registry'
import { takeScreen } from './screens'
import { S } from './state'
import type { Entry } from './state'
import { yahDir } from './store'
import { forgetTalks, takeTalk } from './talks'
import { exec, readJson, writeAtomic } from './util'
import { call, isLeaseHolder, isUnreachable, logOnce, yahMachine } from './yah'

// ---------- Copies vers le site ----------
// Depuis le site de yah, la personne regarde une session, en lecture seule : son écran (screens.ts) ou sa
// conversation (talks.ts). Le poste seul le permet, copie par copie : coupée par défaut, l'une ne part que si son
// champ de LOCAL_FILE vaut true ; yah ne le voit ni ne le change. La session qui tient le bail de la machine
// demande alors à chaque battement lesquelles elle regarde (GET /machines/{m}/{route}) ; tant qu'il y en a, toutes
// les COPY_MS, elle prend la copie de chacune de cette machine et l'envoie (PUT /machines/{m}/{route}/{sid}) ;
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
// À côté de client.json, et que le poste seul décide : {"screenCopy": true, "talkCopy": true}. Un fichier à part :
// client.json refuse un champ inconnu, et les versions en service s'y couperaient.
const LOCAL_FILE = 'local.json'
const LOCAL_FIELDS = ['screenCopy', 'talkCopy'] as const
export type LocalField = (typeof LOCAL_FIELDS)[number]
const LOCAL = { seen: '', on: [] as LocalField[], uid: '' }

// La copie permise par le poste : son champ vaut true dans LOCAL_FILE. Absent, illisible, autre chose que true, un
// fichier d'un autre propriétaire que la session ou que d'autres peuvent écrire : coupée (dit une fois). Un champ
// inconnu est dit une fois sans rien couper, pour qu'un réglage d'une version plus récente n'arrête pas celle-ci.
// Seul ce que dit un contenu lu est gardé jusqu'au prochain changement du fichier ; un refus tenant au fichier
// lui-même est relu à chaque fois (chmod ne change ni sa date ni sa taille).
async function isCopyOn($: any, field: LocalField): Promise<boolean> {
  const path = `${S.home}/.config/yah/${LOCAL_FILE}`
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat?.kind !== 'file') {
    Object.assign(LOCAL, { seen: '', on: [] })
    return false
  }
  const seen = `${stat.mtimeMs}:${stat.size}`
  if (seen !== LOCAL.seen) {
    const on = await readLocal($, path)
    Object.assign(LOCAL, { seen: on ? seen : '', on: on ?? [] })
  }
  return LOCAL.on.includes(field)
}

// Les copies que le contenu du fichier permet ; undefined, refusé pour le fichier lui-même.
async function readLocal($: any, path: string): Promise<LocalField[] | undefined> {
  const uid = await sessionUid($)
  const listed = await exec($, ['ls', '-lLn', path])
  const [mode = '', , owner = ''] = String(listed.stdout).split(/\s+/)
  if (listed.exitCode !== 0 || mode[5] !== '-' || mode[8] !== '-' || mode.endsWith('+')) {
    await logOnce($, `copies vers le site coupées : ${path} ne doit être modifiable que par son propriétaire (mode ${mode || 'illisible'} ; chmod 644 ${path})`)
    return undefined
  }
  if (!uid || owner !== uid) {
    await logOnce($, `copies vers le site coupées : ${path} doit appartenir à l'utilisateur de la session (propriétaire ${owner || 'illisible'}, session ${uid || 'illisible'})`)
    return undefined
  }
  const raw = await readJson($, path)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    await logOnce($, `copies vers le site coupées : ${path} n'est pas un objet JSON lisible`)
    return undefined
  }
  const unknown = Object.keys(raw).filter(one => !(LOCAL_FIELDS as readonly string[]).includes(one))
  if (unknown.length) await logOnce($, `${path} : champs inconnus de cette version, ignorés : ${unknown.join(', ')}`)
  const wrong = LOCAL_FIELDS.filter(one => raw[one] !== undefined && typeof raw[one] !== 'boolean')
  if (wrong.length) await logOnce($, `${path} : ${wrong.join(', ')} : true ou false attendu ; copie coupée`)
  return LOCAL_FIELDS.filter(one => raw[one] === true)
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

type Copy = { route: 'screens' | 'talks'; field: LocalField; label: string; watched: string[]; askedAt: number; oldAt: number; isAsking: boolean }
const SCREENS: Copy = { route: 'screens', field: 'screenCopy', label: 'copie d\'écran', watched: [], askedAt: 0, oldAt: 0, isAsking: false }
const TALKS: Copy = { route: 'talks', field: 'talkCopy', label: 'copie de la conversation', watched: [], askedAt: 0, oldAt: 0, isAsking: false }
const COPIES = [SCREENS, TALKS]
const ROUND = { isRunning: false, isShown: false }

// Les sessions regardées, dans le cache de la machine : { at, sids (leur écran), talks (leur conversation) }.
const WATCHED_FILE = 'regardees.json'

function watchedPath() {
  return `${yahDir()}/${WATCHED_FILE}`
}

// Ce que le site regarde de cette session en ce moment : la session du bail vient d'en envoyer la copie.
export async function watchedHere($: any): Promise<{ isScreen: boolean; isTalk: boolean }> {
  const seen = await readJson($, watchedPath())
  const isFresh = typeof seen?.at === 'number' && (await $.clock.now()) - seen.at < WATCHED_STALE_MS
  const holds = (sids: unknown) => isFresh && Array.isArray(sids) && sids.includes(S.sid)
  return { isScreen: holds(seen?.sids), isTalk: holds(seen?.talks) }
}

async function noteWatched($: any, now: number, sids: string[], talks: string[]) {
  const isShown = sids.length + talks.length > 0
  if (!isShown && !ROUND.isShown) return
  await writeAtomic($, watchedPath(), JSON.stringify({ at: now, sids, talks }))
  ROUND.isShown = isShown
}

// Au battement, la session tenant le bail : qui regarde quoi, et la boucle des copies si quelqu'un regarde.
export function copiesBeat($: any, now: number) {
  for (const copy of COPIES) {
    if (copy.isAsking || (copy.oldAt && now - copy.oldAt < OLD_MS)) continue
    copy.isAsking = true
    void askWatched($, copy, now)
      .catch((err: any) => (isUnreachable(err) ? undefined : logOnce($, `${copy.label} : ${err?.message ?? err}`)))
      .finally(() => { copy.isAsking = false })
  }
}

async function askWatched($: any, copy: Copy, now: number) {
  const machine = yahMachine()
  if (!machine) return
  if (!(await isCopyOn($, copy.field))) {
    copy.watched = []
    return
  }
  const reply = await call($, 'GET', `/machines/${machine}/${copy.route}`)
  if (reply.status === 404) return stopCopy(copy, now)
  copy.oldAt = 0
  if (reply.status !== 200 || !Array.isArray(reply.body?.watched)) throw new Error(`GET /machines/${machine}/${copy.route} : réponse inattendue (${reply.status})`)
  copy.watched = reply.body.watched.filter((one: unknown) => typeof one === 'string' && SID.test(one))
  copy.askedAt = now
  if (copy.watched.length && !ROUND.isRunning) {
    ROUND.isRunning = true
    void round($)
  }
}

function isWatching(): boolean {
  return COPIES.some(one => one.watched.length)
}

function stopCopy(copy: Copy, now: number) {
  copy.oldAt = now
  copy.watched = []
}

// ---------- La boucle ----------

type Taken = { sid: string; body: unknown }

async function round($: any) {
  try {
    const now = await $.clock.now()
    const isHolder = await isLeaseHolder($)
    for (const copy of COPIES) {
      if (copy.watched.length && (now - copy.askedAt > WATCHED_STALE_MS || !isHolder || !(await isCopyOn($, copy.field)))) copy.watched = []
    }
    const here = isWatching() ? (await entries($)).filter(one => isAlive(one, now) && one.closedAt === undefined) : []
    const screens = await takeAll($, SCREENS, here)
    const talks = await takeAll($, TALKS, here)
    // Noter d'abord, envoyer ensuite : une copie ne part jamais sans que sa session le montre ; la note ratée
    // (une erreur), rien ne part.
    await noteWatched($, now, screens.map(one => one.sid), talks.map(one => one.sid))
    await Promise.all([sendAll($, SCREENS, now, screens), sendAll($, TALKS, now, talks)])
    // Plus personne ne regarde (409) : le signe s'en va aussitôt, sans attendre que la note vieillisse.
    if (!isWatching()) await noteWatched($, now, [], [])
  } catch (err: any) {
    if (!isUnreachable(err)) await logOnce($, `copies vers le site : ${err?.message ?? err}`).catch(() => undefined)
  }
  forgetTalks(TALKS.watched)
  if (!isWatching()) {
    ROUND.isRunning = false
    return
  }
  $.clock.after(COPY_MS, () => void round($))
}

// Les copies des sessions regardées de cette machine, prises en mémoire seulement.
async function takeAll($: any, copy: Copy, here: Entry[]): Promise<Taken[]> {
  const taken: Taken[] = []
  for (const sid of [...copy.watched]) {
    const entry = here.find(one => one.sid === sid)
    if (!entry) continue
    const body = copy === SCREENS ? await takeScreen($, entry) : await takeTalk($, entry)
    if (body) taken.push({ sid, body })
  }
  return taken
}

async function sendAll($: any, copy: Copy, now: number, taken: Taken[]) {
  const machine = yahMachine()
  if (!machine) return
  try {
    for (const { sid, body } of taken) {
      const reply = await call($, 'PUT', `/machines/${machine}/${copy.route}/${sid}`, { body, isWrite: true })
      if (reply.status === 409) copy.watched = copy.watched.filter(one => one !== sid)
      else if (reply.status === 404) return stopCopy(copy, now)
      else if (reply.status !== 204) throw new Error(`PUT /machines/${machine}/${copy.route}/${sid} : réponse inattendue (${reply.status})`)
    }
  } catch (err: any) {
    // L'une des copies ratée n'arrête pas l'autre.
    if (!isUnreachable(err)) await logOnce($, `${copy.label} : ${err?.message ?? err}`)
  }
}

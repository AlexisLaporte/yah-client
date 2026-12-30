import { archivedOf } from './cards'
import { servedConnections, stateDir } from './connexions'
import type { Connection, Link } from './connexions'
import { lastDepartures, tellKeptClosed } from './departs'
import { NotOpened, isDir, openFresh, refusalCode, reopen } from './open'
import type { RefusalCode } from './open'
import { allEntries, isAlive, lastOfRoles, registryEntries, restoreLastOfRoles, seenAt, wakeMarkPath } from './registry'
import type { Listed } from './registry'
import { S } from './state'
import type { Entry } from './state'
import { renamer } from './store'
import { wakeCause, wakeOrder } from './threads'
import type { Header } from './threads'
import { exec, key, readJson, writeAtomic } from './util'
import { askedOpenings, logLine, logOnce, refuseOpening, takeOpening, threadHeaders, yahRemoteEntries, turnWakes } from './yah'

// ---------- Réveil (yah, docs/modele.md, « Remise et réveil ») ----------
// Une session arrêtée est rouverte par sa machine, jamais par l'expéditeur : pour du non-lu
// sur une demande qu'elle porte hors de « plus tard » (nouvelle, précisée, rappel venu à son jour), ou une
// réponse (message, clôture) à l'une de ses demandes chez un autre (threads.ts, wakeCause) ;
// jamais pour une info. Un seul réveil par rôle, quel que soit le nombre de fils : la ligne qu'il lit en
// démarrant les compte. Les plafonds du poste diffèrent le réveil sans l'annuler : il est recalculé à
// chaque passage. Plusieurs en attente : les demandes bloquantes d'abord, puis P1, P2, P3, puis les plus
// anciennes. Une seule session réveille à la fois sur le poste, au plus une par WAKE_GAP_MS. Une machine de deux
// organisations réveille pour les deux, dans les mêmes limites : chacune a ses fils, ses rôles et sa mémoire des réveils.

// Réglables par le poste : SESSION_WAKE_MAX_OPEN, SESSION_WAKE_MIN_FREE_GB.
export const WAKE = { maxOpen: 0, minFreeGb: 4 }

// Un seuil du poste : la variable si elle est posée, un nombre positif, sinon une erreur ; la valeur par défaut sinon.
export function threshold(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name}=${raw} : il faut un nombre positif`)
  return value
}

const WAKE_SCAN_MS = 30 * 1000
const WAKE_GAP_MS = 60 * 1000
const WAKE_LOCK_STALE_MS = 2 * 60 * 1000
// Une session fermée depuis moins longtemps peut être en train de redémarrer (/redemarrer, claude-helper) :
// la rouvrir en ferait deux sur la même conversation.
const WAKE_SETTLE_MS = 2 * 60 * 1000

// Une valeur de /proc/meminfo, en Go ; undefined si le fichier est illisible.
async function memoryGb($: any, field: 'MemAvailable' | 'MemTotal'): Promise<number | undefined> {
  const text: string = await $.fs.read('/proc/meminfo').catch(() => '')
  const kb = new RegExp(`^${field}:\\s+(\\d+)\\s+kB`, 'm').exec(text)?.[1]
  return kb ? Number(kb) / 1048576 : undefined
}

// Le plafond de sessions ouvertes par défaut suit la mémoire de la machine : environ
// 0,6 Go par session (50 sur 30 Go, 100 sur 62 Go). SESSION_WAKE_MAX_OPEN l'impose.
export async function defaultMaxOpen($: any): Promise<number> {
  const total = await memoryGb($, 'MemTotal')
  if (total === undefined) throw new Error('mémoire de la machine illisible (/proc/meminfo) : donner SESSION_WAKE_MAX_OPEN')
  return Math.round(total * 5 / 3)
}

// Pourquoi une ouverture est retenue maintenant ; undefined si elle est permise.
async function wakeRefusal($: any): Promise<NotOpened | undefined> {
  const now = await $.clock.now()
  const open = (await allEntries($)).filter(one => (one.hasTranscript || one.entry.sid === S.sid) && isAlive(one.entry, now)).length
  if (open >= WAKE.maxOpen) return new NotOpened('sessions', `${open} sessions déjà ouvertes (plafond ${WAKE.maxOpen})`)
  const free = await memoryGb($, 'MemAvailable')
  if (free === undefined) return new NotOpened('memory', 'mémoire libre illisible (/proc/meminfo)')
  if (free < WAKE.minFreeGb) return new NotOpened('memory', `${free.toFixed(1)} Go de mémoire libre (minimum ${WAKE.minFreeGb})`)
  return undefined
}

// Ce pour quoi chaque rôle a déjà été réveillé (rôle → fil:dernier message) : une session rouverte qui
// se referme sans avoir lu n'est pas rouverte en boucle, seulement pour un fil nouveau ou qui a bougé.
function wokenPath(via: Link) {
  return `${stateDir(via)}/reveils-fils.json`
}

// Les sessions rouvertes, ou neuves, dont on attend le premier tour (rôle → session, heure, demande). Une
// question de Claude Code à l'écran (un autre compte, un dossier à approuver) les arrête avant de lire : seule la
// personne y répond.
const WAKE_TURN_MS = 5 * 60 * 1000

type ExpectedTurn = { sid: string; at: number; thread: number; subject: string }

function awaitedPath(via: Link) {
  return `${stateDir(via)}/reveils-attente.json`
}

// Les réveils dont Claude a refusé le premier tour (rôle → fil:dernier message, session, compte, raison). La demande
// n'est pas tenue pour réveillée, et n'est pas réessayée d'elle-même : le même compte refuserait encore, et aucun
// autre ne le remplace. Un message de plus sur le fil la réveille de nouveau.
type Refused = { mark: string; sid: string; profile: string; error: string; at: number }

function refusedPath(via: Link) {
  return `${stateDir(via)}/reveils-refuses.json`
}

async function noteRefused($: any, role: string, refused: Refused, via: Link) {
  const woken: Record<string, string> = (await readJson($, wokenPath(via))) ?? {}
  await writeAtomic($, refusedPath(via), JSON.stringify({ ...(await readJson($, refusedPath(via))), [role]: refused }))
  await writeAtomic($, wokenPath(via), JSON.stringify(Object.fromEntries(Object.entries(woken).filter(([one]) => one !== role))))
}

// Un réveil sans aucun tour après WAKE_TURN_MS est dit au journal, une fois ; un réveil dont le tour a été refusé
// sans que la demande soit lue, dès la fin de ce tour. Un tour de toute session du rôle compte : la personne a pu
// reprendre la conversation sous un autre identifiant.
async function checkWoken($: any, now: number, current: (role: string) => string, via: Link) {
  const awaited: Record<string, ExpectedTurn> = (await readJson($, awaitedPath(via))) ?? {}
  if (!Object.keys(awaited).length) return
  const listed = await registryEntries($, undefined, via)
  const headers = [...(await threadHeaders($, via))]
  const left: Record<string, ExpectedTurn> = {}
  for (const [role, one] of Object.entries(awaited)) {
    const turns = listed.map(({ entry }) => entry).filter(entry => entry.role && key(entry.role) === key(current(role)) && (entry.turnAt ?? 0) >= one.at)
    if (turns.length) {
      const refused = turns.every(entry => entry.refusal) ? turns[0] : undefined
      const cause = refused && wakeCause(current(role), headers, await turnWakes($, via))
      // Le tour court encore : sa fin dira s'il a été refusé.
      if (turns.some(entry => entry.busy && !entry.refusal && isAlive(entry, now))) left[role] = one
      else if (refused && cause?.id === one.thread) {
        const { sid, profile, refusal } = refused
        await noteRefused($, role, { mark: markOf(cause), sid, profile, error: refusal!.error, at: refusal!.at }, via)
        await logLine($, `réveil de « ${current(role)} » sans effet : Claude a refusé le premier tour de sa session (${sid}), sous le compte « ${profile} » (${refusal!.error}). La demande n° ${one.thread} « ${one.subject} » n'est pas lue ; pas de nouvel essai avant un message de plus`)
      }
      continue
    }
    if (now - one.at < WAKE_TURN_MS) left[role] = one
    else await logOnce($, `réveil de « ${current(role)} » sans effet : ouverte pour n° ${one.thread} « ${one.subject} », sa session (${one.sid}) n'a lancé aucun tour en ${WAKE_TURN_MS / 60_000} minutes. Son onglet attend peut-être une réponse de la personne (compte, dossier à approuver)`, via)
  }
  if (Object.keys(left).length !== Object.keys(awaited).length) await writeAtomic($, awaitedPath(via), JSON.stringify(left))
}

function markOf(cause: Header): string {
  return `${cause.id}:${cause.last?.id ?? 0}`
}

// Les réveils ratés (rôle → l'essai suivant) : une ouverture qui échoue ne compte pas comme un réveil. Le poste
// réessaie après 2 minutes, puis 5, puis toutes les 15, ou dès que le fil bouge, tant que la demande l'exige ;
// les autres rôles n'attendent pas. Le journal dit le premier échec, puis la réussite.
type Failure = { mark: string; tries: number; nextAt: number }
const RETRY_MS = [2, 5, 15].map(minutes => minutes * 60 * 1000)

function failuresPath(via: Link) {
  return `${stateDir(via)}/reveils-rates.json`
}

async function noteFailure($: any, failures: Record<string, Failure>, first: Candidate, now: number, err: any, via: Link) {
  const role = key(first.entry.role!)
  const tries = (failures[role]?.tries ?? 0) + 1
  const nextAt = now + RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]!
  await writeAtomic($, failuresPath(via), JSON.stringify({ ...failures, [role]: { mark: first.mark, tries, nextAt } }))
  if (tries === 1) await logLine($, `réveil de « ${first.entry.role} » raté, le poste réessaiera : ${err?.message ?? err}`)
}

// isFresh : la dernière session n'a plus de transcript, une session neuve prend le rôle (openFresh).
type Candidate = { entry: Entry; cause: Header; mark: string; isFresh: boolean }

type Last = Map<string, Listed & { isHere: boolean }>

// La dernière session fermée de chaque rôle, sur les deux machines (seule la sienne la rouvre), et les rôles ouverts.
async function lastSessions($: any, now: number, via: Link): Promise<{ last: Last; open: Set<string> }> {
  const local = await registryEntries($, undefined, via)
  // Une session de l'autre machine : son transcript n'est pas ici, sa machine seule la rouvre.
  const remote: Listed[] = (await yahRemoteEntries($, undefined, via)).map(entry => ({ entry, hasTranscript: true }))
  const open = new Set([...local, ...remote].filter(one => one.entry.role && isAlive(one.entry, now)).map(one => key(one.entry.role!)))
  const closed = (list: Listed[], isHere: boolean) =>
    list.filter(one => one.entry.role && !isAlive(one.entry, now) && !open.has(key(one.entry.role))).map(one => ({ ...one, isHere }))
  return { last: lastOfRoles([...closed(local, true), ...closed(remote, false)]), open }
}

// Le registre retient qu'un transcript existe tant que l'inscription ne change pas : le fichier est cherché à l'instant.
async function isWithoutTranscript($: any, { entry, hasTranscript }: Listed): Promise<boolean> {
  return !hasTranscript || !entry.transcript || !(await $.fs.exists(entry.transcript))
}

// Les rôles à réveiller sur ce poste, le premier à passer en tête : leur dernière session, quel que soit son âge,
// est ici et fermée, aucune n'est ouverte ailleurs, aucune ne l'a quitté depuis (departs.ts), et un fil le demande. La dernière session fait foi : sans
// transcript, une session neuve prend le rôle, jamais une session plus ancienne du rôle.
async function candidates($: any, now: number, last: Last, woken: Record<string, string>, refused: Record<string, Refused>, failures: Record<string, Failure>, via: Link): Promise<{ list: Candidate[]; causes: Record<string, string> }> {
  const headers = await threadHeaders($, via), isTurnOnly = await turnWakes($, via)
  const list: Candidate[] = []
  const causes: Record<string, string> = {}
  let departures: Awaited<ReturnType<typeof lastDepartures>> | undefined
  for (const [role, listed] of last) {
    const { entry, isHere } = listed
    if (!isHere) continue
    if (await archivedOf($, entry, via)) continue
    const cause = wakeCause(entry.role!, headers, isTurnOnly)
    if (!cause) continue
    const mark = markOf(cause)
    causes[role] = mark
    // Après la cause : une session qui vient de se fermer sans avoir lu garde la marque de son réveil.
    if (now - seenAt(entry) < WAKE_SETTLE_MS) continue
    if (woken[role] === mark || refused[role]?.mark === mark) continue
    const failed = failures[role]
    if (failed && failed.mark === mark && now < failed.nextAt) continue
    // Quitté par une session depuis : rien de plus ancien ne reprend le rôle, pas même une session neuve.
    const left = (departures ??= await lastDepartures($, via)).get(role)
    if (left && seenAt(entry) <= left.at) {
      await tellKeptClosed($, entry.role!, left, via)
      continue
    }
    list.push({ entry, cause, mark, isFresh: await isWithoutTranscript($, listed) })
  }
  return { list: list.sort((a, b) => wakeOrder(a.cause, b.cause)), causes }
}

// sid : la session ouverte pour lui, rouverte ou neuve.
async function expectTurn($: any, one: Candidate, sid: string, now: number, via: Link) {
  const awaited: Record<string, ExpectedTurn> = (await readJson($, awaitedPath(via))) ?? {}
  await writeAtomic($, awaitedPath(via), JSON.stringify({ ...awaited, [key(one.entry.role!)]: { sid, at: now, thread: one.cause.id, subject: one.cause.subject } }))
}

// Ce qu'une organisation a à réveiller, et sa mémoire des réveils remise à jour. forget écrit cette mémoire sans ce qui
// n'est plus une cause ; via : la connexion de cette organisation.
type Pass = { via: Connection; last: Last; first?: Candidate; kept: Record<string, string>; failures: Record<string, Failure>; forget: () => Promise<void> }

async function prepare($: any, now: number, via: Connection): Promise<Pass> {
  // Un rôle renommé garde ce pour quoi il a déjà été réveillé, et le tour qu'on attend de lui.
  const current = await renamer($, via)
  await checkWoken($, now, current, via)
  const saved: Record<string, string> = (await readJson($, wokenPath(via))) ?? {}
  const woken = Object.fromEntries(Object.entries(saved).map(([role, mark]) => [key(current(role)), mark]))
  const saidFailures: Record<string, Failure> = Object.fromEntries(Object.entries((await readJson($, failuresPath(via))) ?? {}).map(([role, one]) => [key(current(role)), one as Failure]))
  const saidRefused: Record<string, Refused> = Object.fromEntries(Object.entries((await readJson($, refusedPath(via))) ?? {}).map(([role, one]) => [key(current(role)), one as Refused]))
  const { last, open } = await lastSessions($, now, via)
  const { list, causes } = await candidates($, now, last, woken, saidRefused, saidFailures, via)
  // Un refus s'oublie quand la demande est lue, ou qu'elle a bougé.
  const refused = Object.fromEntries(Object.entries(saidRefused).filter(([role, one]) => (role in causes ? causes[role] === one.mark : open.has(role))))
  if (Object.keys(refused).length !== Object.keys(saidRefused).length) await writeAtomic($, refusedPath(via), JSON.stringify(refused))
  // Ce qui n'est plus une cause sort de la mémoire des réveils ; un rôle ouvert garde la sienne : la session
  // rouverte (ou neuve, bloquée au démarrage) qui se ferme sans avoir lu n'est pas rouverte pour la même cause.
  const kept = Object.fromEntries(Object.entries(woken).filter(([role]) => role in causes || open.has(role)))
  // Un réveil raté s'oublie quand le rôle est ouvert (la session partie en retard, ou reprise par la personne),
  // ou quand plus rien ne le demande.
  const failures = Object.fromEntries(Object.entries(saidFailures).filter(([role]) => role in causes && !open.has(role)))
  if (Object.keys(failures).length !== Object.keys(saidFailures).length) await writeAtomic($, failuresPath(via), JSON.stringify(failures))
  for (const [role, one] of Object.entries(saidFailures)) if (open.has(role)) await logLine($, `réveil de « ${role} » : une session le tient de nouveau, après ${one.tries} essai(s) raté(s)`)
  const forget = async () => {
    if (Object.keys(kept).length !== Object.keys(woken).length) await writeAtomic($, wokenPath(via), JSON.stringify(kept))
  }
  return { via, last, first: list[0], kept, failures, forget }
}

// Ce que chaque organisation servie a à réveiller. Une seule : son erreur arrête le passage. Deux : l'autre passe quand même.
async function prepareAll($: any, now: number): Promise<Pass[]> {
  const served = servedConnections()
  if (served.length === 1) return [await prepare($, now, served[0]!)]
  const passes: Pass[] = []
  for (const one of served) {
    try {
      passes.push(await prepare($, now, one))
    } catch (err: any) {
      await logOnce($, `réveil pour les fils : ${err?.message ?? err}`, one)
    }
  }
  return passes
}

// Un passage : le premier rôle à réveiller, si les plafonds et le délai du poste le permettent.
export async function wakeForThreads($: any, now: number) {
  if (S.isOneShot || !S.base || now - (S.wakeScanAt ?? 0) < WAKE_SCAN_MS) return
  S.wakeScanAt = now
  const lock = `${S.base}/wake.lock`
  if ((await exec($, ['mkdir', lock])).exitCode !== 0) {
    // Rendu entre-temps (stat sans fichier) : libre, le passage suivant le prend.
    const held = await $.fs.stat(lock).catch(() => undefined)
    if (held && now - held.mtimeMs > WAKE_LOCK_STALE_MS) await exec($, ['rmdir', lock])
    return
  }
  try {
    await restoreLastOfRoles($)
    const passes = await prepareAll($, now)
    const lastPath = `${S.base}/wake-at`
    const at = (await $.fs.exists(lastPath)) ? Number(await $.fs.read(lastPath)) : 0
    const isGapOver = now - at >= WAKE_GAP_MS
    const next = passes.filter(one => one.first).sort((a, b) => wakeOrder(a.first!.cause, b.first!.cause))[0]
    // La personne d'abord : ce qu'elle a demandé d'ouvrir passe avant les réveils, dans les mêmes limites.
    let isOpened = false
    for (const one of isGapOver ? passes : []) isOpened ||= await openAsked($, now, one.last, lastPath, one.via)
    const isHeld = isOpened || !next || !!(await wakeRefusal($))
    for (const one of passes) if (isHeld || one !== next) await one.forget()
    if (isHeld || !isGapOver) return
    await wakeFirst($, next!, now, lastPath, at)
  } catch (err: any) {
    await logOnce($, `réveil pour les fils : ${err?.message ?? err}`)
  } finally {
    await exec($, ['rmdir', lock])
  }
}

// at : l'heure du réveil d'avant, rendue au délai du poste si rien ne s'ouvre.
async function wakeFirst($: any, { via, first: found, kept, failures }: Pass, now: number, lastPath: string, at: number) {
  const first = found!, role = key(first.entry.role!)
  await writeAtomic($, lastPath, String(now))
  await writeAtomic($, wokenPath(via), JSON.stringify({ ...kept, [role]: first.mark }))
  try {
    await expectTurn($, first, await openLast($, first.entry, first.isFresh, now, via), now, via)
  } catch (err: any) {
    // Rien ne s'est ouvert : ni la demande ni le délai du poste ne sont consommés.
    await writeAtomic($, wokenPath(via), JSON.stringify(kept))
    await writeAtomic($, lastPath, String(at))
    await noteFailure($, failures, first, now, err, via)
    return
  }
  if (!failures[role]) return
  await logLine($, `réveil de « ${first.entry.role} » réussi, après ${failures[role].tries} essai(s) raté(s)`)
  delete failures[role]
  await writeAtomic($, failuresPath(via), JSON.stringify(failures))
}

// Ouvre la dernière session d'un rôle, ou une neuve si sa conversation n'est plus là ; rend la session ouverte.
async function openLast($: any, entry: Entry, isFresh: boolean, now: number, via: Link): Promise<string> {
  // Une session neuve : son inscription et son marqueur sont écrits avant son lancement (openFresh). Pour un réveil,
  // la marque est déjà posée : bloquée au démarrage, elle n'est pas relancée tant que la cause ne change pas.
  if (isFresh) return openFresh($, entry, now, via)
  // Le marqueur dit à la session rouverte qu'elle l'a été par un réveil : elle se refermera seule
  // après 30 minutes si personne ne la reprend.
  await writeAtomic($, wakeMarkPath(entry.sid), String(now))
  await reopen($, [entry], via).catch(async (err: any) => {
    await $.fs.remove(wakeMarkPath(entry.sid))
    throw err
  })
  return entry.sid
}

// ---------- Ouvrir à la demande de la personne (yah.ts, « Ouvertures demandées ») ----------
// Les gardes d'un réveil, sauf ce qui tient au fil. Une garde passagère laisse la demande au passage suivant (yah la
// fait expirer) ; une garde durable la prend, et dit pourquoi. Prise, elle n'est jamais réessayée : la personne redemande.
// Un passage en traite une ; vrai si une session s'est ouverte.
async function openAsked($: any, now: number, last: Last, lastPath: string, via: Link): Promise<boolean> {
  for (const asked of await askedOpenings($, via)) {
    const one = last.get(key(asked.role))
    // Ouvert, archivé, inconnu ici, ou fermé à l'instant.
    if (!one?.isHere || now - seenAt(one.entry) < WAKE_SETTLE_MS || (await archivedOf($, one.entry, via))) continue
    try {
      if (!(await takeOpening($, asked, via))) continue
    } catch (err: any) {
      // La réponse perdue, elle est peut-être prise : rien ne s'ouvre, et les réveils passent quand même.
      await logOnce($, `ouverture demandée de « ${asked.role} » : ${err?.message ?? err}`, via)
      return false
    }
    try {
      await openTaken($, one, now, via)
    } catch (err: any) {
      const code: RefusalCode = refusalCode(err)
      await logLine($, `ouverture demandée de « ${asked.role} » refusée (${code}) : ${err?.message ?? err}`)
      await refuseOpening($, asked, code, via).catch((failed: any) => logLine($, `ouverture demandée de « ${asked.role} » : ${failed?.message ?? failed}`))
      return false
    }
    await writeAtomic($, lastPath, String(now))
    return true
  }
  return false
}

async function openTaken($: any, one: Listed, now: number, via: Link) {
  const { entry } = one
  const left = (await lastDepartures($, via)).get(key(entry.role!))
  if (left && seenAt(entry) <= left.at) throw new NotOpened('left', `une session l'a quitté pour un autre rôle, et aucune ne l'a repris depuis`)
  const refusal = await wakeRefusal($)
  if (refusal) throw refusal
  const isFresh = await isWithoutTranscript($, one)
  if (!isFresh && !(await isDir($, entry.cwd))) throw new NotOpened('folder', `son dossier ${entry.cwd} n'existe plus`)
  await openLast($, entry, isFresh, now, via)
}

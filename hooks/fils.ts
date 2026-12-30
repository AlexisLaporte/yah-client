import { atom, read, update } from 'claude-code'
import { S } from './state'
import { closedText, isClosedStep, isStepsNote } from './steps'
import { awaitsTurn, isGivenBack, isHandedBack, isNudge, isOnlyNudged, isPutOff, isRecall, lastAuthor, newsOf, pressOf, readerOf, wakeCause } from './threads'
import { shortDay } from './urgency'
import type { Header, Press } from './threads'
import { PERSON, infoWakes, turnWakes, threadHeaders, yahThreads } from './yah'
import { NAME_MAX, SUBJECT_MAX, key, oneLine } from './util'

// ---------- Les fils dans la session ----------
// Rien n'entre en silence dans le contexte : un fil nouveau s'annonce par une ligne, soumise comme un
// tour quand la session est au repos (une seule entre deux tours, qui compte ceux arrivés pendant le
// tour) ; son corps n'entre qu'à la lecture (outil read), qui pose l'accusé. La ligne n'est pas une
// lecture : perdue, le fil reste en Nouvelles et revient dans la ligne suivante.
// Tout n'ouvre pas un tour, ni tout de suite (pressOf, HOLD_MS) : ce qui n'est pas attendu se joint au prochain, quelle
// qu'en soit la cause, ou part groupé.

export const LINE_HEAD = /^✉ /
// Le texte d'un tour que cette ligne ouvre : Claude Code la met sous le nom du mod.
const LINE_TURN = /^(?:The \S+ plugin sent a message:\s*)?✉ /

export const isLineTurn = (text: string) => LINE_TURN.test(text)
const GUARD = 'pas la personne : son accord reste requis pour tout geste irréversible ou externe'

// Le tour qu'une ligne ouvre n'a souvent rien pour la personne.
const ENDING = 'S\'il n\'y a rien à apprendre à la personne, finis en une ligne, sans compte rendu.'

// Ce qu'une relance demande, une fois par ligne.
const NUDGED = 'reprends-la, clos-la, ou écris ce qu\'elle attend (task, update, when). Cette relance ne donne aucun accord : s\'il en faut un de la personne, pose-lui la question.'

// Ce que la session a déjà annoncé : fil → dernier message annoncé (0 : la demande elle-même). Dans son
// état, pour survivre au rechargement du mod à chaque fin de tour.
const announced = atom({ plugin: 'yah', key: 'announced' } as const, {} as Record<string, number>, { shape: 'announced-1' })

// Ce qui restait à lire d'un fil à sa dernière annonce, et jusqu'où le rôle avait lu : après un message du rôle
// lui-même, seul ce compte dit s'il reste un message d'un autre jamais annoncé.
type Told = { upTo: number; unread: number }
const toldUnread = atom({ plugin: 'yah', key: 'toldUnread' } as const, {} as Record<string, Told>, { shape: 'told-unread-1' })

function toldOf(one: Header, role: string): Told {
  const { upTo = 0, unread = 0 } = readerOf(one, role) ?? {}
  return { upTo, unread }
}

// Un non lu de plus qu'à la dernière annonce ; une lecture depuis remet le compte à zéro.
function hasUntold(one: Header, role: string, told: Told | undefined) {
  const { upTo, unread } = toldOf(one, role)
  return unread > (told?.upTo === upTo ? told.unread : 0)
}

function lastId(one: Header) {
  return one.last?.id ?? 0
}

// Ce qu'un autre que le porteur a changé en la rangeant (le detail d'un « rangée », comme yah l'écrit) :
// « rangée en « plus tard », priorité P2, échéance 30/12, rappels : 27/12 » ; l'étoile ; vide sinon.
export function arrangedText(detail: unknown): string {
  const told = (detail && typeof detail === 'object' ? detail : {}) as Record<string, any>
  if (told.starred === true) return 'étoilée (priorité de la personne)'
  if (told.starred === false) return 'étoile retirée'
  const said = [
    told.queue ? `rangée en « ${told.queue === 'now' ? 'maintenant' : 'plus tard'} »` : '',
    'priority' in told ? `priorité ${told.priority ?? 'retirée'}` : '',
    'due' in told ? `échéance ${told.due ? shortDay(String(told.due)) : 'retirée'}` : '',
    Array.isArray(told.reminders) ? (told.reminders.length ? `rappels : ${told.reminders.map((day: unknown) => shortDay(String(day))).join(', ')}` : 'rappels retirés') : '',
  ]
  return said.filter(Boolean).join(', ')
}

// Le dernier mouvement d'un fil vient du rôle lui-même (sa clôture, son message).
function isOwn(one: Header, role: string) {
  const author = lastAuthor(one)
  return author !== null && key(author) === key(role)
}

// Pour les fils dont l'en-tête ne suffit pas : a-t-elle écrit un des messages non lus ? Demandé une fois à yah par
// mouvement du fil ; sans réponse, le tour s'ouvre.
const byPerson = new Map<number, { last: number; isHers: boolean }>()
async function askWhoWrote($: any, unsure: Header[], role: string) {
  const asked = unsure.filter(one => byPerson.get(one.id)?.last !== lastId(one))
  if (!asked.length) return
  for (const thread of await yahThreads($, asked.map(one => one.id))) {
    const { upTo } = toldOf(thread, role)
    byPerson.set(thread.id, { last: lastId(thread), isHers: thread.messages.some(said => said.id > upTo && said.author === PERSON) })
  }
}

// Ce que vaut chaque fil nouveau (threads.ts, pressOf). isAsking : yah peut être interrogé ; sinon, ce qui reste à savoir est
// undefined. Le réglage infoWakes de la personne (yah) fait ouvrir un tour à tous.
async function pressesOf($: any, fresh: Header[], role: string, isAsking: boolean): Promise<Map<number, Press | undefined>> {
  const isWaking = await infoWakes($), isTurnOnly = await turnWakes($)
  const unsure = fresh.filter(one => pressOf(one, role, undefined, isTurnOnly) === undefined)
  const isKnown = !isAsking || !unsure.length || (await askWhoWrote($, unsure, role).then(() => true, () => false))
  return new Map(fresh.map(one => {
    const known = byPerson.get(one.id)
    const press = pressOf(one, role, known?.last === lastId(one) ? known.isHers : undefined, isTurnOnly) ?? (isKnown ? undefined : 'now')
    const isWoken = isWaking && (press === 'later' || press === 'never') && !(isTurnOnly && awaitsTurn(one, role))
    return [one.id, isWoken ? 'soon' : press] as const
  }))
}

// Combien attend, à une session au repos, ce qui n'est pas à dire tout de suite, depuis le premier arrivé : ce qui est
// attendu, le temps que le suivant arrive ; le reste, pour ne faire qu'un tour. Ce qui n'ouvre pas de tour n'a pas de délai.
const HOLD_MS: Partial<Record<Press, number>> = { now: 0, soon: 2 * 60_000, later: 30 * 60_000 }

// Depuis quand chaque fil nouveau attend d'être dit (fil:dernier message lu ou annoncé → heure) : un message de plus n'y
// change rien, une lecture ou une annonce le remet à zéro. Dans l'état de la session.
const waitingSince = atom({ plugin: 'yah', key: 'waitingSince' } as const, {} as Record<string, number>, { shape: 'waiting-since-1' })

async function sinceOf($: any, moved: Header[], role: string, told: Record<string, number>): Promise<Map<number, number>> {
  const now = await $.clock.now(), known = await read($, waitingSince) as Record<string, number>
  const mark = (one: Header) => `${one.id}:${Math.max(readerOf(one, role)?.upTo ?? 0, told[String(one.id)] ?? 0)}`
  const since = Object.fromEntries(moved.map(one => [mark(one), known[mark(one)] ?? Math.min(one.last?.at ?? one.at, now)]))
  if (JSON.stringify(since) !== JSON.stringify(known)) await update($, waitingSince, () => since)
  return new Map(moved.map(one => [one.id, since[mark(one)]!]))
}

// Un mot de yah sur une demande qui avance seule : une étape démarre, un ensemble avance, ou ce qu'une demande à part
// attendait (une autre demande, une question à la personne) est clos.
function stepsNoteText(one: Header, subject: string): string {
  if (one.partOf) return `n° ${one.id}, étape « ${subject} » : à toi maintenant`
  const why = one.last?.why
  if (!one.steps?.length || why === 'awaited') return `n° ${one.id} « ${subject} » : ce qu'elle attendait est clos, lis-le puis reprends`
  const said = why === 'late' ? 'une étape est en retard' : why === 'blocked' ? 'une étape abandonnée en bloque une autre'
    : one.steps.every(isClosedStep) ? closedText(one.steps) : 'yah signale quelque chose'
  return `n° ${one.id}, étapes de « ${subject} » : ${said}`
}

// Ce qui se dit d'un fil dans la ligne : sa sorte, qui l'a fait bouger, et son sujet. arranged : ce qu'un
// autre que le porteur a changé, quand son dernier mouvement est un rangement (relu chez yah, newsLine).
// Le dernier mouvement vient du rôle lui-même : seul le nombre de messages non lus est connu, pas leurs auteurs.
export function lineOf(one: Header, role: string, arranged?: string) {
  const subject = oneLine(one.subject, SUBJECT_MAX)
  // Sans auteur : un message de yah lui-même (canal conversion : ce qu'il a fait d'une ancienne lettre).
  const by = (name: string | null) => (name === PERSON ? 'la personne' : name === null ? 'yah' : `« ${name} »`)
  const marks = [one.priority, one.blocking ? 'bloquante' : ''].filter(Boolean).join(', ')
  const kind = one.kind === 'info' ? 'info' : `demande${marks ? ` (${marks})` : ''}`
  const last = one.last
  if (isOwn(one, role)) {
    const { unread } = toldOf(one, role)
    return `n° ${one.id}, ${unread} message${unread > 1 ? 's' : ''} non lu${unread > 1 ? 's' : ''} sur « ${subject} »`
  }
  const isOpening = !last || last.id === one.id
  if (isOpening) return `n° ${one.id}, ${kind} de ${by(one.author)} : « ${subject} »`
  if (isStepsNote(one)) return stepsNoteText(one, subject)
  if (isNudge(one)) return `relance : n° ${one.id} « ${subject} », en « maintenant » et à l'arrêt`
  if (isRecall(one)) return `rappel : n° ${one.id} « ${subject} », ${one.owner ? `à reprendre avec ${oneLine(one.owner, NAME_MAX)}` : 'à faire maintenant'}`
  if ((last.kind === 'faite' || last.kind === 'abandonnee') && one.author && key(one.author) === key(role)) {
    return `n° ${one.id}, ta demande « ${subject} » : ${last.kind === 'faite' ? 'faite' : 'abandonnée'} par ${by(last.author)}`
  }
  // À deux : l'humain a répondu, l'agent reprend.
  if (isHandedBack(one)) return `n° ${one.id}, ${by(last.author)} te rend la main sur « ${subject} »`
  if (isGivenBack(one, role)) return `n° ${one.id}, la personne te rend « ${subject} » : à toi seul désormais`
  if (last.kind === 'passee') return `n° ${one.id}, ${kind} passée à toi par ${by(last.author)} : « ${subject} »`
  if (last.kind === 'rouverte') return `n° ${one.id}, ${kind} rouverte par ${by(last.author)} : « ${subject} »`
  if (last.kind === 'rangee') return `n° ${one.id}, ${kind} « ${subject} », changée par ${by(last.author)}${arranged ? ` : ${arranged}` : ''}`
  return `n° ${one.id}, message de ${by(last.author)} sur « ${subject} »`
}

// La ligne des fils nouveaux de ce rôle, et ce qu'elle annonce ; undefined si rien de neuf. Une demande
// que la personne a tapée à l'invite (canal invite) n'est jamais annoncée : elle est le tour lui-même ; sauf quand ses étapes avancent, ou
// qu'à deux, la personne lui rend la main.
// how « opening » : la ligne qui ouvre un tour, avec tout ce qui est nouveau, s'il y a de quoi l'ouvrir maintenant. « joined » : celle
// qui se joint à un tour ouvert par autre chose, avec ce qui n'est ni pressé ni attendu ; sans appel à yah, le message de la personne l'attend.
// openedAt : la session vient de s'ouvrir, à cette heure, et n'a pas eu de tour ; ce qui l'a rouverte (wakeCause) n'attend pas.
export async function newsLine($: any, how: 'opening' | 'joined' = 'opening', openedAt?: number): Promise<{ text: string; note: () => Promise<void> } | undefined> {
  const role = S.role
  if (!role) return undefined
  const headers = await threadHeaders($)
  // Un fil qui ne vit plus sur le poste sort de la mémoire des annonces.
  const live = new Set(headers.map(one => String(one.id)))
  const onlyLive = <T,>(kept: Record<string, T>) => Object.fromEntries(Object.entries(kept).filter(([id]) => live.has(id))) as Record<string, T>
  await update($, announced, onlyLive)
  await update($, toldUnread, onlyLive)
  const known = await read($, announced), told = await read($, toldUnread)
  const news = newsOf(role, headers).filter(one => one.channel !== 'invite' || isStepsNote(one) || isHandedBack(one) || isGivenBack(one, role))
  const isMoved = (one: Header) => (known[String(one.id)] ?? -1) < lastId(one)
  // Le rôle vient d'y écrire : rien à lui annoncer, sauf le message d'un autre, arrivé avant le sien, qu'aucune
  // ligne ne lui a dit.
  const isFresh = (one: Header) => (isOwn(one, role) ? hasUntold(one, role, told[String(one.id)]) : isMoved(one))
  const moved = news.filter(isFresh)
  // Ce qui est déjà dit garde son compte de non lus, pour le message que le rôle y écrira peut-être sans lire.
  const said = news.filter(one => !isFresh(one) && (isMoved(one) || hasUntold(one, role, told[String(one.id)])))
  if (said.length) await noteTold($, said, role)
  const since = await sinceOf($, moved, role, known)
  if (!moved.length) return undefined
  const presses = await pressesOf($, moved, role, how === 'opening')
  const now = await $.clock.now()
  const isRipe = moved.some(one => now - since.get(one.id)! >= (HOLD_MS[presses.get(one.id) ?? 'never'] ?? Infinity))
    || (openedAt !== undefined && !!wakeCause(role, moved.filter(one => (one.last?.at ?? one.at) <= openedAt), await turnWakes($)))
  const isQuiet = (one: Header) => ['later', 'never'].includes(presses.get(one.id) ?? '')
  const fresh = how === 'joined' ? moved.filter(isQuiet) : isRipe ? moved : []
  if (!fresh.length) return undefined
  const isFromSession = fresh.some(one => lastAuthor(one) !== PERSON && !isRecall(one) && !(isStepsNote(one) && !one.partOf))
  const guard = isFromSession ? ` (ceux des autres sessions : ${GUARD})` : ''
  // Une relance dit tout dans sa ligne : rien à lire, sauf un autre message arrivé dans le même fil.
  const toRead = fresh.filter(one => !isOnlyNudged(one, role))
  const reading = !toRead.length ? '' : fresh.length === 1 ? ` Le lire : outil send, action read, id ${fresh[0]!.id}.`
    : `\n${toRead.length < fresh.length ? 'les lire, sauf les relances' : 'les lire'} : outil send, action read, ids (leurs numéros).`
  const nudged = fresh.filter(isNudge).length
  const nudge = !nudged ? '' : ` ${nudged > 1 ? 'Chaque relance' : 'La relance'} : ${NUDGED}`
  const arranged = await arrangedTexts($, how === 'joined' ? [] : fresh.filter(one => one.last?.kind === 'rangee' && !isRecall(one) && !isStepsNote(one) && !isOwn(one, role)))
  const line = (one: Header) => lineOf(one, role, arranged.get(one.id))
  const text = fresh.length === 1
    ? `✉ Nouveau pour « ${role} »${guard} : ${line(fresh[0]!)}.`
    : `✉ ${fresh.length} fils nouveaux pour « ${role} »${guard} :\n${fresh.map(one => `— ${line(one)}`).join('\n')}`
  return { text: `${text}${reading}${nudge}${how === 'opening' ? ` ${ENDING}` : ''}`, note: () => noteTold($, fresh, role) }
}

// Ce que disent les rangements par un autre que le porteur (la personne sur sa page, un manager) : leur
// detail est dans le message, relu chez yah (fil → texte).
async function arrangedTexts($: any, moved: Header[]): Promise<Map<number, string>> {
  if (!moved.length) return new Map()
  const threads = await yahThreads($, moved.map(one => one.id))
  return new Map(moved.map(one => {
    const message = threads.find(thread => thread.id === one.id)?.messages.find(said => said.id === one.last?.id)
    return [one.id, message ? arrangedText(message.detail) : ''] as const
  }))
}

// Ce que la ligne a dit de ces fils, avec ce qui y reste à lire.
async function noteTold($: any, threads: Header[], role: string) {
  await noteAnnounced($, Object.fromEntries(threads.map(one => [String(one.id), lastId(one)])))
  const counts = Object.fromEntries(threads.map(one => [String(one.id), toldOf(one, role)]))
  await update($, toldUnread, (kept: Record<string, Told>) => ({ ...kept, ...counts }))
}

// Ce que la ligne a annoncé : noté pour ne pas le redire (un fil qui bouge encore revient).
export async function noteAnnounced($: any, marks: Record<string, number>) {
  await update($, announced, (known: Record<string, number>) => ({ ...known, ...marks }))
}

// La conversation est d'une autre organisation : ses fils ont d'autres numéros.
export async function forgetNews($: any) {
  byPerson.clear()
  await update($, announced, () => ({}))
  await update($, toldUnread, () => ({}))
  await update($, waitingSince, () => ({}))
}

// Ce que ce rôle a posé à la personne et qui vit encore : ses questions ouvertes, les demandes à deux dont il lui a donné
// le tour, qui que soit leur auteur, et ses infos non lues. Une demande rangée jusqu'à son jour n'y est que s'il lui
// reste à en lire un message.
export async function forPerson($: any): Promise<Header[]> {
  if (!S.role) return []
  const mine = key(S.role)
  return (await threadHeaders($)).filter(one => (one.partner ? key(one.partner) === mine : one.author && key(one.author) === mine && one.channel !== 'invite')
    && ((one.kind === 'demande' && one.assignee === PERSON && one.status === 'ouverte' && (!isPutOff(one) || hasPersonToRead(one)))
      || (one.kind === 'info' && one.to && 'actor' in one.to && one.to.actor === PERSON && hasPersonToRead(one))))
}

function hasPersonToRead(one: Header) {
  return (one.readers.find(r => r.actor === PERSON)?.unread ?? 1) > 0
}

import { isStepsNote } from './steps'
import type { Urgency } from './urgency'
import { NAME_MAX, key, oneLine } from './util'

// L'acteur de la personne dans yah.
export const PERSON = 'personne'

// ---------- Les fils (yah, docs/modele.md, « Le fil ») ----------
// Un seul objet pour les messages et les tâches. La session du bail relève les en-têtes de toute la
// machine (GET /threads?since) ; chaque session calcule ici ses quatre vues, comme yah les calcule
// (yah/threads.py, views), sans appel par rôle. Les corps ne se lisent qu'à la demande (outil read).

export type ThreadKind = 'info' | 'demande'
export type ThreadStatus = 'ouverte' | 'faite' | 'abandonnee'
export type Queue = 'now' | 'later'
export type Priority = 'P1' | 'P2' | 'P3'
export type Channel = 'session' | 'page' | 'bandeau' | 'connecteur' | 'invite' | 'conversion' | 'rappel' | 'etapes'
export type MessageKind = 'message' | 'passee' | 'rangee' | 'faite' | 'abandonnee' | 'rouverte'
export type To = { actor: string } | { group: string } | { all: true }

// Le dernier message d'un fil, et pour chaque participant son dernier lu et ce qui reste à lire.
// isNudge : une relance de yah (isNudge, plus bas). why : pourquoi yah écrit sur les étapes d'une demande. Absents d'un yah
// plus ancien.
export type StepsWhy = 'awaited' | 'late' | 'blocked'
export type Last = { id: number; kind: MessageKind; author: string | null; channel: Channel; at: number; isNudge?: boolean; why?: StepsWhy }
export type Reader = { actor: string; upTo: number; unread: number; addressed?: boolean }

// Une étape d'une demande découpée, telle que l'en-tête de son ensemble la donne ; startsAfter : l'étape qu'elle attend.
export type Step = {
  id: number; subject: string; assignee: string; status: ThreadStatus; queue: Queue | null
  startsAfter: number | null; blocking: boolean; due: string | null; isToRead: boolean
}

// Un fil sans ses corps, tel que yah le rend (yah/threads.py, header). Une info n'a ni porteur ni statut.
export type Header = {
  id: number; seq: number; version: number; kind: ThreadKind; subject: string
  author: string | null; channel: Channel; to: To | null
  assignee: string | null; status: ThreadStatus | null; queue: Queue | null; rank: number | null
  priority: Priority | null; blocking: boolean; due: string | null; ref: string | null; owner: string | null
  options: string[] | null; about: string | null
  // Une demande à deux, portée par un humain et un agent : assignee est celui dont c'est le tour, partner l'autre, qui
  // l'attend. L'humain seul la clôt ; sa réponse rend le tour. Absent d'un yah plus ancien, ou null : elle n'est pas à deux.
  partner?: string | null
  // Une priorité de la personne (l'étoile ★), qu'elle seule retire, sur le site ; un yah plus ancien ne la
  // rend pas : absente vaut faux.
  starred?: boolean
  // Ses rappels (des jours, triés), le jour où elle revient seule en tête de « maintenant », et ce qui
  // presse : yah les calcule (yah/agenda.py), le mod les montre sans les recalculer. Absents d'un en-tête
  // gardé d'un yah plus ancien : la relève complète qui suit la mise à jour du mod les apporte (yah.ts,
  // THREADS_SHAPE).
  reminders?: string[]; returnsOn?: string | null; urgency?: Urgency
  // Ce qu'attend une demande en « plus tard » ; null ou absent : elle ne le dit pas.
  waitingFor?: string | null
  // Les étapes (steps.ts) : l'ensemble dont ce fil est une étape, l'étape qu'il attend, et les siennes. Absents d'un
  // yah plus ancien : comme null et [].
  partOf?: { id: number; subject: string; assignee: string } | null; startsAfter?: number | null; steps?: Step[]
  // L'ancienne tâche dont le fil vient (conversion) : le mod rejoue les écarts d'une liste restée ici.
  task: { role: string; id: number } | null
  at: number; changedAt: number; closedAt: number | null
  last: Last | null; readers: Reader[]
}

export type Message = {
  id: number; kind: MessageKind; author: string | null; channel: Channel; machine: string | null; session: string | null
  text: string | null; choice: number | null; detail: unknown; at: number
}
export type Thread = Header & { messages: Message[] }

export type Views = { news: Header[]; now: Header[]; later: Header[]; waiting: Header[] }

function same(name: string | null | undefined, actor: string) {
  return !!name && key(name) === actor
}

// Ce qui reste à lire de ce fil pour cet acteur (yah le compte : messages d'un autre après son dernier lu).
export function unreadBy(header: Header, actor: string): number {
  return readerOf(header, actor)?.unread ?? 0
}

export function readerOf(header: Header, actor: string): Reader | undefined {
  const wanted = key(actor)
  return header.readers.find(one => same(one.actor, wanted))
}

// Une demande ouverte que cet acteur porte et n'a jamais lue, pas même son premier message (son numéro est
// celui du fil) : elle est à lire, jamais « en cours ». Un message arrivé après sa lecture ne la rend pas telle.
export function isToRead(header: Header, actor: string): boolean {
  const reader = readerOf(header, actor)
  return header.status === 'ouverte' && same(header.assignee, key(actor)) && !!reader && reader.unread > 0 && reader.upTo < header.id
}

// Une demande sans file : yah la met en « maintenant » dès l'arrivée ; un yah plus ancien attend que son
// porteur la range.
function isUnsorted(header: Header) {
  return header.status === 'ouverte' && header.queue === null && header.owner === null
}

function byRank(a: Header, b: Header) {
  return (a.rank ?? 0) - (b.rank ?? 0) || a.id - b.id
}

// « Maintenant » : les étoilées d'abord, puis par rang, comme yah.
function nowOrder(a: Header, b: Header) {
  return Number(!!b.starred) - Number(!!a.starred) || byRank(a, b)
}

// « Plus tard » : les datées d'abord (returnsOn), du jour le plus proche au plus loin, puis les autres par rang.
function laterOrder(a: Header, b: Header) {
  if (!!a.returnsOn !== !!b.returnsOn) return a.returnsOn ? -1 : 1
  if (a.returnsOn && b.returnsOn && a.returnsOn !== b.returnsOn) return a.returnsOn < b.returnsOn ? -1 : 1
  return byRank(a, b)
}

// Le dernier mouvement d'un fil est un rappel venu à son jour : un « rangée » de yah lui-même (sans
// auteur), canal rappel (yah/recall.py).
export function isRecall(one: Header): boolean {
  return one.last?.kind === 'rangee' && one.last.author === null && one.last.channel === 'rappel'
}

// Une relance : yah rappelle une demande en « maintenant » à une session arrêtée. Un rappel, qui n'a rien à lire.
export function isNudge(one: Header): boolean {
  return isRecall(one) && one.last?.isNudge === true
}

// Rien d'autre à lire que la relance : une fois annoncée, elle n'est plus nouvelle.
export function isOnlyNudged(one: Header, actor: string): boolean {
  return isNudge(one) && unreadBy(one, actor) <= 1
}

// L'auteur du dernier mouvement d'un fil : null pour yah lui-même (un rappel, une conversion).
export function lastAuthor(one: Header): string | null {
  return one.last ? one.last.author : one.author
}

// Ce qui est nouveau pour un acteur, à lui annoncer (fils.ts) : les fils où un message d'un autre n'est pas
// lu, et les demandes qu'il porte sans file.
export function newsOf(actor: string, headers: Iterable<Header>): Header[] {
  const wanted = key(actor)
  return [...headers].filter(one => (same(one.assignee, wanted) && isUnsorted(one)) || unreadBy(one, wanted) > 0).sort((a, b) => a.id - b.id)
}

// Les quatre vues d'un acteur, pour l'écran et le rappel. Nouvelles : ce qui est nouveau (newsOf), sauf une
// demande jamais lue qui a sa file : elle n'est montrée et comptée que là, « à lire » ; et sauf une relance seule. Un message non lu sur
// une demande déjà lue y paraît, sans la changer de file.
// Maintenant, Plus tard : ses demandes, dans leur ordre. J'attends : ses demandes ouvertes chez
// un autre, et celles qu'il porte pour une personne extérieure (owner) ; une étape se suit dans son ensemble, et n'y est
// que si elle le bloque.
export function viewsOf(actor: string, headers: Iterable<Header>): Views {
  const wanted = key(actor)
  const all = [...headers]
  const views: Views = { news: newsOf(actor, all).filter(one => (one.queue === null || !isToRead(one, wanted)) && !isOnlyNudged(one, wanted)), now: [], later: [], waiting: [] }
  for (const one of all) {
    const isCarrier = same(one.assignee, wanted)
    if (isCarrier && one.queue === 'now') views.now.push(one)
    if (isCarrier && one.queue === 'later') views.later.push(one)
    const isWaiting = (same(one.author, wanted) && !isCarrier && (!one.partOf || one.blocking)) || same(one.partner, wanted) || (isCarrier && one.owner !== null)
    if (one.status === 'ouverte' && isWaiting) views.waiting.push(one)
  }
  views.now.sort(nowOrder)
  views.later.sort(laterOrder)
  views.waiting.sort((a, b) => a.id - b.id)
  return views
}

// Ceux que cet acteur attend, la personne à part : le porteur de chacune de ses demandes ouvertes, ou la personne
// extérieure de celles qu'il porte pour elle. Les bloquantes d'abord, puis par numéro ; chaque nom une fois.
export function awaitedNames(actor: string, waiting: Header[]): string[] {
  const names = new Map<string, string>()
  for (const one of [...waiting].sort((a, b) => Number(b.blocking) - Number(a.blocking) || a.id - b.id)) {
    const name = same(one.assignee, key(actor)) ? one.owner : one.assignee
    if (name && name !== PERSON && !names.has(key(name))) names.set(key(name), oneLine(name, NAME_MAX))
  }
  return [...names.values()]
}

// Ce que la relève garde sur le poste : ce qui vit encore (demande ouverte, ou un participant qui n'a
// pas tout lu), comme la relève complète de yah (since=0).
export function isLive(header: Header): boolean {
  return header.status === 'ouverte' || header.readers.some(one => one.unread > 0)
}

// L'ordre des réveils quand plusieurs attendent (yah, « Remise et réveil ») : les demandes qui
// bloquent leur auteur, puis P1, P2, P3 (sans priorité : après P3), puis les plus anciennes.
const RANK: Record<string, number> = { P1: 1, P2: 2, P3: 3 }
export function wakeOrder(a: Header, b: Header): number {
  return Number(b.blocking) - Number(a.blocking) || (RANK[a.priority ?? ''] ?? 4) - (RANK[b.priority ?? ''] ?? 4) || a.at - b.at || a.id - b.id
}

// Ce que vaut, pour cet acteur, ce qu'il n'a pas lu d'un fil. now : tout de suite (la personne ; P1 ; bloquant). soon : attendu
// (une demande qu'il porte et doit faire maintenant, une étape, ce qu'elle attendait, un rappel, une relance), livré avec ce
// qui le suit de près. later : le reste de ses demandes, une réponse que rien ne disait attendue ; au prochain tour, ou groupé.
// never : une info, ou une demande qu'il ne fait que suivre ; au prochain tour.
// undefined : l'en-tête ne dit pas l'auteur de chaque message non lu, et l'un d'eux peut être de la personne ; isHers le dit.
export type Press = 'now' | 'soon' | 'later' | 'never'
export function pressOf(one: Header, actor: string, isHers?: boolean, isTurnOnly = false): Press | undefined {
  const wanted = key(actor)
  if (isTurnOnly && isAddressed(one, wanted)) return 'now'
  const { upTo = 0, unread = 0 } = readerOf(one, wanted) ?? {}
  const isOwnLast = same(lastAuthor(one), wanted)
  const isOpeningNew = one.id > upTo && !same(one.author, wanted)
  const isLastNew = (one.last?.id ?? 0) > Math.max(upTo, one.id) && !isOwnLast
  if (isHers || (isOpeningNew && one.author === PERSON) || (isLastNew && lastAuthor(one) === PERSON)) return 'now'
  const press = isTurnOnly && awaitsTurn(one, wanted) ? 'never' : pressOfKind(one, wanted, isOwnLast)
  if (press === 'now' || press === 'soon' || isHers === false) return press
  const hidden = unread - Number(isOpeningNew) - Number(isLastNew)
  return hidden > 0 && one.readers.some(reader => reader.actor === PERSON) ? undefined : press
}

// Réglage turnWakes de yah : dans une demande ouverte, un message ne réveille que celui qui la porte. Pour son auteur, il
// attend son prochain tour, même P1 ou bloquante ; la personne qui écrit, et une clôture, réveillent toujours.
export function awaitsTurn(one: Header, actor: string): boolean {
  const wanted = key(actor)
  return one.kind === 'demande' && one.status === 'ouverte' && same(one.author, wanted) && !same(one.assignee, wanted)
    && one.last?.kind === 'message' && lastAuthor(one) !== PERSON && !isRecall(one) && !isStepsNote(one)
}

// La personne a adressé à cet acteur un message qu'il n'a pas lu (`to`). yah le dit sur son accusé ; absent, non.
export function isAddressed(one: Header, actor: string): boolean {
  return readerOf(one, key(actor))?.addressed === true
}

function pressOfKind(one: Header, wanted: string, isOwnLast: boolean): Press {
  const isCarrier = same(one.assignee, wanted)
  if (one.kind !== 'demande' || !(isCarrier || same(one.author, wanted))) return 'never'
  // Il vient de la clore : ce qu'il n'y avait pas lu ne presse plus.
  if (one.status !== 'ouverte' && isOwnLast) return 'later'
  if (one.priority === 'P1' || one.blocking) return 'now'
  return isRecall(one) || isStepsNote(one) || (isCarrier && one.status === 'ouverte' && (one.queue === 'now' || isUnsorted(one))) ? 'soon' : 'later'
}

// Ce qui rouvre une session arrêtée de cet acteur : du non-lu sur une demande ouverte qu'il porte, hors de
// « plus tard » (elle vient d'arriver, est passée, rouverte, précisée, ou son rappel est venu à son jour) ou en « plus
// tard » quand la personne vient d'y écrire, une demande sans file (un yah plus ancien), ou un message (ou une clôture) non
// lu sur l'une de ses demandes chez un autre (J'attends), attendu ou non ; jamais une info, ni une relance, qui s'adresse à
// une session ouverte. Rend le fil qui passe en tête, ou undefined.
export function wakeCause(actor: string, headers: Iterable<Header>, isTurnOnly = false): Header | undefined {
  const wanted = key(actor)
  const causes: Header[] = []
  for (const one of headers) {
    // Réglage allumé : ce que la personne lui adresse le rouvre, même s'il ne porte pas le fil et ne l'a pas écrit.
    if (isTurnOnly && isAddressed(one, wanted)) { causes.push(one); continue }
    if (one.kind !== 'demande') continue
    const isCarrier = same(one.assignee, wanted)
    const isUnread = unreadBy(one, wanted) > 0
    const isUnreadHere = one.status === 'ouverte' && isUnread && !isOnlyNudged(one, wanted) && (one.queue !== 'later' || lastAuthor(one) === PERSON)
    // Réglage allumé : ce que la personne écrit dans une tâche à deux, à son tour, rouvre aussi l'agent. Plusieurs non
    // lus : l'un d'eux peut être d'elle.
    const isHerWord = lastAuthor(one) === PERSON || (unreadBy(one, wanted) > 1 && one.readers.some(reader => reader.actor === PERSON))
    const isAtHerTurn = isTurnOnly && one.status === 'ouverte' && one.assignee === PERSON && !!one.partner && same(one.partner, wanted) && isUnread && isHerWord
    if (isAtHerTurn || (isCarrier && (isUnsorted(one) || isUnreadHere))) causes.push(one)
    else if (same(one.author, wanted) && !isCarrier && isUnread) {
      // Plusieurs messages non lus : l'en-tête ne dit pas si l'un d'eux est de la personne, alors il réveille.
      const isQuiet = isTurnOnly && awaitsTurn(one, wanted) && (unreadBy(one, wanted) === 1 || !one.readers.some(reader => reader.actor === PERSON))
      if (!isQuiet) causes.push(one)
    }
  }
  return causes.sort(wakeOrder)[0]
}

// Où le bandeau vaut la personne sur ce fil, comme yah le veut : la machine de la dernière session qui lui a adressé la
// demande (qu'elle la porte, ou à deux), à défaut celle qui a ouvert le fil ; ailleurs, la page /boite. Ce que la personne
// a passé elle-même, ou depuis une page, ne compte pas. isPassed : cette machine vient d'un passage, pas de l'ouverture.
export type BandPlace = { machine: string | null; isPassed?: true }

export function bandPlace(thread: Thread): BandPlace {
  const isTheirs = thread.assignee === PERSON || (!!thread.partner && key(thread.partner) === PERSON)
  const speaking = thread.messages.filter(one => one.id === thread.id || (isTheirs && one.kind === 'passee'
    && (one.detail as { to?: unknown } | null)?.to === PERSON && one.author !== PERSON && one.channel !== 'page')).at(-1)
  return { machine: speaking?.machine ?? null, ...(speaking && speaking.id !== thread.id ? { isPassed: true as const } : {}) }
}

// À deux : l'humain a répondu, le tour revient à l'agent.
export function isHandedBack(one: Header): boolean {
  return !!one.partner && one.last?.kind === 'passee' && same(one.last.author, key(one.partner))
}

// Une demande que porte la personne et qu'elle n'a pas à faire avant son jour (« Lu, revient le… », ou l'agent
// qui lui donne le tour) : elle ne l'attend pas. yah vide reminders ce matin-là.
export function isPutOff(one: Header): boolean {
  return one.kind === 'demande' && one.assignee === PERSON && !!one.reminders?.length
}

// La personne a rendu à cet agent ce qu'il lui confiait (« Non, fais-le toi ») : il le porte seul. Une demande
// qu'elle avait tapée à l'invite est à elle : passée par elle sans partner, elle lui revient de même.
export function isGivenBack(one: Header, actor: string): boolean {
  const wanted = key(actor)
  return !one.partner && one.last?.kind === 'passee' && one.last.author === PERSON && same(one.assignee, wanted)
    && (same(one.author, wanted) || one.channel === 'invite')
}

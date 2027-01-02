import { atom, read, update } from 'claude-code'
import { connectionFor, isOfSession, sessionOrg } from './connexions'
import type { Link } from './connexions'
import { shortDay } from './urgency'
import { forPerson, noteAnnounced, newsLine } from './fils'
import { S, T } from './state'
import type { Task, TaskStatus } from './state'
import { bandPlace, isGivenBack, isPutOff, isToRead, viewsOf } from './threads'
import type { BandPlace, Header, Message, Thread } from './threads'
import { NAME_MAX, SUBJECT_MAX, WAITING_MAX, clip, oneLine } from './util'
import { PERSON, ThreadRefused, alert, closeThread, handOverThread, putOffThread, isUnanswered, reflect, unreflect, logOnce, mailPause, threadHeaders, threadPage, writeThread, yahThreadRead, yahThreads } from './yah'

// ---------- Les fils à l'écran ----------
// L'affichage du mod (bandeau, vue d'ensemble, panneau des tâches) lit des tâches (state.ts, Task).
// Pour une session qui tient un rôle, elles viennent des fils : « maintenant » et « plus tard » de ses
// vues, et ce que le rôle a posé à la personne (questions ouvertes, infos qu'elle n'a pas lues). Leur
// numéro est celui du fil. Une session sans rôle n'a que sa liste du poste.

// Le texte d'une question ou d'une info du bandeau (tous ses messages écrits), le dernier message du fil
// au moment de la relève (upTo de la réponse : yah la refuse si un autre a écrit depuis) et la machine
// d'où le bandeau vaut la personne : relevés à part (le bandeau n'en a que l'en-tête), gardés tant que
// le fil ne bouge pas.
const bodies = new Map<number, { last: number; text: string; before?: string; isPassed?: true; place: BandPlace }>()

// Le numéro d'une demande tel que la personne le voit : « n° » et ses trois derniers chiffres, ceux
// qu'elle dit à la session (« termine 852 » ; outils task, ask et send). Entier quand une autre demande
// de l'écran (files, étapes, bandeau, réponses à relire, among : les lignes de l'historique) finit par les mêmes
// trois chiffres. Les sessions et les outils gardent le numéro entier.
export function shortNumber(id: number, among: { id: number }[] = []): string {
  const tail = (n: number) => String(n).padStart(3, '0').slice(-3)
  const isShared = [...T.mine, ...T.news, ...T.later, ...T.awaited, ...T.band, ...T.reread, ...among].flatMap(one => [one, ...((one as Task).steps ?? [])]).some(one => one.id !== id && tail(one.id) === tail(id))
  return `n° ${isShared ? id : tail(id)}`
}

// Ce que le bandeau montre d'un fil. Quand un agent a donné le tour à la personne : ce message-là d'abord (ask, et ce
// qui a été écrit depuis), le reste à part (before), le plus récent d'abord, sans les rangements de yah. Sinon (une
// question simple) : son premier message, puis chaque message écrit après, avec son auteur.
function bandText(thread: Thread): { text: string; before?: string; isPassed?: true } {
  const said = (one: Message) => one.author === PERSON ? 'toi' : one.author === null ? 'yah' : `« ${one.author} »`
  const signed = (one: Message) => `— ${said(one)} (n° ${one.id}) : ${one.text}`
  const at = thread.assignee === PERSON ? thread.messages.findLastIndex(one => one.kind === 'passee' && !!one.text
    && one.author !== PERSON && (one.detail as { to?: unknown; turn?: unknown } | null)?.turn === true) : -1
  if (at < 0) {
    const [first, ...rest] = thread.messages
    return { text: [first?.text ?? '', ...rest.filter(one => one.text).map(signed)].join('\n\n') }
  }
  const told = (one: Message) => !!one.text && one.kind !== 'rangee' && one.channel !== 'etapes'
  const before = thread.messages.slice(0, at).filter(told).reverse().map(signed).join('\n\n')
  return { text: [thread.messages[at]!.text!, ...thread.messages.slice(at + 1).filter(told).map(signed)].join('\n\n'), ...(before ? { before } : {}), isPassed: true }
}

// Ce que la session a écrit dans le tour juste avant de poser sa question (askedAfter) : montré sous la
// question dans la vue d'ensemble, jamais renvoyé à la session. Dans son état, par numéro de fil.
const askedContexts = atom({ plugin: 'yah', key: 'askedContexts' } as const, {} as Record<string, string>, { shape: 'asked-contexts-1' })

export async function noteAskedContext($: any, id: number, context: string | undefined) {
  if (context) await update($, askedContexts, (known: Record<string, string>) => ({ ...known, [String(id)]: context }))
}

// La conversation est d'une autre organisation : le même numéro y est une autre demande. Une réponse pas encore partie
// reste gardée : elle ne repart que vers la sienne (replayBand).
export async function forgetBand($: any) {
  bodies.clear()
  await update($, askedContexts, () => ({}))
}

// Les réponses proposées d'une question, telles que le bandeau les montre : une ligne chacune.
function optionsOf(one: Header): string[] {
  return (one.options ?? []).map(option => oneLine(option, NAME_MAX))
}

function asTask(one: Header, status: TaskStatus): Task {
  return {
    id: one.id, thread: one.id, subject: oneLine(one.subject, SUBJECT_MAX), status, by: one.author === PERSON ? 'la personne' : (one.author ?? '?'),
    createdAt: one.at, updatedAt: one.changedAt,
    ...(one.channel === 'invite' ? { isRequest: true } : {}),
    ...(one.priority ? { priority: one.priority } : {}), ...(one.due ? { due: one.due } : {}),
    ...(one.ref ? { ref: one.ref } : {}), ...(one.owner ? { owner: oneLine(one.owner, NAME_MAX) } : {}),
    ...(one.partner ? { isShared: true } : {}), ...(one.blocking ? { blocking: true } : {}), ...(S.role && isToRead(one, S.role) ? { isToRead: true } : {}), ...(one.starred ? { starred: true } : {}),
    ...(one.urgency ? { urgency: one.urgency } : {}), ...(one.returnsOn ? { returnsOn: one.returnsOn } : {}),
    ...(one.reminders?.length ? { reminders: one.reminders } : {}), ...(one.waitingFor ? { waitingFor: oneLine(one.waitingFor, WAITING_MAX) } : {}),
    ...(one.steps?.length ? { steps: one.steps } : {}), ...(one.partOf ? { partOf: one.partOf } : {}), ...(one.startsAfter ? { startsAfter: one.startsAfter } : {}),
  }
}

// Ce qui empêche la personne de répondre d'ici, dit à la place des boutons ; undefined : elle le peut.
async function heldOf($: any, one: Header, body: { place: BandPlace } | undefined, waiting: BandGesture | undefined): Promise<string | undefined> {
  if (waiting) return `Ta réponse « ${clip(waiting.said, 80)} » n'est pas encore partie : yah ne répond pas. Elle repart seule.`
  if (!body) return 'Texte en cours de relève : un instant.'
  return elsewhere($, one, body.place)
}

// Le bandeau ne vaut pas la personne sur ce fil depuis cette machine (bandPlace) : où répondre, à la page de ce fil ; undefined, ici.
async function elsewhere($: any, one: Header, place: BandPlace): Promise<string | undefined> {
  if (place.machine === S.machine) return undefined
  const isInfo = one.kind === 'info'
  const from = `${place.isPassed ? 'Passée' : isInfo ? 'Écrite' : 'Posée'} depuis la machine ${place.machine ?? '?'}`
  return `${from} : ${isInfo ? '« Lu »' : 'réponds'} sur ${await threadPage($, one.id)}`
}

const bandRank = (one: Header) => (one.kind !== 'demande' || isPutOff(one) ? 2 : isConfided(one) ? 1 : 0)

// Ce que l'affichage montre d'un rôle : ses tâches en « maintenant » (hors demandes tapées, qui sont le
// tour lui-même, sauf découpées ou à deux : elles lui survivent), ses Nouvelles, son « plus tard », son « J'attends » (avec le rôle qui porte chacune),
// et le bandeau (à décider, à faire, puis à lire).
export async function screenOf($: any): Promise<{ mine: Task[]; news: Task[]; later: Task[]; awaited: Task[]; band: Task[] } | undefined> {
  if (!S.role) return undefined
  const views = viewsOf(S.role, await threadHeaders($))
  const contexts = await read($, askedContexts)
  const pending = await pendingHere($)
  const now = await $.clock.now()
  const asked = (await forPerson($)).sort((a, b) => bandRank(a) - bandRank(b) || a.id - b.id)
  const band = await Promise.all(asked.map(async one => {
      const body = bodies.get(one.id)
      const held = await heldOf($, one, body, pending.find(item => item.id === one.id))
      // Une demande rangée, avec un message pas lu : un message à lire, sans les boutons d'une tâche.
      const isAsked = one.kind === 'demande' && !isPutOff(one)
      return {
        ...asTask(one, isAsked ? 'to_you' : 'to_read'),
        ...(isAsked ? {} : { isShared: false }),
        result: body?.text ?? '(texte en cours de relève)',
        ...(body?.isPassed && isAsked ? { isPassed: true, ...(body.before ? { before: body.before } : {}) } : {}),
        ...(one.options && isAsked ? { options: optionsOf(one) } : {}),
        ...(contexts[String(one.id)] ? { context: contexts[String(one.id)] } : {}),
        ...(held ? { held } : {}),
        // Un agent la lui confiait : elle peut la lui rendre.
        ...(isAsked && (one.partner || (one.author && one.author !== PERSON && one.author !== 'yah')) ? { isHandable: true } : {}),
      }
    }))
  // Les contextes des questions qui ne sont plus au bandeau sont oubliés.
  const live = new Set(band.map(one => String(one.id)))
  if (Object.keys(contexts).some(id => !live.has(id))) {
    await update($, askedContexts, (known: Record<string, string>) => Object.fromEntries(Object.entries(known).filter(([id]) => live.has(id))))
  }
  return {
    mine: views.now.filter(one => one.channel !== 'invite' || !!one.steps?.length || !!one.partner || (!!S.role && isGivenBack(one, S.role))).map(one => asTask(one, 'pending')),
    news: views.news.map(one => ({ ...asTask(one, 'pending'), ...(one.kind === 'info' ? { isInfo: true } : {}) })),
    later: views.later.map(one => asTask(one, 'pending')),
    awaited: views.waiting.map(one => ({ ...asTask(one, 'pending'), ...(one.assignee ? { carrier: one.assignee } : {}) })),
    band,
  }
}

// Relève les corps manquants du bandeau (au battement, hors du dessin).
export async function fetchBandBodies($: any) {
  if (!S.role || !S.isStarted) return
  const wanted = (await forPerson($)).filter(one => bodies.get(one.id)?.last !== (one.last?.id ?? one.id))
  if (!wanted.length) return
  const found = await yahThreads($, wanted.slice(0, 50).map(one => one.id))
  for (const one of found) {
    bodies.set(one.id, { last: one.messages.at(-1)?.id ?? one.id, ...bandText(one), place: bandPlace(one) })
  }
}

// ---------- Les gestes de la personne dans le bandeau ----------

// La réponse « écarter » : la question est close sans réponse.
export const NO_ANSWER = 'pas de réponse : la personne a écarté la question. Ne la repose pas ; avance sans, ou laisse tomber ce qui en dépendait.'

// Un geste de la personne au bandeau, tel qu'il part à yah : sa clé et le dernier message qu'elle avait
// sous les yeux (upTo). Il ne naît que d'une touche de la personne et ne se perd jamais : sans réponse
// de yah, il est gardé dans l'état de la session (jamais dans un fichier qu'une autre session pourrait
// écrire), rejoué sous la même clé, et le bandeau le montre comme pas encore parti ; un reflet dans
// yah/file dit sa perte si la session se ferme avant. org : l'organisation de la demande (connexions.ts).
type BandGesture = {
  org?: string; id: number; key: string; at: number; subject: string; said: string; upTo: number
  gesture: 'read' | 'choice' | 'close' | 'hand' | 'putoff'; until?: string; choice?: number; status?: 'faite' | 'abandonnee'; result?: string; version?: number; isFinal?: boolean
}
const pendingBand = atom({ plugin: 'yah', key: 'pendingBand' } as const, [] as BandGesture[], { shape: 'pending-band-1' })
// Au-delà, yah peut avoir oublié sa clé (7 jours) : le geste est abandonné, et dit.
const BAND_KEEP_MS = 7 * 86400000
// Le rejeu des gestes gardés, au plus souvent.
const BAND_REPLAY_MS = 30_000
const replay = { at: 0, isRunning: false }

// Ceux de l'organisation de la conversation.
async function pendingHere($: any): Promise<BandGesture[]> {
  return ((await read($, pendingBand)) as BandGesture[]).filter(one => isOfSession(one.org))
}

function sendGesture($: any, one: BandGesture, via: Link): Promise<Header | void> {
  const options = { channel: 'bandeau' as const, idempotencyKey: one.key }
  if (one.gesture === 'read') return yahThreadRead($, one.id, one.upTo, 'bandeau', via)
  if (one.gesture === 'putoff') return putOffThread($, one.id, one.until!, one.upTo, options, via)
  if (one.gesture === 'hand') return handOverThread($, one.id, one.upTo, options, via)
  if (one.gesture === 'choice') return writeThread($, one.id, { choice: one.choice, upTo: one.upTo }, options, via)
  if (one.version === undefined) throw new Error(`n° ${one.id} : clôture gardée sans sa version.`)
  return closeThread($, one.id, one.status!, one.result!, { ...options, version: one.version, upTo: one.upTo, isFinal: one.isFinal }, via)
}

async function keepGesture($: any, one: BandGesture) {
  if ((await read($, pendingBand)).some(item => item.key === one.key)) return
  await update($, pendingBand, (list: BandGesture[]) => [...list, one])
  await reflect($, { key: one.key, at: one.at, where: 'la session (réponse de la personne au bandeau)', subject: clip(`Réponse : ${one.subject}`, 120) }, connectionFor(one.org))
}

async function dropGesture($: any, one: BandGesture) {
  await update($, pendingBand, (list: BandGesture[]) => list.filter(item => item.key !== one.key))
  await unreflect($, one, connectionFor(one.org))
}

// Ce qui suit un geste accepté : la réponse entre dans la session par un tour ; sa clôture n'est pas
// annoncée une seconde fois, et le rôle l'a lue. Un « Lu » n'a pas de suite.
async function afterGesture($: any, one: BandGesture, after: Header | void) {
  // Passée entre-temps à la conversation d'une autre organisation : la suite n'est pas pour elle.
  if (one.gesture === 'read' || !isOfSession(one.org)) return
  const upTo = after?.last?.id ?? one.id
  await noteAnnounced($, { [String(one.id)]: upTo })
  // Rangée : la session n'a rien à faire.
  if (one.gesture === 'putoff') {
    $.ui.toast(`Rangée : elle revient le ${shortDay(one.until!)}.`)
    await yahThreadRead($, one.id, upTo).catch((err: any) => logOnce($, `yah : ${err?.message ?? err}`))
    return
  }
  // Rendue : ce que yah écrit à l'agent reste à lire.
  const isHanded = one.gesture === 'hand'
  if (isHanded) $.ui.toast(`Rendue à « ${S.role} », qui la fait seul.`)
  else await yahThreadRead($, one.id, upTo).catch((err: any) => logOnce($, `yah : ${err?.message ?? err}`))
  const then = isHanded ? `\nTu la portes seul désormais : fais-la, puis clos-la. La consigne de yah : outil send, action read, id ${one.id}.`
    : after?.status === 'ouverte' ? '\nLa demande est de nouveau à toi : reprends-la.' : ''
  $.clock.after(100, () => void submitWithNews($, `La personne a répondu depuis le bandeau :\n- n° ${one.id} « ${one.subject} » : ${one.said}${then}`)
    .catch((err: any) => $.ui.toast(`Réponse non transmise à la session (elle est dans yah) : ${err?.message ?? err}`)))
}

// Ce que dit un yah sans la route : sa porte des machines, ou l'application ; un fil inconnu dit autre chose.
const NO_ROUTE = /(aucune route de machine à cette adresse|Not Found)$/

// Ce qu'il advient d'un geste : parti, gardé faute de réponse, ou gardé parce que ce yah ne connaît pas encore
// la route (« rendre » ou « ranger », un serveur plus ancien).
type Sent = 'sent' | 'unanswered' | 'unknown'

// Envoie un geste du bandeau. Un refus de
// yah lève une erreur qui le dit ; thread_moved : rien ne part, le bandeau remontre la demande à jour.
async function trySend($: any, one: BandGesture): Promise<Sent> {
  let after: Header | void
  try {
    after = await sendGesture($, one, connectionFor(one.org))
  } catch (err: any) {
    if (isUnanswered(err)) {
      await keepGesture($, one)
      return 'unanswered'
    }
    if ((one.gesture === 'hand' || one.gesture === 'putoff') && err instanceof ThreadRefused && err.status === 404 && NO_ROUTE.test(err.message)) {
      await keepGesture($, one)
      return 'unknown'
    }
    await dropGesture($, one)
    if (err instanceof ThreadRefused && err.code === 'thread_moved') {
      bodies.delete(one.id)
      void fetchBandBodies($).catch((later: any) => logOnce($, `yah : ${later?.message ?? later}`))
      throw new Error(`Le ${shortNumber(one.id)} a changé depuis que tu l'as lu : relis-le, puis réponds. Ta réponse « ${one.said} » n'est pas partie.`)
    }
    throw err
  }
  await dropGesture($, one)
  await afterGesture($, one, after)
  return 'sent'
}

// Ce que la personne dit d'une tâche confiée qu'elle clôt, et ce que yah en garde, comme sur le site. À deux, sans
// isFinal, sa réponse rendrait le tour à la session.
export const DONE = "C'est fait"
export const HAND = 'Non, fais-le toi'
const DONE_RESULT = 'Fait.'
export const MOOT = 'Plus la peine'

// Une demande à la personne est une tâche à faire, si elle est à deux ou sans réponses proposées ; sinon, une question à décider.
export function isConfided(one: { isShared?: boolean; partner?: unknown; options?: string[] | null }): boolean {
  return !!one.isShared || !!one.partner || !one.options?.length
}

// Lu (une info), répondu (un choix ou un texte libre), écarté (NO_ANSWER), fait (isDone, une tâche) ou sans objet
// (isMoot, une tâche : elle s'arrête, même à deux ; answer, ce que la personne y ajoute) : le
// geste part à yah, canal bandeau, puis la réponse à la session, comme un tour.
export async function bandAct($: any, id: number, answer: string | undefined, isDone = false, isHanded = false, putOffUntil?: string, isMoot = false) {
  const org = sessionOrg()
  const header = (await forPerson($)).find(one => one.id === id)
  if (!header) throw new Error(`${shortNumber(id)} n'est plus au bandeau.`)
  // Le texte montré, et le dernier message qu'il couvre : la réponse ne couvre que lui.
  const body = bodies.get(id)
  if (!body) throw new Error(`Le texte du ${shortNumber(id)} n'est pas encore relevé : réessaie dans un instant.`)
  const refused = await elsewhere($, header, body.place)
  if (refused) throw new Error(refused)
  if ((await pendingHere($)).some(one => one.id === id)) throw new Error(`Ta réponse au ${shortNumber(id)} attend encore yah : elle repart seule.`)
  if (header.partner && answer === NO_ANSWER) throw new Error(`Une demande à deux ne s'écarte pas d'ici : réponds, ou « 8. ${DONE} » pour la clore.`)
  if ((isDone || isMoot) && !(header.kind === 'demande' && isConfided(header))) throw new Error(`Le ${shortNumber(id)} n'est pas une tâche : choisis une réponse, ou écarte-la.`)
  const base = { org, id, key: crypto.randomUUID(), at: await $.clock.now(), subject: oneLine(header.subject, SUBJECT_MAX), upTo: body.last }
  // Le bouton choisi, par sa place parmi ceux que le bandeau montre.
  const choice = answer === undefined ? -1 : optionsOf(header).indexOf(answer)
  // « Lu » d'une demande rangée : elle se lit, comme une information ; un texte tapé y répond toujours.
  const isRead = header.kind === 'info' || (isPutOff(header) && (answer === undefined || answer === NO_ANSWER))
  const moot = [`${MOOT}.`, answer].filter(Boolean).join(' ')
  const one: BandGesture = putOffUntil
    ? { ...base, gesture: 'putoff', said: 'Plus tard', until: putOffUntil }
    : isHanded
    ? { ...base, gesture: 'hand', said: HAND }
    : isMoot
    ? { ...base, gesture: 'close', said: moot, status: 'abandonnee', result: moot, version: header.version }
    : isRead
    ? { ...base, gesture: 'read', said: 'Lu' }
    : isDone
      ? { ...base, gesture: 'close', said: DONE, status: 'faite', result: DONE_RESULT, version: header.version, ...(header.partner ? { isFinal: true } : {}) }
      : answer === undefined || answer === NO_ANSWER
        ? { ...base, gesture: 'close', said: NO_ANSWER, status: 'abandonnee', result: 'écartée sans réponse', version: header.version }
        : choice >= 0
          ? { ...base, gesture: 'choice', said: answer, choice }
          : { ...base, gesture: 'close', said: answer, status: 'faite', result: answer, version: header.version }
  const sent = await trySend($, one)
  if (sent === 'sent') return
  const why = sent === 'unknown' ? `Ce serveur yah ne sait pas encore ${putOffUntil ? 'ranger une demande' : 'rendre une tâche'}` : 'yah ne répond pas'
  $.ui.toast(`${why} : ta réponse au ${shortNumber(id)} est gardée ici et repart seule ; le bandeau la montre en attente.`)
}

// Au battement : les gestes gardés repartent, du plus ancien au plus récent, sous leur clé ; yah encore
// sans réponse, la suite au prochain passage. À côté du battement, qu'un envoi lent ne retient pas.
export function replayBand($: any, now: number) {
  if (!S.role || replay.isRunning || now - replay.at < BAND_REPLAY_MS) return
  replay.at = now
  replay.isRunning = true
  void (async () => {
    for (const one of (await pendingHere($)).sort((a, b) => a.at - b.at)) {
      // La conversation a pu changer pendant l'envoi d'avant.
      if (!isOfSession(one.org)) continue
      if (now - one.at > BAND_KEEP_MS) {
        await dropGesture($, one)
        await alert($, `ta réponse au n° ${one.id} (« ${clip(one.subject, 120)} ») n'a pas joint yah en 7 jours : abandonnée, jamais partie.`)
        continue
      }
      try {
        if ((await trySend($, one)) === 'unanswered') return
      } catch (err: any) {
        $.ui.toast(`Ta réponse au ${shortNumber(one.id)} : ${err?.message ?? err}`)
      }
    }
  })().catch((err: any) => logOnce($, `bandeau, rejeu : ${err?.message ?? err}`)).finally(() => { replay.isRunning = false })
}

// Depuis la vue d'ensemble : le commentaire de la personne sur une tâche de l'une des quatre files,
// envoyé à la session comme un tour ; la tâche reste ouverte.
export async function commentThread($: any, id: number, text: string) {
  const task = [...T.mine, ...T.news, ...T.later].find(one => one.id === id)
  const awaited = task ? undefined : T.awaited.find(one => one.id === id)
  if (!task && !awaited) throw new Error(`La demande n° ${id} n'est plus dans tes files.`)
  const said = task
    ? `La personne commente ta tâche n° ${id} « ${task.subject} » : ${text}`
    : `La personne commente ta demande n° ${id} « ${awaited!.subject} », portée par « ${awaited!.carrier ?? '?'} » : ${text}`
  $.clock.after(100, () => void submitWithNews($, said)
    .catch((err: any) => $.ui.toast(`Commentaire non transmis : ${err?.message ?? err}`)))
}

// ---------- La ligne et le rappel ----------
// Rien n'entre en silence dans le contexte : une ligne, soumise comme un tour quand la session est au
// repos, annonce les fils nouveaux ; une seule entre deux tours. Ceux qui n'en ouvrent pas (fils.ts, HOLD_MS)
// attendent : la ligne suivante les compte, ou ils se joignent au tour que la personne ouvre. Le rappel des tâches (« maintenant » et
// trois comptes) ne lance jamais de tour : dû après une ouverture, une reprise ou un résumé, il se joint
// une fois au premier tour qui part pour une autre raison, un message de la personne ou cette ligne.

// La session a-t-elle eu son rappel d'ouverture ? Dans son état : un rechargement du mod le garde, un
// redémarrage (reprise) non.
const opened = atom({ plugin: 'yah', key: 'opened' } as const, false as boolean, { shape: 'opened-1' })
// openedAt : l'heure d'ouverture, tant que la session n'a pas eu de tour.
const R: { isDue: boolean; isLineOut: boolean; openedAt?: number } = { isDue: false, isLineOut: false }

// Au démarrage (session.start, qui revient à chaque rechargement du mod) : le rappel est dû une fois.
export async function noteStart($: any) {
  if (await read($, opened)) return
  await update($, opened, () => true)
  R.openedAt = await $.clock.now()
  R.isDue = true
}

// Un résumé de la conversation vient d'être posé : le rappel est dû.
export function noteCompacted() {
  R.isDue = true
}

// La fin d'un tour : la ligne soumise a eu son tour ; la suivante peut partir.
export function noteTurnEnd() {
  R.openedAt = undefined
  R.isLineOut = false
}

// Le rappel dû, rendu une seule fois à qui lance un tour ; undefined s'il n'est pas dû ou si
// « maintenant » est vide. Les priorités de la personne y portent leur étoile.
export async function takeReminder($: any): Promise<string | undefined> {
  if (!R.isDue || !S.role) return undefined
  const views = viewsOf(S.role, await threadHeaders($))
  R.isDue = false
  if (!views.now.length) return undefined
  const now = views.now.map((one, i) => `${i + 1}. ${one.starred ? '★ ' : ''}${isToRead(one, S.role!) ? 'à lire : ' : ''}n° ${one.id}${one.priority ? ` (${one.priority})` : ''} ${oneLine(one.subject, SUBJECT_MAX)}`)
  const infos = views.news.filter(one => one.kind === 'info').length
  return `Rappel de tes tâches (« ${S.role} »), pour mémoire :\nMaintenant :\n${now.join('\n')}\n`
    + `Nouvelles : ${views.news.length - infos}${infos ? ` · Infos : ${infos}` : ''} · Plus tard : ${views.later.length} · J'attends : ${views.waiting.length} (outil task, action list).`
}

// Ce qui attendait un tour, pour celui qui s'ouvre : dit une fois ; undefined s'il n'y a rien, ou en pause.
export async function takeQuietNews($: any): Promise<string | undefined> {
  if (S.isOneShot || !S.isStarted || !S.role || (await mailPause($))) return undefined
  const news = await newsLine($, 'joined')
  await news?.note()
  return news?.text
}

// Un tour que la personne ouvre par le mod (le bandeau, un commentaire, /go) : prompt.submit n'y passe pas par lui.
export async function submitWithNews($: any, text: string) {
  const news = await takeQuietNews($).catch((err: any) => void $.ui.toast(`yah, infos : ${err?.message ?? err}`))
  return $.prompt.submit({ text: news ? `${text}\n\n${news}` : text })
}

// Au battement, la session au repos : la ligne des Nouvelles, avec le rappel s'il est dû. Rien en pause,
// ni pendant un tour, ni devant une question à l'écran (elle resterait en file, et se répéterait après un
// rechargement), ni tant que la ligne d'avant n'a pas eu le sien.
export async function deliverLine($: any) {
  if (S.busy || S.askingSince || S.isOneShot || !S.isStarted || !S.role || R.isLineOut) return
  if (await mailPause($)) return
  const news = await newsLine($, 'opening', R.openedAt)
  if (!news) return
  const remind = await takeReminder($)
  R.isLineOut = true
  await news.note()
  // Sans attendre : la remise attend que la session soit libre, et le battement ne doit jamais rester
  // suspendu à un tour. La ligne n'est pas une lecture : perdue, le fil reste en Nouvelles.
  void $.prompt.submit({ text: remind ? `${news.text}\n\n${remind}` : news.text }).catch((err: any) => {
    R.isLineOut = false
    if (remind) R.isDue = true
    $.ui.toast(`session : ligne non remise (${String(err)})`)
  })
}

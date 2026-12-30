// Banc de ce qui ouvre un tour : une info, ou un message dans une demande que le rôle ne fait que suivre, attend le tour
// suivant et s'y joint ; une demande, sa clôture, un rappel et tout ce que la personne écrit en ouvrent un.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'
import type { Session } from './poste.mts'
import { serve } from './yah-simule.mts'

const ME = 'essai dev', OTHER = 'chief alpha', THIRD = 'essai ops', HER = 'personne'
type Said = { id: number; author: string | null; kind: string; channel: string; at?: number }
type Fil = { id: number; kind: 'info' | 'demande'; assignee: string | null; messages: Said[]; upTo: Record<string, number>; more: any }
let id = 100, asked = 0, rules: any, isDown = false, isOld = false
let fils: Fil[] = []
const say = (one: Fil, author: string | null, kind = 'message', channel = 'session') => { one.messages.push({ id: ++id, author, kind, channel }) }
const open = (author: string, assignee: string | null, others: string[] = [], more: any = {}): Fil => {
  const one: Fil = { id: ++id, kind: assignee ? 'demande' : 'info', assignee, messages: [], upTo: {}, more }
  one.messages.push({ id: one.id, author, kind: 'message', channel: 'session' })
  for (const who of [author, assignee ?? ME, ...others]) one.upTo[who] = who === author ? one.id : 0
  fils.push(one)
  return one
}
const reads = (one: Fil, who = ME) => { one.upTo[who] = one.messages.at(-1)!.id }
const header = (one: Fil) => ({ id: one.id, seq: id, version: 1, kind: one.kind, subject: `essai ${one.id}`, author: one.messages[0]!.author, channel: 'session', to: { actor: one.assignee ?? ME }, assignee: one.assignee,
  status: one.assignee ? 'ouverte' : null, queue: one.assignee ? 'now' : null, rank: one.id, starred: false, priority: null, blocking: false, due: null, reminders: [], returnsOn: null, urgency: 'low', ref: null, owner: null, options: null, about: null, task: null,
  at: 1, changedAt: 1, closedAt: null, last: { at: 1, ...one.messages.at(-1)! },
  readers: Object.entries(one.upTo).map(([actor, upTo]) => ({ actor, upTo, unread: one.messages.filter(said => said.id > upTo && said.author !== actor).length })), ...one.more })
const at = poste(process.env.BENCH_HOME!, 'ici', (method, path, body, headers) => {
  if (path === '/preferences') return isOld ? { status: 404, body: { detail: 'Not Found' } } : { status: 200, body: { version: 1, rules: { restMinutes: 10, ...rules } } }
  if (/^\/threads\?ids=/.test(path)) {
    asked++
    if (isDown) return { status: 503, body: { detail: 'panne' } }
    const wanted = decodeURIComponent(path.split('=')[1]!).split(',').map(Number)
    return { status: 200, body: { threads: fils.filter(one => wanted.includes(one.id)).map(one => ({ ...header(one), messages: one.messages.map(said => ({ ...said, machine: null, session: null, text: 'x', choice: null, detail: null, at: 1 })) })) } }
  }
  return serve(method, path, body, headers)
})
const put = () => fs.writeFileSync(at.base + '/yah/fils.json', JSON.stringify({ source: 'http://127.0.0.1:9|ici', shape: 2, seq: id, fullAt: Date.now(), threads: fils.map(header) }))
const wakes = (value: boolean) => fs.writeFileSync(at.base + '/yah/reglages.json', JSON.stringify({ source: 'http://127.0.0.1:9|ici', infoWakes: value }))

type Engine = { one: Session; vues: any; hooks: Map<string, any>; turns: string[] }
let started = 0
async function engine(): Promise<Engine> {
  const one = await at.session(randomUUID(), { role: ME })
  const dir = `${at.B}/processus-${++started}/hooks`, hooks = new Map<string, any>(), turns: string[] = []
  ;(await import(`${dir}/register`)).register(((event: string, ...rest: any[]) => { if (!hooks.has(event)) hooks.set(event, rest.at(-1)) }) as any, {} as any)
  one.$.prompt.submit = async (o: any) => { turns.push(o.text) }
  return { one, vues: await import(`${dir}/vues`), hooks, turns }
}
async function rest(me: Engine) {
  for (let i = 0; i < 4; i++) { clock.late += 5_000; await me.vues.deliverLine(me.one.$) }
}
async function types(me: Engine, text = 'ok'): Promise<string[]> {
  let got: any
  await me.hooks.get('prompt.submit')(me.one.$, { text, origin: { kind: 'composer' } }, async (e: any) => { got = e; return e })
  me.vues.noteTurnEnd()
  return got.context ?? []
}
const has = (text: string | undefined, ...some: Fil[]) => !!text && some.every(one => text.includes(`n° ${one.id}`))
async function fresh() { fils = []; put(); return engine() }
const ENDS = /S'il n'y a rien à apprendre à la personne, finis en une ligne, sans compte rendu\./g

await run(async () => {
  let me = await fresh()
  const info = open(OTHER, null); put()
  await rest(me)
  check('une info à une session au repos : aucun tour', !me.turns.length, me.turns)
  check('elle reste en Nouvelles', (await me.vues.screenOf(me.one.$)).news.some((one: any) => one.id === info.id))
  const asks = open(OTHER, ME); put()
  await rest(me)
  check('puis une demande : un tour, qui dit les deux', me.turns.length === 1 && has(me.turns[0], info, asks), me.turns)
  check('la ligne finit une fois par la consigne', me.turns[0]?.match(ENDS)?.length === 1 && me.turns[0]!.endsWith('sans compte rendu.'), me.turns)
  me.vues.noteTurnEnd(); await rest(me)
  check('ni l\'une ni l\'autre redite', me.turns.length === 1 && !(await types(me)).length, me.turns)

  // ---------- La relance de yah ----------
  const nudge = (one: Fil) => { say(one, null, 'rangee', 'rappel'); (one.messages.at(-1) as any).isNudge = true }
  me = await fresh()
  const still = open(OTHER, ME); reads(still); nudge(still); put(); await rest(me); await rest(me)
  const said = me.turns[0] ?? ''
  check('une relance : un seul tour, sa ligne et sa consigne', me.turns.length === 1 && said.includes(`relance : n° ${still.id} « essai ${still.id} », en « maintenant » et à l'arrêt.`) && said.split('reprends-la, clos-la').length === 2 && said.includes('ne donne aucun accord'), me.turns)
  check('rien à lire, et rien d\'une autre session', !said.includes('outil send') && !said.includes('ceux des autres sessions'), said)
  me.vues.noteTurnEnd()
  check('ensuite : ni redite, ni en Nouvelles', !(await types(me)).length && !(await me.vues.screenOf(me.one.$)).news.length)
  me = await fresh()
  const two = [open(OTHER, ME), open(OTHER, ME)]; for (const one of two) { reads(one); nudge(one) }
  const real = open(OTHER, ME); put(); await rest(me)
  check('deux relances et une demande : un tour, la consigne une fois, la demande à lire', me.turns.length === 1 && has(me.turns[0], ...two, real) && me.turns[0]!.split('reprends-la').length === 2 && me.turns[0]!.includes('les lire, sauf les relances : outil send'), me.turns)
  me = await fresh()
  const both = open(OTHER, ME); reads(both); say(both, OTHER); nudge(both); put(); await rest(me); me.vues.noteTurnEnd()
  check('un message non lu sous la relance : à lire, et toujours en Nouvelles', me.turns[0]!.includes(`Le lire : outil send, action read, id ${both.id}`) && (await me.vues.screenOf(me.one.$)).news.length === 1, me.turns)

  me = await fresh()
  const second = open(OTHER, null); put()
  await rest(me)
  let beside = await types(me)
  check('une info puis un texte tapé : dite dans ce tour, sans la consigne', beside.length === 1 && has(beside[0], second) && !beside[0]!.match(ENDS), beside)
  beside = await types(me); await rest(me)
  check('une seule fois', !beside.length && !me.turns.length, { beside, turns: me.turns })
  say(second, OTHER); put(); await rest(me)
  check('un message de plus dans cette info : aucun tour', !me.turns.length, me.turns)
  await me.vues.submitWithNews(me.one.$, 'La personne a répondu')
  check('un tour qu\'elle ouvre par le mod la dit aussi', me.turns.length === 1 && me.turns[0]!.startsWith('La personne a répondu\n\n✉ ') && has(me.turns[0], second), me.turns)

  me = await fresh()
  const third = open(OTHER, null); put(); await rest(me)
  const next = await engine(); await rest(next)
  check('fermée avant de l\'avoir dite : à la réouverture, en Nouvelles, et dite au premier tour', !next.turns.length && (await next.vues.screenOf(next.one.$)).news.length === 1 && has((await types(next))[0], third))

  me = await fresh()
  const hers = open(HER, null); put(); await rest(me)
  check('une info de la personne : un tour', me.turns.length === 1 && has(me.turns[0], hers), me.turns)
  me = await fresh(); asked = 0
  const joined = open(OTHER, null, [HER]); reads(joined); say(joined, HER, 'message', 'page'); put(); await rest(me)
  check('un message de la personne dans une info : un tour, sans appel à yah', me.turns.length === 1 && has(me.turns[0], joined) && asked === 0, me.turns)

  me = await fresh(); asked = 0
  const hidden = open(OTHER, null, [HER]); reads(hidden); say(hidden, HER, 'message', 'page'); say(hidden, OTHER); put(); await rest(me)
  check('le sien suivi d\'un autre : un tour, un seul appel à yah', me.turns.length === 1 && asked === 1, { turns: me.turns, asked })
  me = await fresh(); asked = 0
  const chat = open(OTHER, null, [HER]); reads(chat); say(chat, OTHER); say(chat, OTHER); put(); await rest(me); await rest(me)
  check('deux messages d\'une session dans un fil qu\'elle suit : aucun tour, un seul appel', !me.turns.length && asked === 1, { turns: me.turns, asked })
  me = await fresh(); isDown = true
  const lost = open(OTHER, null, [HER]); reads(lost); say(lost, HER, 'message', 'page'); say(lost, OTHER); put()
  beside = await types(me)
  check('un texte tapé sans que yah l\'ait dit : le fil n\'est pas joint, il attend le battement', !beside.length, beside)
  await rest(me); isDown = false
  check('yah sans réponse : un tour plutôt qu\'un message perdu', me.turns.length === 1 && has(me.turns[0], lost), me.turns)

  me = await fresh()
  const followed = open(OTHER, THIRD, [ME]); reads(followed); say(followed, THIRD); put(); await rest(me)
  check('un message dans une demande seulement suivie : aucun tour', !me.turns.length, me.turns)
  say(followed, OTHER, 'faite'); followed.more = { status: 'faite', queue: null }; put(); await rest(me)
  check('ni sa clôture', !me.turns.length, me.turns)
  const mine = open(ME, OTHER); say(mine, OTHER, 'faite'); mine.more = { status: 'faite', queue: null }; put(); await rest(me)
  check('la clôture d\'une demande à soi : un tour, qui dit aussi celle suivie', me.turns.length === 1 && has(me.turns[0], mine, followed), me.turns)
  for (const [label, more, last] of [
    ['un message de l\'auteur au porteur', {}, [OTHER, 'message', 'session']], ['une demande rouverte', {}, [OTHER, 'rouverte', 'session']],
    ['un rappel', {}, [null, 'rangee', 'rappel']], ['une étape à soi', { partOf: { id: 1, subject: 'x', assignee: OTHER } }, [null, 'rangee', 'etapes']],
  ] as const) {
    me = await fresh()
    const one = open(OTHER, ME, [], more); reads(one); say(one, ...(last as [string | null, string, string])); put(); await rest(me)
    check(`${label} : un tour`, me.turns.length === 1, me.turns)
  }

  // ---------- Quand : tout de suite, à deux minutes, à trente ----------
  // Un message daté de maintenant, une session au repos : après combien de temps le tour s'ouvre-t-il ?
  const MIN = 60_000
  const dated = (one: Fil) => { one.messages.at(-1)!.at = Date.now() + clock.late; return one }
  const after = async (who: Engine, ms: number) => { clock.late += ms; await who.vues.deliverLine(who.one.$); return who.turns.length }
  const answer = (more: any = {}, kind = 'message') => { const one = open(ME, OTHER, [], more); say(one, OTHER, kind); return dated(one) }
  const told = (more: any, author: string | null, kind: string, channel: string) => { const one = open(OTHER, ME, [], more); reads(one); say(one, author, kind, channel); return dated(one) }
  const closed = { status: 'faite', queue: null }
  const TIMES: [string, () => Fil, number][] = [
    ['la personne écrit dans une demande', () => told({}, HER, 'message', 'page'), 0],
    ['la personne écrit dans une demande en plus tard', () => told({ queue: 'later' }, HER, 'message', 'page'), 0],
    ['la personne répond à sa question', () => { const one = open(ME, HER, [], closed); say(one, HER, 'faite', 'page'); return dated(one) }, 0],
    ['une demande P1', () => dated(open(OTHER, ME, [], { priority: 'P1' })), 0],
    ['une demande bloquante', () => dated(open(OTHER, ME, [], { blocking: true })), 0],
    ['la réponse à sa demande bloquante', () => answer({ blocking: true }), 0],
    ['une demande neuve', () => dated(open(OTHER, ME)), 2],
    ['une demande passée à lui', () => told({}, OTHER, 'passee', 'session'), 2],
    ['une demande rouverte', () => told({}, OTHER, 'rouverte', 'session'), 2],
    ['un message sur une demande en maintenant', () => told({}, OTHER, 'message', 'session'), 2],
    ['un rappel', () => told({}, null, 'rangee', 'rappel'), 2],
    ['une étape, ou ce qu\'elle attendait', () => told({}, null, 'rangee', 'etapes'), 2],
    ['une réponse que rien ne disait attendue', () => answer(), 30],
    ['la clôture de sa demande', () => answer(closed, 'faite'), 30],
    ['un message sur une demande en plus tard', () => told({ queue: 'later' }, OTHER, 'message', 'session'), 30],
    ['une info', () => dated(open(OTHER, null)), Infinity],
    ['un message sur une demande seulement suivie', () => { const one = open(OTHER, THIRD, [ME]); reads(one); say(one, THIRD); return dated(one) }, Infinity],
  ]
  for (const [label, make, delay] of TIMES) {
    me = await fresh(); make(); put()
    const early = delay === 0 ? 0 : await after(me, (delay === Infinity ? 24 * 60 : delay === 30 ? 29 : 1.5) * MIN)
    const late = await after(me, delay === 0 ? 0 : 2 * MIN)
    check(`${label} : ${delay === 0 ? 'tout de suite' : delay === Infinity ? 'aucun tour, même un jour après' : `à ${delay} minutes, pas avant`}`, early === 0 && late === (delay === Infinity ? 0 : 1), { early, late })
  }
  me = await fresh()
  const calm = dated(open(OTHER, ME)); put(); await after(me, MIN)
  const nextOne = dated(open(OTHER, ME)); say(calm, OTHER); dated(calm); put()
  check('deux arrivées à une minute d\'écart : rien encore', await after(me, 0.9 * MIN) === 0)
  check('à deux minutes de la première, un seul tour pour les deux', await after(me, 0.2 * MIN) === 1 && has(me.turns[0], calm, nextOne), me.turns)
  me = await fresh()
  const slow = dated(open(OTHER, ME)), reply = answer(); put(); await after(me, 0.5 * MIN)
  const urgent = dated(open(OTHER, ME, [], { priority: 'P1' })); put()
  check('une P1 au milieu : tout part avec elle, aussitôt', await after(me, 0) === 1 && has(me.turns[0], slow, reply, urgent), me.turns)
  me = await fresh()
  const waits = answer(); put(); await after(me, MIN)
  beside = await types(me)
  check('une réponse non attendue se joint au texte tapé, puis n\'ouvre rien', beside.length === 1 && has(beside[0], waits) && await after(me, 60 * MIN) === 0, { beside, turns: me.turns })
  say(waits, OTHER); dated(waits); put()
  check('un message de plus, après l\'annonce : son délai repart', await after(me, 29 * MIN) === 0 && await after(me, 2 * MIN) === 1, me.turns)
  me = await fresh()
  const justClosed = open(OTHER, ME, [], { ...closed, priority: 'P1' }); say(justClosed, OTHER); say(justClosed, OTHER); say(justClosed, ME, "faite"); dated(justClosed); put()
  check('une demande P1 qu\'il vient de clore, avec du non lu : pas de tour aussitôt', await after(me, 29 * MIN) === 0, me.turns)
  me = await fresh()
  const woke = answer(closed, 'faite'); put(); clock.late += 1_000
  await me.vues.noteStart(me.one.$)
  check('une session rouverte lit tout de suite ce qui l\'a rouverte', await after(me, 0) === 1 && has(me.turns[0], woke), me.turns)
  me.vues.noteTurnEnd(); answer(); put()
  check('après ce tour, le délai vaut de nouveau', await after(me, MIN) === 1, me.turns)

  me = await fresh(); wakes(true)
  open(OTHER, null); put(); await rest(me)
  check('le réglage infoWakes vrai : l\'info ouvre un tour', me.turns.length === 1, me.turns)

  // La relève du réglage.
  const kept = () => JSON.parse(fs.readFileSync(at.base + '/yah/reglages.json', 'utf8')).infoWakes
  const turnKept = () => JSON.parse(fs.readFileSync(at.base + '/yah/reglages.json', 'utf8')).turnWakes
  fs.rmSync(at.base + '/yah/fils.json')
  for (const [label, given, wanted] of [['vrai', { infoWakes: true }, true], ['faux', { infoWakes: false }, false], ['absent', {}, false]] as const) {
    rules = given; clock.late += 6 * 60_000; await at.pull(me.one)
    check(`GET /preferences, infoWakes ${label}`, kept() === wanted, kept())
    check(`GET /preferences, turnWakes absent avec infoWakes ${label} : faux`, turnKept() === false, turnKept())
  }
  wakes(true); isOld = true; clock.late += 6 * 60_000; await at.pull(me.one)
  check('un yah sans cette route : la valeur gardée reste, sans erreur', kept() === true && !/preferences/.test(at.errors()), at.errors())
  isOld = false; rules = { infoWakes: 'oui' }; clock.late += 6 * 60_000; await at.pull(me.one)
  check('une valeur inattendue : une erreur, et la valeur gardée reste', kept() === true && /GET \/preferences/.test(at.errors() + at.toasts.join()), { errors: at.errors(), toasts: at.toasts })
})

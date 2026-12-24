// Banc de la file de Claude Code : devant une question à l'écran (compte, autorisation, question de la session) ou
// pendant un tour long, le mod n'y dépose rien ; libre, chaque chose part une fois, même après un rechargement.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'
import type { Session } from './poste.mts'
import { addRole, serve } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', serve), ME = 'essai dev', OTHER = 'chief alpha'
type Said = { id: number; author: string; kind: string }
type Fil = { id: number; assignee: string; status: string; messages: Said[]; upTo: Record<string, number>; more: any }
let id = 100
let fils: Fil[] = []
const say = (one: Fil, author: string, kind = 'message') => { one.messages.push({ id: ++id, author, kind }) }
const reads = (one: Fil, who = ME) => { one.upTo[who] = one.messages.at(-1)!.id }
// Une demande de author à assignee ; le rôle a lu ce qui s'y est dit, sauf neuve.
const open = (author: string, assignee: string, isNew = false, more: any = {}): Fil => {
  const one: Fil = { id: ++id, assignee, status: 'ouverte', messages: [], upTo: { [ME]: 0, [author === ME ? assignee : author]: 0 }, more }
  one.messages.push({ id: one.id, author, kind: 'message' })
  if (!isNew) reads(one)
  fils.push(one)
  return one
}
const header = (one: Fil) => ({ id: one.id, seq: id, version: 1, kind: 'demande', subject: `essai ${one.id}`, author: one.messages[0]!.author, channel: 'session', to: { actor: one.assignee }, assignee: one.assignee, status: one.status,
  queue: one.status === 'ouverte' ? 'now' : null, rank: one.id, starred: false, priority: null, blocking: false, due: null, reminders: [], returnsOn: null, urgency: 'low', ref: null, owner: null, options: null, about: null, task: null,
  at: 1, changedAt: 1, closedAt: null, last: { ...one.messages.at(-1)!, channel: 'session', at: 1 },
  readers: Object.entries(one.upTo).map(([actor, upTo]) => ({ actor, upTo, unread: one.messages.filter(said => said.id > upTo && said.author !== actor).length })), ...one.more })
const put = () => fs.writeFileSync(at.base + '/yah/fils.json', JSON.stringify({ source: 'http://127.0.0.1:9|ici', shape: 2, seq: id, fullAt: Date.now(), threads: fils.map(header) }))

// Un processus de Claude Code : sa file reçoit les annonces et les commandes ; screen est l'état qu'il dit.
type Engine = { one: Session; vues: any; queue: string[]; screen: { status: string }; isStuck: boolean }
let started = 0
async function engine(before?: Engine, extra: any = {}): Promise<Engine> {
  const S = before?.one.S
  const one = await at.session(S?.sid ?? randomUUID(), { role: ME, name: 'autre nom', busy: S?.busy ?? false, pendingName: ME, ...extra })
  const vues = await import(`${at.B}/processus-${++started}/hooks/vues`)
  const me: Engine = before ?? { one, vues, queue: [], screen: { status: 'idle' }, isStuck: false }
  // Rechargé, le mod repart à neuf ; la file, l'écran et l'état gardé par Claude Code restent.
  if (before) one.$.state = before.one.$.state
  Object.assign(me, { one, vues })
  one.$.session.info = async () => ({ transcriptPath: '', state: me.screen })
  one.$.prompt.submit = async (o: any) => { me.queue.push(o.text) }
  one.$.command = { run: async (o: any) => { me.queue.push(`/${o.command} ${o.args}`); if (me.isStuck) await new Promise(() => undefined); return { text: '' } } }
  await one.registry.writeEntry(one.$)
  return me
}
// Des battements, un par minute, dans l'ordre de tick.ts.
async function beats(me: Engine, count: number) {
  for (let i = 0; i < count; i++) {
    clock.late += 61_000
    await me.one.registry.followState(me.one.$)
    await me.one.identity.renameWhenFree(me.one.$, Date.now() + clock.late)
    await me.vues.deliverLine(me.one.$)
    await new Promise(r => setTimeout(r, 2))
  }
}
const lines = (me: Engine) => me.queue.filter(text => text.startsWith('✉'))
const renames = (me: Engine) => me.queue.filter(text => text.startsWith('/rename'))
const hasAll = (text: string | undefined, ...some: Fil[]) => !!text && some.every(one => text.includes(`n° ${one.id}`))

await run(async () => {
  addRole(OTHER, null); addRole(ME, OTHER)

  // Compte : arrêtée hors d'un tour, avant d'avoir rien lu.
  let first = open(OTHER, ME, true); put()
  let me = await engine()
  me.screen = { status: 'waiting' }
  await beats(me, 48)
  check('question de compte, 48 minutes : rien en file', me.queue.length === 0, me.queue)
  await engine(me)
  await beats(me, 5)
  check('le mod rechargé devant cette question : toujours rien', me.queue.length === 0, me.queue)
  let second = open(OTHER, ME, true); put()
  await beats(me, 2)
  me.screen = { status: 'idle' }
  await beats(me, 1)
  check('la personne répond : un /rename et une seule annonce, avec le message arrivé entre-temps', renames(me).length === 1 && lines(me).length === 1 && hasAll(lines(me)[0], first, second), me.queue)
  await engine(me, { pendingName: undefined })
  await beats(me, 5)
  check('rechargé avant que l\'annonce ait son tour : pas de seconde', lines(me).length === 1, me.queue)

  // Autorisation et question de la session : dans un tour. Puis un tour long, sans question.
  for (const [name, status] of [['autorisation', 'waiting'], ['question de la session', 'waiting'], ['tour long', 'running']] as const) {
    fils = []; first = open(OTHER, ME, true); put()
    me = await engine(undefined, { busy: true }); me.screen = { status }
    await beats(me, 10)
    await engine(me)
    await beats(me, 10)
    second = open(OTHER, ME, true); put()
    await beats(me, 10)
    check(`${name}, 30 minutes et un rechargement : rien en file`, me.queue.length === 0, me.queue)
    me.screen = { status: 'idle' }; me.one.S.busy = false; me.vues.noteTurnEnd()
    await beats(me, 5)
    check(`${name}, le tour fini : une seule annonce, avec les deux messages`, lines(me).length === 1 && hasAll(lines(me)[0], first, second), me.queue)
  }

  // Un /rename que Claude Code garde en file sans répondre.
  fils = []; put()
  me = await engine(); me.isStuck = true
  await beats(me, 10)
  check('/rename resté en file : pas relancé', renames(me).length === 1, me.queue)
  // Un /rename qui a répondu sans effet repart.
  me = await engine()
  await beats(me, 3)
  check('/rename sans effet : relancé', renames(me).length > 1, me.queue)

  // Fermée devant la question, sans avoir rien lu : la session suivante du rôle l'annonce.
  first = open(OTHER, ME, true); put()
  me = await engine(); me.screen = { status: 'waiting' }
  await beats(me, 5)
  const next = await engine(undefined, { pendingName: undefined })
  await beats(next, 2)
  check('fermée avant d\'avoir lu : la suivante l\'annonce une fois', me.queue.length === 0 && lines(next).length === 1 && hasAll(lines(next)[0], first), next.queue)
})

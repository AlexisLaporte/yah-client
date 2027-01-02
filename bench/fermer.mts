// Banc d'une fermeture demandée par le chef d'une équipe : la session visée se ferme, et aucune autre ; chaque état qui
// l'empêche est relu au dernier moment. yah simulé, vrai bin/sessions, vrai tmux. Lancé par test_bench.py.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'
import { addRole, next, now, serve } from './yah-simule.mts'
import { beat, fauxClaude } from './faux-claude.mts'
import type { Faux } from './faux-claude.mts'

// L'heure reste celle du poste : bin/sessions, un vrai programme, compare les inscriptions à la sienne.
clock.isReal = true
type Asked = { id: number; role: string; sid: string; at: number; taken: boolean; code?: string }
const asked: Asked[] = [], calls: string[] = []
const yah = { hasClosings: true, takes: 'yes' as 'yes' | 'late' | 'lost', onTake: () => {} }
const at = poste(process.env.BENCH_HOME!, 'ici', (method, path, body) => {
  const route = /^\/machines\/ici\/closings(?:\/(\d+)\/(take|refuse))?$/.exec(path)
  if (!route || !yah.hasClosings) return serve(method, path, body)
  if (method === 'GET') return { status: 200, body: { closings: asked.filter(one => !one.taken).map(({ id, role, sid, at }) => ({ id, role, sid, at })) } }
  calls.push(`${route[2]} ${route[1]}${body ? ` ${JSON.stringify(body)}` : ''}`)
  const one = asked.find(other => other.id === Number(route[1]))!
  if (route[2] === 'refuse') { one.code = body.code; return { status: 204 } }
  if (yah.takes === 'lost') throw new Error('délai dépassé')
  const isLate = one.taken || yah.takes === 'late'
  one.taken = true
  yah.onTake()
  return isLate ? { status: 410, body: { detail: 'trop tard' } } : { status: 200, body: { id: one.id, role: one.role, sid: one.sid } }
})
const claude = fauxClaude(at)
const sent = (one: Asked) => calls.filter(line => line.split(' ')[1] === String(one.id))

await run(async () => {
  try {
    addRole('chief alpha', null)
    for (const name of ['un', 'deux', 'trois', 'parti']) addRole(`essai ${name}`, 'chief alpha')
    const boss = await claude.open('chief alpha')
    const ask = async (role: string, sid: string, late = 0) => {
      const one: Asked = { id: next(), role, sid, at: now() + late, taken: false }
      asked.push(one)
      await boss.registry.writeEntry(boss.$)
      await at.pull(boss)
      return one
    }

    // ---------- Fermée ----------
    const first = await claude.open('essai un'), twin = await claude.open('essai un')
    let wanted = await ask('essai un', first.sid)
    check('lue par la session du bail, qui n\'y touche pas', !wanted.taken && first.isRunning())
    await beat(twin); await beat(boss)
    check('une autre session du même rôle, et le chef, ne la prennent pas', !wanted.taken)
    await beat(first)
    check('la session visée se ferme, prise une fois, sans code', !first.isRunning() && sent(wanted).join() === `take ${wanted.id}`, [sent(wanted), at.errors()])
    check('l\'autre du même rôle reste ouverte', twin.isRunning() && boss.isRunning())
    check('notée fermée, sa conversation gardée', !!first.entry().closedAt && fs.existsSync(first.S.transcript))

    // ---------- Ce qui l'empêche ----------
    const live = await claude.open('essai deux')
    const refused = async (label: string, code: string, set: () => void, undo: () => void, late = 0) => {
      set()
      const one = await ask('essai deux', live.sid, late)
      await beat(live)
      check(`${label} : prise, puis « ${code} », toujours ouverte`, sent(one).join() === `take ${one.id},refuse ${one.id} {"code":"${code}"}` && live.isRunning() && !live.entry().closedAt, [sent(one), at.errors().split('\n').slice(-3)])
      undo()
      await beat(live)
      check(`${label} : pas de second essai`, sent(one).length === 2 && live.isRunning(), sent(one))
    }
    const { S, T } = await live.load('state'), { drafts } = await live.load('drafts'), awaits = await live.load('awaits')
    await refused('un tour en cours', 'working', () => { S.busy = true }, () => { S.busy = false })
    await refused('remise au travail entre la prise et l\'arrêt', 'working', () => { yah.onTake = () => { S.busy = true } }, () => { yah.onTake = () => {}; S.busy = false })
    await refused('remise au travail après le dernier regard du mod', 'working', () => { yah.onTake = () => live.status('busy') }, () => { yah.onTake = () => {}; live.status('idle') })
    await refused('un programme de fond, vu par Claude Code', 'working', () => live.status('shell'), () => live.status('idle'))
    await awaits.noteAwaits(live.$, [{ id: 'x', type: 'autre' }], [])
    await refused('un travail de fond, vu par le mod', 'working', () => {}, () => {})
    await awaits.clearAwaits(live.$)
    await refused('une question à l\'écran', 'asking', () => { S.askingSince = now() }, () => { S.askingSince = undefined })
    await refused('une question à l\'écran, vue par Claude Code', 'asking', () => live.status('waiting'), () => live.status('idle'))
    await refused('une réponse que la personne n\'a pas relancée', 'asking', () => { S.doneAt = now() }, () => { S.doneAt = undefined })
    await refused('un texte commencé dans l\'invite', 'typing', () => { live.prompt.text = 'et si' }, () => { live.prompt.text = '' })
    await refused('un texte commencé dans la vue d\'ensemble', 'typing', () => { drafts.set('champ', 'et si') }, () => { drafts.clear() })
    await refused('la personne a écrit depuis la demande', 'typing', () => { T.personTurnAt = now() }, () => { T.personTurnAt = 0 }, -60_000)
    await refused('la personne a écrit depuis, horloge du poste en retard', 'typing', () => { T.personTurnAt = now() - 30_000 }, () => { T.personTurnAt = 0 })
    await refused('une invite illisible', 'failed', () => { live.prompt.text = undefined }, () => { live.prompt.text = '' })
    await refused('un état inconnu de Claude Code', 'failed', () => live.status('autre'), () => live.status('idle'))
    await refused('un état illisible', 'failed', () => fs.writeFileSync(live.file, '{'), () => live.status('idle'))
    await refused('un état absent', 'failed', () => fs.rmSync(live.file), () => live.status('idle'))
    await refused('un processus passé à une autre conversation', 'gone', () => live.status('idle', { sessionId: randomUUID() }), () => live.status('idle'))
    await refused('un autre rôle depuis', 'gone', () => { S.role = 'essai trois' }, () => { S.role = 'essai deux' })
    const term = S.term
    await refused('hors de tout terminal connu', 'failed', () => { S.term = undefined }, () => { S.term = term })

    // ---------- La prise ----------
    yah.takes = 'late'
    wanted = await ask('essai deux', live.sid)
    await beat(live); await beat(live)
    check('trop tard : rien ne se ferme, rien n\'est dit', live.isRunning() && sent(wanted).length === 1, sent(wanted))
    yah.takes = 'lost'
    wanted = await ask('essai deux', live.sid)
    await beat(live)
    check('sans réponse à la prise : rien ne se ferme', live.isRunning() && sent(wanted).join() === `take ${wanted.id}`, sent(wanted))
    yah.takes = 'yes'
    wanted.taken = true
    await at.pull(boss)

    // ---------- Le reste ----------
    const shared = await claude.open('essai trois')
    shared.split()
    wanted = await ask('essai trois', shared.sid)
    await beat(shared)
    check('un autre volet dans sa fenêtre tmux : rien ne se ferme', wanted.code === 'failed' && shared.isRunning(), wanted)
    wanted = await ask('essai parti', randomUUID())
    check('plus sur ce poste : la session du bail le dit', wanted.code === 'gone', sent(wanted))
    wanted = await ask('essai un', first.sid)
    check('fermée depuis : « gone »', wanted.code === 'gone', sent(wanted))
    wanted = await ask('essai deux', live.sid)
    await beat(live)
    check('plus rien ne l\'empêche : fermée', !live.isRunning() && !wanted.code, [wanted, at.errors().split('\n').slice(-3)])
    check('tout le reste est encore ouvert', [boss, twin, shared].every((one: Faux) => one.isRunning()))

    // Le programme d'arrêt est lancé par la session qu'il ferme : il doit finir après elle.
    addRole('essai seul', 'chief alpha')
    const alone = await claude.open('essai seul', `read; ${process.env.BENCH_MOD}/bin/sessions stop-exact < ${at.B}/demande; read`)
    fs.writeFileSync(`${at.B}/demande`, JSON.stringify({ sid: alone.sid, processFile: alone.file }))
    alone.enter()
    for (let i = 0; i < 100 && !alone.entry().closedAt; i++) await new Promise(r => setTimeout(r, 50))
    check('lancé par la session elle-même, l\'arrêt va au bout', !alone.isRunning() && !!alone.entry().closedAt, alone.entry())

    yah.hasClosings = false
    const before = at.errors()
    await boss.registry.writeEntry(boss.$)
    await at.pull(boss)
    check('un yah d\'avant ces demandes : aucune erreur', at.errors() === before, at.errors().slice(before.length))
  } finally {
    claude.stop()
  }
})

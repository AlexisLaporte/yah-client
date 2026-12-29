// Banc de ce qu'une session attend, son tour fini : un travail de fond, ou un réveil prévu (hooks/awaits.ts).
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, readJson, run } from './poste.mts'
import { serve } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', serve)
const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const shell = async () => { const child = spawn('sh', ['-c', 'sleep 60; : shell-snapshots']); await pause(150); return child }
const stop = async (child: ChildProcess) => { child.kill('SIGKILL'); await pause(150) }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

await run(async () => {
  const sid = randomUUID(), one = await at.session(sid, { role: 'essai dev', name: 'essai dev' }), { $, S } = one
  let agents: { id: string; status: string }[] = []
  $.agent = { list: async () => agents }
  const M = `${at.B}/processus-1/hooks`, awaits = await import(M + '/awaits'), hooks = new Map<string, any>()
  ;(await import(M + '/register')).register(((event: string, ...rest: any[]) => { if (!hooks.has(event)) hooks.set(event, rest.at(-1)) }) as any, {} as any)
  const now = () => Date.now() + clock.late
  const published = async () => { await awaits.checkAwaits($); await one.registry.writeEntry($); one.registry.forgetRegistrySnapshot(); return (await one.yah.snapshotOf($, now())).sessions.find((x: any) => x.sid === sid)!.awaits }
  const end = async (background_tasks: unknown[], session_crons: unknown[] = []) => {
    S.busy = true
    await hooks.get('classic.Stop')($, { background_tasks, session_crons }, async () => ({}))
    S.busy = false
  }
  const task = (type: string, id = 'a1') => ({ id, type, status: 'running', description: 'mot caché', command: 'mot caché' })
  await at.pull(one)

  check('rien en cours : rien de dit', (await published()) === undefined)
  let child = await shell()
  await end([task('shell')])
  let said = await published()
  check('une commande de fond : un travail, sans heure de fin', said?.kind === 'work' && typeof said.since === 'number' && Object.keys(said).length === 2, said)
  check('ni la commande ni son texte ne sortent', !JSON.stringify(readJson(`${at.base}/sessions/${sid}.json`)).includes('caché') && !JSON.stringify([...$.state.values()]).includes('caché'))
  await stop(child)
  check('arrêtée à la main, sans tour : plus rien au battement suivant', (await published()) === undefined)

  child = await shell()
  await end([task('monitor')], [{ schedule: '0 9 1 1 *', recurring: false, prompt: 'mot caché' }])
  check('un travail et un réveil : le travail', (await published())?.kind === 'work')
  await stop(child)
  said = await published()
  check('le travail fini : le réveil reste, avec son heure', said?.kind === 'wakeup' && said.until > now() && new Date(said.until).getHours() === 9, said)
  S.busy = true
  await one.registry.writeEntry($)
  check('un tour en cours : rien de dit', readJson(`${at.base}/sessions/${sid}.json`).awaits === undefined)
  await hooks.get('turn.start')($, { text: '' }, async () => ({}))
  S.busy = false
  check('un tour qui commence l\'efface, même interrompu ensuite', (await published()) === undefined)

  agents = [{ id: 'a1', status: 'running' }]
  await end([task('subagent')])
  check('un sous-agent : un travail', (await published())?.kind === 'work')
  await hooks.get('turn.start')($, { text: '', agentId: 'a1' }, async () => ({}))
  await hooks.get('classic.Stop')($, { agent_id: 'a1', background_tasks: [], session_crons: [] }, async () => ({}))
  check('le tour du sous-agent n\'y change rien', (await published())?.kind === 'work')
  agents = [{ id: 'a1', status: 'killed' }]
  check('le sous-agent arrêté : plus rien', (await published()) === undefined)
  await end([task('monitor')])
  check('un Monitor sans processus d\'ici : un travail quand même', (await published())?.kind === 'work')
  await end([task('workflow')])
  check('un travail d\'une autre sorte : dit aussi', (await published())?.kind === 'work')
  S.awaits = undefined
  check('le mod rechargé dans le même processus : toujours dit', (await published())?.kind === 'work')
  const pid = S.pid
  S.pid = 1
  await awaits.checkAwaits($)
  check('la session relancée, dans un autre processus : oublié', S.awaits === undefined)
  S.pid = pid
  at.toasts.length = 0
  await end([], [{ schedule: 'n\'importe quoi', recurring: false, prompt: '' }])
  check('un horaire illisible : dit à l\'écran, rien de publié', at.toasts.some(one => one.includes('horaire illisible')) && (await published()) === undefined, at.toasts)

  const from = new Date(2027, 0, 1, 19, 27, 30).getTime() // un vendredi
  const cases: [string, Date | undefined][] = [
    ['27 19 * * *', new Date(2027, 0, 2, 19, 27)], ['28 19 1 1 *', new Date(2027, 0, 1, 19, 28)], ['*/10 * * * *', new Date(2027, 0, 1, 19, 30)],
    ['0 9 * * 1-5', new Date(2027, 0, 4, 9, 0)], ['0 9 * * 7', new Date(2027, 0, 3, 9, 0)], ['5,40 8-10 * * *', new Date(2027, 0, 2, 8, 5)],
    ['0 0 15 * 6', new Date(2027, 0, 2, 0, 0)], ['0 0 31 2 *', undefined],
  ]
  for (const [schedule, wanted] of cases) check(`prochain passage de « ${schedule} »`, same(awaits.nextFire(schedule, from), wanted?.getTime()), new Date(awaits.nextFire(schedule, from) ?? 0).toString())
})

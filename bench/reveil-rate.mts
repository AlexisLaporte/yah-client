// Banc d'un réveil raté : l'ouverture échoue, le poste réessaie de plus en plus rarement, sans bloquer les autres
// rôles ni ouvrir deux fois le même. Sur un yah simulé.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, readJson, run } from './poste.mts'
import type { Session } from './poste.mts'
import { addRole, demand, precise, read, serve } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', serve)
const opened = (what: string) => at.opened().filter(line => line.includes(what)).length
const lines = (role: string) => at.errors().split('\n').filter(line => line.includes(`« ${role} »`))
const breakIt = (how: 'panne' | 'tard', isOn: boolean) => (isOn ? fs.writeFileSync(`${at.B}/${how}`, '') : fs.rmSync(`${at.B}/${how}`, { force: true }))
const start = async (role: string, sid = randomUUID()) => {
  const transcript = `${at.B}/transcripts/${sid}.jsonl`
  fs.writeFileSync(transcript, '{}\n')
  const one = await at.session(sid, { role, name: role, transcript })
  await one.registry.writeEntry(one.$)
  return one
}
const failure = (role: string) => { try { return readJson(at.base + '/yah/reveils-rates.json')[role] } catch { return undefined } }
// Un processus qui tient une conversation sans battre, comme une session arrêtée sur une question au démarrage.
const hold = (sid: string) => spawn('bash', ['-c', `exec -a 'claude --resume ${sid}' sleep 60`], { stdio: 'ignore' })
const release = async (one: ReturnType<typeof hold>) => { const gone = new Promise(r => one.once('exit', r)); one.kill(); await gone }
// Minute par minute : les minutes où un essai a eu lieu, d'après le compte des essais ratés.
async function minutes(boss: Session, role: string, count: number) {
  const tried: number[] = []
  for (let i = 1; i <= count; i++) {
    const before = failure(role)?.tries ?? 0
    await at.wake(boss, 1)
    if ((failure(role)?.tries ?? 0) !== before) tried.push(i)
  }
  return tried
}

await run(async () => {
  addRole('chief alpha', null)
  for (const role of ['essai tenu', 'essai autre', 'essai neuf', 'essai tard', 'essai refus', 'essai passe', 'essai compte', 'essai absent']) addRole(role, 'chief alpha')
  const boss = await start('chief alpha')

  // ---------- Tenue par un processus qui ne bat plus ----------
  const held = at.closed('essai tenu', 1), other = at.closed('essai autre', 1)
  demand('essai tenu')
  await at.pull(boss)
  const process1 = hold(held)
  await at.wake(boss, 1)
  check('tenue ailleurs : rien ne s\'ouvre, l\'échec est au journal', !opened(held) && lines('essai tenu').length === 1 && failure('essai tenu')?.tries === 1, at.errors())
  demand('essai autre')
  await at.pull(boss)
  await at.wake(boss, 1)
  check('un autre rôle n\'attend pas', opened(other) === 1, at.opened())
  const tried = await minutes(boss, 'essai tenu', 45)
  const gaps = tried.slice(1).map((one, i) => one - tried[i]!)
  check('les essais s\'espacent : 5 minutes, puis 15', gaps[0]! >= 5 && gaps[0]! <= 6 && gaps.slice(1).every(one => one >= 15 && one <= 16) && gaps.length >= 3, { tried, gaps })
  check('le journal ne redit pas chaque essai', lines('essai tenu').length === 1, lines('essai tenu'))
  const seen = failure('essai tenu')!.tries
  precise('essai tenu')
  await at.pull(boss)
  await release(process1)
  await at.wake(boss, 1)
  check('un message neuf : un essai aussitôt, et la session s\'ouvre', opened(held) === 1 && !failure('essai tenu'), { opened: at.opened(), failure: failure('essai tenu') })
  check('le journal dit la réussite, avec le nombre d\'essais', lines('essai tenu').length === 2 && lines('essai tenu')[1]!.includes(`réussi, après ${seen} essai`), lines('essai tenu'))
  await at.wake(boss, 5)
  check('réveillée : pas une seconde fois', opened(held) === 1, at.opened())
  const back = await start('essai tenu', held)
  await at.wake(boss, 1, [back])
  await at.close(back)
  fs.utimesSync(back.S.transcript, 1, 1)
  await at.wake(boss, 6)
  check('refermée sans avoir lu : pas rouverte pour la même cause', opened(held) === 1, at.opened())

  // ---------- Une session neuve : le terminal en panne ----------
  at.closed('essai neuf', 40, false)
  demand('essai neuf')
  await at.pull(boss)
  breakIt('panne', true)
  await at.wake(boss, 4)
  check('session neuve, terminal en panne : retenté', failure('essai neuf')?.tries === 2 && !opened('--session-id'), failure('essai neuf'))
  breakIt('panne', false)
  await at.wake(boss, 6)
  check('terminal revenu : une session neuve, une seule', opened('--session-id') === 1 && !failure('essai neuf') && lines('essai neuf').length === 2, [at.opened(), lines('essai neuf')])
  const entries = fs.readdirSync(at.base + '/sessions').map(name => readJson(`${at.base}/sessions/${name}`)).filter(one => one.role === 'essai neuf' && !one.transcript)
  check('les essais ratés n\'ont laissé qu\'une inscription', entries.length === 1, entries)

  // ---------- L'ouverture dite ratée finit par démarrer ----------
  at.closed('essai tard', 40, false)
  demand('essai tard')
  await at.pull(boss)
  breakIt('tard', true)
  await at.wake(boss, 1)
  breakIt('tard', false)
  const sid = /--session-id ([0-9a-f-]{36})/.exec(at.opened().at(-1)!)![1]!
  const process2 = hold(sid)
  await at.wake(boss, 4)
  check('partie en retard, encore au démarrage : pas de seconde session', opened(sid) === 1 && opened('--session-id') === 2 && !!failure('essai tard'), at.opened())
  const late = await at.session(sid, { isStarted: false })
  await late.identity.loadIdentity(late.$, sid, '')
  late.S.isStarted = true
  check('démarrée en retard : elle a son rôle', late.S.role === 'essai tard', late.S.role)
  await at.wake(boss, 20, [late])
  check('et rien d\'autre ne s\'ouvre ; le journal le dit une fois', opened('--session-id') === 2 && !failure('essai tard') && lines('essai tard').length === 2, [at.opened(), lines('essai tard')])
  await release(process2)

  // Aucune des sessions d'avant ne lance de tour après son ouverture : le journal le dit, une fois par rôle ouvert.
  const journal = at.errors().split('\n').filter(Boolean), silent = journal.filter(line => line.includes('sans effet'))
  check('ouverte sans aucun tour après 5 minutes : dit une fois par rôle, avec sa demande', silent.length === 3 && ['autre', 'tenu', 'neuf'].every(name => silent.filter(line => line.includes(`« essai ${name} » sans effet`) && /n° \d+ « demande \d+ »/.test(line)).length === 1), silent)
  check('aucune autre erreur au journal', journal.length - silent.length === 6, at.errors())

  // ---------- Claude refuse le premier tour ----------
  const refusals = () => { try { return readJson(at.base + '/yah/reveils-refuses.json') } catch { return {} } }
  // La session rouverte lance son tour ; il court, puis finit, refusé ou non.
  const turn = async (one: Session, error?: string) => {
    one.registry.noteTurnStart(Date.now() + clock.late)
    Object.assign(one.S, { busy: true, refusal: undefined })
    await at.wake(boss, 1, [one])
    const isEarly = lines('essai refus').length
    Object.assign(one.S, { busy: false, refusal: error && { at: Date.now() + clock.late, error } })
    await at.wake(boss, 1, [one])
    return isEarly
  }
  const refusedSid = at.closed('essai refus', 1)
  demand('essai refus')
  await at.pull(boss)
  await at.wake(boss, 1)
  const refused = await start('essai refus', refusedSid)
  const isEarly = await turn(refused, 'billing_error')
  const said = lines('essai refus')
  check('refusé : dit une fois, à la fin du tour, avec le compte, la raison et la demande', !isEarly && said.length === 1 && ['« claude »', 'billing_error', '« demande '].every(word => said[0]!.includes(word)), said)
  check('la demande n\'est pas tenue pour réveillée', !readJson(at.base + '/yah/reveils-fils.json')['essai refus'] && refusals()['essai refus']?.error === 'billing_error', refusals())
  await at.close(refused)
  fs.utimesSync(refused.S.transcript, 1, 1)
  await at.wake(boss, 40)
  check('pas de nouvel essai en boucle', opened(refusedSid) === 1 && lines('essai refus').length === 1, at.opened())
  precise('essai refus')
  await at.pull(boss)
  await at.wake(boss, 1)
  check('un message de plus : rouverte, le refus oublié', opened(refusedSid) === 2 && !refusals()['essai refus'], [at.opened(), refusals()])
  const again = await start('essai refus', refusedSid)
  await turn(again)
  check('le tour passe : rien de plus au journal', lines('essai refus').length === 1 && !refusals()['essai refus'], lines('essai refus'))
  // Refusé après avoir lu : la demande n'attend plus un réveil.
  const readSid = at.closed('essai passe', 1)
  demand('essai passe')
  await at.pull(boss)
  await at.wake(boss, 1)
  const reader = await start('essai passe', readSid)
  read('essai passe')
  await at.pull(boss)
  await turn(reader, 'overloaded')
  check('refusé après lecture : rien au journal', !lines('essai passe').length && !refusals()['essai passe'], lines('essai passe'))

  // ---------- Après un changement de compte (claude-helper profile switch) ----------
  const config = `${at.B}/.config/claude-helper`, state = `${at.B}/.local/state/claude-helper`
  for (const dir of [config, state]) fs.mkdirSync(dir, { recursive: true })
  const moveTo = (to: string) => fs.writeFileSync(`${state}/switch.json`, JSON.stringify({ to, at: Date.now() + clock.late }))
  fs.writeFileSync(`${config}/config.toml`, 'main_profile = "maison"\n[session_env]\nmain_profile = "piège"\n')
  moveTo('maison')
  const movedSid = at.closed('essai compte', 1)
  demand('essai compte')
  await at.pull(boss)
  await at.wake(boss, 1)
  const command = at.opened().find(line => line.includes(movedSid)) ?? ''
  check('vers le compte principal, sous son nom de claude-helper : rouverte dans ~/.claude', command.includes(`CLAUDE_CONFIG_DIR=${at.B}/.claude`) && !command.includes('.claude-maison') && !lines('essai compte').length, [command, lines('essai compte')])
  fs.writeFileSync(`${config}/machine.toml`, "main_profile = 'bureau' # ici\n")
  const absentSid = at.closed('essai absent', 1)
  demand('essai absent')
  await at.pull(boss)
  await at.wake(boss, 1)
  check('machine.toml l\'emporte ; un compte absent d\'ici reste un refus', !opened(absentSid) && lines('essai absent').length === 1 && lines('essai absent')[0]!.includes('.claude-maison'), lines('essai absent'))
})

// Banc d'une ouverture demandée par la personne, et d'une session arrêtée au démarrage. Sur un yah simulé.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, readJson, run } from './poste.mts'
import type { Session } from './poste.mts'
import { addRole, demand, departures, machines, next, now, serve } from './yah-simule.mts'

type Asked = { id: number; role: string; taken: boolean; code?: string }
const asked: Asked[] = [], calls: string[] = []
const yah = { hasOpenings: true, takes: 'yes' as 'yes' | 'late' | 'lost', refusesPut: 0 }
function answer(method: string, path: string, body: any) {
  const route = /^\/machines\/ici\/openings(?:\/(\d+)\/(take|refuse))?$/.exec(path)
  if (method === 'PUT' && !yah.hasOpenings && body.sessions.some((one: any) => 'startup' in one)) {
    yah.refusesPut++
    return { status: 422, body: { detail: 'champ inconnu' } }
  }
  if (!route || !yah.hasOpenings) return serve(method, path, body)
  if (method === 'GET') return { status: 200, body: { openings: asked.filter(one => !one.taken).map(({ id, role }) => ({ id, role, at: now() })) } }
  calls.push(`${route[2]} ${route[1]}${body ? ` ${JSON.stringify(body)}` : ''}`)
  const one = asked.find(other => other.id === Number(route[1]))!
  if (route[2] === 'take') {
    if (yah.takes === 'lost') throw new Error('délai dépassé')
    if (one.taken || yah.takes === 'late') { one.taken = true; return { status: 410, body: { detail: 'trop tard' } } }
    one.taken = true
    return { status: 200, body: { id: one.id, role: one.role } }
  }
  one.code = body.code
  return { status: 204 }
}

const at = poste(process.env.BENCH_HOME!, 'ici', answer)
const opened = (what: string) => at.opened().filter(line => line.includes(what)).length
const ask = async (boss: Session, role: string) => {
  const one: Asked = { id: next(), role, taken: false }
  asked.push(one)
  await at.pull(boss)
  return one
}
const start = async (role: string, sid = randomUUID()) => {
  const transcript = `${at.B}/transcripts/${sid}.jsonl`
  fs.writeFileSync(transcript, '{}\n')
  const one = await at.session(sid, { role, name: role, transcript })
  await one.registry.writeEntry(one.$)
  return one
}
const rewrite = (sid: string, extra: object) => { const path = `${at.base}/sessions/${sid}.json`; fs.writeFileSync(path, JSON.stringify({ ...readJson(path), ...extra })) }
const hold = async (line: string) => {
  const one = spawn('bash', ['-c', 'exec -a "$1" cat', 'sh', line], { stdio: ['pipe', 'ignore', 'ignore'] })
  while (!fs.readFileSync(`/proc/${one.pid}/cmdline`, 'utf8').startsWith(line)) await new Promise(r => setTimeout(r, 10))
  return one
}
const release = async (one: Awaited<ReturnType<typeof hold>>) => { const gone = new Promise(r => one.once('exit', r)); one.stdin!.end(); await gone }
const published = (sid: string) => machines.get('ici').sessions.find((one: any) => one.sid === sid)

await run(async () => {
  addRole('chief alpha', null)
  const names = ['un', 'neuf', 'pris', 'perdu', 'ouvert', 'juste', 'quitte', 'plein', 'memoire', 'compte', 'dossier', 'tenu', 'panne', 'deux', 'fil', 'arret']
  for (const name of names) addRole(`essai ${name}`, 'chief alpha')
  const boss = await start('chief alpha'), second = await start('chief alpha')

  // ---------- Ouvrir ----------
  const one = at.closed('essai un', 3)
  let wanted = await ask(boss, 'essai un')
  check('lue, pas encore ouverte', !wanted.taken && !opened(one))
  await at.wake(boss, 1)
  check('prise, puis rouverte dans sa conversation, sans aucun texte', wanted.taken && opened(one) === 1 && at.opened()[0]!.includes(`--resume ${one}"`) && !wanted.code, at.opened())
  check('elle se refermera seule comme une session réveillée', fs.existsSync(`${at.base}/reveils/${one}`))
  await at.wake(boss, 3)
  check('une fois', opened(one) === 1, at.opened())

  at.closed('essai neuf', 40, false)
  wanted = await ask(boss, 'essai neuf')
  await at.wake(boss, 1)
  check('sa conversation effacée : une session neuve', opened('--session-id') === 1 && !wanted.code, at.opened())

  // Deux sessions du poste au même passage.
  const both = at.closed('essai deux', 3)
  wanted = await ask(boss, 'essai deux')
  await at.wake(boss, 0); await at.wake(second, 0)
  clock.late += 61_000
  for (const open of [boss, second]) await open.registry.writeEntry(open.$)
  await Promise.all([boss, second].map(open => open.wake.wakeForThreads(open.$, now())))
  check('deux sessions ensemble : une prise, une ouverture', calls.filter(line => line === `take ${wanted.id}`).length === 1 && opened(both) === 1, [calls, at.opened()])

  // ---------- Prise refusée, ou sans réponse ----------
  const taken = at.closed('essai pris', 3)
  yah.takes = 'late'
  wanted = await ask(boss, 'essai pris')
  await at.wake(boss, 3)
  check('trop tard : rien ne s\'ouvre, rien n\'est redit', !opened(taken) && calls.filter(line => line.includes(` ${wanted.id}`)).length === 1, calls)
  const lost = at.closed('essai perdu', 3)
  yah.takes = 'lost'
  wanted = await ask(boss, 'essai perdu')
  await at.wake(boss, 1)
  check('sans réponse à la prise : rien ne s\'ouvre', !opened(lost), at.opened())
  yah.takes = 'yes'
  await at.wake(boss, 1)
  check('pas prise finalement : le passage suivant l\'ouvre', opened(lost) === 1, at.opened())

  // ---------- Gardes passagères : la demande attend ----------
  const idle = at.closed('essai ouvert', 3), live = await start('essai ouvert')
  wanted = await ask(boss, 'essai ouvert')
  await at.wake(boss, 1, [live])
  check('déjà ouvert : pas prise', !wanted.taken && !opened(idle))
  asked.pop()
  const recent = at.closed('essai juste', 0)
  rewrite(recent, { closedAt: now() + 40_000, at: now() + 40_000 })
  wanted = await ask(boss, 'essai juste')
  await at.wake(boss, 1)
  check('fermé à l\'instant : pas prise', !wanted.taken && !opened(recent))
  await at.wake(boss, 2)
  check('deux minutes après : ouverte', wanted.taken && opened(recent) === 1, at.opened())

  // Une minute entre deux ouvertures, et la personne avant un réveil.
  const byThread = at.closed('essai fil', 3), first = at.closed('essai un', 2)
  demand('essai fil')
  wanted = await ask(boss, 'essai un')
  await at.wake(boss, 1)
  check('la demande de la personne avant le réveil', opened(first) === 1 && !opened(byThread), at.opened())
  boss.S.wakeScanAt = 0
  await boss.wake.wakeForThreads(boss.$, now() + 1000)
  check('moins d\'une minute après : rien d\'autre ne s\'ouvre', !opened(byThread))
  await at.wake(boss, 1)
  check('puis le réveil', opened(byThread) === 1, at.opened())

  // ---------- Gardes durables : prise, puis un code ----------
  const refused = async (role: string, code: string, sid: string, passes = 1) => {
    const before = opened(sid)
    wanted = await ask(boss, role)
    await at.wake(boss, passes)
    const sent = calls.filter(line => line.includes(` ${wanted.id}`))
    check(`${role} : prise, puis « ${code} », sans autre mot`, sent.join() === `take ${wanted.id},refuse ${wanted.id} {"code":"${code}"}` && opened(sid) === before && at.errors().includes(`« ${role} » refusée (${code})`), [sent, at.errors().split('\n').slice(-3)])
    await at.wake(boss, 3)
    check(`${role} : pas réessayée`, calls.filter(line => line.includes(` ${wanted.id}`)).length === 2 && opened(sid) === before, calls)
  }
  const left = at.closed('essai quitte', 3)
  departures.set('essai quitte', { role: 'essai quitte', at: now(), machine: 'ailleurs', sid: randomUUID() })
  await refused('essai quitte', 'left', left)
  // Les plafonds : at.wake les lève, ce passage-ci les pose.
  const capped = async (role: string, code: string, limits: object) => {
    const sid = at.closed(role, 3)
    wanted = await ask(boss, role)
    clock.late += 61_000
    Object.assign(boss.wake.WAKE, limits)
    await boss.registry.writeEntry(boss.$)
    await boss.wake.wakeForThreads(boss.$, now())
    check(`${role} : prise, puis « ${code} »`, wanted.code === code && !opened(sid), [wanted, at.opened()])
  }
  await capped('essai plein', 'sessions', { maxOpen: 1, minFreeGb: 0.001 })
  await capped('essai memoire', 'memory', { maxOpen: 100, minFreeGb: 1e6 })
  const account = at.closed('essai compte', 3)
  rewrite(account, { profile: 'absent' })
  await refused('essai compte', 'account', account)
  const folder = at.closed('essai dossier', 3)
  rewrite(folder, { cwd: `${at.B}/disparu` })
  await refused('essai dossier', 'folder', folder)
  const busy = at.closed('essai tenu', 3)
  let held = await hold(`claude --resume ${busy}`)
  await refused('essai tenu', 'held', busy)
  await release(held)
  const broken = at.closed('essai panne', 3)
  fs.writeFileSync(`${at.B}/panne`, '')
  await refused('essai panne', 'failed', broken)
  fs.rmSync(`${at.B}/panne`)
  check('ratée : pas de marque de réveil', !fs.existsSync(`${at.base}/reveils/${broken}`))

  // ---------- Arrêtée au démarrage ----------
  const stuck = at.closed('essai arret', 1), other = at.closed('essai quitte', 1)
  held = await hold(`bash -lic env CLAUDE_CONFIG_DIR=${at.B}/.claude-autre claude --resume ${stuck}; exec bash`)
  const tmux = await hold(`tmux new-session -d claude --resume ${other}`)
  const tell = async () => { clock.late += 121_000; await boss.registry.writeEntry(boss.$); await at.pull(boss) }
  // L'heure de l'essai avance par bonds, pas celle des processus : leur âge se dit ici, en secondes de plus.
  const aged = (seconds: number) => fs.writeFileSync(`${at.B}/bin/ps`, `#!/bin/sh\n/usr/bin/ps "$@" | awk '{ $1 += ${seconds} } 1'\n`, { mode: 0o755 })
  aged(20)
  await tell()
  check('lancée depuis vingt secondes : elle démarre peut-être encore', !('startup' in published(stuck)), published(stuck))
  aged(90)
  await tell()
  check('réglages d\'un compte sans ce dossier : « trust », et toujours fermée', published(stuck).startup === 'trust' && published(stuck).closedAt !== null, published(stuck))
  check('la commande que garde le serveur tmux ne compte pas', !('startup' in published(other)), published(other))
  fs.mkdirSync(`${at.B}/.claude-autre`, { recursive: true })
  const settings = `${at.B}/.claude-autre/.claude.json`
  const approve = (folder: string) => fs.writeFileSync(settings, JSON.stringify({ projects: { [folder]: { hasTrustDialogAccepted: true } } }))
  approve(at.B)
  await tell()
  check('le dossier personnel approuvé ne compte pas', published(stuck).startup === 'trust', published(stuck))
  approve(`${at.B}/projet`)
  const before = fs.readFileSync(settings, 'utf8')
  await tell()
  check('dossier approuvé : une autre question, « screen »', published(stuck).startup === 'screen', published(stuck))
  check('les réglages ne sont pas touchés', fs.readFileSync(settings, 'utf8') === before)
  rewrite(stuck, { cwd: `${at.B}/projet/sous` })
  fs.mkdirSync(`${at.B}/projet/sous`)
  await tell()
  check('un dossier au-dessus approuvé suffit', published(stuck).startup === 'screen', published(stuck))

  // Un yah revenu en arrière ne connaît plus le champ : un refus, puis la liste repart sans lui.
  yah.hasOpenings = false
  rewrite(stuck, { cwd: `${at.B}/projet` })
  await tell(); await tell()
  check('un yah plus ancien : la liste repart sans le champ', yah.refusesPut === 1 && !('startup' in published(stuck)), [yah.refusesPut, published(stuck)])
  yah.hasOpenings = true
  await tell(); await tell()
  check('revenu : dit de nouveau', published(stuck).startup === 'screen', published(stuck))

  const back = await start('essai arret', stuck)
  clock.late += 31_000
  await back.registry.writeEntry(back.$); await boss.registry.writeEntry(boss.$)
  clock.late -= 31_000
  await at.pull(boss)
  check('démarrée : ouverte, et plus rien', published(stuck).closedAt === null && !('startup' in published(stuck)), published(stuck))
  await at.close(back)
  aged(300)
  await tell()
  check('refermée, son programme pas encore fini : fermée, sans plus', published(stuck).closedAt !== null && !('startup' in published(stuck)), published(stuck))
  await release(held); await release(tmux)
})

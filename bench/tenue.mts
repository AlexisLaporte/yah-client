// Banc d'une conversation déjà ouverte : le mod ne l'ouvre pas une seconde fois, même si le processus qui la tient
// n'a pas chargé le mod, ni si deux sessions l'ouvrent ensemble ; un processus fini ne la retient pas.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, readJson, run } from './poste.mts'
import { addRole, demand, serve } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', serve)
const opened = (sid: string) => at.opened().filter(line => line.includes(sid)).length
const start = async (role: string) => {
  const sid = randomUUID(), transcript = `${at.B}/transcripts/${sid}.jsonl`
  fs.writeFileSync(transcript, '{}\n')
  const one = await at.session(sid, { role, name: role, transcript })
  await one.registry.writeEntry(one.$)
  return one
}
// Un processus de ce nom, fini dès que son entrée se ferme.
const launch = async (name: string) => {
  const one = spawn('bash', ['-c', 'exec -a "$1" cat', 'sh', name], { stdio: ['pipe', 'ignore', 'ignore'] })
  while (!fs.readFileSync(`/proc/${one.pid}/cmdline`, 'utf8').startsWith(name)) await new Promise(r => setTimeout(r, 10))
  return one
}
const finish = async (one: Awaited<ReturnType<typeof launch>>) => { const gone = new Promise(r => one.once('exit', r)); one.stdin.end(); await gone }
const startOf = (pid: number) => { const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]! }
// Le fichier que Claude Code écrit pour chaque processus, dans son profil.
const processFile = (profile: string, pid: number, sessionId: string, procStart: string) => {
  fs.mkdirSync(`${at.B}/${profile}/sessions`, { recursive: true })
  fs.writeFileSync(`${at.B}/${profile}/sessions/${pid}.json`, JSON.stringify({ pid, sessionId, procStart }))
}
const entry = (sid: string) => readJson(`${at.base}/sessions/${sid}.json`)
const refusal = async (what: Promise<unknown>) => what.then(() => '', (err: any) => String(err.message))

await run(async () => {
  addRole('chief alpha', null)
  for (const role of ['essai un', 'essai deux', 'essai trois', 'essai quatre', 'essai cinq']) addRole(role, 'chief alpha')
  const boss = await start('chief alpha'), second = await start('chief alpha')
  const { reopen } = await import(`${at.B}/processus-1/hooks/open`), other = await import(`${at.B}/processus-2/hooks/open`)

  // Arrêtée au démarrage, le mod pas chargé : inscrite fermée depuis un jour, sans fichier de processus.
  const one = at.closed('essai un', 1)
  let held = await launch(`bash -lic claude --resume ${one}; exec bash`)
  demand('essai un')
  await at.pull(boss)
  await at.wake(boss, 1)
  check('arrêtée avant le chargement du mod : pas rouverte', opened(one) === 0, at.opened())
  check('le journal dit le processus', at.errors().includes(`processus ${held.pid} `) && at.errors().includes('« essai un »'), at.errors())
  const marks = `${at.base}/yah/reveils-fils.json`
  check('la demande n\'est pas marquée réveillée', !fs.existsSync(marks) || !('essai un' in readJson(marks)))
  await finish(held)
  await at.wake(boss, 4)
  check('ce processus fini : rouverte, une fois', opened(one) === 1, at.opened())

  // Le processus ne nomme pas la conversation (choisie dans la liste) : son fichier, dans un autre profil, la dit.
  const two = at.closed('essai deux', 1)
  held = await launch('claude')
  processFile('.claude-autre', held.pid!, two, startOf(held.pid!))
  let said = await refusal(reopen(boss.$, [entry(two)]))
  check('tenue sous un autre profil : refusée, avec son processus', opened(two) === 0 && said.includes(`processus ${held.pid},`), said)
  await finish(held)
  check('processus fini, son fichier resté : rouverte', (await refusal(reopen(boss.$, [entry(two)]))) === '' && opened(two) === 1)

  // Le pid a resservi à un autre programme.
  const three = at.closed('essai trois', 1)
  held = await launch('autre programme')
  processFile('.claude', held.pid!, three, '1')
  check('pid resservi : rouverte', (await refusal(reopen(boss.$, [entry(three)]))) === '' && opened(three) === 1)
  await finish(held)

  // Deux sessions l'ouvrent ensemble.
  const four = at.closed('essai quatre', 1)
  const both = await Promise.all([refusal(reopen(boss.$, [entry(four)])), refusal(other.reopen(second.$, [entry(four)]))])
  check('deux ouvertures simultanées : une seule', opened(four) === 1 && both.filter(text => text.includes('vient d\'être lancée')).length === 1, both)
  said = await refusal(other.reopen(second.$, [entry(four)]))
  check('peu après : encore refusée', opened(four) === 1 && said.includes('vient d\'être lancée'), said)
  clock.late += 95_000
  check('réservation abandonnée : elle expire seule', (await refusal(other.reopen(second.$, [entry(four)]))) === '' && opened(four) === 2)

  // Une réservation coupée en pleine écriture.
  const five = at.closed('essai cinq', 1)
  fs.writeFileSync(`${at.base}/ouvertures/${five}`, '')
  check('réservation vide : ne bloque pas', (await refusal(reopen(boss.$, [entry(five)]))) === '' && opened(five) === 1)
})

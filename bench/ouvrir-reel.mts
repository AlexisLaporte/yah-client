// Banc d'une ouverture demandée, contre un vrai yah : il la donne, la prend une fois, reçoit le code, et admet une
// session arrêtée au démarrage. Lancé par test_bench.py, qui demande à la place de la page : il lit « a-demander ».
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'

clock.isReal = true
const env = process.env, HOME = env.BENCH_HOME!
const calls: string[] = []
const at = poste(HOME, env.MACHINE_HERE!, async (method, path, body, headers) => {
  const answer = await fetch(env.YAH_URL + path, { method, headers: { ...headers, 'Content-Type': 'application/json', Authorization: `Bearer ${env.TOKEN_HERE}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (path.includes('/openings/') || method === 'PUT') calls.push(`${method} ${path.split('/').at(-1)} ${answer.status}`)
  const text = await answer.text()
  return { status: answer.status, body: text ? JSON.parse(text) : undefined }
})
async function ask(role: string): Promise<string> {
  fs.writeFileSync(`${HOME}/a-demander`, role)
  for (let i = 0; i < 200 && !fs.existsSync(`${HOME}/reponse`); i++) await new Promise(r => setTimeout(r, 25))
  const said = fs.readFileSync(`${HOME}/reponse`, 'utf8')
  fs.rmSync(`${HOME}/reponse`)
  return said
}

await run(async () => {
  const sid = randomUUID(), transcript = `${at.B}/transcripts/${sid}.jsonl`
  fs.writeFileSync(transcript, '{}\n')
  const boss = await at.session(sid, { role: 'chief alpha', name: 'chief alpha', transcript })
  await boss.registry.writeEntry(boss.$)
  const good = at.closed('essai dev', 1), bad = at.closed('essai ops', 1), stuck = at.closed('essai nuit', 1)
  const path = `${at.base}/sessions/${bad}.json`
  fs.writeFileSync(path, JSON.stringify({ ...JSON.parse(fs.readFileSync(path, 'utf8')), profile: 'absent' }))
  await at.pull(boss)
  const opened = (one: string) => at.opened().filter(line => line.includes(one)).length

  check('yah accepte la demande', (await ask('essai dev')) === 'ok')
  await at.pull(boss); await at.wake(boss, 1)
  check('prise et ouverte', opened(good) === 1 && calls.includes('POST take 200') && !calls.some(line => line.includes('refuse')), [calls, at.errors()])
  check('yah la dit prise', (await ask('essai dev')).includes('déjà demandée'))
  check('une seconde demande, pour un compte absent', (await ask('essai ops')) === 'ok')
  await at.pull(boss); await at.wake(boss, 2)
  check('le code est reçu, une fois', !opened(bad) && calls.filter(line => line.includes('refuse')).join() === 'POST refuse 204', [calls, at.errors()])

  fs.writeFileSync(`${at.B}/bin/ps`, '#!/bin/sh\n/usr/bin/ps "$@" | awk \'{ $1 += 90 } 1\'\n', { mode: 0o755 })
  const held = spawn('bash', ['-c', `exec -a 'claude --resume ${stuck}' sleep 60`], { stdio: 'ignore' })
  calls.length = 0
  clock.late += 11_000
  await at.pull(boss)
  check('la liste, avec sa session arrêtée, est admise', calls.includes('PUT sessions 200') && !calls.some(line => line === 'PUT sessions 422'), calls)
  check('yah refuse alors de l\'ouvrir, et dit pourquoi', (await ask('essai nuit')).includes('attend une réponse à son écran'))
  held.kill()
})

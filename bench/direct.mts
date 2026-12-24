// Banc du signe de l'écran en direct : la session regardée le montre, puis le dit au programme du direct (live/), qui
// n'envoie rien avant ; plus regardée, elle retire l'un et l'autre.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'
import { addRole, serve } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', serve)
const note = (sids: string[], late = 0) => fs.writeFileSync(`${at.base}/yah/regardees-direct.json`, JSON.stringify({ at: Date.now() + clock.late - late, sids }))
const seen = (sid: string) => `${at.base}/yah/regardees-vues/${sid}`

await run(async () => {
  addRole('essai dev', null)
  const one = await at.session(randomUUID(), { role: 'essai dev', name: 'essai dev' }), two = await at.session(randomUUID(), {})
  const status = await Promise.all([1, 2].map(n => import(`${at.B}/processus-${n}/hooks/status`)))
  const state = await Promise.all([1, 2].map(n => import(`${at.B}/processus-${n}/hooks/state`)))
  const beat = async () => { await status[0].showStatus(one.$); await status[1].showStatus(two.$) }
  const sign = (n: number) => String(state[n].L.status.watched ?? '')

  await beat()
  check('personne ne regarde : ni signe, ni réponse', !sign(0) && !fs.existsSync(seen(one.S.sid)))
  note([one.S.sid])
  await beat()
  check('regardée : le signe, et la réponse à l\'instant', sign(0).startsWith('écran regardé') && Math.abs(Number(fs.readFileSync(seen(one.S.sid), 'utf8')) - Date.now()) < 2000, sign(0))
  check('une autre session : ni l\'un ni l\'autre', !sign(1) && !fs.existsSync(seen(two.S.sid)))
  clock.late += 5000
  note([one.S.sid])
  await beat()
  check('toujours regardée : la réponse est redite', Number(fs.readFileSync(seen(one.S.sid), 'utf8')) > Date.now() + 4000)
  note([one.S.sid], 16_000)
  await beat()
  check('programme arrêté, sa note vieillit : tout s\'en va', !sign(0) && !fs.existsSync(seen(one.S.sid)))
  note([one.S.sid])
  await beat()
  note([])
  await beat()
  check('plus regardée : tout s\'en va', !sign(0) && !fs.existsSync(seen(one.S.sid)))
})

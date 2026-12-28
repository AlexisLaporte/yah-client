// Banc du signe du direct, l'écran et la conversation : la session regardée le montre, puis le dit au programme du
// direct (live/), qui n'envoie rien avant ; plus regardée, elle retire l'un et l'autre.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'
import { addRole, serve } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', serve)
const note = (sids: string[], late = 0, talks: string[] = []) => fs.writeFileSync(`${at.base}/yah/regardees-direct.json`, JSON.stringify({ at: Date.now() + clock.late - late, sids, talks }))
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

  const talk = seen(`${one.S.sid}.talk`)
  note([], 0, [one.S.sid])
  await beat()
  check('conversation regardée : son signe, sa réponse, et pas celle de l\'écran', sign(0).startsWith('conversation regardée') && fs.existsSync(talk) && !fs.existsSync(seen(one.S.sid)), sign(0))
  note([one.S.sid], 0, [one.S.sid])
  await beat()
  check('les deux : un signe, deux réponses', sign(0).startsWith('écran et conversation regardés') && fs.existsSync(talk) && fs.existsSync(seen(one.S.sid)), sign(0))
  note([one.S.sid])
  await beat()
  check('la conversation seule s\'arrête : sa réponse s\'en va', sign(0).startsWith('écran regardé') && !fs.existsSync(talk) && fs.existsSync(seen(one.S.sid)), sign(0))
  note([])
  await status[0].signWatched(one.$)
  check('entre deux battements : le signe suit la note', !sign(0) && !fs.existsSync(seen(one.S.sid)), sign(0))
  note([], 0, [one.S.sid])
  await status[0].signWatched(one.$)
  check('regardée entre deux battements : le signe et la réponse aussitôt', sign(0).startsWith('conversation regardée') && fs.existsSync(talk), sign(0))
  const reads = one.$.fs.read
  one.$.fs.read = () => { throw new Error('relu') }
  await status[0].signWatched(one.$)
  one.$.fs.read = reads
  note([])
  await beat()
  check('plus rien de regardé : ni signe ni réponse', !sign(0) && !fs.existsSync(talk) && !fs.existsSync(seen(one.S.sid)))
})

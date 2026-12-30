// Banc des organisations : chaque inscription dit la sienne, et la publication, le réveil, l'archivage et la recherche
// de doublons ne prennent que celles de la nôtre. La machine n'a qu'une connexion : rien d'autre ne change, et aucun
// fichier de plus ne s'écrit. Le yah d'ici est simulé.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, poste, readJson, run } from './poste.mts'
import { addRole, demand, serve, threads } from './yah-simule.mts'

const at = poste(process.env.BENCH_HOME! + '/ici', 'ici', serve)
const ONE = '11111111-1111-4111-8111-111111111111', TWO = '22222222-2222-4222-8222-222222222222'
const prefs = async (one: any, organisationId: string | undefined) => {
  const path = `${at.base}/yah/reglages.json`
  organisationId === undefined ? fs.rmSync(path, { force: true }) : fs.writeFileSync(path, JSON.stringify({ source: 'http://127.0.0.1:9|ici', restMinutes: 10, organisation: 'essai un', organisationId }))
  await one.yah.yahState(one.$)
}
const file = (sid: string) => `${at.base}/sessions/${sid}.json`
const mark = (sid: string, fields: object) => fs.writeFileSync(file(sid), JSON.stringify({ ...readJson(file(sid)), ...fields }))

await run(async () => {
  addRole('chief alpha', null); addRole('essai dev', 'chief alpha'); addRole('essai doc', 'chief alpha')
  const sid = randomUUID(), transcript = `${at.B}/transcripts/${sid}.jsonl`
  fs.writeFileSync(transcript, '{}\n')
  const boss = await at.session(sid, { role: 'chief alpha', name: 'chief alpha', transcript })
  await boss.registry.writeEntry(boss.$)
  const dev = at.closed('essai dev', 1), old = at.closed('essai doc', 9)
  await at.pull(boss)
  const published = async () => (await boss.yah.snapshotOf(boss.$, Date.now())).sessions.map((one: any) => one.sid).sort()
  const listed = async () => (await boss.registry.registryEntries(boss.$, true)).map((one: any) => one.entry.sid).sort()

  // ---------- Une seule organisation : avant et après la même chose ----------
  const before = { published: await published(), listed: await listed() }
  await prefs(boss, ONE)
  check('organisation connue, inscriptions sans organisation : les mêmes publiées', JSON.stringify(await published()) === JSON.stringify(before.published), [before.published, await published()])
  await boss.registry.writeEntry(boss.$); boss.S.cwd = at.B; await boss.registry.writeEntry(boss.$)
  check('l\'inscription dit son organisation', readJson(file(sid)).orgId === ONE && !('org' in readJson(file(sid))), readJson(file(sid)))
  mark(dev, { orgId: ONE }); mark(old, { org: 'essai ancien' })
  check('inscriptions de la nôtre, sans organisation, ou qui n\'en disent que le nom : les mêmes rendues', JSON.stringify(await listed()) === JSON.stringify(before.listed), [before.listed, await listed()])

  // ---------- Deux organisations, le même nom de rôle, le même numéro de demande ----------
  const other = at.closed('essai dev', 0), otherOld = at.closed('essai doc', 30)
  mark(other, { orgId: TWO }); mark(otherOld, { orgId: TWO })
  check('publication : rien de l\'autre organisation', !(await published()).includes(other), await published())
  check('archivage : la dernière session du rôle reste dans chaque organisation', fs.existsSync(file(old)) && fs.existsSync(file(otherOld)), [fs.existsSync(file(old)), fs.existsSync(file(otherOld))])
  const open = at.closed('essai dev', 0)
  fs.writeFileSync(file(open), JSON.stringify({ ...readJson(file(open)), orgId: TWO, closedAt: undefined, at: Date.now(), pid: process.pid }))
  check('doublons : un rôle ouvert dans l\'autre organisation n\'en est pas un', !(await boss.twins.twinOf(boss.$, 'essai dev', true)))
  demand('essai dev')
  await at.pull(boss)
  await at.wake(boss, 2)
  const opened = at.opened().join('\n')
  check('réveil : la session de notre organisation, pas la plus récente de l\'autre', opened.includes(dev) && !opened.includes(other) && !opened.includes(open), [threads.length, opened])

  // ---------- La relève d'une autre source ----------
  const path = `${at.base}/yah/releve.json`, releve = readJson(path)
  check('relève de notre source : lue', !!(await boss.store.readReleve(boss.$)))
  fs.writeFileSync(path, JSON.stringify({ ...releve, source: 'http://ailleurs|ici' }))
  fs.utimesSync(path, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
  check('relève d\'une autre source : pas lue', !(await boss.store.readReleve(boss.$)))

  // ---------- Rien de plus sur le poste ----------
  check('une seule connexion : aucun dossier d\'organisation, et la conversation n\'a rien à choisir', !fs.existsSync(`${at.base}/yah/organisations`) && !at.asked.some(text => text.includes('organisation')), at.asked)
})

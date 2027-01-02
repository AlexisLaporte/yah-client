// Banc d'une machine à une seule connexion : ce qu'elle demande à yah, les fichiers qu'elle écrit, les réveils et les
// textes injectés, comparés à ce que faisait la version qui ne connaissait pas la seconde (attendu, relevé sur la 0.110.0).
// Le yah d'ici est simulé. Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, readJson, run } from './poste.mts'
import { addRole, demand, serve, texts, next } from './yah-simule.mts'

const names = new Map<string, string>()
const calls: string[] = []
const ID = '11111111-1111-4111-8111-111111111111'
// Avec ou sans l'identifiant que rend un yah récent : le reste est le même.
const has = { id: false }
const at = poste(process.env.BENCH_HOME! + '/ici', 'ici', (method, path, body, headers) => {
  const marks = [headers['Yah-Role'] && 'rôle', headers['Yah-Session'] && 'session', headers['Yah-Channel']].filter(Boolean).join('+')
  calls.push(`${method} ${path.replace(/since=\d+/, 'since')}${marks ? ` [${marks}]` : ''}${body?.sessions ? ` ${body.sessions.map((one: any) => `${names.get(one.sid)}:${one.closedAt == null ? 'ouverte' : 'fermée'}`).sort().join(',')}` : ''}`)
  if (path === '/preferences') return { status: 200, body: { rules: { restMinutes: 10 }, organisation: 'essai un', ...(has.id ? { organisationId: ID } : {}) } }
  return serve(method, path, body)
})
const files = () => (fs.readdirSync(at.base, { recursive: true }) as string[]).filter(one => fs.statSync(`${at.base}/${one}`).isFile())
  .map(one => one.replace(/[0-9a-f-]{36}/g, sid => names.get(sid) ?? 'neuve')).sort()
const isSame = (label: string, got: unknown, wanted: unknown) => check(label, JSON.stringify(got) === JSON.stringify(wanted), got)
const PULLED = ['GET /sessions?since', 'GET /machines/ici/openings', 'GET /machines/ici/closings', 'GET /delivery', 'GET /threads?since&limit=100', 'GET /texts?since&limit=100', 'GET /actors?since', 'GET /projects?since', 'GET /reservations']

await run(async () => {
  addRole('chief alpha', null); addRole('essai dev', 'chief alpha'); addRole('essai doc', 'chief alpha')
  texts.push({ kind: 'brief', group: 'essai', version: 2, body: '# essai\n\nLe brief.\n\n## essai dev\nPour lui seul.\n', author: {}, at: 1, seq: next() })
  const sid = randomUUID(), transcript = `${at.B}/transcripts/${sid}.jsonl`
  names.set(sid, 'chief')
  fs.writeFileSync(transcript, '{}\n')
  const boss = await at.session(sid, { role: 'chief alpha', name: 'chief alpha', transcript })
  await boss.registry.writeEntry(boss.$)
  const dev = at.closed('essai dev', 1), doc = at.closed('essai doc', 3), older = at.closed('essai doc', 4, false)
  names.set(dev, 'dev'); names.set(doc, 'doc'); names.set(older, 'doc-avant')

  for (const id of [false, true]) {
    const label = id ? 'avec identifiant' : 'sans identifiant'
    has.id = id
    calls.length = 0
    if (id) clock.late += 5 * 60_000
    await boss.registry.writeEntry(boss.$)
    // pull avance l'heure : son dernier battement reste récent.
    const path = `${at.base}/sessions/${sid}.json`
    fs.writeFileSync(path, JSON.stringify({ ...readJson(path), at: Date.now() + clock.late + 31_000 }))
    await at.pull(boss)
    isSame(`${label} : les mêmes demandes à yah, dans le même ordre`, calls, ['PUT /machines/ici/sessions [rôle+session] chief:ouverte,dev:fermée,doc:fermée', ...PULLED, 'GET /preferences'])
  }
  await boss.roles.refreshFiche(boss.$); await boss.directory.refreshDirectory(boss.$)
  isSame('la fiche injectée', boss.roles.ficheText().split(boss.G.team)[0], '# Fiche de ton rôle « chief alpha »\n(version 1 de yah ; elle vit dans yah, pas dans un fichier : tu la changes par l\'outil role, edit ou write « chief alpha » ; « chief alpha » est l\'identifiant par lequel les autres sessions t\'écrivent ; garde ce rôle, même après un résumé de contexte)\n\n# chief alpha\nRôle : tu tiens chief alpha.')
  check('aucun texte injecté ne parle d\'organisation', !/organisation/i.test(boss.roles.ficheText() + (boss.G.directory?.text ?? '')) && !!boss.G.directory?.text, boss.G.directory?.text)
  demand('essai dev'); demand('essai doc')
  await at.pull(boss); await at.wake(boss, 4)
  isSame('réveils : chaque rôle une fois, sa dernière session', at.opened().map(line => [dev, doc, older].filter(one => line.includes(one)).map(one => names.get(one))), [['dev'], ['doc']])
  const role = await boss.load('departs'); await role.noteDeparture(boss.$, 'essai doc')
  await boss.tasks.writeTasks(boss.$, boss.tasks.emptyList())
  isSame('les mêmes fichiers, aux mêmes places', files(), ['departs/essai%20doc.json', 'ouvertures/dev', 'ouvertures/doc', 'reveils/dev', 'reveils/doc', 'sessions-archive/.dernieres-reprises', 'sessions-archive/doc-avant.json', 'sessions/chief.json', 'sessions/dev.json', 'sessions/doc.json', 'tasks/role-chief%20alpha.json',
    'wake-at', 'yah/adopted.json', 'yah/fils.json', 'yah/leader.json', 'yah/reglages.json', 'yah/releve.json', 'yah/remise.json', 'yah/reservations.json', 'yah/reveils-attente.json', 'yah/reveils-fils.json', 'yah/sessions.json'])
  isSame('journal vide, aucune question, aucun message', [at.errors(), at.asked, at.toasts], ['', [], []])
})

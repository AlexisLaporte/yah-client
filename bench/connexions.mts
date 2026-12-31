// Banc d'une machine reliée à deux organisations, contre deux vrais yah : « atelier », la première connexion, et
// « jardin », la seconde. Mêmes noms de rôle, mêmes numéros de demande ; rien ne passe de l'une à l'autre.
// Lancé par test_bench.py : BENCH_HOME, BENCH_MOD, et pour chacune son adresse, sa base, son identifiant, la
// machine et son jeton ; PSQL.
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { URL_SECOND, check, clock, poste, readJson, run } from './poste.mts'

clock.isReal = true
const env = process.env, HOME = env.BENCH_HOME! + '/ici'
type Place = 'ONE' | 'TWO'
type Call = { place: Place; method: string; path: string; headers: Record<string, string>; body: any; status: number }
const calls: Call[] = []
// Une organisation muette, ou qui ne dit pas laquelle elle est.
const cut = { ONE: '', TWO: '' } as Record<Place, '' | 'mute' | 'anonymous'>
const ORG = { ONE: env.ORG_ONE!, TWO: env.ORG_TWO! }, MACHINE = { ONE: env.MACHINE_ONE!, TWO: env.MACHINE_TWO! }, TOKEN = { ONE: env.TOKEN_ONE!, TWO: env.TOKEN_TWO! }

async function send(place: Place, method: string, path: string, body?: any, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const answer = await fetch(env[`URL_${place}`] + path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await answer.text()
  return { status: answer.status, body: text ? JSON.parse(text) : undefined }
}
const relay = (place: Place) => async (method: string, path: string, body: any, headers: Record<string, string>) => {
  if (cut[place] === 'mute') throw new Error('connect ECONNREFUSED')
  const answer = await send(place, method, path, body, headers)
  if (cut[place] === 'anonymous' && path === '/preferences') delete answer.body.organisationId
  calls.push({ place, method, path, headers, body, status: answer.status })
  return answer
}
const at = poste(HOME, MACHINE.ONE, relay('ONE'), relay('TWO'))
const clients = { ONE: `${HOME}/.config/yah/client.json`, TWO: `${HOME}/.config/yah/client-2.json` }
fs.writeFileSync(clients.ONE, JSON.stringify({ ...readJson(clients.ONE), token: TOKEN.ONE }), { mode: 0o600 })
const connect = (more: object = {}) => fs.writeFileSync(clients.TWO, JSON.stringify({ url: URL_SECOND, machine: MACHINE.TWO, token: TOKEN.TWO, workspaceRoot: HOME, organisation: ORG.TWO, ...more }), { mode: 0o600 })
const dirTwo = `${at.base}/yah/organisations/${ORG.TWO}`

// Ce que dit chaque yah, demandé à côté du mod.
const asMachine = (place: Place, role?: string) => ({ Authorization: `Bearer ${TOKEN[place]}`, ...(role ? { 'Yah-Role': encodeURIComponent(role), 'Yah-Session': randomUUID() } : {}) })
const published = async (place: Place): Promise<string[]> => {
  const { body } = await send(place, 'GET', '/sessions?since=0', undefined, asMachine(place))
  return (body?.machines ?? []).flatMap((one: any) => one.sessions.map((session: any) => session.sid)).sort()
}
const demand = async (place: Place, to: string, subject: string): Promise<number> => (await send(place, 'POST', '/threads', { kind: 'demande', to: { actor: to }, subject, text: `Texte de ${subject}` }, { ...asMachine(place, 'chief alpha'), 'Idempotency-Key': randomUUID() })).body.id
// Les deux compteurs au même point, plus loin que tout ce qui est écrit : la demande suivante a le même numéro des deux côtés.
let mile = 1000
function align() {
  mile += 1000
  for (const place of ['ONE', 'TWO']) {
    const done = spawnSync(env.PSQL!, [env[`BASE_${place}`]!, '-qc', `ALTER SEQUENCE yah_seq RESTART ${mile}`], { encoding: 'utf8' })
    if (done.status !== 0) throw new Error(`compteur de ${place} : ${done.stderr}`)
  }
}
const mark = (sid: string, fields: object) => { const path = `${at.base}/sessions/${sid}.json`; fs.writeFileSync(path, JSON.stringify({ ...readJson(path), ...fields })) }
const entryOf = (sid: string) => readJson(`${at.base}/sessions/${sid}.json`)
const tree = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => `${one.parentPath}/${one.name}`.slice(dir.length + 1)).sort()
const since = (count: number, place: Place) => calls.slice(count).filter(one => one.place === place)

// Une session qui démarre comme une vraie : ses connexions d'abord, puis ce que le registre sait d'elle.
async function start(sid: string = randomUUID(), content = '{}\n') {
  const transcript = `${at.B}/transcripts/${sid}.jsonl`
  if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, content)
  const one = await at.session(sid)
  one.S.isStarted = false
  one.S.org = undefined
  await (await one.load('connexions')).prepareConnections(one.$)
  await one.identity.loadIdentity(one.$, sid, transcript)
  one.S.isStarted = true
  await one.roles.refreshFiche(one.$)
  return one
}
type One = Awaited<ReturnType<typeof start>>
// Un battement réseau entier : la relève des deux connexions, jusqu'à ce que le verrou soit rendu.
async function beat(one: One) {
  // Un vrai yah refuse une heure à venir : ce qui est dû l'est par les signaux de relève, et par l'heure du module.
  const { FIRST, connections } = await one.load('connexions')
  for (const each of new Set([FIRST, ...connections()]) as Set<any>) Object.assign(each.cycle, { pulledAt: 0, preferencesAt: 0, retryAt: 0, published: { sig: '', at: 0 } })
  await one.yah.yahState(one.$)
  await one.yah.yahBeat(one.$, Date.now() + clock.late)
  await new Promise(r => setTimeout(r, 30))
  for (let i = 0; i < 300 && fs.existsSync(`${at.base}/yah/lock`); i++) await new Promise(r => setTimeout(r, 20))
  await new Promise(r => setTimeout(r, 60))
}
// Le bail passe à une autre session.
const release = () => fs.rmSync(`${at.base}/yah/leader.json`, { force: true })

await run(async () => {
  // ---------- Une seule connexion ----------
  const bossSid = randomUUID()
  fs.writeFileSync(`${at.base}/sessions/${bossSid}.json`, JSON.stringify({ sid: bossSid, role: 'chief alpha', name: 'chief alpha', cwd: at.B, profile: 'claude', transcript: '', busy: false, at: 1, pid: process.pid }))
  const boss = await start(bossSid)
  boss.S.name = 'chief alpha'
  await boss.registry.writeEntry(boss.$)
  const devOne = at.closed('essai dev', 1)
  await beat(boss)
  await boss.registry.writeEntry(boss.$)
  check('seule : tout est publié à la première', (await published('ONE')).join() === [bossSid, devOne].sort().join(), await published('ONE'))
  check('seule : rien d\'une seconde sur le poste', !tree(at.base).some(path => path.includes('organisations')), tree(at.base))
  check('seule : l\'inscription dit l\'identifiant de l\'organisation, quand le serveur l\'a dit', (await boss.yah.yahState(boss.$), await boss.registry.writeEntry(boss.$), entryOf(bossSid).orgId === ORG.ONE), entryOf(bossSid))

  // ---------- La seconde arrive ----------
  const devTwo = at.closed('essai dev', 2), foreign = at.closed('essai dev', 0)
  mark(devTwo, { orgId: ORG.TWO }); mark(foreign, { orgId: randomUUID() })
  const kept = Object.fromEntries(tree(`${at.base}/yah`).map(path => [path, 1]))
  connect()
  let from = calls.length
  await beat(boss)
  check('d\'abord, la seconde ne fait que dire qui elle est', since(from, 'TWO').map(one => one.path).join() === '/preferences', since(from, 'TWO').map(one => one.path))
  fs.mkdirSync(dirTwo, { recursive: true }); fs.writeFileSync(`${dirTwo}/adopted.json`, JSON.stringify({ groups: ['essai'] }))
  from = calls.length
  await beat(boss)
  check('publication : à chacune les siennes, sans celles d\'une organisation inconnue ici', (await published('ONE')).join() === [bossSid, devOne].sort().join() && (await published('TWO')).join() === devTwo, [await published('ONE'), await published('TWO')])
  check('à chacune son jeton', calls.every(one => one.headers.Authorization === `Bearer ${TOKEN[one.place]}`))
  check('la session du bail ne se nomme pas à l\'autre organisation', since(0, 'TWO').every(one => !one.headers['Yah-Role'] && !one.headers['Yah-Session']))
  check('l\'état de la première reste où il était', Object.keys(kept).every(path => fs.existsSync(`${at.base}/yah/${path}`)) && fs.existsSync(`${dirTwo}/fils.json`) && fs.existsSync(`${dirTwo}/releve.json`), tree(`${at.base}/yah`))

  // ---------- Le même numéro, le même rôle ----------
  align()
  const two = await demand('TWO', 'essai dev', 'tailler la haie'), one = await demand('ONE', 'essai dev', 'raboter la porte')
  check('les deux demandes ont le même numéro', one === two, [one, two])
  await beat(boss); await at.wake(boss, 1)
  check('réveil : la plus ancienne d\'abord, ici la seconde, sans qu\'aucune de ses sessions soit ouverte', at.opened().length === 1 && at.opened()[0]!.includes(devTwo), [at.opened(), at.errors()])
  await at.wake(boss, 3)
  check('réveil : puis celle de la première, chacune une fois', at.opened().length === 2 && at.opened()[1]!.includes(devOne), [at.opened(), at.errors()])
  check('chaque organisation a sa mémoire des réveils', !!readJson(`${at.base}/yah/reveils-fils.json`)['essai dev'] && !!readJson(`${dirTwo}/reveils-fils.json`)['essai dev'])

  const dev1 = await start(devOne), dev2 = await start(devTwo)
  check('rouvertes : chacune son organisation, sa fiche et son nom de machine', dev1.S.fiche?.text.includes('atelier') && dev2.S.fiche?.text.includes('jardin') && dev1.S.machine === MACHINE.ONE && dev2.S.machine === MACHINE.TWO, [dev1.S.fiche?.text, dev2.S.fiche?.text, dev1.S.machine, dev2.S.machine])
  await dev1.registry.writeEntry(dev1.$); await dev2.registry.writeEntry(dev2.$)
  check('le même rôle ouvert dans l\'autre organisation n\'est pas un doublon', !(await dev1.twins.twinOf(dev1.$, 'essai dev', true)) && !(await dev2.twins.twinOf(dev2.$, 'essai dev', true)))
  const subjects = async (who: One) => (await who.yah.threadHeaders(who.$)).map((head: any) => head.subject).join()
  check('chacune voit sa demande', (await subjects(dev1)) === 'raboter la porte' && (await subjects(dev2)) === 'tailler la haie', [await subjects(dev1), await subjects(dev2)])
  const outils1 = await dev1.load('outils'), outils2 = await dev2.load('outils')
  await outils1.startTools(dev1.$, async () => undefined); await outils2.startTools(dev2.$, async () => undefined)
  for (let i = 0; i < 100 && !(outils1.hasTools() && outils2.hasTools()); i++) await new Promise(r => setTimeout(r, 20))
  from = calls.length
  const read2 = await outils2.toolCall(dev2.$, 'send', { action: 'read', id: two })
  check('lire ce numéro : la demande de son organisation', JSON.stringify(read2).includes('tailler la haie') && !JSON.stringify(read2).includes('raboter') && !since(from, 'ONE').length, read2)
  const line1 = await (await dev1.load('fils')).newsLine(dev1.$, 'opening', Date.now() + 60_000), said2 = await dev2.yah.threadPage(dev2.$, two), said1 = await dev1.yah.threadPage(dev1.$, one)
  check('lue dans l\'une, elle reste à lire dans l\'autre', !!line1?.text.includes('raboter la porte'), line1)
  check('l\'adresse d\'une demande de la seconde nomme son organisation', said1 === 'https://yah.test/boite/' + one && said2 === 'https://yah.test/o/jardin/boite/' + two, [said1, said2])

  // ---------- Le bail tenu par une session de la seconde ----------
  release()
  from = calls.length
  await beat(dev2)
  check('bail à la seconde : les deux sont publiées, chacune sous son nom de machine', [['ONE', MACHINE.ONE], ['TWO', MACHINE.TWO]].every(([place, machine]) => since(from, place as Place).some(call => call.method === 'PUT' && call.path === `/machines/${machine}/sessions` && call.status === 200)), calls.slice(from).map(call => `${call.place} ${call.method} ${call.path} ${call.status}`))
  check('bail à la seconde : son rôle ne passe pas à la première', since(from, 'ONE').every(call => !call.headers['Yah-Role'] && !call.headers['Yah-Session']))

  // ---------- Une conversation neuve ----------
  const fresh = await start()
  await fresh.registry.writeEntry(fresh.$)
  check('neuve : de la première, comme avec une seule', fresh.S.org === ORG.ONE && entryOf(fresh.S.sid).orgId === ORG.ONE && (await fresh.cards.roles(fresh.$)).length > 0, entryOf(fresh.S.sid))
  await beat(dev2)
  check('neuve : publiée à la première seulement', (await published('ONE')).includes(fresh.S.sid) && !(await published('TWO')).includes(fresh.S.sid))
  const outils = await fresh.load('outils')
  await outils.startTools(fresh.$, async () => undefined)
  for (let i = 0; i < 100 && !outils.hasTools(); i++) await new Promise(r => setTimeout(r, 20))
  const questions = () => at.asked.filter(text => text.includes('deux organisations')).length
  from = calls.length
  await outils.toolCall(fresh.$, 'send', { kind: 'info', to: 'essai ops', subject: 'essai', message: 'essai' })
  check('neuve : un envoi part à la première, sans question', !questions() && calls.slice(from).some(call => call.place === 'ONE' && call.path === '/tools/send') && !since(from, 'TWO').some(call => call.method === 'POST'), calls.slice(from).map(call => `${call.place} ${call.path}`))

  // ---------- Au premier rôle : les deux côtés, on demande ----------
  let offered: string[] = []
  at.seen.answer = (text, options) => { if (text.includes('deux organisations')) offered = options; return 'Annuler' }
  const cancelled = await outils.toolCall(fresh.$, 'role', { name: 'essai ops' })
  check('nom présent des deux côtés : la question, et rien sans réponse', 'deny' in cancelled && offered.join() === 'atelier,jardin,Annuler' && !fresh.S.role && fresh.S.org === ORG.ONE, [offered, cancelled])
  at.seen.answer = text => text.includes('deux organisations') ? 'jardin' : 'Annuler'
  const taken = await outils.toolCall(fresh.$, 'role', { name: 'essai ops' })
  check('choisie : le rôle, sa fiche et l\'inscription sont de la seconde', fresh.S.role === 'essai ops' && fresh.S.fiche?.text.includes('jardin') && entryOf(fresh.S.sid).orgId === ORG.TWO && fresh.S.hasLeftOrg === true, [taken, entryOf(fresh.S.sid)])
  const count = questions()
  await outils.toolCall(fresh.$, 'role', { name: 'essai dev' })
  check('avec un rôle, elle ne change plus d\'organisation', questions() === count && fresh.S.org === ORG.TWO, [fresh.S.org, at.asked.slice(-2)])

  // ---------- Au premier rôle : un nom qui n'existe que dans la seconde ----------
  const made = await send('TWO', 'POST', '/tools/role', { arguments: { write: 'essai serre', group: '_', text: 'Tu tiens la serre du jardin.' } }, { ...asMachine('TWO', 'essai dev'), 'Yah-Session': randomUUID(), 'Idempotency-Key': randomUUID() })
  release(); await beat(boss)
  const lone = await start()
  const loneOutils = await lone.load('outils')
  await loneOutils.startTools(lone.$, async () => undefined)
  for (let i = 0; i < 100 && !loneOutils.hasTools(); i++) await new Promise(r => setTimeout(r, 20))
  const before = questions()
  const alone = await loneOutils.toolCall(lone.$, 'role', { name: 'essai serre' })
  check('nom de la seconde seule : elle y passe sans question', questions() === before && lone.S.org === ORG.TWO && lone.S.role === 'essai serre' && entryOf(lone.S.sid).orgId === ORG.TWO, [made.status, alone, lone.S.org])
  release(); await beat(dev2)

  // Un rôle transverse du même nom des deux côtés.
  for (const place of ['ONE', 'TWO'] as Place[]) await send(place, 'POST', '/tools/role', { arguments: { write: 'essai puits', group: '_', text: 'Tu tiens le puits.' } }, { ...asMachine(place, 'essai dev'), 'Yah-Session': randomUUID(), 'Idempotency-Key': randomUUID() })
  release(); await beat(boss)
  const both = await start()
  const bothOutils = await both.load('outils')
  await bothOutils.startTools(both.$, async () => undefined)
  for (let i = 0; i < 100 && !bothOutils.hasTools(); i++) await new Promise(r => setTimeout(r, 20))
  const had = questions()
  const answered = await bothOutils.toolCall(both.$, 'role', { name: 'essai puits' })
  const { connections, FIRST } = await both.load('connexions'), cards = await both.load('cards')
  const seen = []; for (const one of connections()) seen.push([one.isFirst, one.org, (await cards.roles(both.$, one)).map((r: any) => r.name)])
  check('transverse des deux côtés : la question', questions() === had + 1, [answered, both.S.org, seen])
  release(); await beat(dev2)

  // ---------- Une branche ----------
  const branch = await start(randomUUID(), `{"forkedFrom":{"sessionId":"${devTwo}"},"parentUuid":null}\n`)
  check('branche : l\'organisation et le rôle de son origine', branch.S.org === ORG.TWO && branch.S.role === 'essai dev', [branch.S.org, branch.S.role])
  const bare = randomUUID()
  fs.writeFileSync(`${at.base}/sessions/${bare}.json`, JSON.stringify({ sid: bare, orgId: ORG.TWO, name: 'essai', cwd: at.B, profile: 'claude', transcript: '', busy: false, closedAt: 1, at: 1 }))
  const child = await start(randomUUID(), `{"forkedFrom":{"sessionId":"${bare}"},"parentUuid":null}\n`)
  check('branche d\'une conversation sans rôle : son organisation quand même', child.S.org === ORG.TWO && !child.S.role, child.S.org)

  // ---------- Une branche sans message encore ----------
  const early = await start(devTwo), unwritten = randomUUID(), path = `${at.B}/transcripts/${unwritten}.jsonl`
  early.$.session.info = async () => ({ transcriptPath: path })
  release(); await beat(boss)
  await early.identity.adoptSession(early.$, unwritten)
  await early.registry.writeEntry(early.$)
  release(); await beat(early)
  check('branche sans message : de l\'organisation qu\'elle quitte, rien d\'elle chez la première', early.S.org === ORG.TWO && entryOf(unwritten).orgId === ORG.TWO && !(await published('ONE')).includes(unwritten), [early.S.org, entryOf(unwritten)])
  fs.writeFileSync(path, '{"parentUuid":null}\n')
  await early.identity.retryForkRole(early.$)
  check('pas une branche finalement : sans rôle, de la première', early.S.org === ORG.ONE && !early.S.role, [early.S.org, early.S.role])
  release(); await beat(dev2)

  // ---------- Une organisation pas encore lue : aucun rôle pris ----------
  const releve = `${dirTwo}/releve.json`, saved = fs.readFileSync(releve, 'utf8')
  fs.rmSync(releve)
  const soon = await start()
  const soonOutils = await soon.load('outils')
  await soonOutils.startTools(soon.$, async () => undefined)
  for (let i = 0; i < 100 && !soonOutils.hasTools(); i++) await new Promise(r => setTimeout(r, 20))
  const waited = await soonOutils.toolCall(soon.$, 'role', { name: 'essai puits' })
  check('seconde pas encore lue : refus, et rien n\'est pris', 'deny' in waited && JSON.stringify(waited).includes('pas encore lue') && !soon.S.role && soon.S.org === ORG.ONE, [waited, soon.S.org])
  fs.writeFileSync(releve, saved)

  // ---------- Une réponse gardée ne part que vers la sienne ----------
  const vues = await dev2.load('vues')
  const question = async (who: One, place: Place) => {
    const { body } = await send(place, 'POST', '/threads', { kind: 'demande', to: { actor: 'personne' }, subject: `question ${place}`, text: 'Laquelle ?', options: ['La une', 'La deux'] }, { ...asMachine(place, 'essai dev'), 'Yah-Session': who.S.sid, 'Idempotency-Key': randomUUID() })
    return body.id
  }
  align()
  const asked1 = await question(dev1, 'ONE'), asked2 = await question(dev2, 'TWO')
  await beat(dev2)
  await vues.fetchBandBodies(dev2.$)
  cut.TWO = 'mute'
  await vues.bandAct(dev2.$, asked2, 'La une')
  await dev2.tasks.refreshTasks(dev2.$)
  const state = dev2.$.state
  check('yah muet : la réponse est gardée', asked1 === asked2 && JSON.stringify([...state.values()]).includes('"gesture":"choice"') && tree(`${dirTwo}/file`).length === 1, [asked1, asked2, tree(dirTwo)])
  dev2.$.session.info = async () => ({ transcriptPath: `${at.B}/transcripts/${devOne}.jsonl` })
  from = calls.length
  await dev2.identity.adoptSession(dev2.$, devOne)
  check('/resume vers la première : son organisation, sa fiche, sa machine', dev2.S.org === ORG.ONE && dev2.S.fiche?.text.includes('atelier') && dev2.S.machine === MACHINE.ONE, [dev2.S.org, dev2.S.fiche?.text, dev2.S.machine])
  check('/resume : ce que l\'autre avait annoncé et lu s\'oublie', !JSON.stringify([...state.entries()].filter(([name]) => !/pendingBand/.test(JSON.stringify(name)))).includes(`"${two}"`) && dev2.S.hasLeftOrg === true, [...state.entries()])
  vues.replayBand(dev2.$, Date.now() + 60_000)
  await new Promise(r => setTimeout(r, 200))
  await vues.fetchBandBodies(dev2.$)
  const band = (await vues.screenOf(dev2.$))!.band.find((shown: any) => shown.id === asked1)
  check('même numéro, l\'autre question : rien ne part, et elle n\'est pas dite répondue', !calls.slice(from).some(call => call.method === 'POST' && call.path.startsWith('/threads')) && band?.subject === 'question ONE' && !String(band?.held).includes('pas encore partie'), [calls.slice(from).map(call => `${call.place} ${call.method} ${call.path}`), band])
  cut.TWO = ''
  dev2.$.session.info = async () => ({ transcriptPath: `${at.B}/transcripts/${devTwo}.jsonl` })
  await dev2.identity.adoptSession(dev2.$, devTwo)
  from = calls.length
  vues.replayBand(dev2.$, Date.now() + 120_000)
  await new Promise(r => setTimeout(r, 500))
  check('revenue chez la sienne, la réponse part', since(from, 'TWO').some(call => call.path === `/threads/${asked2}/messages` && call.status === 201 || call.path === `/threads/${asked2}/messages` && call.status === 200) && !since(from, 'ONE').some(call => call.method === 'POST') && !tree(`${dirTwo}/file`).length, [calls.slice(from).map(call => `${call.place} ${call.method} ${call.path} ${call.status}`), tree(dirTwo)])

  // ---------- Une organisation inconnue ne publie ni ne réveille ----------
  for (const sid of [devOne, devTwo, fresh.S.sid]) mark(sid, { closedAt: Date.now() - 600_000 })
  await demand('ONE', 'essai dev', 'seconde porte'); await demand('TWO', 'essai dev', 'seconde haie')
  release(); await beat(boss)
  for (const [place, dir] of [['TWO', dirTwo], ['ONE', `${at.base}/yah`]] as [Place, string][]) {
    const other: Place = place === 'TWO' ? 'ONE' : 'TWO'
    cut[place] = 'anonymous'
    fs.rmSync(`${dir}/reglages.json`)
    fs.rmSync(`${at.base}/yah/reveils-fils.json`, { force: true }); fs.rmSync(`${dirTwo}/reveils-fils.json`, { force: true })
    // Les réservations d'ouverture des passages d'avant.
    fs.rmSync(`${at.base}/ouvertures`, { recursive: true, force: true })
    release()
    const late = await start(bossSid), before = at.opened().length
    from = calls.length
    await beat(late); await at.wake(late, 3)
    const opened = at.opened().slice(before)
    check(`${place} inconnue : rien n'y est publié, l'autre l'est`, !since(from, place).some(call => call.method === 'PUT') && since(from, other).some(call => call.method === 'PUT'), calls.slice(from).map(call => `${call.place} ${call.method} ${call.path}`))
    check(`${place} inconnue : aucun de ses rôles n'est réveillé, ceux de l'autre si`, opened.length === 1 && opened[0]!.includes(place === 'TWO' ? devOne : devTwo), [opened, at.errors()])
    cut[place] = ''
    await beat(late); await beat(late)
    check(`${place} connue de nouveau : publiée`, since(from, place).some(call => call.method === 'PUT' && call.status === 200))
  }

  // ---------- Une inscription sans organisation n'est qu'à la première ----------
  const old = at.closed('essai ops', 1)
  release(); await beat(boss)
  check('sans organisation : publiée à la première seulement', (await published('ONE')).includes(old) && !(await published('TWO')).includes(old))

  // ---------- Une panne de l'une n'arrête pas l'autre ----------
  cut.ONE = 'mute'; from = calls.length
  await beat(boss)
  check('première muette : la seconde est relevée et publiée', since(from, 'TWO').some(call => call.method === 'PUT') && since(from, 'TWO').some(call => call.path.startsWith('/threads')), calls.slice(from).map(call => call.path))
  cut.ONE = ''

  // ---------- Un fichier qui ne désigne pas la bonne organisation ----------
  for (const [label, organisation] of [['une autre que celle du serveur', randomUUID()], ['celle de la première', ORG.ONE]] as const) {
    connect({ organisation, ...(organisation === ORG.ONE ? { url: 'http://127.0.0.1:9', token: TOKEN.ONE, machine: MACHINE.ONE } : {}) })
    release()
    const wrong = await start(bossSid)
    from = calls.length
    await beat(wrong); await beat(wrong)
    const puts = calls.slice(from).filter(call => call.method === 'PUT')
    check(`${label} : rien n'y passe, et c'est dit`, puts.every(call => call.place === 'ONE' && !call.body.sessions.some((one: any) => one.sid === devTwo)) && fs.readFileSync(`${at.base}/yah/alerts.jsonl`, 'utf8').includes(organisation === ORG.ONE ? 'même organisation' : 'pas celle que dit le fichier'), [puts.map(call => call.place), fs.readFileSync(`${at.base}/yah/alerts.jsonl`, 'utf8')])
    check(`${label} : une conversation de la seconde n'a pas de connexion, et ne prend pas l'autre`, await (async () => { const lost = await start(devTwo); return (await lost.yah.yahState(lost.$)) === 'refused' && !lost.S.fiche && !(await lost.yah.threadHeaders(lost.$)).length })())
  }

  // ---------- Retirée ----------
  fs.rmSync(clients.TWO); release(); from = calls.length
  const last = await start(bossSid)
  await beat(last)
  check('seconde retirée : la première continue sans elle, sans ses sessions', !since(from, 'TWO').length && since(from, 'ONE').some(call => call.method === 'PUT') && !(await published('ONE')).includes(devTwo), await published('ONE'))
  const orphan = await start(devTwo)
  from = calls.length
  const said = JSON.stringify(await (await orphan.load('outils')).toolCall(orphan.$, 'task', { action: 'list' }))
  check('seconde retirée : sa conversation dit pourquoi, et rien ne part', /pas de connexion prête/.test(said) && !since(from, 'ONE').some(call => call.path.startsWith('/tools/')), said)
})

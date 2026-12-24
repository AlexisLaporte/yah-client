// Banc de la copie de la conversation : les tours tirés d'un transcript, ce qui ne doit jamais en sortir, les
// plafonds, la lecture par la fin, le réglage du poste, et le coût d'un battement. Sur un yah simulé.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, key, poste, readJson, run } from './poste.mts'

const SECRET = 'sesame-1234', ME = 'essai dev'
type Turn = { who: string; text: string; at: number | null }
const yah = { watched: [] as string[], screens: [] as string[], put: 204, get: 200 }
let screens = 0
const calls: string[] = [], sent: { sid: string; turns: Turn[]; size: number; isNoted: boolean }[] = []
const noted = () => (fs.existsSync(at.base + '/yah/regardees.json') ? readJson(at.base + '/yah/regardees.json') : { sids: [], talks: [] })
const at = poste(process.env.BENCH_HOME!, 'ici', (method, path, body) => {
  calls.push(`${method} ${path}`)
  if (method === 'GET' && path === '/machines/ici/talks') return { status: yah.get, body: { watched: yah.watched } }
  if (method === 'GET' && path === '/machines/ici/screens') return { status: 200, body: { watched: yah.screens } }
  if (method === 'PUT' && path.startsWith('/machines/ici/screens/')) { screens++; return { status: 204 } }
  const sid = /^\/machines\/ici\/talks\/(.+)$/.exec(path)?.[1]
  if (method === 'PUT' && sid) {
    sent.push({ sid, turns: body.turns, size: Buffer.byteLength(JSON.stringify(body)), isNoted: noted().talks.includes(sid) })
    return { status: yah.put, body: { detail: 'essai' } }
  }
  return { status: 404, body: {} }
})

// ---------- Un transcript ----------
let second = 0
const stamp = () => new Date(1_700_000_000_000 + ++second * 1000).toISOString()
const row = (more: any) => `${JSON.stringify({ uuid: randomUUID(), timestamp: stamp(), isSidechain: false, ...more })}\n`
const typed = (content: unknown, more: any = {}) => row({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content }, ...more })
const from = (kind: string, content: string, more: any = {}) => typed(content, { origin: { kind }, ...more })
const said = (block: any, id = randomUUID(), more: any = {}) => row({ type: 'assistant', message: { id, role: 'assistant', content: [block] }, ...more })
const wrote = (text: string, id?: string, more?: any) => said({ type: 'text', text }, id, more)
const tool = (name: string, input: any, id: string = randomUUID()) => said({ type: 'tool_use', id, name, input })
const result = (id: string, content: string) => row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, toolUseResult: { stdout: content } })
const QUESTION = { questions: [{ question: 'Quelle couleur ?', header: 'Couleur', multiSelect: false, options: [{ label: 'Bleu', description: 'calme' }, { label: 'Rouge', description: 'vif' }] }] }

await run(async () => {
  const talk = await import(process.env.BENCH_MOD! + '/hooks/talk.ts')
  const turnsOf = (text: string): Turn[] => { const one = talk.newTalk(); for (const line of text.split('\n')) talk.addLine(one, line); return talk.turnsToSend(one) }
  const shown = (text: string) => turnsOf(text).map(one => `${one.who}: ${one.text}`)
  const same = (label: string, text: string, wanted: string[]) => { const got = shown(text); check(label, JSON.stringify(got) === JSON.stringify(wanted), got) }

  // ---------- Les tours ----------
  same('la personne, sans les rappels du système ni les balises d\'un collage', typed(`Bonjour<system-reminder>\nrappel ${SECRET}\n</system-reminder> et <pasted_content id="a1">un collage</pasted_content>`), ['person: Bonjour et un collage'])
  same('la personne, avec une image', typed([{ type: 'text', text: 'Regarde' }, { type: 'image', source: { data: SECRET } }]), ['person: Regarde\n[image]'])
  same('un message tapé pendant un tour', row({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'Attends', commandMode: 'prompt', origin: { kind: 'human' } } }), ['person: Attends'])
  same('une commande de la personne, sans sa sortie', row({ type: 'user', message: { content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>haiku</command-args>' } }) + row({ type: 'user', message: { content: `<local-command-stdout>${SECRET}</local-command-stdout>` } }), ['person: /model haiku'])
  same('la session, deux blocs d\'un même message, sans sa réflexion', said({ type: 'thinking', thinking: SECRET }, 'm1') + wrote('Un.', 'm1') + wrote('Deux.', 'm1') + wrote('Trois.', 'm2'), ['session: Un.\n\nDeux.', 'session: Trois.'])
  same('ni résumé, ni sous-agent, ni ligne méta, ni erreur du service', typed(SECRET, { origin: undefined, isCompactSummary: true }) + wrote(SECRET, 'm', { isSidechain: true }) + typed(SECRET, { origin: undefined, isMeta: true }) + wrote(SECRET, 'n', { isApiErrorMessage: true }) + row({ type: 'system', content: SECRET }), [])
  same('les tours lancés par yah, une extension, une autre session, un travail de fond',
    from('plugin', `The yah plugin sent a message: ✉ ${SECRET}`) + from('plugin', `The yah plugin sent a message: La personne a répondu depuis le bandeau : ${SECRET}`) + from('plugin', `The autre plugin sent a message: ${SECRET}`) + from('peer', SECRET, { isMeta: true }) + from('task-notification', `<task-notification>${SECRET}</task-notification>`),
    ['step: Message reçu dans yah', 'step: Réponse reçue du bandeau', 'step: Tour lancé par une extension', 'step: Message reçu d\'une autre session', 'step: Nouvelle d\'un travail en arrière-plan'])

  // ---------- Les outils : des nombres et des mots, rien d'autre ----------
  const tools = tool('Bash', { command: `curl -H "Authorization: ${SECRET}"`, description: SECRET }, 'o1') + result('o1', SECRET)
    + tool('Edit', { file_path: `/${SECRET}/a`, old_string: SECRET, new_string: SECRET }) + tool('Edit', { file_path: `/${SECRET}/a` }) + tool('Write', { file_path: '/b', content: SECRET })
    + tool('Read', { file_path: `/${SECRET}` }) + tool(`mcp__${SECRET}__x`, { x: SECRET }) + tool('constructor', {}) + tool('WebFetch', { url: SECRET }) + tool('Bash', { command: SECRET })
  same('une suite d\'outils en une ligne', tools, ['step: 9 gestes : 2 fichiers modifiés, 1 lecture, 2 commandes, 1 recherche sur le web'])
  same('un seul geste ; un texte écrit coupe la suite', tool('Bash', {}) + wrote('Fait.') + tool('Autre', {}), ['step: 1 geste : 1 commande', 'session: Fait.', 'step: 1 geste'])

  // ---------- La question : au transcript une fois répondue seulement ----------
  same('une question répondue compte comme un geste, sans son texte', tool('AskUserQuestion', QUESTION, 'q1') + result('q1', 'Bleu'), ['step: 1 geste : 1 question posée'])

  // ---------- Les plafonds ----------
  const many = turnsOf(Array.from({ length: 60 }, (_, i) => wrote(`n${i}`)).join(''))
  check('40 tours au plus, les derniers, dans l\'ordre', many.length === 40 && many[0]!.text === 'n20' && many.at(-1)!.text === 'n59', many.length)
  const long = turnsOf(wrote('😀'.repeat(9000)))[0]!.text
  check('8 000 caractères au plus, le début, fini par « … »', [...long].length === 8000 && long.endsWith('😀…'), [...long].length)
  const heavy = turnsOf(Array.from({ length: 40 }, (_, i) => wrote(`${i} ${'漢'.repeat(7000)}`)).join('')), size = Buffer.byteLength(JSON.stringify({ turns: heavy }))
  check('256 Kio au plus pour le corps, les plus anciens retirés', size <= 256 * 1024 && size > 235 * 1024 && heavy.at(-1)!.text.startsWith('39 '), { size, turns: heavy.length })
  check('la taille comptée est celle des octets', ['é', '漢', '😀', 'a\n'].every(one => talk.utf8Length(one) === Buffer.byteLength(one)))
  check('des lignes illisibles ne font rien tomber', shown('{"type":"user"\nnull\n{"type":"assistant","message":null}\n{"type":"user","message":{"content":5}}\n').length === 0)

  // ---------- L'envoi ----------
  const local = at.B + '/.config/yah/local.json'
  let blanks = 0
  const allow = (body: any) => { fs.writeFileSync(local, JSON.stringify(body) + ' '.repeat(++blanks)); fs.chmodSync(local, 0o600) }
  const me = await at.session(randomUUID(), { role: ME, name: ME, busy: false }), dir = `${at.B}/processus-1/hooks`
  const copies = await import(dir + '/copies.ts')
  const cost = { calls: 0, bytes: 0 }
  for (const noun of ['fs', 'process'] as const) for (const verb of Object.keys(me.$[noun])) {
    const real = me.$[noun][verb]
    me.$[noun][verb] = async (...args: any[]) => { cost.calls++; if (verb === 'read' && args[1]) cost.bytes += args[1].length; return real(...args) }
  }
  // Où yah range les rôles, d'après la relève de la machine. La session, elle, se déclare toujours d'« atelier ».
  let moves = 0
  const file = (rows: any[]) => {
    const path = at.base + '/yah/releve.json', feed = (items: any) => ({ since: 1, fullAt: 1, items })
    fs.writeFileSync(path, JSON.stringify({ source: 'essai', texts: feed({}), projects: feed({}), actors: feed(Object.fromEntries(rows.map(one => [key(one.name), { manager: null, status: 'active', manages: false, formerNames: [], ...one }]))) }))
    fs.utimesSync(path, 1_700_000_000 + ++moves, 1_700_000_000 + moves)
  }
  file([{ name: ME, group: 'atelier' }])
  // La boucle tourne vite, et se laisse suivre pas à pas.
  let next: (() => void) | undefined
  me.$.clock.after = (_: number, fn: () => void) => { next = fn }
  const pause = () => new Promise(r => setTimeout(r, 120))
  const again = async () => { const one = next; next = undefined; one?.(); await pause() }
  const beat = async () => { fs.writeFileSync(at.base + '/yah/leader.json', JSON.stringify({ sid: me.S.sid, at: Date.now() })); calls.length = 0; Object.assign(cost, { calls: 0, bytes: 0 }); copies.copiesBeat(me.$, Date.now()); await pause() }
  const path = `${at.B}/transcripts/long.jsonl`
  fs.writeFileSync(path, wrote('Trop ancien') + (tool('Bash', { command: SECRET }, 'g') + result('g', `${SECRET} ${'x'.repeat(100_000)}`)).repeat(120) + Array.from({ length: 50 }, (_, i) => typed(`Demande ${i} é`) + wrote(`Réponse ${i}`)).join('') + tools)
  Object.assign(me.S, { transcript: path, group: 'atelier' })
  await me.registry.writeEntry(me.$)
  const sid = me.S.sid
  yah.watched = [sid]

  if (fs.existsSync(local)) fs.unlinkSync(local)
  await beat()
  check('sans réglage, yah n\'est pas interrogé', calls.length === 0, calls)
  console.log(`      coût d'un battement, copies coupées : ${cost.calls} appel(s)`)
  allow({ screenCopy: true })
  await beat()
  check('permettre l\'écran ne permet pas la conversation', calls.join() === 'GET /machines/ici/screens' && !sent.length, calls)
  allow({ talkCopy: 'atelier' })
  await beat()
  check('talkCopy qui n\'est pas une liste : coupée, et dit', !calls.length && at.errors().includes('talkCopy'), calls)
  allow({ talkCopy: ['atelier'] }); fs.chmodSync(local, 0o666)
  await beat()
  check('un réglage que d\'autres peuvent écrire : coupée', !calls.length, calls)
  fs.chmodSync(local, 0o600)
  yah.watched = []
  await beat(); await beat()
  check('personne ne regarde : une demande par battement, rien de plus', calls.join() === 'GET /machines/ici/talks' && !next && !sent.length && cost.bytes === 0, calls)
  console.log(`      coût d'un battement, permise et personne ne regarde : ${cost.calls} appel(s), 1 requête`)

  yah.watched = [sid, randomUUID()]
  await beat()
  const first = sent.at(-1)!
  check('regardée : ses 40 derniers tours partent, elle seule', sent.length === 1 && first.sid === sid && first.turns.length === 40 && first.turns.at(-1)!.who === 'step' && first.turns.at(-2)!.text === 'Réponse 49', first?.turns.slice(-2))
  check('la session est notée regardée avant l\'envoi', first.isNoted)
  check('le transcript est lu par sa fin', cost.bytes <= 256 * 1024 && fs.statSync(path).size > 10_000_000, cost)
  console.log(`      premier envoi : ${cost.calls} appel(s), ${Math.round(cost.bytes / 1024)} Kio lus sur ${Math.round(fs.statSync(path).size / 1048576)} Mio, ${first.size} octets envoyés`)

  Object.assign(cost, { calls: 0, bytes: 0 })
  await again()
  check('rien de neuf : rien n\'est relu du transcript', sent.length === 2 && cost.bytes === 0 && JSON.stringify(sent[1]!.turns) === JSON.stringify(first.turns), cost)
  console.log(`      envoi suivant : ${cost.calls} appel(s), ${cost.bytes} octets lus`)
  // Une ligne arrive en deux fois, coupée au milieu d'un caractère.
  const late = Buffer.from(wrote('Été fini')), cut = late.indexOf('É') + 1
  fs.appendFileSync(path, late.subarray(0, cut)); await again()
  const half = sent.at(-1)!.turns.at(-1)!
  fs.appendFileSync(path, late.subarray(cut)); await again()
  check('une ligne écrite en deux fois : montrée une fois entière', half.who === 'step' && sent.at(-1)!.turns.at(-1)!.text === 'Été fini', [half, sent.at(-1)!.turns.at(-1)])

  const status = await import(dir + '/status.tsx'), state = await import(dir + '/state.ts')
  await status.showStatus(me.$)
  const alone = state.L.status.watched
  yah.screens = [sid]
  fs.writeFileSync(at.base + '/yah/regardees.json', JSON.stringify({ at: Date.now(), sids: [sid], talks: [sid] }))
  await status.showStatus(me.$)
  check('la session le dit sous son invite', alone === 'conversation regardée sur le site de yah' && state.L.status.watched === 'écran et conversation regardés sur le site de yah', [alone, state.L.status.watched])
  yah.screens = []

  const kept = fs.readFileSync(path)
  fs.unlinkSync(path); await again()
  check('transcript absent : liste vide, sans panne', sent.at(-1)!.turns.length === 0)
  fs.writeFileSync(path, kept.subarray(-50_000)); await again()
  check('transcript réécrit, plus court : relu', sent.at(-1)!.turns.at(-1)!.text === 'Été fini')

  allow({ talkCopy: false })
  let n = sent.length
  await again()
  check('le réglage coupé pendant l\'envoi : plus rien ne part, la note s\'efface', sent.length === n && !next && !noted().talks.length, noted())
  allow({ talkCopy: ['atelier'] }); yah.put = 409; yah.watched = [sid]
  await beat()
  check('409 : plus personne ne regarde, la boucle s\'arrête et la note s\'efface', !next && sent.length === n + 1 && !noted().talks.length, noted())
  // La note impossible : rien ne part.
  yah.put = 204; n = sent.length
  fs.rmSync(at.base + '/yah/regardees.json', { force: true }); fs.mkdirSync(at.base + '/yah/regardees.json/x', { recursive: true }); fs.chmodSync(at.base + '/yah/regardees.json', 0o555)
  await beat()
  check('la note ratée : rien ne part', sent.length === n, sent.length - n)
  fs.chmodSync(at.base + '/yah/regardees.json', 0o755); fs.rmSync(at.base + '/yah/regardees.json', { recursive: true })
  yah.watched = []; await beat(); await again()

  // ---------- Les groupes permis, la même règle pour les deux copies ----------
  // La même session, avec un terminal ; un tour de boucle, puis plus personne ne regarde.
  const entryPath = `${at.base}/sessions/${sid}.json`, adapter = at.B + '/adaptateur-ecran'
  fs.writeFileSync(adapter, '#!/bin/sh\ncat >/dev/null\n[ "$1" = screen ] && echo "un écran"\n', { mode: 0o755 })
  me.$.env.get = async (name: string) => (name === 'SESSION_TERMINAL' ? adapter : undefined)
  const put = (more: any) => fs.writeFileSync(entryPath, JSON.stringify({ ...readJson(entryPath), at: Date.now(), closedAt: undefined, role: ME, group: 'atelier', term: { place: { kind: 'essai' }, window: '', order: 0 }, ...more }))
  const left = async (act?: () => void) => {
    yah.watched = yah.screens = [sid]
    const talks = sent.length, before = screens
    await beat(); act?.()
    const first = [sent.length - talks, screens - before]
    await again()
    const all = [sent.length - talks, screens - before], shown = [noted().talks.length, noted().sids.length]
    yah.watched = yah.screens = []; await beat(); await again()
    return { first: first.join(), then: all.map((one, i) => one - first[i]!).join(), shown: shown.join() }
  }
  const G = ['atelier']
  const cases: [string, any, any[], any, string][] = [
    ['les deux permises pour son groupe : les deux partent', { talkCopy: G, screenCopy: G }, [{ name: ME, group: 'atelier' }], {}, '1,1'],
    ['une seule permise pour son groupe', { talkCopy: G, screenCopy: ['jardin'] }, [{ name: ME, group: 'atelier' }], {}, '1,0'],
    ['réglage absent', {}, [{ name: ME, group: 'atelier' }], {}, '0,0'],
    ['liste vide', { talkCopy: [], screenCopy: [] }, [{ name: ME, group: 'atelier' }], {}, '0,0'],
    ['true : tous les écrans comme avant, aucune conversation', { talkCopy: true, screenCopy: true }, [{ name: ME, group: 'jardin' }], {}, '0,1'],
    ['screenCopy true, session sans rôle : son écran comme avant', { screenCopy: true }, [], { role: undefined }, '0,1'],
    ['une liste avec autre chose qu\'un nom de groupe', { talkCopy: ['atelier', '*'], screenCopy: ['atelier', 3] }, [{ name: ME, group: 'atelier' }], {}, '0,0'],
    ['groupe non listé dans yah, même si la session déclare un groupe listé', { talkCopy: G, screenCopy: G }, [{ name: ME, group: 'jardin' }], {}, '0,0'],
    ['rôle transverse', { talkCopy: G, screenCopy: G }, [{ name: ME, group: null }], {}, '0,0'],
    ['« _ » dans la liste n\'ouvre pas les transverses', { talkCopy: ['_'], screenCopy: ['_'] }, [{ name: ME, group: null }], {}, '0,0'],
    ['session sans rôle', { talkCopy: G, screenCopy: G }, [{ name: ME, group: 'atelier' }], { role: undefined }, '0,0'],
    ['rôle que yah ne connaît pas', { talkCopy: G, screenCopy: G }, [{ name: 'essai ops', group: 'atelier' }], {}, '0,0'],
    ['rôle archivé', { talkCopy: G, screenCopy: G }, [{ name: ME, group: 'atelier', status: 'archived' }], {}, '0,0'],
    ['rôle renommé, sous son ancien nom', { talkCopy: G, screenCopy: G }, [{ name: 'essai nuit', group: 'atelier', formerNames: [ME] }], {}, '1,1'],
  ]
  for (const [label, setting, rows, entry, wanted] of cases) {
    allow(setting); file(rows); put(entry)
    const got = await left()
    check(`groupes : ${label}`, got.first === wanted && got.then === wanted && got.shown === wanted, got)
  }
  const stops = async (label: string, act: () => void) => {
    allow({ talkCopy: G, screenCopy: G }); file([{ name: ME, group: 'atelier' }]); put({})
    const got = await left(act)
    check(`pendant qu'on la regarde, ${label} : plus rien ne part, le signe s'en va`, got.first === '1,1' && got.then === '0,0' && got.shown === '0,0', got)
  }
  await stops('son rôle passe dans un groupe non listé', () => file([{ name: ME, group: 'jardin' }]))
  await stops('elle prend un rôle d\'un groupe non listé', () => { file([{ name: ME, group: 'atelier' }, { name: 'essai ops', group: 'jardin' }]); put({ role: 'essai ops' }) })
  await stops('elle n\'a plus de rôle', () => put({ role: undefined }))
  await stops('son groupe quitte la liste', () => allow({ talkCopy: ['jardin'], screenCopy: ['jardin'] }))
  fs.unlinkSync(at.base + '/yah/releve.json'); allow({ talkCopy: G, screenCopy: G }); put({})
  check('groupes : sans relève de yah, rien ne part', (await left()).first === '0,0')
  allow({ talkCopy: G })

  yah.get = 404; await beat(); await beat()
  check('404 : un yah plus ancien n\'est pas redemandé au battement suivant', !calls.length, calls)

  check('aucun envoi ne porte le secret', sent.length > 5 && !JSON.stringify(sent).includes(SECRET))
  fs.unlinkSync(path)
  const found = execFileSync('sh', ['-c', `grep -rlE "${SECRET}|Réponse 49|Été fini" "$1" || true`, 'sh', at.B], { encoding: 'utf8' })
  check('rien de la conversation sur le disque ni au journal', !found.trim(), found)
  if (at.errors()) console.log(at.errors())
})

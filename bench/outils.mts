// Banc des outils et des fils : le mod contre un vrai yah, dans un dossier personnel vide. Lancé par
// test_bench.py : YAH_URL, MACHINE_HERE et TOKEN_HERE (cette machine), MACHINE_OTHER et TOKEN_OTHER (une
// autre), BENCH_HOME (le dossier vide), BENCH_MOD (la copie du mod).
import * as fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as http from 'node:http'
const M = process.env.BENCH_MOD! + '/hooks'
const B = process.env.BENCH_HOME!
const url = process.env.YAH_URL!
const HERE = process.env.MACHINE_HERE!, OTHER = process.env.MACHINE_OTHER!
const TOKENS: Record<string, string> = { [HERE]: process.env.TOKEN_HERE!, [OTHER]: process.env.TOKEN_OTHER! }
const ROLE = 'essai dev', CTO = 'essai cto', BOSS = 'chief alpha', PERSON = 'personne'
const low = (s: unknown) => String(s ?? '').toLowerCase()

// ---------- Les autres : yah au nom d'un rôle, comme le ferait sa session ----------
const sids: Record<string, string> = {}
async function as(role: string, method: string, path: string, body?: unknown, o: { machine?: string; channel?: string; version?: number; key?: string } = {}) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${TOKENS[o.machine ?? HERE]}`, 'Content-Type': 'application/json',
    'Yah-Session': sids[`${role}@${o.machine ?? HERE}`] ??= randomUUID(), 'Yah-Role': encodeURIComponent(role),
  }
  if (o.channel) headers['Yah-Channel'] = o.channel
  if (o.version !== undefined) headers['If-Match'] = `"${o.version}"`
  if (method === 'POST' && !path.endsWith('/read')) headers['Idempotency-Key'] = o.key ?? randomUUID()
  const r = await fetch(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let parsed: any
  try { parsed = text ? JSON.parse(text) : undefined } catch { parsed = text }
  return { status: r.status, body: parsed }
}

// ---------- Le poste ----------
const home = B, base = B + '/.local/state/claude-pool'
const projects = home + '/projets'
fs.mkdirSync(home + '/.config/yah', { recursive: true }); fs.mkdirSync(base + '/yah', { recursive: true }); fs.mkdirSync(base + '/tasks', { recursive: true })
fs.mkdirSync(projects + '/essai', { recursive: true })
let accessHeaders = 0
// Entre le mod et yah, un relais qui peut couper la connexion après que yah a répondu (yah a donc
// enregistré) : cut, par route (« POST /threads »), le nombre de réponses à couper.
const cut = new Map<string, number>()
// Chaque PUT de la liste des sessions de cette machine, avec la réponse de yah.
const sessionPuts: { status: number; body: any }[] = []
const relay = http.createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const one of req) chunks.push(one as Buffer)
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) if (!['host', 'connection', 'content-length'].includes(k) && typeof v === 'string') headers[k] = v
  if (Object.keys(headers).some(k => k.startsWith('cf-access'))) accessHeaders++
  const r = await fetch(url + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: 'manual' })
  const text = await r.text()
  const route = `${req.method} ${new URL(req.url!, 'http://x').pathname}`
  if (route === `PUT /machines/${HERE}/sessions`) sessionPuts.push({ status: r.status, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') })
  if ((cut.get(route) ?? 0) > 0) { cut.set(route, cut.get(route)! - 1); req.socket.destroy(); return }
  res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/json' }); res.end(text)
})
await new Promise<void>(ok => relay.listen(0, '127.0.0.1', () => ok()))
const relayUrl = `http://127.0.0.1:${(relay.address() as any).port}`
const cfg = home + '/.config/yah/client.json'
fs.writeFileSync(cfg, JSON.stringify({ url: relayUrl, machine: HERE, token: TOKENS[HERE], workspaceRoot: projects }), { mode: 0o600 })
fs.chmodSync(cfg, 0o600)
const toasts: string[] = [], submitted: string[] = []
// L'heure du poste, avancée le temps de lire la ligne : une session au repos ne dit pas tout, tout de suite.
let ahead = 0
const $: any = {
  state: new Map(),
  fs: {
    stat: async (p: string) => { const s = fs.statSync(p); return { kind: s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other', mtimeMs: s.mtimeMs, size: s.size, realPath: fs.realpathSync(p) } },
    read: async (p: string) => fs.readFileSync(p, 'utf8'),
    write: async (p: string, t: string) => { fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); fs.writeFileSync(p, t) },
    exists: async (p: string) => fs.existsSync(p),
    list: async (p: string) => fs.readdirSync(p, { withFileTypes: true }).map(d => ({ name: d.name, kind: d.isFile() ? 'file' : 'dir' })),
    remove: async (p: string) => fs.rmSync(p, { force: true }),
    mkdir: async (p: string) => fs.mkdirSync(p, { recursive: true }),
  },
  process: { run: async (argv: string[]) => { const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' }); return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr } } },
  clock: { now: async () => Date.now() + ahead, sleep: async (ms: number) => new Promise(r => setTimeout(r, ms)), after: (ms: number, fn: () => void) => setTimeout(fn, ms) },
  env: { get: async () => undefined },
  http: { fetch: async (u: string, o: any) => { const r = await fetch(u, { method: o.method, headers: o.headers, body: o.body, redirect: 'manual' }); return { status: r.status, text: await r.text() } } },
  prompt: { submit: async (o: any) => { submitted.push(o.text) } },
  ui: { toast: (t: string) => { toasts.push(t) }, invalidate: () => undefined },
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const { S, T } = await import(M + '/state')
Object.assign(S, { home, base, sid: randomUUID(), pid: process.pid, isOneShot: false, isStarted: true, cwd: projects + '/essai', role: ROLE, machine: HERE })
const yah = await import(M + '/yah')
const threadsMod = await import(M + '/threads')
const fils = await import(M + '/fils')
const vues = await import(M + '/vues')
const jours = await import(M + '/jours')
const tasks = await import(M + '/tasks')
// Chaque appel d'outil passe par runTool, comme dans une session, et il est chronométré (TEMPS à la fin).
// Comme le moteur : un autoFocus à false fait refuser tout le dessin.
function element(type: any, props: any, ...children: any[]) {
  if (props && 'autoFocus' in props && props.autoFocus !== true && props.autoFocus !== undefined) throw new Error(`<${type} key="${props.key}"> autoFocus is true or absent`)
  return { type, props: props ?? {}, children: children.flat(Infinity) }
}
;(globalThis as any).h = element
;(globalThis as any).React = { createElement: (globalThis as any).h, Fragment: 'Fragment' }
const outilsMod: any = await import(M + '/outils')
const regMod: any = await import(M + '/register.tsx')
const timings: Record<string, number[]> = {}
async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const t0 = performance.now()
  try { return await work() } finally { (timings[label] ??= []).push(performance.now() - t0) }
}
const declaredTools: any[] = []
await outilsMod.startTools($, async (tools: any) => { declaredTools.push(tools) })
for (let i = 0; i < 50 && !outilsMod.hasTools(); i++) await sleep(100)
const via = async (tool: string, e: any) => {
  const r = await regMod.runTool($, { tool: `mcp__yah__${tool}`, tool_use_id: randomUUID(), ...e }, tool)
  if ('deny' in r) { console.log(`REFUS ${tool} ${JSON.stringify(e)} → ${r.deny}`); throw new Error(r.deny) }
  return r.result
}
const outils: any = {
  sendTool: (_: any, e: any) => timed(`send ${e.action ?? 'send'}`, () => via('send', e)),
  taskTool: (_: any, e: any) => timed(`task ${e.action ?? 'list'}`, () => via('task', e)),
  askTool: (_: any, e: any) => timed(`ask ${e.action ?? 'list'}`, () => via('ask', e)),
}
const etat: any = { etatText: (_: any, wanted: string) => timed('role etat', () => via('role', { etat: wanted })) }
const inHalfAnHour = async <T,>(work: () => Promise<T>): Promise<T> => { ahead = 31 * 60_000; try { return await work() } finally { ahead = 0 } }
const lineLater = () => inHalfAnHour(() => fils.newsLine($))
const num = (text: string) => Number(/n° (\d+)/.exec(text)?.[1])
const cachePath = base + '/yah/fils.json'
const cache = () => JSON.parse(fs.readFileSync(cachePath, 'utf8'))

// La relève de la session du bail : la vraie (pullThreads), sous un verrou tenu pour l'essai.
async function pull() {
  await yah.pullThreads($, { token: 'essai', version: 0, deadline: Date.now() + 60_000, keptAt: Date.now(), isLeader: true }, Date.now())
}
const thread = async (id: number) => (await as(ROLE, 'GET', `/threads/${id}`)).body
const readerOf = (t: any, name: string) => t?.readers?.find((r: any) => low(r.actor) === low(name))

let ok = 0, bad = 0
function check(label: string, cond: boolean, detail: unknown = '') {
  if (cond) { ok++; console.log('OK  ', label) } else { bad++; console.log('FAIL', label, '→', typeof detail === 'string' ? detail : JSON.stringify(detail)) }
}
async function refusal(work: () => Promise<unknown>) { try { await work(); return '' } catch (err: any) { return String(err?.message ?? err) } }

try {
  // ---------- La relève ----------
  check('client yah : prêt', (await yah.yahState($)) === 'ready')
  await pull()
  check('relève : complète, un cache de ce serveur', cache().source.startsWith(relayUrl) && Number.isSafeInteger(cache().seq), cache())

  // ---------- Les outils déclarés : ceux que yah a, et que le mod connaît ----------
  {
    const given = ((await as(ROLE, 'GET', '/tools')).body.tools as any[]).map(one => one.name), hasProject = given.includes('project')
    const registered: any[] = [], base4 = ['send', 'role', 'task', 'ask'], wanted = hasProject ? [...base4, 'project'] : base4
    $.tool = { register: async (one: any) => { registered.push(one) } }
    const names = async () => { registered.length = 0; await regMod.declareTools($, await yah.yahTools($)); return registered.map(one => one.name) }
    check(`outils : ce yah ${hasProject ? 'a project, déclaré' : 'n\'a pas project, les quatre autres sont déclarés'}`, (await names()).join() === wanted.join(), registered.map(one => one.name))
    check('outils : chacun avec sa consigne', registered.every(one => one.description && one.inputSchema?.type === 'object'), registered)
    if (hasProject) {
      const said = await refusal(() => via('project', { action: 'list' }))
      check('project : l\'appel part à yah, sa réponse revient telle quelle', said.startsWith('project : '), said)
      const { role } = S
      S.role = undefined
      const alone = await refusal(() => via('project', { action: 'list' }))
      S.role = role
      check('project, sans rôle : le refus de yah', !!alone && !alone.includes('hors forme'), alone)
    }
    // Un yah qui répond autre chose à GET /tools.
    const real = $.http.fetch
    const answering = (change: (tools: any[]) => any[]) => { $.http.fetch = async (u: string, o: any) => {
      const r = await real(u, o)
      return u.endsWith('/tools') ? { ...r, text: JSON.stringify({ version: 'essai', tools: change(JSON.parse(r.text).tools) }) } : r
    } }
    const log = () => fs.existsSync(base + '/errors.log') ? fs.readFileSync(base + '/errors.log', 'utf8') : ''
    const extra = { name: 'semer', description: 'Semer.', inputSchema: { type: 'object' }, here: [] }
    answering(tools => [extra, ...tools])
    check('outils : un nom inconnu n\'empêche pas les autres', (await names()).join() === wanted.join() && (await names()).length === wanted.length, registered.map(one => one.name))
    check('outils : dit une seule fois, au journal, pas en alerte', log().split('laissés de côté : semer').length === 2 && !toasts.some(one => one.includes('semer')), log())
    check('outils : la liste gardée se relit', (await yah.savedTools($))?.tools.map((one: any) => one.name).join() === wanted.join())
    answering(tools => tools.filter(one => one.name !== 'project'))
    check('outils : un yah sans project, les quatre autres', (await names()).join() === base4.join(), registered.map(one => one.name))
    for (const [label, change] of [['sans ask', (tools: any[]) => tools.filter(one => one.name !== 'ask')], ['send deux fois', (tools: any[]) => [...tools, tools[0]]]] as const) {
      answering(change as any)
      check(`outils : ${label}, refusé`, (await refusal(() => yah.yahTools($))).includes('hors forme'))
    }
    $.http.fetch = real
    await yah.yahTools($)
  }

  // ---------- ask, puis le bandeau : un choix ----------
  const asked = await outils.askTool($, { action: 'ask', subject: 'Publier la 0.78 ?', text: 'On publie ?', options: ['Oui', 'Non'], about: 'pub-078' })
  const qId = num(asked)
  check('ask : la question est posée', /Question n° \d+ posée/.test(asked), asked)
  check('ask : yah refuse une seconde question sur le même sujet (about_open)', /une demande ouverte porte déjà sur « pub-078 »/.test(await refusal(() => outils.askTool($, { action: 'ask', subject: 'Encore', text: 'x', options: ['A', 'B'], about: 'pub-078' }))))
  await pull(); await vues.fetchBandBodies($); await tasks.refreshTasks($)
  check('bandeau : la question y est, avec son texte', T.band.some((t: any) => t.id === qId && t.result === 'On publie ?'), T.band)
  await vues.bandAct($, qId, 'Oui')
  await sleep(300)
  let t = await thread(qId)
  check('bandeau : le choix part avec upTo et clôt la question', t.status === 'faite' && t.messages.at(-1).channel === 'bandeau' && t.messages.at(-1).choice === 0, t.messages?.at(-1))
  check('bandeau : la réponse va à la session comme un tour', submitted.some(x => x.includes(`n° ${qId}`) && x.includes(': Oui')), submitted)
  check('bandeau : le rôle a lu la clôture', readerOf(t, ROLE)?.unread === 0, t.readers)

  // ---------- Un message arrivé depuis l'affichage : thread_moved ----------
  const q2 = num(await outils.askTool($, { action: 'ask', subject: 'Migrer ?', text: 'On migre ?', options: ['Oui', 'Non'] }))
  await pull(); await vues.fetchBandBodies($)
  await outils.sendTool($, { reply_to: q2, message: 'Précision : la migration touche les listes.' })
  const moved = await refusal(() => vues.bandAct($, q2, 'Oui'))
  check('bandeau : yah refuse la réponse (thread_moved), rien ne part', /a changé depuis que tu l'as lu/.test(moved) && (await thread(q2)).status === 'ouverte', moved)
  await vues.fetchBandBodies($); await tasks.refreshTasks($)
  check('bandeau : relu, il montre le fil entier', String(T.band.find((x: any) => x.id === q2)?.result ?? '').includes('Précision : la migration touche les listes.'), T.band.find((x: any) => x.id === q2))
  await vues.bandAct($, q2, 'Plutôt demain')
  t = await thread(q2)
  check('bandeau : une réponse libre clôt « faite » avec son texte', t.status === 'faite' && t.messages.at(-1).text === 'Plutôt demain' && t.messages.at(-1).channel === 'bandeau', t.messages?.at(-1))

  // ---------- tell, puis « Lu » ; écarter ----------
  const iId = num(await outils.askTool($, { action: 'tell', subject: 'À lire', text: 'Le serveur est en ligne.' }))
  await pull(); await vues.fetchBandBodies($)
  await vues.bandAct($, iId, undefined)
  t = await thread(iId)
  check('bandeau : « Lu » pose l\'accusé de la personne', readerOf(t, PERSON)?.unread === 0, t.readers)
  const q3 = num(await outils.askTool($, { action: 'ask', subject: 'Garder ?', text: 'On garde ?', options: ['Oui', 'Non'] }))
  await pull(); await vues.fetchBandBodies($)
  await vues.bandAct($, q3, vues.NO_ANSWER)
  t = await thread(q3)
  check('bandeau : écarter clôt « abandonnee », « écartée sans réponse »', t.status === 'abandonnee' && t.messages.at(-1).text === 'écartée sans réponse', t.messages?.at(-1))

  // ---------- La machine du bandeau : celle de la session qui a passé la demande ----------
  const d0 = num(await outils.sendTool($, { to: CTO, kind: 'demande', subject: 'Trancher avec la personne', message: 'À elle de voir.' }))
  let h = await thread(d0)
  const passed = await as(CTO, 'PATCH', `/threads/${d0}`, { assignee: PERSON }, { machine: OTHER, version: h.version })
  check('essai cto la passe à la personne depuis l\'autre machine', passed.status === 200, passed)
  await pull(); await vues.fetchBandBodies($)
  const here = await refusal(() => vues.bandAct($, d0, 'Oui'))
  check('bandeau : refusé ici, la demande a été passée depuis l\'autre machine', here.includes(`machine ${OTHER} : réponds sur `) && here.endsWith(`/boite/${d0}`), here)
  h = await thread(d0)
  const fromHere = await as(ROLE, 'POST', `/threads/${d0}/close`, { status: 'faite', result: 'x', upTo: h.last.id }, { channel: 'bandeau', version: h.version })
  const fromThere = await as(ROLE, 'POST', `/threads/${d0}/close`, { status: 'faite', result: 'Oui, d\'accord.', upTo: h.last.id }, { channel: 'bandeau', version: h.version, machine: OTHER })
  check('yah : même règle, refusé d\'ici (403), accepté de la machine qui l\'a passée', fromHere.status === 403 && fromThere.status === 200, { fromHere, fromThere })
  await outils.sendTool($, { action: 'read', id: d0 })

  // ---------- send : une demande à essai cto, qu'il range et clôt ----------
  const dId = num(await outils.sendTool($, { to: CTO, kind: 'demande', subject: 'Tester la bascule', message: 'Peux-tu ?', blocking: true, priority: 'P1' }))
  await pull()
  let list = await outils.taskTool($, { action: 'list' })
  check('task list : elle est dans J\'attends', new RegExp(`J'attends :[\\s\\S]*n° ${dId} \\(P1, bloquante\\) « Tester la bascule » chez « essai cto »`).test(list), list)
  // Un yah qui met une demande en « maintenant » dès l'arrivée, ou un plus ancien, qui la laisse sans file.
  const isPlaced = (await thread(dId)).queue === 'now'
  let ctoViews = (await as(CTO, 'GET', `/actors/${encodeURIComponent(CTO)}/views`)).body
  check('essai cto la voit, à sa place, une seule fois', ctoViews?.[isPlaced ? 'now' : 'news']?.some((x: any) => x.id === dId) && !ctoViews?.[isPlaced ? 'news' : 'now']?.some((x: any) => x.id === dId), ctoViews)
  h = await thread(dId)
  await as(CTO, 'POST', `/threads/${dId}/read`, { upTo: h.last.id })
  const ranged = await as(CTO, 'PATCH', `/threads/${dId}`, { queue: 'now' }, { version: h.version })
  const done = await as(CTO, 'POST', `/threads/${dId}/close`, { status: 'faite', result: 'Fait, commit abc123.' }, { version: ranged.body?.version })
  check('essai cto la range et la clôt', ranged.status === 200 && done.status === 200, { ranged: ranged.status, done })
  await pull()
  const line = await lineLater()
  check('ligne : « ta demande … faite par « essai cto » », avec la garde', !!line && line.text.includes('ta demande « Tester la bascule » : faite par « essai cto »') && line.text.includes('pas la personne'), line)
  const read = await outils.sendTool($, { action: 'read', id: dId })
  check('read : le résultat de clôture, encadré', read.includes('Fait, commit abc123.') && read.includes('│'), read)
  await pull()
  t = await thread(dId)
  check('read : accusé posé, elle quitte les Nouvelles', readerOf(t, ROLE)?.unread === 0 && !threadsMod.viewsOf(ROLE, await yah.threadHeaders($)).news.some((x: any) => x.id === dId), t.readers)

  // ---------- read : les seuls messages nouveaux, d'après l'accusé de yah ----------
  const lg = (await as(CTO, 'POST', '/threads', { kind: 'info', to: { actor: ROLE }, subject: 'Fil à relire', text: 'Fait, commit abc123.' })).body.id
  await pull()
  await outils.sendTool($, { action: 'read', id: lg })
  await outils.sendTool($, { reply_to: lg, message: 'Vu, merci.' })
  const more = await as(CTO, 'POST', `/threads/${lg}/messages`, { text: 'Un mot de plus.' })
  check('essai cto écrit encore dans le fil', more.status === 201 || more.status === 200, more)
  const fresh = await outils.sendTool($, { action: 'read', id: lg })
  check('read : le seul message nouveau, et ce qui est tu se dit', fresh.includes('Un mot de plus.') && !fresh.includes('Fait, commit abc123.') && !fresh.includes('Vu, merci.') && /\d+ messages plus anciens, déjà lus ou de toi : action read, id \d+, full true\./.test(fresh), fresh)
  const whole = await outils.sendTool($, { action: 'read', id: lg, full: true })
  check('read full : le fil entier', ['Fait, commit abc123.', 'Vu, merci.', 'Un mot de plus.'].every(one => whole.includes(one)), whole)
  t = await thread(lg)
  check('read : l\'accusé au dernier message', readerOf(t, ROLE)?.upTo === t.last.id && readerOf(t, ROLE)?.unread === 0, t.readers)

  // ---------- task : une demande reçue, lue, rangée, close ----------
  const rec = await as(CTO, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: 'Coder le vidage', text: 'Le vidage de la file.', priority: 'P2' })
  check('essai cto ouvre une demande à essai dev', rec.status === 201, rec)
  const rId = rec.body.id
  await pull()
  const line2 = await lineLater()
  check('ligne : la demande reçue s\'annonce', !!line2 && line2.text.includes(`n° ${rId}, demande (P2) de « essai cto » : « Coder le vidage »`), line2)
  list = await outils.taskTool($, { action: 'list' })
  const part = (title: string) => new RegExp(`^${title}[^\\n]*:\\n([\\s\\S]*?)(?:\\n\\n|(?![\\s\\S]))`, 'm').exec(list)?.[1] ?? ''
  check('task list : la demande reçue est à sa place, une seule fois', part(isPlaced ? 'Maintenant' : 'Nouvelles').includes('Coder le vidage') && !part(isPlaced ? 'Nouvelles' : 'Maintenant').includes('Coder le vidage'), list)
  await tasks.refreshTasks($)
  check('écran : la demande reçue est « à lire », à sa place, une seule fois', T[isPlaced ? 'mine' : 'news'].some((x: any) => x.id === rId && x.isToRead) && !T[isPlaced ? 'news' : 'mine'].some((x: any) => x.id === rId), { mine: T.mine, news: T.news })
  await outils.sendTool($, { action: 'read', id: rId })
  const movedTo = await outils.taskTool($, { action: 'move', id: rId, at: 1 })
  await pull()
  list = await outils.taskTool($, { action: 'list' })
  check('task move : rangée en tête de Maintenant', new RegExp(`Maintenant \\(dans l'ordre, la première en cours\\) :\\n1\\. n° ${rId} `).test(list), { movedTo, list })
  check('task update : completed sans result refusé', /result/.test(await refusal(() => outils.taskTool($, { action: 'update', id: rId, status: 'completed' }))))
  await outils.taskTool($, { action: 'update', id: rId, status: 'completed', result: 'Fait, commit def456.' })
  t = await thread(rId)
  check('task update : close « faite » avec son résultat', t.status === 'faite' && t.messages.at(-1).text === 'Fait, commit def456.', t.messages?.at(-1))
  ctoViews = (await as(CTO, 'GET', `/actors/${encodeURIComponent(CTO)}/views`)).body
  check('l\'auteur voit la clôture en Nouvelles', ctoViews?.news?.some((x: any) => x.id === rId), ctoViews?.news?.map((x: any) => x.id))

  // ---------- Une tâche à soi qui attend une demande, puis une question, par leur numéro ----------
  {
    const awaiting = async (title: string, first: number) => {
      const id = num(await outils.taskTool($, { action: 'create', subject: title }))
      await outils.taskTool($, { action: 'update', id, when: `n° ${first}` })
      await pull(); await tasks.refreshTasks($)
      check(`${title} : en plus tard, avec ce qu'elle attend`, T.later.some((x: any) => x.id === id && x.startsAfter === first) && !T.mine.some((x: any) => x.id === id), T.later)
      return id
    }
    const isBack = async (title: string, id: number) => {
      await pull(); await tasks.refreshTasks($)
      const said = await lineLater()
      check(`${title} : revenue en maintenant, annoncée`, T.mine.some((x: any) => x.id === id) && !!said?.text.includes(`n° ${id} « ${title} » : ce qu'elle attendait est clos, lis-le puis reprends`), { said, mine: T.mine })
      check(`${title} : elle rouvrirait la session fermée`, threadsMod.wakeCause(ROLE, (await yah.threadHeaders($)).filter((x: any) => x.id === id))?.id === id)
      await fils.noteAnnounced($, { [id]: (await yah.threadHeaders($)).find((x: any) => x.id === id).last.id })
      check(`${title} : dite une seule fois`, !(await lineLater())?.text.includes(`n° ${id}`))
      await outils.taskTool($, { action: 'update', id, status: 'completed', result: 'fait' })
    }
    const asked = num(await outils.sendTool($, { to: CTO, kind: 'demande', subject: 'Livrer la terre', message: 'Quand ?' }))
    const first = await awaiting('Planter après la terre', asked)
    const row = await thread(asked)
    await as(CTO, 'POST', `/threads/${asked}/close`, { status: 'faite', result: 'Livrée.' }, { version: row.version })
    await isBack('Planter après la terre', first)
    const q = num(await outils.askTool($, { action: 'ask', subject: 'Quelle variété ?', text: 'Laquelle ?', options: ['Rouge', 'Blanche'] }))
    const second = await awaiting('Planter la variété choisie', q)
    await vues.fetchBandBodies($)
    await vues.bandAct($, q, 'Rouge')
    await isBack('Planter la variété choisie', second)
    const freed = num(await outils.taskTool($, { action: 'create', subject: 'Reprise de soi-même', when: '2099-01-05', why: 'la salle ouvre ce jour-là' }))
    await outils.taskTool($, { action: 'update', id: freed, when: 'NOW' })
    await pull()
    check('when NOW : la session ne s\'annonce pas son propre geste', !(await lineLater())?.text.includes(`n° ${freed}`) && (await thread(freed)).queue === 'now')
    await outils.taskTool($, { action: 'update', id: freed, status: 'completed', result: 'fait' })
  }

  // ---------- Une session sans rôle : sa liste du poste, avec les mêmes paramètres ----------
  S.role = undefined
  await outils.taskTool($, { action: 'create', subject: 'Arroser', when: 'NOW' })
  await outils.taskTool($, { action: 'create', subject: 'Tailler' })
  check('sans rôle : une place se change par at', /#2 : maintenant, 1/.test(await outils.taskTool($, { action: 'move', id: 2, at: 1 })))
  for (const when of ['n° 12', '2099-01-05']) check(`sans rôle : when ${when} refusé, rien n'est tu`, /seulement NOW/.test(await refusal(() => outils.taskTool($, { action: 'create', subject: 'x', when }))))
  check('sans rôle : why refusé', /rôle/.test(await refusal(() => outils.taskTool($, { action: 'create', subject: 'x', why: 'y' }))))
  check('sans rôle : la liste', /#2 \[en cours\] Tailler[\s\S]*#1 \[maintenant, 2\] Arroser/.test(await outils.taskTool($, { action: 'list' })), await outils.taskTool($, { action: 'list' }))
  S.role = ROLE

  // ---------- Une tâche à soi, abandonnée, puis l'archive ----------
  const cId = num(await outils.taskTool($, { action: 'create', subject: 'Écrire le banc réel', when: '2099-01-05', why: 'la salle ouvre ce jour-là' }))
  await pull()
  list = await outils.taskTool($, { action: 'list' })
  check('task create : une tâche à soi, en Plus tard', new RegExp(`Plus tard :\\n1\\. n° ${cId} `).test(list), list)
  await outils.taskTool($, { action: 'update', id: cId, status: 'dropped', result: 'remplacée par le banc réel' })
  const arch = await outils.taskTool($, { action: 'archive' })
  const isHistory = fs.existsSync(M + '/historique.tsx')
  check('task archive : les closes et leur résultat', (isHistory ? new RegExp(`n° ${cId} · abandonnée le \\d\\d/\\d\\d · `).test(arch) : arch.includes('Écrire le banc réel'))
    && arch.includes('remplacée par le banc réel') && arch.includes('Fait, commit def456.'), arch)

  // ---------- L'historique : l'outil (archive, par GET /history) et la vue de la liste dépliée ----------
  if (isHistory) {
    const historyCalls: string[] = []
    const realFetch = $.http.fetch
    let slow = 0
    $.http.fetch = async (u: string, o: any) => {
      if (u.includes('/history')) historyCalls.push(u.slice(u.indexOf('/history') + 8))
      if (slow && (u.includes('/history') || u.includes('/threads?ids='))) await sleep(slow)
      return realFetch(u, o)
    }
    const found = await outils.taskTool($, { action: 'archive', q: 'banc réel' })
    check('archive q : la tâche abandonnée, son état et son jour, qui → qui, son résultat sur une ligne',
      new RegExp(`n° ${cId} · abandonnée le \\d\\d/\\d\\d · « ${ROLE} » → « ${ROLE} »\\n  remplacée par le banc réel`).test(found)
      && found.includes(`pour « banc réel », parmi ce que « ${ROLE} » peut lire`) && found.includes(`Lire l'échange entier : action get, id ${cId}.`), found)
    check('archive q : rien d\'autre que ce qui a les mots', !found.includes('def456') && !found.includes('La suite'), found)
    const none = await outils.taskTool($, { action: 'archive', q: 'zzzintrouvable' })
    check('archive q : rien trouvé, dit tel', none === `Rien trouvé pour « zzzintrouvable », parmi ce que « ${ROLE} » peut lire.`, none)
    const got = await outils.taskTool($, { action: 'get', id: cId })
    check('get : l\'échange entier d\'un fil clos', got.includes('Écrire le banc réel') && got.includes('remplacée par le banc réel'), got)
    for (let i = 1; i <= 22; i++) {
      const opened = (await as(ROLE, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: `Tâche de pagination ${i}`, queue: 'later' })).body
      await as(ROLE, 'POST', `/threads/${opened.id}/close`, { status: 'faite', result: i === 22 ? 'Faite **22**.' : `Faite ${i}.` }, { version: opened.version })
    }
    const infoId = Number((await as(CTO, 'POST', '/threads', { kind: 'info', to: { actor: ROLE }, subject: 'Info pour l\'historique', text: 'La migration de l\'historique est passée.' })).body?.id)
    const first = await outils.taskTool($, { action: 'archive' })
    const cursor = /before « ([^»]+) »/.exec(first)?.[1]
    check('archive : les 20 plus récentes, l\'info en tête, et de quoi demander la suite', first.startsWith(`Les 20 plus récentes, parmi ce que « ${ROLE} » peut lire :\nn° ${infoId} · info du `)
      && first.includes(`« ${CTO} » → « ${ROLE} »\n  La migration de l'historique est passée.`) && !!cursor && first.endsWith(`La suite : la même action archive, avec before « ${cursor} ».`), first)
    const second = await outils.taskTool($, { action: 'archive', before: cursor })
    const ids = (text: string) => [...text.matchAll(/^n° (\d+)/gm)].map(m => Number(m[1]))
    check('archive before : la page suivante, sans redite', ids(second).length > 0 && !ids(second).some(id => ids(first).includes(id)) && second.includes('Tâche de pagination') === false && second.includes('Faite 2.'), second)
    check('archive before : un repère mal formé, refusé par yah', /before : le repère que donne la page d'avant/.test(await refusal(() => outils.taskTool($, { action: 'archive', before: 'abc' }))))
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
    check('archive until : hier, rien', (await outils.taskTool($, { action: 'archive', until: day(Date.now() - 2 * 86400000) })).startsWith('Rien trouvé'))
    check('archive since : aujourd\'hui, tout', (await outils.taskTool($, { action: 'archive', since: day(Date.now() - 86400000) })).startsWith('Les 20 plus récentes'))
    check('archive : refuse un paramètre d\'une autre action', /archive/.test(await refusal(() => outils.taskTool($, { action: 'archive', subject: 'x' }))))

    // La vue, dans la liste dépliée
    ;(globalThis as any).h = element
    ;(globalThis as any).React = { createElement: (globalThis as any).h, Fragment: 'Fragment' }
    const reg = await import(M + '/register.tsx')
    const { H } = await import(M + '/historique.tsx')
    const viaTool = await reg.runTool($, { tool: 'mcp__yah__task', tool_use_id: 'essai', action: 'archive', q: 'banc réel' }, 'task')
    check('outil task, par son vrai chemin (runTool) : archive accepte q', typeof viaTool?.result === 'string' && viaTool.result.includes(`n° ${cId} · abandonnée le`), viaTool)
    const viaToolMore = await reg.runTool($, { tool: 'mcp__yah__task', tool_use_id: 'essai2', action: 'archive', before: cursor }, 'task')
    check('outil task, par son vrai chemin : archive accepte before', typeof viaToolMore?.result === 'string' && viaToolMore.result.includes('Faite 2.'), viaToolMore)
    const hooks: any[] = []
    reg.register(((event: string, a: any, b?: any) => { hooks.push({ event, matcher: b ? a : undefined, hook: b ?? a }); return { catch: () => undefined } }) as any, {} as any)
    const hookOf = (event: string, pick: (m: any) => boolean) => hooks.find(one => one.event === event && one.matcher && pick(one.matcher))!.hook
    const above = hookOf('ui.render', m => m.component === 'AbovePrompt')
    const keyPrompt = hookOf('ui.key', m => m.component === 'Prompt')
    const historyCmd = hookOf('command.run', m => m.command === 'historique')
    let promptText = ''
    const filled: string[] = []
    $.prompt.read = async () => ({ text: promptText })
    $.prompt.fill = async (o: any) => { filled.push(o.text); return { isFilled: true } }
    $.ui.resolve = () => ({ Box: 'Box', Text: 'Text', Button: 'Button', Input: 'Input' })
    const textOf = (node: any): string => node == null || node === false ? '' : typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('')
      : (node.type === 'Text' || node.type === 'Box' || node.type === 'Button') ? node.children.map(textOf).join(node.type === 'Box' && node.props.flexDirection === 'column' ? '\n' : '') : node.children ? node.children.map(textOf).join('') : ''
    const screen = async () => textOf(await above($, { surface: 'terminal', props: {} }, async () => null))
    // Claude Code laisse 50 ms à un hook de touche : chaque appui est chronométré, les lectures chez yah ralenties.
    const keyTimes: { k: string; ms: number }[] = []
    const press = async (k: string, shift = false) => {
      let passed = false
      const t0 = performance.now()
      await keyPrompt($, { key: k, ...(shift ? { shift: true } : {}), component: 'Prompt', requestId: 'site:prompt' }, async () => { passed = true; return {} })
      keyTimes.push({ k, ms: performance.now() - t0 })
      return passed
    }
    const settle = async () => { for (let i = 0; i < 150 && (H.isLoading || H.opened?.lines[0] === 'Lecture de l\'échange…'); i++) await sleep(20) }
    slow = 150
    const calls = historyCalls.length
    await pull()
    T.isUnfolded = true
    let shown = await screen()
    check('dépliée : ses vues en tête, Historique après les quatre files, le rôle à droite', /Maintenant \d+ · Nouvelles \d+ · Plus tard \d+ · J'attends \d+ · Historique {2}essai dev/.test(shown) && shown.includes('→ : l\'historique'), shown)
    check('ni la relève ni les files ne lisent l\'historique', historyCalls.length === calls, historyCalls.slice(calls))
    const tookRight = !(await press('right'))
    check('→ : la vue se montre avant que la lecture n\'arrive', H.isShown && H.isLoading && (await screen()).includes('Lecture de l\'historique…'))
    await settle()
    check('→ depuis l\'invite vide : pris, une lecture, actor = le rôle', tookRight && H.isShown && historyCalls.length === calls + 1 && historyCalls.at(-1) === `?actor=${encodeURIComponent(ROLE)}&limit=20`, historyCalls.slice(calls))
    shown = await screen()
    check('historique : par jour, avec ses closes et ses infos', shown.includes('Aujourd\'hui') && /19\+ closes · 1\+ info/.test(shown), shown)
    check('historique : l\'heure, le sujet, l\'autre partie, le numéro court', new RegExp(` ▸ \\d\\d:\\d\\d  Info pour l'historique  ${CTO}  n° ${String(infoId).slice(-3)}`).test(shown)
      && /   \d\d:\d\d  Tâche de pagination 22  à soi  n° \d{3}/.test(shown), shown)
    check('historique : ses touches au pied', shown.includes('← → changer de vue · ↑ ↓ choisir · Entrée : ouvrir · / chercher') && shown.includes('↓ la suite'), shown)
    if (process.env.MONTRER) console.log('ÉCRAN 1\n' + shown)
    check('↓ : la ligne d\'après', !(await press('down')) && H.at === 1)
    const tookEnter = !(await press('return'))
    await settle()
    check('Entrée : l\'échange s\'ouvre sous la ligne', tookEnter && H.opened?.id === H.rows[1]!.id && H.opened!.lines.length > 0 && !H.opened!.lines[0]!.startsWith('GET '), H.opened)
    shown = await screen()
    check('échange : chaque message à son heure, son auteur, le geste et le résultat', /\d\d:\d\d essai dev : Tâche de pagination 22[\s\S]*\d\d:\d\d essai dev — faite : Faite 22\./.test(shown) || /\d\d:\d\d essai dev — faite : Faite 22\./.test(shown), shown)
    if (process.env.MONTRER) console.log('ÉCRAN 2\n' + shown)
    check('Entrée encore : l\'échange se replie', !(await press('return')) && H.opened === undefined)
    for (let i = 0; i < 19; i++) { await press('down'); await settle() }
    check('↓ passé la 20e ligne : la page suivante, par before', H.at === 20 && H.rows.length > 20 && /^\?actor=[^&]+&before=\d+-\d+&limit=20$/.test(historyCalls.at(-1)!), { at: H.at, rows: H.rows.length, last: historyCalls.at(-1) })
    shown = await screen()
    check('la ligne choisie reste à l\'écran, ce qui est au-dessus est compté', / ▸ \d\d:\d\d  /.test(shown) && /↑ \d+ plus récentes?/.test(shown), shown)
    const tookSlash = !(await press('/', true))
    await settle()
    check('« / » (Maj+: sur un clavier AZERTY) : /historique dans l\'invite', tookSlash && filled.at(-1) === '/historique ')
    const said = await historyCmd($, { args: 'banc réel' })
    shown = await screen()
    check('/historique <mots> : la recherche, et elle seule', H.query === 'banc réel' && shown.includes('Recherche « banc réel »') && shown.includes('Écrire le banc réel') && !shown.includes('Tâche de pagination')
      && historyCalls.at(-1) === `?actor=${encodeURIComponent(ROLE)}&q=${encodeURIComponent('banc réel')}&limit=20`, { said, shown, last: historyCalls.at(-1) })
    await historyCmd($, { args: '' })
    shown = await screen()
    check('/historique sans mots : tout', H.query === '' && !shown.includes('Recherche') && shown.includes('Info pour l\'historique'), shown)
    const settled = historyCalls.length
    await screen(); await screen(); await pull()
    check('le rendu et la relève ne relisent pas l\'historique', historyCalls.length === settled, historyCalls.slice(settled))
    promptText = 'du texte'
    check('invite non vide : les touches suivent leur cours', await press('left') && await press('down') && await press('return') && H.isShown)
    promptText = ''
    check('← : les files reprennent', !(await press('left')) && !H.isShown && !(await screen()).includes('Aujourd\'hui'))
    check('← dans les files : suit son cours', await press('left'))
    T.isUnfolded = false
    check('repliée : ← → suivent leur cours', await press('right') && !H.isShown)
    const late = keyTimes.filter(one => one.ms >= 50)
    check('chaque touche répond en moins de 50 ms, lectures de yah ralenties de 150 ms', keyTimes.length > 20 && late.length === 0, late)
    $.http.fetch = realFetch
  }

  // ---------- Les demandes tapées à l'invite ----------
  await pull()
  tasks.personSays($, 'Peux-tu regarder pourquoi la ligne ne part pas ?', Date.now())
  await sleep(600)
  const localList = await tasks.readTasks($)
  const req = localList.tasks.find((x: any) => x.isRequest)
  check('invite : la demande du poste a le numéro de son fil', !!req?.thread, localList.tasks)
  t = await thread(req?.thread)
  check('invite : un fil de la personne au rôle, canal invite, en maintenant, lu par le rôle',
    t?.author === PERSON && t.channel === 'invite' && low(t.assignee) === ROLE && t.queue === 'now' && readerOf(t, ROLE)?.unread === 0, t)
  T.isPersonTurn = true; T.personTurnAt = req?.turnAt
  await tasks.turnEnds($, 'La ligne attendait la fin du tour : corrigé.')
  await sleep(400)
  t = await thread(req?.thread)
  check('invite : close à la fin du tour, avec le début de la réponse', t?.status === 'faite' && t.messages.at(-1).text === 'La ligne attendait la fin du tour : corrigé.', t?.messages?.at(-1))
  T.isPersonTurn = false

  // ---------- Une demande à deux : la session donne le tour à la personne, sa réponse le lui rend ----------
  const taskDef = ((await as(ROLE, 'GET', '/tools')).body.tools as any[]).find(one => one.name === 'task')
  if (taskDef.inputSchema.properties.turn) {
    const give = (id: number, result: string) => outils.taskTool($, { action: 'update', id, turn: 'personne', result })
    const inBand = async (id: number) => { await pull(); await vues.fetchBandBodies($); await tasks.refreshTasks($); return T.band.find((x: any) => x.id === id) }
    const lineAbout = async (id: number) => { const line = await fils.newsLine($); return line?.text.split('\n').find((x: string) => x.includes(`n° ${id}`)) }
    const fromPage = (id: number, version: number, upTo: number, text: string) => as(ROLE, 'POST', `/threads/${id}/close`, { status: 'faite', result: text, upTo }, { channel: 'bandeau', version })
    for (const who of ['à elle-même', 'd\'un autre rôle', 'tapée']) {
      let id: number
      if (who === 'à elle-même') id = num(await outils.taskTool($, { action: 'create', subject: 'Choisir la couleur' }))
      else if (who === 'tapée') id = Number((await as(ROLE, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: 'Choisir la forme', text: 'Quelle forme ?' }, { channel: 'invite' })).body?.id)
      else id = Number((await as(CTO, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: 'Choisir la taille', text: 'x' })).body?.id)
      await outils.sendTool($, { action: 'read', id })
      const gave = await give(id, 'Rouge ou bleu ?')
      check(`à deux, ${who} : le tour est donné`, gave.includes('le tour est à'), gave)
      const shown = await inBand(id)
      check(`à deux, ${who} : au bandeau de la session, avec son texte`, String(shown?.result ?? '').includes('Rouge ou bleu ?') && !shown.held, shown ?? T.band.map((x: any) => x.id))
      // Le message qui donne le tour en tête ; ce qui précède à part.
      check(`à deux, ${who} : en tête, le seul message qui donne le tour`, shown?.isPassed === true && shown.result === 'Rouge ou bleu ?' && (who !== 'd\'un autre rôle' || /— « essai cto » .*: x/.test(shown.before ?? '')), shown)
      if (who === 'd\'un autre rôle') {
        // Dessiné : replié, sa première phrase (un point sans blanc ne coupe pas) ; agrandi, le geste en tête, l'échange replié.
        const id = Number((await as(CTO, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: 'Choisir le fond', text: 'Détail écrit pour la session.' }, {})).body?.id)
        await outils.sendTool($, { action: 'read', id })
        const again = await give(id, 'Ouvre exemple.com et choisis. Est-ce clair ?')
        await inBand(id)
        const drawn: string[] = []
        const regs: any[] = []
        const reg = regMod
        reg.register(((event: string, m: any, hook?: any) => { regs.push({ event, matcher: hook ? m : undefined, hook: hook ?? m }); return { catch: () => undefined } }) as any, {} as any)
        const hookFor = (component: string) => regs.find(one => one.event === 'ui.render' && one.matcher?.component === component && (component !== 'Pane' || one.matcher.requestId === 'band'))!.hook
        const resolved = $.ui.resolve
        $.ui.resolve = () => ({ Box: 'Box', Text: 'Text', Button: 'Button', Input: 'Input' })
        const text = (n: any): string => n == null || n === false ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(text).join('') : (n.props?.label ? `[${n.props.label}]` : '') + (n.children ?? []).map(text).join(n.type === 'Box' && n.props.flexDirection === 'column' ? '\n' : '')
        const draw = async (component: string) => text(await hookFor(component)($, { surface: 'terminal', props: {} }, async () => null))
        T.bandAt = T.band.findIndex((x: any) => x.id === id)
        const folded = await draw('AbovePrompt'), open = await draw('Pane')
        $.ui.resolve = resolved
        drawn.push(folded, open)
        check('replié : la première phrase du message qui donne le tour', again.includes('le tour est à') && folded.includes('Ouvre exemple.com et choisis.') && !folded.includes('Est-ce clair'), drawn)
        check('agrandi : « À toi de faire » en tête, l\'échange d\'avant replié', open.includes('À toi de faire') && open.includes('Est-ce clair ?') && open.includes("▸ L'échange avant") && !open.includes('Détail écrit pour la session.'), drawn)
      }
      check(`à deux, ${who} : dans J'attends`, T.awaited.some((x: any) => x.id === id), T.awaited.map((x: any) => x.id))
      submitted.length = 0
      const dropped = await refusal(() => vues.bandAct($, id, vues.NO_ANSWER))
      check(`à deux, ${who} : écarter ne l'abandonne pas`, !!dropped && (await thread(id)).status === 'ouverte', dropped)
      const refused = await refusal(() => vues.bandAct($, id, 'Rouge'))
      await sleep(300)
      let seen = await thread(id)
      check(`à deux, ${who} : la réponse rend le tour, l'en-tête reste ouvert`, !refused && seen.status === 'ouverte' && low(seen.assignee) === ROLE, { refused, seen })
      check(`à deux, ${who} : elle quitte le bandeau`, !(await inBand(id)), T.band)
      check(`à deux, ${who} : la session l'apprend par un tour`, submitted.some(x => x.includes(`n° ${id}`) && x.includes('Rouge')), submitted)
      check(`à deux, ${who} : pas annoncée une seconde fois`, !(await lineAbout(id)))
      // Un second tour, dont la réponse vient d'ailleurs que du bandeau de cette session.
      await give(id, 'Clair ou foncé ?')
      seen = await thread(id)
      const back = await fromPage(id, seen.version, seen.last.id, 'Foncé')
      check(`à deux, ${who} : un second tour revient aussi`, back.status === 200, back)
      await pull()
      const said = await lineAbout(id)
      check(`à deux, ${who} : annoncée aussitôt, la personne te rend la main`, !!said && said.includes('la personne te rend la main'), said)
      check(`à deux, ${who} : rouvrirait la session fermée`, (await yah.threadHeaders($)).some((x: any) => x.id === id && threadsMod.wakeCause(ROLE, [x])))
      await outils.sendTool($, { action: 'read', id })
      seen = await thread(id)
      const over = await as(ROLE, 'POST', `/threads/${id}/close`, { status: 'abandonnee', result: 'essai fini', upTo: seen.last.id }, { channel: 'bandeau', version: seen.version })
      check(`à deux, ${who} : la personne la clôt`, over.status === 200, over)
      await pull()
      const ended = await lineAbout(id)
      if (who === 'tapée') check('à deux, tapée : seul le tour qui revient s\'annonce, pas sa fin', !ended, ended)
      await outils.sendTool($, { action: 'read', id })
    }
    // Les réponses proposées pour un tour, puis « C'est fait ».
    if (taskDef.inputSchema.properties.options) {
      const id = num(await outils.taskTool($, { action: 'create', subject: 'Choisir le bois' }))
      await outils.taskTool($, { action: 'update', id, turn: 'personne', result: 'Chêne ou pin ?', options: ['Chêne', 'Pin'] })
      check('à deux, réponses proposées : au bandeau', JSON.stringify((await inBand(id))?.options) === '["Chêne","Pin"]', T.band)
      submitted.length = 0
      const refused = await refusal(() => vues.bandAct($, id, 'Pin'))
      await sleep(300)
      let seen = await thread(id)
      check('à deux, réponses proposées : le choix rend le tour, sans clore', !refused && seen.status === 'ouverte' && low(seen.assignee) === ROLE && submitted.some(x => x.includes(`n° ${id}`) && x.includes('Pin')), { refused, seen, submitted })
      await give(id, 'Je l\'ai posé, ça va ?')
      check('à deux, tour suivant sans réponse proposée : celles d\'avant ont disparu', !(await inBand(id))?.options?.length, T.band)
      submitted.length = 0
      const closed = await refusal(() => vues.bandAct($, id, undefined, true))
      await sleep(300)
      seen = await thread(id)
      check('à deux, « C\'est fait » : close, et la session l\'apprend une fois', !closed && seen.status === 'faite' && submitted.filter(x => x.includes(`n° ${id}`) && x.includes("C'est fait")).length === 1 && !submitted.some(x => x.includes('reprends-la')), { closed, seen, submitted })
      check('à deux, « C\'est fait » : ni bandeau, ni annonce de plus', !(await inBand(id)) && !(await lineAbout(id)), T.band)
      // « Plus la peine » : la tâche à deux s'arrête, avec le mot ajouté ; une question ne s'arrête pas ainsi.
      const moot = num(await outils.taskTool($, { action: 'create', subject: 'Commander la corde' }))
      await outils.taskTool($, { action: 'update', id: moot, turn: 'personne', result: 'Commande-la.' })
      await inBand(moot)
      submitted.length = 0
      const notMoot = await refusal(() => vues.bandAct($, moot, 'On en a déjà.', false, false, undefined, true))
      await sleep(300)
      seen = await thread(moot)
      check('à deux, « Plus la peine » : abandonnée, et la session l\'apprend une fois, avec le mot', !notMoot && seen.status === 'abandonnee' && JSON.stringify(seen.messages.at(-1)).includes('Plus la peine. On en a déjà.') && submitted.filter(x => x.includes(`n° ${moot}`) && x.includes('Plus la peine. On en a déjà.')).length === 1 && !submitted.some(x => x.includes('reprends-la')), { notMoot, seen, submitted })
      check('à deux, « Plus la peine » : ni bandeau, ni annonce de plus', !(await inBand(moot)) && !(await lineAbout(moot)), T.band)
      const alone = num(await outils.askTool($, { action: 'ask', subject: 'Une question', text: 'Oui ?', options: ['Oui', 'Non'], priority: 'P3', about: 'essai-question-seule' }))
      await inBand(alone)
      const wrong = await refusal(() => vues.bandAct($, alone, undefined, true))
      check('une question ordinaire ne se clôt pas par « C\'est fait »', !!wrong && (await thread(alone)).status === 'ouverte', wrong)
      const kept = await refusal(() => vues.bandAct($, alone, undefined, false, false, undefined, true))
      check('une question ordinaire ne s\'arrête pas par « Plus la peine »', !!kept && (await thread(alone)).status === 'ouverte', kept)
      await vues.bandAct($, alone, 'Oui')
      await sleep(300)
    }
    // « Non, fais-le toi » : la tâche revient à la session, qui la porte seule et la clôt.
    if (taskDef.inputSchema.properties.options) for (const who of ['de la session', 'tapée']) {
      const id = num(await outils.taskTool($, { action: 'create', subject: `Trier les graines (${who})` }))
      await outils.taskTool($, { action: 'update', id, turn: 'personne', result: 'Trie-les.' })
      const shown = await inBand(id)
      check(`rendre, ${who} : la tâche peut l'être`, !!shown?.isHandable, shown ?? T.band.map((x: any) => x.id))
      submitted.length = 0
      const refused = await refusal(() => vues.bandAct($, id, undefined, false, true))
      await sleep(300)
      await pull()
      let seen = await thread(id)
      if (refused?.includes('Not Found')) throw new Error('ce serveur ne sait pas rendre')
      check(`rendre, ${who} : la session la porte seule, ouverte`, !refused && seen.status === 'ouverte' && low(seen.assignee) === ROLE && !seen.partner, { refused, seen })
      check(`rendre, ${who} : la session l'apprend par un tour, une fois`, submitted.filter(x => x.includes(`n° ${id}`) && x.includes('Non, fais-le toi') && x.includes('action read')).length === 1, submitted)
      check(`rendre, ${who} : ni bandeau, ni annonce de plus`, !(await inBand(id)) && !(await lineAbout(id)), T.band)
      check(`rendre, ${who} : dans les tâches de la session`, T.mine.some((x: any) => x.id === id), T.mine.map((x: any) => x.id))
      const read = await outils.sendTool($, { action: 'read', id })
      check(`rendre, ${who} : la consigne de yah se lit`, String(read).includes('Tu portes cette tâche seul'), read)
      // Rendue d'ailleurs : la ligne le dit, et rouvrirait la session fermée.
      await give(id, 'Encore toi ?')
      seen = await thread(id)
      const back = await as(ROLE, 'POST', `/threads/${id}/hand-over`, { upTo: seen.last.id }, { channel: 'bandeau' })
      check(`rendre, ${who}, d'ailleurs : accepté`, back.status === 200, back)
      await pull()
      const said = await lineAbout(id)
      check(`rendre, ${who}, d'ailleurs : la personne te rend la tâche`, !!said && said.includes('la personne te rend'), said)
      check(`rendre, ${who}, d'ailleurs : rouvrirait la session fermée`, (await yah.threadHeaders($)).some((x: any) => x.id === id && threadsMod.wakeCause(ROLE, [x])))
      await outils.sendTool($, { action: 'read', id })
      await outils.taskTool($, { action: 'update', id, status: 'completed', result: 'trié' })
      await pull()
      check(`rendre, ${who} : la session la clôt elle-même`, (await thread(id)).status === 'faite', await thread(id))
    }
    // « Plus tard » : les jours proposés et la date tapée, le même jour n'y est qu'une fois.
    {
      const friday = new Date(2027, 0, 1, 9).getTime()
      const said = (due?: string) => jours.dayChoices(friday, due).map((d: any) => `${d.label}=${d.until}`).join(' | ')
      check('plus tard : échéance à venir en tête, puis demain, lundi, une semaine', said('2027-01-12') === 'Le 12 janvier, jour prévu=2027-01-12 | Demain=2027-01-02 | Lundi=2027-01-04 | Dans une semaine=2027-01-08', said('2027-01-12'))
      check('plus tard : deux choix le même jour n\'en font qu\'un, le premier ; une échéance passée ne se propose pas', said('2027-01-02') === 'Le 2 janvier, jour prévu=2027-01-02 | Lundi=2027-01-04 | Dans une semaine=2027-01-08' && said('2026-12-01').startsWith('Demain='), [said('2027-01-02'), said('2026-12-01')])
      const typed = ['12/01', '12 janvier', '2027-01-12', '1er février', '31/02', '01/01', '30/12/2026', 'bientôt'].map(t => jours.typedDay(t, friday))
      check('autre jour : lu, ou rien quand c\'est illisible ou pas après aujourd\'hui', JSON.stringify(typed) === JSON.stringify(['2027-01-12', '2027-01-12', '2027-01-12', '2027-02-01', null, null, null, null]) && jours.typedDay('05/01', new Date(2026, 11, 28).getTime()) === '2027-01-05' && jours.typedDay('05/01', new Date(2027, 0, 10).getTime()) === undefined && jours.longDay('2027-01-12') === 'mardi 12 janvier 2027', typed)
    }
    // Le bandeau dessiné : les boutons dans l'ordre du site, « Plus tard » ouvre les jours, le choix range.
    {
      const id = num(await outils.taskTool($, { action: 'create', subject: 'Relire le bon', due: '2099-01-05' }))
      await outils.taskTool($, { action: 'update', id, turn: 'personne', result: 'Dis si le bon est juste.', options: ['Juste'] })
      await inBand(id)
      const regs: any[] = []
      regMod.register(((event: string, m: any, hook?: any) => { regs.push({ event, matcher: hook ? m : undefined, hook: hook ?? m }); return { catch: () => undefined } }) as any, {} as any)
      const hookFor = (event: string, component: string) => regs.find(one => one.event === event && one.matcher?.component === component && (component !== 'Pane' || one.matcher.requestId === 'band'))!.hook
      const resolved = $.ui.resolve
      $.ui.resolve = () => ({ Box: 'Box', Text: 'Text', Button: 'Button', Input: 'Input' })
      const text = (n: any): string => n == null || n === false ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(text).join('') : (n.props?.label ? `[${n.props.label}]` : '') + (n.children ?? []).map(text).join(n.type === 'Box' && n.props.flexDirection === 'column' ? '\n' : '')
      const panes = $.ui.panes
      $.ui.panes = async () => []
      const draw = async () => text(await hookFor('ui.render', 'AbovePrompt')($, { surface: 'terminal', props: {} }, async () => null))
      const press = async (key: string) => { await hookFor('ui.key', 'AbovePrompt')($, { key, component: 'AbovePrompt' }, async () => ({})); await sleep(300) }
      T.isBandHidden = false
      T.bandAt = T.band.findIndex((x: any) => x.id === id)
      const first = await draw()
      console.log(first)
      check('bandeau : les réponses, C\'est fait, Répondre, Non fais-le toi, Plus tard, puis à part', /\[1\. Juste\].*\[8\. C'est fait\]\[4\. Plus la peine\]\[E\. Répondre\].*\[5\. Plus tard\].*\[A\. Agrandir\]/s.test(first) && !first.includes('Annuler') && !first.includes('Écarter') && !first.includes('revient'), first)
      await press('5')
      const days = await draw()
      console.log(days)
      check('plus tard : les jours, rien de rangé', days.includes('[1. Le 5 janvier, jour prévu][2. Demain]') && days.includes('Autre jour]') && days.includes('Plus tard : quel jour ?') && days.includes('[C. Retour]') && !days.includes("C'est fait") && !(await thread(id)).reminders?.length, days)
      await press('8')
      check('plus tard : un chiffre sans bouton ne fait rien', (await thread(id)).status === 'ouverte', await thread(id))
      await press('2')
      await pull()
      const seen = await thread(id)
      check('plus tard : le choix range au jour dit', seen.status === 'ouverte' && JSON.stringify(seen.reminders) === JSON.stringify([jours.dayChoices(Date.now())[0]!.until]) && !(await inBand(id)), seen)
      // « Autre jour » : la date se tape dans la vue, se relit en clair, puis se confirme.
      {
        const other = num(await outils.taskTool($, { action: 'create', subject: 'Commander les plants' }))
        await outils.taskTool($, { action: 'update', id: other, turn: 'personne', result: 'Quand tu peux.' })
        await inBand(other)
        T.bandAt = T.band.findIndex((x: any) => x.id === other)
        const opened = $.ui.open
        const focused = $.ui.focus
        $.ui.focus = async () => ({})
        $.ui.open = async () => ({ isPlaced: true })
        const find = (n: any, label: string): any => !n || typeof n !== 'object' ? undefined : Array.isArray(n) ? n.map(one => find(one, label)).find(Boolean) : n.props?.label === label ? n : find(n.children, label)
        const tree = () => hookFor('ui.render', 'Pane')($, { surface: 'terminal', props: {} }, async () => null)
        const typeKey = async (key: string) => { let passed = false; await hookFor('ui.key', 'Pane')($, { key, component: 'Pane', requestId: 'band' }, async () => { passed = true; return {} }); await sleep(100); return passed }
        await press('5'); await press('4')
        check('autre jour : le champ de date, dans la vue, sans bouton à chiffre', !!find(await tree(), 'Jour') && await typeKey('1') && !(await thread(other)).reminders?.length, text(await tree()))
        find(await tree(), 'Jour').props.onSubmit('bientôt'); await sleep(100)
        check('autre jour : date illisible, rien ne part et c\'est dit', text(await tree()).includes('Date illisible ou passée : rien n\'est parti.') && !(await thread(other)).reminders?.length, text(await tree()))
        find(await tree(), 'Jour').props.onSubmit('12/03/2099'); await sleep(100)
        check('autre jour : relue en clair avant l\'envoi', text(await tree()).includes('Elle reviendra jeudi 12 mars 2099.') && !(await thread(other)).reminders?.length, text(await tree()))
        await typeKey('1'); await sleep(200); await pull()
        check('autre jour : confirmée, elle est rangée à ce jour', JSON.stringify((await thread(other)).reminders) === '["2099-03-12"]', await thread(other))
        $.ui.open = opened
        await sleep(400)
        $.ui.focus = focused ?? (async () => ({}))
        await outils.taskTool($, { action: 'update', id: other, status: 'dropped', result: 'essai fini' }).catch(() => undefined)
      }
      // Une question à trois réponses se range aussi : le 5 n'en presse aucune, et elle revient comme question.
      {
        const asked = num(await outils.askTool($, { action: 'ask', subject: 'Le bois du banc', text: 'Lequel ?', options: ['Chêne', 'Pin', 'Frêne'], priority: 'P3', about: 'essai-question-rangee' }))
        await inBand(asked)
        T.bandAt = T.band.findIndex((x: any) => x.id === asked)
        const shown = await draw()
        check('question : ses réponses, Répondre, Plus tard, Écarter', /\[3\. Frêne\]\[E\. Répondre\]\[5\. Plus tard\]\[9\. Écarter\]/.test(shown) && !shown.includes("C'est fait"), shown)
        await press('5')
        const open = await draw()
        check('question, plus tard : les jours à la place des réponses, rien de rangé', open.includes('[1. Demain]') && open.includes('Autre jour]') && !open.includes('Chêne]') && !(await thread(asked)).reminders?.length, open)
        await press('C')
        check('question, plus tard : « Retour » rend les réponses', (await draw()).includes('[1. Chêne]'), await draw())
        submitted.length = 0
        await press('5'); await press('1'); await pull()
        let seen = await thread(asked)
        check('question : rangée au jour dit, ouverte, sans réponse ni tour pour la session', seen.status === 'ouverte' && seen.assignee === 'personne' && JSON.stringify(seen.reminders) === JSON.stringify([jours.dayChoices(Date.now())[0]!.until]) && !(await inBand(asked)) && !submitted.length && !(await lineAbout(asked)), { seen, submitted, band: T.band })
        const back = await as(ROLE, 'POST', `/threads/${asked}/put-off`, { until: null, upTo: seen.last.id }, { channel: 'bandeau' })
        await pull()
        const again = await inBand(asked)
        check('question : revenue, elle se décide avec les mêmes réponses', back.status === 200 && again?.status === 'to_you' && JSON.stringify(again.options) === '["Chêne","Pin","Frêne"]', { back, again })
        await vues.bandAct($, asked, 'Pin')
        await sleep(300)
        seen = await thread(asked)
        check('question : revenue, sa réponse la clôt', seen.status === 'faite', seen)
      }
      $.ui.resolve = resolved
      $.ui.panes = panes
      await outils.taskTool($, { action: 'update', id, status: 'dropped', result: 'essai fini' }).catch(() => undefined)
    }
    // Ranger : la tâche quitte le bandeau jusqu'à son jour, sans tour pour la session.
    if (taskDef.inputSchema.properties.options) {
      const id = num(await outils.taskTool($, { action: 'create', subject: 'Préparer la réunion', due: '2099-01-05' }))
      await outils.taskTool($, { action: 'update', id, turn: 'personne', result: 'Le jour venu.' })
      const shown = await inBand(id)
      check('ranger : la tâche porte son échéance, que « Plus tard » propose', shown?.due === '2099-01-05' && jours.dayChoices(Date.now(), shown.due)[0]?.label === 'Le 5 janvier, jour prévu', shown)
      submitted.length = 0
      const refused = await refusal(() => vues.bandAct($, id, undefined, false, false, shown.due))
      await sleep(300)
      await pull()
      let seen = await thread(id)
      if (refused?.includes('Not Found')) throw new Error('ce serveur ne sait pas ranger')
      check('ranger : la personne la porte toujours, avec son jour', !refused && seen.status === 'ouverte' && seen.assignee === 'personne' && JSON.stringify(seen.reminders) === '["2099-01-05"]', { refused, seen })
      check('ranger : hors du bandeau, aucun tour ni ligne', !(await inBand(id)) && !submitted.length && !(await lineAbout(id)), { band: T.band, submitted })
      check('ranger : ne rouvrirait pas la session fermée', !(await yah.threadHeaders($)).some((x: any) => x.id === id && threadsMod.wakeCause(ROLE, [x])))
      // Le jour venu, yah vide ses rappels : ici, le même geste sans jour.
      const back = await as(ROLE, 'POST', `/threads/${id}/put-off`, { until: null, upTo: seen.last.id }, { channel: 'bandeau' })
      await pull()
      const told = await lineAbout(id)
      check('rangée ou ressortie d\'ailleurs : aucune ligne pour la session, qu\'elle ne rouvre pas', !told && !(await yah.threadHeaders($)).some((x: any) => x.id === id && threadsMod.wakeCause(ROLE, [x])), { told, head: (await thread(id)).readers })
      check('ranger : revenue, elle est de nouveau à faire, sans relancer la session', back.status === 200 && (await inBand(id))?.status === 'to_you', { back, band: T.band })
      await vues.bandAct($, id, undefined, true)
      await sleep(300)
      // Rangée par l'agent en donnant le tour : un message à lire, « Lu », puis plus rien.
      const later = num(await outils.taskTool($, { action: 'create', subject: 'Confirmer la salle' }))
      const given = await outils.taskTool($, { action: 'update', id: later, turn: 'personne', result: 'Rien à faire avant.', when: '2099-02-01', why: 'la réunion est ce jour-là' })
      const unread = await inBand(later)
      check('rangée en la donnant : un message à lire, sans les boutons d\'une tâche', unread?.status === 'to_read' && !unread.isShared, { given, unread })
      await vues.bandAct($, later, undefined)
      await sleep(300)
      await pull()
      seen = await thread(later)
      check('« Lu » : ouverte, hors du bandeau', seen.status === 'ouverte' && !(await inBand(later)), { seen, band: T.band })
      await outils.taskTool($, { action: 'update', id: later, status: 'dropped', result: 'essai fini' }).catch(() => undefined)
    }
    // Une tâche confiée à la personne seule : sans réponses proposées.
    // L'outil ask impose ses réponses : celle-ci naît par l'API, depuis cette session.
    const errand = Number(((await yah.openThread($, { kind: 'demande', to: { actor: PERSON }, subject: 'Signer le devis', text: 'Il est dans ta boîte.' } as any)) as any).id)
    const asked = num(await outils.askTool($, { action: 'ask', subject: 'Quel devis ?', text: 'A ou B ?', options: ['A', 'B'], priority: 'P3', about: 'essai-question-apres' }))
    await inBand(errand)
    const at = (id: number) => T.band.findIndex((x: any) => x.id === id)
    check('à décider passe avant à faire, même arrivée après', at(asked) >= 0 && at(asked) < at(errand), T.band.map((x: any) => x.id))
    submitted.length = 0
    const undone = await refusal(() => vues.bandAct($, errand, undefined, true))
    await sleep(300)
    const signed = await thread(errand)
    // Un serveur plus ancien n'a pas la route : le geste est gardé, et le bandeau le dit.
    const kept = num(await outils.taskTool($, { action: 'create', subject: 'Ranger la serre' }))
    await outils.taskTool($, { action: 'update', id: kept, turn: 'personne', result: 'À toi.' })
    await inBand(kept)
    const usual = $.http.fetch
    $.http.fetch = async (url: string, o: any) => url.endsWith('/hand-over') ? { status: 404, text: '{"detail":"aucune route de machine à cette adresse"}' } : usual.call($.http, url, o)
    const older = await refusal(() => vues.bandAct($, kept, undefined, false, true))
    await inBand(kept)
    check('un yah sans la route : geste gardé, montré en attente, rien de refusé', !older && !!T.band.find((x: any) => x.id === kept)?.held, { older, band: T.band.find((x: any) => x.id === kept) })
    $.http.fetch = usual
    // La route revenue : le geste gardé part seul, sous sa clé.
    vues.replayBand($, Date.now() - 600_000)
    await sleep(800)
    await pull()
    const later = await thread(kept)
    check('la route revenue : le geste gardé part seul', low(later.assignee) === ROLE && !later.partner, later)
    await outils.sendTool($, { action: 'read', id: kept })
    await outils.taskTool($, { action: 'update', id: kept, status: 'completed', result: 'rangée' })
    check('une tâche pour toi, « C\'est fait » : close, avec « Fait. », et la session l\'apprend', !undone && signed.status === 'faite' && JSON.stringify(signed.messages.at(-1)).includes('Fait.') && submitted.some(x => x.includes(`n° ${errand}`) && x.includes("C'est fait")), { undone, signed, submitted })
    await vues.bandAct($, asked, 'A')
    await sleep(300)
  }

  // ---------- La relève incrémentale ----------
  await pull()
  const c1 = cache()
  await pull()
  const c2 = cache()
  check('relève : rien de neuf, le cache ne bouge pas (304)', c2.seq === c1.seq && c2.threads.length === c1.threads.length, { c1: c1.seq, c2: c2.seq })
  const info = await as(CTO, 'POST', '/threads', { kind: 'info', to: { actor: ROLE }, subject: 'Pour info', text: 'Rien à faire.' })
  await pull()
  const c3 = cache()
  check('relève : incrémentale, le nouveau fil et le repère avancé', c3.seq > c2.seq && c3.threads.some((x: any) => x.id === info.body?.id) && c3.fullAt === c2.fullAt, { info, seq: c3.seq })
  check('ligne : une info seule n\'ouvre aucun tour, même une demi-heure après', !(await lineLater())?.text.includes('« Pour info »'))
  const line3 = await fils.newsLine($, 'joined')
  check('ligne : elle se joint au tour ouvert par autre chose', !!line3 && line3.text.includes(`info de « essai cto » : « Pour info »`), line3)
  await outils.sendTool($, { action: 'read', ids: [info.body?.id] })

  // ---------- Le rappel ----------
  const answered = Number((await as(ROLE, 'POST', '/threads', { kind: 'demande', to: { actor: CTO }, subject: 'Une réponse à lire', text: 'x' })).body?.id)
  await as(CTO, 'POST', `/threads/${answered}/messages`, { text: 'Voici.' })
  await pull()
  submitted.length = 0
  vues.noteTurnEnd(); await vues.noteStart($); await inHalfAnHour(() => vues.deliverLine($))
  await sleep(100)
  check('rappel : « maintenant » vide, seuls les fils nouveaux sont annoncés', submitted.length === 1 && submitted[0].includes(`n° ${answered}`) && !submitted[0].includes('Rappel de tes tâches'), submitted)
  await outils.taskTool($, { action: 'create', subject: 'Tâche du rappel' })
  await pull()
  const recalled = threadsMod.viewsOf(ROLE, await yah.threadHeaders($)).now[0]
  submitted.length = 0
  vues.noteCompacted(); vues.noteTurnEnd(); await vues.deliverLine($)
  await sleep(100)
  check('rappel : avec une tâche, aucun tour', !submitted.length, submitted)
  const reminder = await vues.takeReminder($)
  check('rappel : joint au tour suivant, Maintenant et les comptes, une seule fois', !!reminder && reminder.includes('Rappel de tes tâches (« essai dev »)') && reminder.includes('Tâche du rappel') && /Nouvelles : \d+( · Infos : \d+)? · Plus tard : \d+ · J'attends : \d+/.test(reminder) && !(await vues.takeReminder($)), reminder)
  await outils.taskTool($, { action: 'update', id: recalled?.id, status: 'dropped', result: 'essai fini' })

  // ---------- etat ----------
  const said = await etat.etatText($, ROLE)
  // Le poste d'essai n'a ni fiches ni groupes adoptés (pas de /sync) : etat répond sans le bloc du rôle.
  // Sa part tirée des fils (viewsOf, yahClosed) est couverte par les vues et l'archive.
  check('role etat : répond (sans fiche sur le poste d\'essai)', said.startsWith('État de 1 rôle(s)') && said.includes('Pas de fiche dans yah'), said)

  // ---------- Les quatre vues du mod, comme celles du serveur ----------
  await pull()
  const mine = threadsMod.viewsOf(ROLE, await yah.threadHeaders($))
  const srv = (await as(ROLE, 'GET', `/actors/${encodeURIComponent(ROLE)}/views`)).body
  const ids = (v: any[], isOrdered = false) => { const out = v.map((x: any) => x.id); return (isOrdered ? out : out.sort((a: number, b: number) => a - b)).join() }
  for (const k of ['news', 'now', 'later', 'waiting'] as const) {
    check(`vues : ${k} comme le serveur`, ids(mine[k], k === 'now' || k === 'later') === ids(srv[k], k === 'now' || k === 'later'), { mod: ids(mine[k], true), yah: ids(srv[k], true) })
  }

  // ---------- Sa propre clôture ne lui est pas annoncée ----------
  const forMe = Number((await as(CTO, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: 'À clore par moi', text: 'x' })).body?.id)
  await pull()
  const firstLine = await lineLater()
  await firstLine?.note()
  await outils.taskTool($, { action: 'update', id: forMe, status: 'completed', result: 'fait' })
  await pull()
  const lineAfterClose = await lineLater()
  check('ligne : sa propre clôture ne lui est pas annoncée', !lineAfterClose || !lineAfterClose.text.includes(`n° ${forMe}`), lineAfterClose)
  const reopened = await as(CTO, 'POST', `/threads/${forMe}/reopen`, { text: 'Pas fini : une suite ?' })
  check('essai cto rouvre le fil', reopened.status === 200, reopened)
  await pull()
  const lineAfterReply = await lineLater()
  check('ligne : le fil revient s\'il bouge encore, par un autre', !!lineAfterReply && lineAfterReply.text.includes(`n° ${forMe}`), lineAfterReply)

  // ---------- Un message d'un autre, pas lu, puis le sien ----------
  await lineAfterReply?.note()
  await as(CTO, 'POST', `/threads/${forMe}/messages`, { text: 'Une précision.' })
  await outils.sendTool($, { reply_to: forMe, message: 'Je m\'en occupe.' })
  await pull()
  const masked = await lineLater()
  check('ligne : le message d\'un autre, caché par le sien, est annoncé', !!masked && new RegExp(`n° ${forMe}, \\d messages? non lus? sur`).test(masked.text), masked?.text)
  await masked?.note()
  check('ligne : une seule fois', !(await lineLater())?.text.includes(`n° ${forMe}`))

  // ---------- Un numéro que le cache du poste n'a pas encore ----------
  const notCached = Number((await as(CTO, 'POST', '/threads', { kind: 'demande', to: { actor: ROLE }, subject: 'Pas encore relevée', text: 'x' })).body?.id)
  const closedFirst = await outils.taskTool($, { action: 'update', id: notCached, status: 'completed', result: 'fait du premier coup' })
  t = await thread(notCached)
  check('task : un fil absent du cache est demandé à yah, la clôture prise du premier coup', /faite/.test(closedFirst) && t?.status === 'faite', { closedFirst, status: t?.status })
  check('task : déjà close, refusée en le disant', /déjà faite/.test(await outils.taskTool($, { action: 'update', id: notCached, status: 'completed', result: 'r' }).catch((err: any) => String(err?.message))))

  // ---------- yah enregistre, puis la connexion tombe avant la réponse ----------
  cut.set('POST /threads', 1)
  const sentCut = await outils.sendTool($, { to: CTO, kind: 'info', subject: 'Coupé après écriture', message: 'x' })
  await pull()
  const cutCount = (await yah.threadHeaders($)).filter((h: any) => h.subject === 'Coupé après écriture').length
  check('coupure après écriture : rejoué sous la même clé, l\'outil dit parti, un seul fil chez yah', /n° \d+/.test(sentCut) && cutCount === 1, { sentCut, cutCount })
  const q5 = num(await outils.askTool($, { action: 'ask', subject: 'Coupé au bandeau', text: 'On coupe ?', options: ['Oui', 'Non'] }))
  await pull(); await vues.fetchBandBodies($)
  cut.set(`POST /threads/${q5}/messages`, 3)
  toasts.length = 0; submitted.length = 0
  await vues.bandAct($, q5, 'Non')
  await sleep(300)
  const choices5 = async () => ((await thread(q5))?.messages ?? []).filter((m: any) => m.choice !== undefined && m.choice !== null).length
  check('bandeau coupé après écriture : gardée, la session n\'a rien reçu, un choix chez yah', toasts.some(t => /gardée ici/.test(t)) && submitted.length === 0 && (await choices5()) === 1, { toasts, submitted, choices: await choices5() })
  vues.replayBand($, Date.now() - 120_000)
  await sleep(1500)
  t = await thread(q5)
  check('bandeau coupé après écriture : rejouée, toujours un seul choix, puis le tour de la session', (await choices5()) === 1 && t?.status === 'faite' && submitted.some(x => x.includes(`n° ${q5}`) && x.includes(': Non')), { choices: await choices5(), status: t?.status, submitted })

  // ---------- Un rôle archivé avec des demandes ouvertes ----------
  const pre = num(await outils.sendTool($, { to: CTO, kind: 'demande', subject: 'Avant l\'archivage', message: 'À faire.' }))
  const cto = (await as(CTO, 'GET', `/actors/${encodeURIComponent(CTO)}`)).body
  const archived = await as(BOSS, 'PUT', `/actors/${encodeURIComponent(CTO)}`, { group: cto?.group, manager: cto?.manager, status: 'archived' }, { version: cto?.version })
  check('le manager archive essai cto', archived.status === 200, archived)
  await pull()
  t = await thread(pre)
  check('archivage : la demande ouverte qu\'il portait est abandonnée', t?.status === 'abandonnee', t?.messages?.at(-1))
  const line4 = await lineLater()
  check('archivage : son auteur la retrouve, annoncée', !!line4 && line4.text.includes('ta demande « Avant l\'archivage » : abandonnée'), line4)
  list = await outils.taskTool($, { action: 'list' })
  check('archivage : elle quitte J\'attends', !new RegExp(`J'attends :[\\s\\S]*n° ${pre} `).test(list), list)
  const mine2 = threadsMod.viewsOf(ROLE, await yah.threadHeaders($))
  const srv2 = (await as(ROLE, 'GET', `/actors/${encodeURIComponent(ROLE)}/views`)).body
  for (const k of ['news', 'waiting'] as const) {
    check(`archivage : vue ${k} comme le serveur`, ids(mine2[k]) === ids(srv2[k]), { mod: ids(mine2[k]), yah: ids(srv2[k]) })
  }
if (fs.existsSync(M + '/copies.ts')) {
  // ---------- Copie d'écran : un yah qui ne la connaît pas encore (404) ----------
  const copies = await import(M + '/copies')
  const logBefore = fs.existsSync(base + '/errors.log') ? fs.readFileSync(base + '/errors.log', 'utf8') : ''
  const toastsBefore = toasts.length
  copies.copiesBeat($, Date.now())
  await new Promise(r => setTimeout(r, 1500))
  const logAfter = fs.existsSync(base + '/errors.log') ? fs.readFileSync(base + '/errors.log', 'utf8') : ''
  check('écran : yah sans copies (404 du vrai serveur), rien de dit ni de cassé', logAfter === logBefore && toasts.length === toastsBefore, logAfter.slice(logBefore.length))
}
} catch (err: any) {
  bad++
  console.log('ERREUR', err?.stack ?? err)
}

{
  // Un battement de la session du bail : il faut un fs versionné (le verrou de la machine, le bail),
  // la racine du mod (sa version) et une inscription de la session dans le registre.
  const versions = new Map<string, number>()
  Object.assign($.fs, {
    stat: async (p: string) => { const s = fs.statSync(p); return { version: versions.get(p) ?? 1, kind: s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other', mtimeMs: s.mtimeMs, size: s.size, realPath: fs.realpathSync(p) } },
    write: async (p: string, t: string, o?: any) => {
      const current = fs.existsSync(p) ? versions.get(p) ?? 1 : 0
      if (o?.ifVersion !== undefined && o.ifVersion !== current) return { isSet: false, version: current }
      fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); fs.writeFileSync(p, t)
      versions.set(p, current + 1)
      return { isSet: true, version: current + 1 }
    },
    remove: async (p: string, o?: any) => {
      if (o?.ifVersion !== undefined && (versions.get(p) ?? 1) !== o.ifVersion) return { isDeleted: false }
      fs.rmSync(p, { force: true }); versions.delete(p)
      return { isDeleted: true }
    },
  })
  $.process.hookEnv = async () => ({ CLAUDE_PLUGIN_ROOT: process.env.BENCH_MOD! })
  fs.mkdirSync(base + '/sessions', { recursive: true })
  // Deux sessions au repos : l'une attend un réveil, l'autre un travail de fond.
  const awaits = { kind: 'wakeup', since: Date.now(), until: Date.now() + 600_000 }, working = randomUUID()
  fs.writeFileSync(`${base}/sessions/${working}.json`, JSON.stringify({ sid: working, role: '', name: 'essai fond', cwd: projects + '/essai', profile: 'default', transcript: '', busy: false, at: Date.now(), busyAt: Date.now(), awaits: { kind: 'work', since: awaits.since }, pid: process.pid }))
  fs.writeFileSync(`${base}/sessions/${S.sid}.json`, JSON.stringify({ sid: S.sid, role: ROLE, name: 'essai', cwd: projects + '/essai', profile: 'default', transcript: '', busy: false, at: Date.now(), busyAt: Date.now(), awaits, pid: process.pid, term: { place: 'essai', window: 'essai', order: 0, visible: true } }))
  fs.rmSync(base + '/yah/leader.json', { force: true })
  for (let i = 0; i < 3 && sessionPuts.length === 0; i++) { await yah.yahBeat($, Date.now()); await sleep(200) }
  const refused = sessionPuts.filter(one => one.status >= 300)
  const sent = sessionPuts.flatMap(one => (one.body?.sessions ?? []).flatMap((s: any) => Object.keys(s)))
  check('sessions : la liste part et yah l\'accepte à chaque fois', sessionPuts.length > 0 && refused.length === 0, refused.map(one => one.status))
  check('sessions : ni inbox, ni tasks, ni doing, ni visible', !sent.some(k => ['inbox', 'tasks', 'doing', 'visible'].includes(k)), [...new Set(sent)])
  const team = await as(ROLE, 'GET', '/team')
  const here = (team.body?.machines ?? []).find((m: any) => m.machine === HERE)
  check('état du direct : publié avec les sessions (ou rien sans systemd)', here && ('live' in here) && (here.live === null || (typeof here.live.active === 'boolean' && typeof here.live.allowed === 'boolean' && typeof here.live.linked === 'boolean')), here)
  const listed = await as(ROLE, 'GET', `/machines/${HERE}/sessions`)
  const all = await as(ROLE, 'GET', '/sessions')
  const mine = (all.body?.machines ?? []).flatMap((m: any) => m.sessions ?? []).find((s: any) => s.sid === S.sid)
  check('sessions : yah tient la session publiée', !!mine, { listed: listed.status, all: all.status })
  const other = (all.body?.machines ?? []).flatMap((m: any) => m.sessions ?? []).find((s: any) => s.sid === working)
  check('sessions : yah tient ce que chacune attend', mine?.awaits?.kind === 'wakeup' && mine.awaits.until === awaits.until && other?.awaits?.kind === 'work', [mine?.awaits, other?.awaits])
  const kept = base + '/yah/reglages.json'
  for (let i = 0; i < 50 && !fs.existsSync(kept); i++) await sleep(100)
  const asRead = await as(ROLE, 'GET', '/preferences')
  check('réglages de la personne : lus de yah', fs.existsSync(kept) && JSON.parse(fs.readFileSync(kept, 'utf8')).restMinutes === asRead.body?.rules?.restMinutes, asRead)
}
check('autonome : aucun en-tête Cloudflare Access n\'est parti', accessHeaders === 0, accessHeaders)
check('autonome : le dossier des projets est celui de client.json', yah.workspaceRoot() === projects)
console.log(`\n${ok} OK, ${bad} échec(s).`)
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`TEMPS (outils de yah) :`, Object.entries(timings).sort().map(([k, xs]) => `${k} : ${xs.length} appel(s), médiane ${median(xs).toFixed(1)} ms, max ${Math.max(...xs).toFixed(1)} ms`).join(' ; '))
console.log('OUTILS déclarés :', declaredTools.map(one => `${one.version} (${one.tools.map((t: any) => t.name).join(', ')})`).join(' ; '))
if (toasts.length) console.log('Toasts :', toasts)
const log = base + '/errors.log'
if (fs.existsSync(log)) console.log('errors.log :\n' + fs.readFileSync(log, 'utf8').slice(-3000))
process.exit(bad ? 1 : 0)

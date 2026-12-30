// Banc des réglages : ceux du poste (local.json), les mêmes pour le mod et pour drift-lint, et celui que la personne
// choisit dans yah (restMinutes). Lancé par test_bench.py : BENCH_HOME, BENCH_MOD.
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, run } from './poste.mts'
import { addRole, serve } from './yah-simule.mts'

const B = process.env.BENCH_HOME!, MOD = process.env.BENCH_MOD!, memory = B + '/memoire'
let answer: { status: number; body: unknown } = { status: 404, body: { detail: 'Not Found' } }, asked = 0, isDown = false
const at = poste(B, 'ici', (method, path, body) => {
  if (path !== '/preferences') return serve(method, path, body)
  asked++
  if (isDown) throw new Error('connection refused')
  return answer
})
addRole('chief alpha', null)
fs.mkdirSync(memory, { recursive: true })
const one = await at.session(randomUUID(), { role: 'chief alpha', name: 'chief alpha', memoryDir: memory }), { $, yah } = one
const M = B + '/processus-1/hooks'
const { L } = await import(M + '/state'), { LOCAL, LIMITS, readLocalSettings } = await import(M + '/local')
const { measureMemory } = await import(M + '/memory'), { showStatus } = await import(M + '/status')
let redraws = 0
$.ui.invalidate = () => { redraws++ }

await run(async () => {
// ---------- Un poste sans yah ----------
const alone = poste(B + '/seul', 'seul', () => { throw new Error('aucun appel attendu') })
fs.rmSync(B + '/seul/.config/yah/client.json')
const off = await alone.session(randomUUID())
check('sans client yah : la valeur de départ, sans erreur', (await off.yah.restMinutes(off.$)) === 10 && (await off.yah.infoWakes(off.$)) === false)
// ---------- Le poste ----------
const file = B + '/.config/yah/local.json'
let turn = 0
const set = async (text: string | undefined) => {
  if (text === undefined) fs.rmSync(file, { force: true })
  else { fs.writeFileSync(file, text); fs.utimesSync(file, new Date(), new Date(Date.now() + ++turn * 1000)) }
  await readLocalSettings($); await measureMemory($); await showStatus($)
}
const lint = (): any[] => {
  const r = spawnSync(MOD + '/bin/drift-lint', ['memory', '--json', memory], { encoding: 'utf8', env: { ...process.env, HOME: B } })
  if (r.status! > 1 || r.stderr) throw new Error(r.stderr || `code ${r.status}`)
  return Object.values(JSON.parse(r.stdout) as Record<string, any[]>).flat()
}
const heavy = () => ({ mod: !!L.status.memory, lint: lint().some(one => ['volume', 'index'].includes(one.category) && /relus|octets/.test(one.message)) })
const values = () => Object.fromEntries(Object.keys(LIMITS).map(name => [name, (LOCAL as any)[name]]))
const first = Object.fromEntries(Object.entries(LIMITS).map(([name, limits]) => [name, (limits as any)[0]]))
const index = (chars: number, lines: number) => fs.writeFileSync(memory + '/MEMORY.md', ('é'.repeat(Math.max(0, chars - lines + 1)) + '\n'.repeat(lines - 1)))
const both = (label: string, wanted: boolean) => { const got = heavy(); check(label, got.mod === wanted && got.lint === wanted, got) }

index(100, 2); await set(undefined)
check('sans fichier : les valeurs de départ, rien à dire', JSON.stringify(values()) === JSON.stringify(first) && !L.status.local, L.status)
index(8000, 120); await set(undefined); both('au seuil de départ, pas lourde (des caractères, pas des octets)', false)
index(8001, 2); await set(undefined); both('un caractère de plus : lourde', true)
index(200, 121); await set(undefined); both('une ligne de plus : lourde', true)
index(100, 2); fs.writeFileSync(memory + '/a.md', 'x'.repeat(10 * 1024)); await set(undefined); both('un fichier de 10 Ko, pas lourde', false)
fs.writeFileSync(memory + '/a.md', 'x'.repeat(10 * 1024 + 1)); await set(undefined); both('un octet de plus : lourde', true)
await set('{"memoryFileKb": 11}'); both('seuil relevé à 11 Ko : plus lourde', false)
await set('{"memoryFileKb": 2, "screenCopy": true, "talkCopy": ["atelier"]}'); both('abaissé à 2 Ko : lourde', true)
check('la ligne sous l\'invite donne le seuil du poste', !!L.status.memory?.includes('plus de 2 Ko'), L.status)
const before = redraws
await set('{"tasksShown": 0, "memoryFileKb": 2.5, "tasksUnfolded": "30", "memoryIndexLines": 200}')
check('un champ refusé garde sa valeur de départ, les autres comptent', JSON.stringify(values()) === JSON.stringify({ ...first, memoryIndexLines: 200 }), values())
check('la ligne sous l\'invite nomme chaque champ refusé', ['tasksShown', 'memoryFileKb', 'tasksUnfolded'].every(name => L.status.local?.includes(name)) && !L.status.local?.includes('memoryIndexLines'), L.status.local)
check('drift-lint dit le sien', lint().filter(one => one.category === 'réglage').map(one => one.message.split(' ')[0]).join() === 'memoryFileKb', lint())
check('l\'écran est redessiné', redraws > before)
for (const text of ['{"tasksShown": ', '[]', 'null', '"x"']) {
  await set(text)
  check(`illisible (${text}) : dit, valeurs de départ`, !!L.status.local?.includes('illisible') && JSON.stringify(values()) === JSON.stringify(first) && lint().some(one => one.category === 'réglage'), L.status)
}
for (const [name, [, min, max]] of Object.entries(LIMITS) as [string, number[]][]) {
  const got = []
  for (const value of [min - 1, min, max, max + 1]) { await set(JSON.stringify({ [name]: value })); got.push([!L.status.local, name.startsWith('memory') ? !lint().some(one => one.category === 'réglage') : !L.status.local]) }
  check(`${name} : mêmes limites dans le mod et drift-lint`, JSON.stringify(got) === JSON.stringify([false, true, true, false].map(one => [one, one])), got)
}
await set(undefined)
check('le fichier retiré : plus rien à dire', !L.status.local, L.status)

// ---------- La personne, dans yah ----------
// La relève de la session du bail, quelques minutes plus tard à chaque fois : combien de fois elle a demandé les réglages.
const pull = async (minutes: number) => { const was = asked; clock.late += minutes * 60_000; await at.pull(one); return asked - was }
const rest = () => yah.restMinutes($)
check('avant toute lecture : 10', (await rest()) === 10)
const old = await pull(1)
check('yah sans cette route : demandé une fois, 10 gardé', old === 1 && (await rest()) === 10, old)
check('pas redemandé dans les 5 minutes', (await pull(2)) === 0)
check('rien au journal pour cette route', !at.errors().includes('/preferences'), at.errors())
answer = { status: 200, body: { version: 3, rules: { restMinutes: 45, noticeDays: 3 } } }
check('lu ensuite : 45', (await pull(6)) === 1 && (await rest()) === 45, await rest())
answer = { status: 200, body: { version: 4, rules: { restMinutes: 'beaucoup' } } }
check('réponse d\'une autre forme : dite au journal, 45 gardé', (await pull(6)) === 1 && (await rest()) === 45 && at.errors().includes('/preferences'), at.errors())
isDown = true; check('yah injoignable : 45 gardé', (await pull(6)) === 1 && (await rest()) === 45)
isDown = false; answer = { status: 404, body: { detail: 'Not Found' } }
check('404 après coup : 45 gardé', (await pull(6)) === 1 && (await rest()) === 45)
answer = { status: 200, body: { version: 5, rules: { restMinutes: 5 } } }
check('yah revenu : 5', (await pull(6)) === 1 && (await rest()) === 5, await rest())

// ---------- L'adresse des pages, donnée par yah ----------
const own = JSON.parse(fs.readFileSync(B + '/.config/yah/client.json', 'utf8')).url
const pages = async () => [await yah.threadPage($, 412), await yah.historyPage($, 412)].join(' ')
const linksOn = (site: string) => `${site}/boite/412 ${site}/historique?voir=tout&q=412`
const give = async (site: unknown) => { answer = { status: 200, body: { version: 6, rules: { restMinutes: 5 }, site } }; await pull(6) }
check('yah ne la donne pas : celle des machines', (await pages()) === linksOn(own), await pages())
await give('https://moi.exemple.org')
check('donnée : les deux liens y mènent, avec leur numéro', (await pages()) === linksOn('https://moi.exemple.org'), await pages())
for (const wrong of ['http://moi.exemple.org', 'https://moi.exemple.org/', 'https://a@moi.exemple.org', '', null, 7]) {
  clock.late += 11 * 60_000
  await give(wrong)
  check(`adresse refusée (${JSON.stringify(wrong)}) : la dernière bonne reste`, (await pages()) === linksOn('https://moi.exemple.org'), await pages())
}
check('le refus est au journal', at.errors().includes('GET /preferences : réponse inattendue (200)'), at.errors())
await give('http://localhost:8080')
check('ce poste, en http : admis', (await pages()) === linksOn('http://localhost:8080'), await pages())
await give(undefined)
check('yah ne la donne plus : celle des machines', (await pages()) === linksOn(own), await pages())
})

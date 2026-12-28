// Banc des dossiers de travail : le mod n'écrit .claude/session.json que dans un dossier propre à un seul groupe, qui n'en
// contient pas celui d'un autre ; sinon rien, sans alerte. Lancé par test_bench.py : BENCH_HOME, BENCH_MOD.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'

const B = fs.realpathSync(process.env.BENCH_HOME!), M = process.env.BENCH_MOD! + '/hooks', base = B + '/.local/state/claude-pool', root = B + '/projets'
for (const d of [B + '/.config/yah', base + '/yah', ...['commun/serre', 'atelier', 'vrai', 'voisin', 'voisin-2'].map(one => `${root}/${one}`)]) fs.mkdirSync(d, { recursive: true })
fs.symlinkSync(`${root}/vrai`, `${root}/lien`)
fs.writeFileSync(B + '/.config/yah/client.json', JSON.stringify({ url: 'http://127.0.0.1:9', machine: 'ici', token: 'essai', workspaceRoot: root }), { mode: 0o600 })
const $: any = {
  state: new Map(),
  fs: {
    stat: async (p: string, o?: any) => { const s = fs.statSync(p); return { kind: s.isFile() ? 'file' : 'dir', mtimeMs: s.mtimeMs, size: s.size, ...(o?.resolve && { realPath: fs.realpathSync(p) }) } },
    read: async (p: string) => fs.readFileSync(p, 'utf8'),
    write: async (p: string, t: string) => { fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); fs.writeFileSync(p, t) },
    exists: async (p: string) => fs.existsSync(p),
    list: async (p: string) => fs.readdirSync(p, { withFileTypes: true }).map(d => ({ name: d.name, kind: d.isFile() ? 'file' : 'dir', mtimeMs: 0 })),
    remove: async (p: string) => fs.rmSync(p, { force: true }),
    rename: async (a: string, b: string) => fs.renameSync(a, b),
  },
  process: { run: async (argv: string[]) => { const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8' }); return { exitCode: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' } } },
  clock: { now: async () => Date.now(), after: (ms: number, fn: () => void) => setTimeout(fn, ms) },
  env: { get: async () => undefined },
  ui: { toast: () => undefined, invalidate: () => undefined },
}
const { S } = await import(M + '/state'), yah = await import(M + '/yah')
Object.assign(S, { home: B, base, sid: randomUUID(), pid: process.pid, isOneShot: false, isStarted: true, cwd: B, machine: 'ici' })
await yah.yahState($)

const folders: Record<string, [string, string?]> = {
  ops: ['commun'], jardin: ['commun'], serre: ['commun/serre'], atelier: ['atelier'], ancien: ['atelier', 'archived'],
  vrai: ['vrai'], lien: ['lien'], voisin: ['voisin'], 'voisin-2': ['voisin-2'],
}
fs.writeFileSync(base + '/yah/adopted.json', JSON.stringify({ groups: ['ops', 'serre', 'atelier', 'vrai', 'voisin', 'voisin-2'] }))
const items = Object.fromEntries(Object.entries(folders).map(([name, [folder, status = 'active']]) => [name, { name, status, folder: `${root}/${folder}` }]))
await yah.syncWorkFolders($, { projects: { items } })
const written = (folder: string) => { try { return JSON.parse(fs.readFileSync(`${root}/${folder}/.claude/session.json`, 'utf8')).group } catch { return null } }
const got = Object.fromEntries(['commun', 'commun/serre', 'atelier', 'vrai', 'voisin', 'voisin-2'].map(one => [one, written(one)]))
const wanted = { commun: null, 'commun/serre': 'serre', atelier: 'atelier', vrai: null, voisin: 'voisin', 'voisin-2': 'voisin-2' }
const log = fs.existsSync(base + '/errors.log') ? fs.readFileSync(base + '/errors.log', 'utf8') : ''
const isQuiet = !log.includes('rattache')
const isGood = JSON.stringify(got) === JSON.stringify(wanted) && isQuiet
console.log(isGood ? 'OK' : `ÉCHEC ${JSON.stringify(got)} ${log}`)
process.exit(isGood ? 0 : 1)

import type { Link } from './connexions'
import { CONVERSATION, processFileOf } from './holder'
import { profileDir, profileFor } from './open'
import { seenAt } from './registry'
import { S } from './state'
import type { Entry } from './state'
import { exec } from './util'
import { logOnce } from './yah'

// ---------- Arrêtée au démarrage ----------
// Un programme tient la conversation, et une question de Claude Code l'arrête avant qu'elle démarre : le mod n'y est
// pas chargé, son inscription la dit encore fermée. Seule la personne y répond, sur place. La session du bail le
// déduit des processus et des réglages de Claude Code, qu'elle lit sans jamais y écrire ; l'écran n'est pas lu.

export type Startup = 'trust' | 'screen'

// Les processus ne sont relus que tous les SCAN_MS ; une session met jusqu'à GRACE_MS à démarrer d'elle-même.
const SCAN_MS = 10_000
const GRACE_MS = 60_000

// answers : ce que ce relevé a déjà donné, par session.
let scan: { at: number; lines: { startedAt: number; args: string }[]; answers: Map<string, Startup | undefined> } | undefined

// Les programmes lancés pour une conversation. Le serveur tmux garde la commande de sa première fenêtre : il n'en tient aucune.
async function launched($: any, now: number) {
  if (scan && now - scan.at < SCAN_MS) return scan
  const out = await exec($, ['ps', '-ww', '-eo', 'etimes=,args='])
  if (out.exitCode !== 0) throw new Error(`liste des processus illisible (ps, code ${out.exitCode})`)
  const lines = String(out.stdout).split('\n')
    .map(line => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(found => found && CONVERSATION.test(found[2]!) && !/^(\S*\/)?tmux\b/.test(found[2]!))
    .map(found => ({ startedAt: now - Number(found![1]) * 1000, args: found![2]! }))
  scan = { at: now, lines, answers: new Map() }
  return scan
}

// Le dossier est-il approuvé dans les réglages de ce compte, lui ou un dossier au-dessus ? Claude Code ne retient
// jamais l'accord donné au dossier personnel.
async function isTrusted($: any, cwd: string, configDir: string): Promise<boolean> {
  const own = `${configDir}/.claude.json`
  const path = configDir === `${S.home}/.claude` && !(await $.fs.exists(own)) ? `${S.home}/.claude.json` : own
  if (!(await $.fs.exists(path))) return false
  const projects = JSON.parse(await $.fs.read(path)).projects ?? {}
  for (let at = cwd; at; at = at.slice(0, at.lastIndexOf('/'))) {
    if (at !== S.home && projects[at]?.hasTrustDialogAccepted === true) return true
  }
  return false
}

// Ce qui arrête cette session fermée à son démarrage ; undefined : aucun programme lancé depuis sa fermeture ne la
// tient, il démarre encore, ou il a démarré (Claude Code écrit alors son fichier de processus).
export async function startupOf($: any, entry: Entry, now: number, via: Link): Promise<Startup | undefined> {
  const { lines, answers } = await launched($, now)
  if (!answers.has(entry.sid)) answers.set(entry.sid, await findStartup($, entry, now, lines, via))
  return answers.get(entry.sid)
}

async function findStartup($: any, entry: Entry, now: number, lines: { startedAt: number; args: string }[], via: Link): Promise<Startup | undefined> {
  const mine = lines.filter(one => one.args.includes(entry.sid) && one.startedAt >= seenAt(entry) - 1000 && now - one.startedAt >= GRACE_MS)
  if (!mine.length || (await processFileOf($, entry.sid))) return undefined
  try {
    // Le compte de la commande qui la tient ; sinon celui où elle repart.
    const said = mine.map(one => /CLAUDE_CONFIG_DIR=([^'"\s]+)/.exec(one.args)?.[1]).find(Boolean)
    return (await isTrusted($, entry.cwd, said ?? profileDir(await profileFor($, entry)))) ? 'screen' : 'trust'
  } catch (err: any) {
    await logOnce($, `session arrêtée au démarrage (${entry.sid}) : ses réglages de Claude Code sont illisibles (${err?.message ?? err})`, via)
    return 'screen'
  }
}

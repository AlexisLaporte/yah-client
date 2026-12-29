import { S } from './state'
import type { Entry } from './state'
import { exec, readJson } from './util'

// ---------- Qui tient une conversation ----------
// Une conversation ouverte dans deux processus reçoit tout en double. Avant toute ouverture, le mod cherche donc
// le processus qui la tient, même sans mod chargé (arrêté au démarrage sur « Trust this folder? », par exemple :
// son inscription la dit encore fermée), puis réserve la conversation.

// Écrite depuis peu : le processus qui l'écrit n'est pas trouvé, mais la conversation vit.
const RECENT_WRITE_MS = 120000
// Le temps qu'une session ouverte paraisse parmi les processus ; plus court que le premier nouvel essai d'un
// réveil raté. La réservation expire seule, elle n'est jamais rendue : une ouverture dite ratée a pu partir en retard.
export const CLAIM_MS = 90000

// L'heure de départ d'un processus : un pid resservi n'a pas la même. Vide : il est fini.
async function startOf($: any, pid: number): Promise<string> {
  const stat: string = await $.fs.read(`/proc/${pid}/stat`).catch(() => '')
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? ''
}

// Une commande qui ouvre une conversation nommée, reprise ou neuve.
const OPENING = `claude['"]? (.* )?(--resume|--session-id|-r)[ =]['"]?`
export const CONVERSATION = new RegExp(OPENING)

// Le processus vivant dont Claude Code dit, dans son fichier, qu'il a démarré sur cette conversation.
export async function processFileOf($: any, sid: string): Promise<{ pid: number; path: string } | undefined> {
  // Claude Code écrit <profil>/sessions/<pid>.json : la conversation en cours de chaque processus, reprise ou neuve.
  // Tous les profils (~/.claude, ~/.claude-<nom>) : la conversation est la même, quel que soit le compte.
  const homes: { name: string }[] = await $.fs.list(S.home)
  const dirs = homes.filter(one => /^\.claude(-|$)/.test(one.name)).map(one => `${S.home}/${one.name}/sessions`)
  const found = await exec($, ['grep', '-rlsF', '--include=*.json', sid, '/dev/null', ...dirs])
  for (const path of String(found.stdout).split('\n').filter(Boolean)) {
    const file = await readJson($, path).catch(() => undefined)
    if (file?.sessionId !== sid || !Number.isInteger(file.pid)) continue
    const start = await startOf($, file.pid)
    if (start && start === String(file.procStart)) return { pid: file.pid, path }
  }
  return undefined
}

// Le processus Claude Code qui tient cette conversation, en mots pour le journal ; undefined s'il n'y en a pas.
export async function holderOf($: any, entry: Entry): Promise<string | undefined> {
  const started = await processFileOf($, entry.sid)
  if (started) return `processus ${started.pid}, ${started.path}`
  // Avant ce fichier : le lanceur, le shell de l'onglet, ou Claude Code arrêté au démarrage.
  const lines = await exec($, ['pgrep', '-af', OPENING + entry.sid])
  const line = String(lines.stdout).split('\n').find(Boolean)
  if (lines.exitCode === 0 && line) return `processus ${line.slice(0, 160)}`
  if (!entry.transcript) return undefined
  const written = await $.fs.stat(entry.transcript).catch(() => undefined)
  const age = written ? (await $.clock.now()) - written.mtimeMs : Infinity
  return age < RECENT_WRITE_MS ? `conversation écrite il y a ${Math.round(age / 1000)} s` : undefined
}

// Réserve l'ouverture de cette conversation sur le poste, pour CLAIM_MS : false si une autre session vient de le
// faire. flock rend l'essai indivisible ; un processus mort en cours de route rend le verrou de lui-même.
export async function claimOpening($: any, sid: string): Promise<boolean> {
  const dir = `${S.base}/ouvertures`
  const script = 'mkdir -p "$1" && exec 9<>"$1/$2" && flock -w 5 9 && { read -r at <&9 || :; [ $(($3 - ${at:-0})) -ge "$4" ] || exit 3; printf "%s\\n" "$3" > "$1/$2"; find "$1" -type f -mmin +60 -delete; }'
  const out = await exec($, ['sh', '-c', script, 'sh', dir, sid, String(await $.clock.now()), String(CLAIM_MS)])
  if (out.exitCode === 3) return false
  if (out.exitCode !== 0) throw new Error(`réservation de l'ouverture de ${sid} impossible (${dir}) : ${String(out.stderr).trim() || `code ${out.exitCode}`}`)
  return true
}

import { atom, read, update } from 'claude-code'
import { S } from './state'
import type { Awaits } from './state'
import { exec } from './util'

// Ce que la session attend, son tour fini, et qui la fera reprendre seule : un travail de fond, ou un réveil prévu.
// Le moteur le dit à la fin de chaque tour (classic.Stop), jamais quand la personne arrête elle-même un travail ou un
// réveil : un tour qui commence l'efface donc, et le battement vérifie que le travail tourne encore. Ni la commande ni
// le texte du réveil ne sont gardés.

// agents : les sous-agents en arrière-plan ; hasProcess : une commande de fond ou un Monitor, qui a son processus sous
// Claude Code ; hasOther : un travail que rien ici ne permet de vérifier. wakeAt : le prochain réveil prévu.
type Held = { sid: string; pid: number; at: number; agents: string[]; hasProcess: boolean; hasOther: boolean; wakeAt?: number }
// Dans l'état de session : une nouvelle version du mod ne l'oublie pas. Relancée, la session a un autre processus, et
// ses travaux d'avant ne la réveilleront plus : pid et sid l'écartent.
const held = atom({ plugin: 'yah', key: 'awaits' } as const, null as Held | null, { shape: 'awaits-1' })

const AGENT_ENDED = new Set(['idle', 'completed', 'failed', 'killed'])
// Ce que Claude Code met dans la ligne d'une commande qu'il lance : son instantané du shell.
const SHELL_MARK = 'shell-snapshots'

export async function clearAwaits($: any) {
  S.awaits = undefined
  if (await read($, held)) await update($, held, () => null)
}

// La fin d'un tour : background_tasks et session_crons, tels que le moteur les donne.
export async function noteAwaits($: any, tasks: { id: string; type: string }[], crons: { schedule: string }[]) {
  const now = await $.clock.now()
  const agents = tasks.filter(one => one.type === 'subagent').map(one => one.id)
  const processes = tasks.filter(one => one.type === 'shell' || one.type === 'monitor').length
  const hasProcess = processes > 0 && (await hasShell($))
  const wakes = crons.map(one => nextFire(one.schedule, now)).filter((at): at is number => at !== undefined)
  const next: Held = {
    sid: S.sid, pid: S.pid ?? 0, at: now, agents, hasProcess,
    // Un Monitor sans processus d'ici (une WebSocket, un serveur MCP) compte parmi ce qui ne se vérifie pas.
    hasOther: tasks.length > agents.length + processes || (processes > 0 && !hasProcess),
    ...(wakes.length ? { wakeAt: Math.min(...wakes) } : {}),
  }
  await update($, held, () => next)
  S.awaits = said(next)
}

// À chaque battement, avant l'inscription : le travail tourne-t-il encore ?
export async function checkAwaits($: any) {
  const known: Held | null = await read($, held)
  if (!known) { S.awaits = undefined; return }
  if (known.sid !== S.sid || known.pid !== (S.pid ?? 0)) return clearAwaits($)
  const running = known.agents.length ? new Set((await $.agent.list()).filter((one: any) => !AGENT_ENDED.has(one.status)).map((one: any) => one.id)) : undefined
  const agents = running ? known.agents.filter(id => running.has(id)) : known.agents
  const hasProcess = known.hasProcess && (await hasShell($))
  // Un tour a commencé, ou fini, pendant cette lecture : ce qu'il a noté est plus juste.
  if (((await read($, held)) as Held | null)?.at !== known.at) return
  const next: Held = { ...known, agents, hasProcess }
  if (agents.length !== known.agents.length || hasProcess !== known.hasProcess) await update($, held, () => next)
  S.awaits = said(next)
}

function said(one: Held): Awaits | undefined {
  if (one.agents.length || one.hasProcess || one.hasOther) return { kind: 'work', since: one.at }
  return one.wakeAt === undefined ? undefined : { kind: 'wakeup', since: one.at, until: one.wakeAt }
}

async function hasShell($: any): Promise<boolean> {
  if (!S.pid) throw new Error('travail de fond : processus de Claude Code inconnu')
  const out = await exec($, ['pgrep', '-P', String(S.pid), '-f', SHELL_MARK])
  if (out.exitCode > 1) throw new Error(`travail de fond : pgrep a échoué (${out.stderr.trim()})`)
  return out.exitCode === 0
}

const DAYS_AHEAD = 366

// Un champ d'horaire (« 5 », « 1-5 », « */10 », « 1,15 »), en l'ensemble de ses valeurs.
function valuesOf(field: string, low: number, high: number): Set<number> {
  const values = new Set<number>()
  for (const part of field.split(',')) {
    const found = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!found) throw new Error(`réveil prévu : horaire illisible (${field})`)
    const [, from, to, step] = found
    const first = from === undefined ? low : Number(from)
    const last = to !== undefined ? Number(to) : from === undefined || step ? high : first
    if (first < low || last > high || step === '0') throw new Error(`réveil prévu : horaire illisible (${field})`)
    for (let at = first; at <= last; at += Number(step ?? 1)) values.add(at)
  }
  return values
}

// Le prochain passage d'un horaire à cinq champs, à l'heure de la machine ; undefined : aucun d'ici un an.
export function nextFire(schedule: string, now: number): number | undefined {
  const fields = schedule.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error(`réveil prévu : horaire illisible (${schedule})`)
  const [minutes, hours, days, months] = [valuesOf(fields[0]!, 0, 59), valuesOf(fields[1]!, 0, 23), valuesOf(fields[2]!, 1, 31), valuesOf(fields[3]!, 1, 12)]
  const weekdays = new Set([...valuesOf(fields[4]!, 0, 7)].map(day => day % 7))
  // Jour du mois et jour de la semaine tous deux précisés : l'un ou l'autre suffit.
  const isEither = fields[2] !== '*' && fields[4] !== '*'
  const start = new Date(now)
  for (let ahead = 0; ahead <= DAYS_AHEAD; ahead++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + ahead)
    const byDate = days.has(day.getDate()), byWeek = weekdays.has(day.getDay())
    if (!months.has(day.getMonth() + 1) || !(isEither ? byDate || byWeek : byDate && byWeek)) continue
    for (const hour of [...hours].sort((a, b) => a - b)) {
      for (const minute of [...minutes].sort((a, b) => a - b)) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime()
        if (at > now) return at
      }
    }
  }
  return undefined
}

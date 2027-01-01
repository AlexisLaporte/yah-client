// ---------- L'état du direct, publié avec les sessions ----------
// Ce que la machine dit de yah-live à yah (machines[].live) : le service tourne-t-il (active), et local.json ouvre-t-il
// quelque chose (allowed). yah ajoute s'il est relié. Rien d'autre ne part. Un yah qui refuse le champ (une version
// plus ancienne) reçoit la liste sans lui : les sessions restent visibles.
import { S } from './state'
import { exec, readJson } from './util'

export type LiveState = { active: boolean; allowed: boolean }

const LOOK_MS = 60_000
const REFUSED_MS = 60 * 60_000
let seen: { at: number; state: LiveState | undefined } | undefined
let refusedAt: number | undefined

const opens = (value: unknown) => value === true || (Array.isArray(value) && value.length > 0)

// undefined : rien à dire (pas de systemd ici, ou yah vient de refuser le champ).
export async function liveState($: any, now: number): Promise<LiveState | undefined> {
  if (refusedAt !== undefined && now - refusedAt < REFUSED_MS) return undefined
  if (seen && now - seen.at < LOOK_MS) return seen.state
  const done = await exec($, ['systemctl', '--user', 'is-active', '--quiet', 'yah-live']).catch(() => undefined)
  // 0 : il tourne ; 3 ou 4 : arrêté ou absent ; autre chose : on ne sait pas.
  let state: LiveState | undefined
  if (done && [0, 3, 4].includes(done.exitCode)) {
    const local = await readJson($, `${S.home}/.config/yah/local.json`)
    state = { active: done.exitCode === 0, allowed: opens(local?.screenCopy) || opens(local?.talkCopy) }
  }
  seen = { at: now, state }
  return state
}

export function refuseLive(now: number) {
  refusedAt = now
}

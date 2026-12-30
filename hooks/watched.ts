import { machineDir } from './connexions'
import { S } from './state'
import { readJson, writeAtomic } from './util'

// ---------- Ce que le site regarde de cette session ----------
// Le programme du direct (live/, à part) note dans LIVE_FILE les sessions regardées, leur écran (sids) et leur
// conversation (talks) ; il n'envoie rien d'une session avant qu'elle ait dit, ici, qu'elle le montre sous son
// invite, à part pour chacun des deux : regardees-vues/<session> et <session>.talk.

const LIVE_FILE = 'regardees-direct.json'
// Une note vieillit quand celui qui l'écrivait s'est arrêté.
export const WATCHED_STALE_MS = 15_000
const ANSWERS = { isLive: '', isTalk: '.talk' } as const

export type Watched = { isLive: boolean; isTalk: boolean }
const said: Watched = { isLive: false, isTalk: false }

export async function isNoted($: any, file: string, field: 'sids' | 'talks'): Promise<boolean> {
  const seen = await readJson($, `${machineDir()}/${file}`)
  return typeof seen?.at === 'number' && (await $.clock.now()) - seen.at < WATCHED_STALE_MS && Array.isArray(seen[field]) && seen[field].includes(S.sid)
}

export async function watchedHere($: any): Promise<Watched> {
  const [isLive, isTalk] = await Promise.all([isNoted($, LIVE_FILE, 'sids'), isNoted($, LIVE_FILE, 'talks')])
  return { isLive, isTalk }
}

// Entre deux battements, la note du programme : relue seulement quand sa date change. Vrai si elle change quelque chose
// pour cette session.
let notedAt: number | undefined
export async function isNewlyWatched($: any): Promise<boolean> {
  const at = (await $.fs.stat(`${machineDir()}/${LIVE_FILE}`).catch(() => undefined))?.mtimeMs
  if (at === notedAt) return false
  notedAt = at
  const now = await watchedHere($)
  return now.isLive !== said.isLive || now.isTalk !== said.isTalk
}

// Le signe est sous l'invite (status.tsx) : le programme peut envoyer. Redit à chaque battement, retiré ensuite.
export async function sayShown($: any, now: Watched) {
  for (const one of ['isLive', 'isTalk'] as const) {
    if (!now[one] && !said[one]) continue
    const path = `${machineDir()}/regardees-vues/${S.sid}${ANSWERS[one]}`
    if (now[one]) await writeAtomic($, path, String(await $.clock.now()))
    else await $.fs.remove(path)
    said[one] = now[one]
  }
}

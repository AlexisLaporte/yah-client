import { readLocalSettings } from './local'
import { measureMemory } from './memory'
import { refreshDirectory } from './directory'
import { adoptSession, nameAfterRole, renameWhenFree, retryForkRole, syncGroup } from './identity'
import { chime } from './chime'
import { checkAwaits } from './awaits'
import { closeIfAsked } from './fermeture'
import { closeEntry, followState, wakeMarkPath, writeEntry } from './registry'
import { refreshLink } from './link'
import { copiesBeat } from './copies'
import { refreshFiche } from './roles'
import { S } from './state'
import { showStatus } from './status'
import { refreshTasks } from './tasks'
import { terminal, where } from './terminal'
import { CHUNK, exec, lastTitle } from './util'
import { deliverLine, fetchBandBodies, replayBand } from './vues'
import { wakeForThreads } from './wake'
import { yahBeat } from './yah'

// ---------- Battement ----------

const TERM_MS = 30000
// Une session rouverte par un réveil se referme après ce délai sans activité ni geste de la personne.
const WOKEN_IDLE_MS = 30 * 60 * 1000
const WOKEN_MARK_MS = 10 * 60 * 1000

// La durée de chaque étape du battement ; un battement de plus de SLOW_MS est noté
// dans le journal des erreurs, étape par étape.
const SLOW_MS = 1000
const DIRECTORY_MS = 30000
let directoryAt = 0
const MEMORY_MS = 60000
let memoryAt = 0
let stepAt = 0
let steps: [string, number][] = []
async function step($: any, name: string) {
  const now = await $.clock.now()
  if (S.tickStep) steps.push([S.tickStep, now - stepAt])
  S.tickStep = name
  stepAt = now
}

export async function tick($: any) {
  steps = []
  S.tickStep = undefined
  S.beat = (S.beat ?? 0) + 1
  S.isInBeat = true
  await step($, 'start')
  const startedAt = stepAt
  try {
    await tickSteps($)
  } finally {
    S.isInBeat = false
  }
  await step($, 'end')
  const total = stepAt - startedAt
  if (total > SLOW_MS) {
    const detail = steps.filter(([, ms]) => ms >= 50).map(([name, ms]) => `${name} ${ms} ms`).join(', ')
    const line = JSON.stringify({ t: stepAt, sid: S.sid, slow: `battement lent : ${total} ms (${detail})` })
    await exec($, ['sh', '-c', 'printf "%s\\n" "$1" >> "$2"', 'sh', line, `${S.base}/errors.log`])
  }
}

async function tickSteps($: any) {
  const now = await $.clock.now()
  const sid = await $.session.id()
  if (sid !== S.sid) await adoptSession($, sid)
  await step($, 'retryForkRole')
  await retryForkRole($)
  if (now - S.termAt > TERM_MS) {
    S.term = await where($).catch(() => S.term)
    S.termAt = now
    if (!S.pendingName) S.name = (await lastTitle($, S.transcript, CHUNK)) ?? S.name
    await nameAfterRole($, now)
  }
  await step($, 'refreshFiche')
  await refreshFiche($)
  await step($, 'syncGroup')
  await syncGroup($)
  await step($, 'refreshDirectory')
  // L'annuaire ne bouge qu'avec les fiches et les groupes : recalculé toutes les DIRECTORY_MS, et à chaque tour.
  if (now - directoryAt > DIRECTORY_MS) {
    directoryAt = now
    await refreshDirectory($)
  }
  await step($, 'readLocalSettings')
  await readLocalSettings($)
  await step($, 'measureMemory')
  if (now - memoryAt > MEMORY_MS) {
    memoryAt = now
    await measureMemory($)
  }
  await step($, 'followState')
  await followState($)
  await renameWhenFree($, now)
  await chime($, now)
  await step($, 'checkAwaits')
  await checkAwaits($).catch((err: any) => tellOnce($, `session, ${err?.message ?? err}`))
  await step($, 'writeEntry')
  await refreshLink($)
  await writeEntry($)
  await step($, 'showStatus')
  await showStatus($)
  await step($, 'refreshTasks')
  await refreshTasks($)
  await step($, 'fetchBandBodies')
  await fetchBandBodies($).catch((err: any) => tellOnce($, `yah, bandeau : ${err?.message ?? err}`))
  await step($, 'replayBand')
  replayBand($, now)
  await step($, 'noteWoken')
  await noteWoken($, now)
  await step($, 'deliverLine')
  await deliverLine($).catch((err: any) => tellOnce($, `yah, ligne des fils : ${err?.message ?? err}`))
  await step($, 'sleepIfWokenIdle')
  await sleepIfWokenIdle($, now)
  await step($, 'closeIfAsked')
  await closeIfAsked($)
  await step($, 'wakeForThreads')
  await wakeForThreads($, now)
  // yah : le travail réseau part à côté, sans retenir le battement.
  await step($, 'yah')
  if (await yahBeat($, now)) copiesBeat($, now)
}

// Rouverte par un réveil (le marqueur posé par wake.ts, avec l'heure du réveil) : elle se refermera seule
// si personne ne la reprend. Un marqueur plus vieux que WOKEN_MARK_MS ne vient pas de cette ouverture
// (une réouverture ratée, puis une reprise par la personne) : retiré sans effet.
async function noteWoken($: any, now: number) {
  if (!S.sid || !S.base) return
  const mark = wakeMarkPath(S.sid)
  if (!(await $.fs.exists(mark))) return
  const at = Number(await $.fs.read(mark).catch(() => 0))
  await $.fs.remove(mark)
  if (now - at <= WOKEN_MARK_MS) S.wokenAt = now
}

// Une erreur dite une fois par session, jusqu'à ce qu'elle change.
let toldError = ''
function tellOnce($: any, text: string) {
  if (text === toldError) return
  toldError = text
  $.ui.toast(text)
}

// Une session rouverte par un réveil, que personne n'a reprise, se referme après
// WOKEN_IDLE_MS sans tour ni question ; sa conversation reste à rouvrir.
async function sleepIfWokenIdle($: any, now: number) {
  if (!S.wokenAt || S.busy || S.askingSince || !S.term) return
  if (now - Math.max(S.wokenAt, S.lastTurnAt ?? 0) < WOKEN_IDLE_MS) return
  S.wokenAt = undefined
  await closeEntry($, now)
  await terminal($, 'close', S.term.place)
}

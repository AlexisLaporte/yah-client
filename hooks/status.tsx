import { archivedNamed, titleOf } from './cards'
import { isShared, labelOf, sessionConnection } from './connexions'
import { WATCHED_FILE } from './copies'
import { LOCAL } from './local'
import { projectRow, readReleve } from './store'
import { twinLabel, twinOf } from './twins'
import { L, S } from './state'
import type { Status } from './state'
import { hhmm, key } from './util'
import { isNewlyWatched, isNoted, sayShown, watchedHere } from './watched'
import { logOnce, mailPause, publishedMod } from './yah'
import { modStatus } from './version'

// ---------- Ligne sous l'invite ----------

// Les couleurs que la personne donne au nom d'un groupe (color dans yah), dans leurs valeurs pour fond sombre, comme
// la liste du centre. Une couleur que cette version ne connaît pas laisse le nom dans celle du texte.
const GROUP_COLORS: Record<string, string> = {
  rouge: '#ff5f5f', orange: '#ff8700', olive: '#d7d75f', vert: '#87d787', turquoise: '#00d7af', bleu: '#5f87ff', violet: '#af87ff', rose: '#ff87af', sable: '#d7af87',
}

// La ligne sous l'invite : le rôle et le groupe de la session, ce que le site de yah en regarde, et une alerte
// (rôle archivé, fiche introuvable, rôle tenu par une autre session). Les sessions qui
// attendent la personne sont signalées par les titres d'onglets du terminal.
export async function showStatus($: any) {
  const next: Status = { group: S.group }
  // Rien à dire d'une conversation de la première organisation : elle est comme sur une machine à une seule.
  if (isShared()) {
    const one = sessionConnection()
    if (!one?.isFirst) next.organisation = one ? labelOf(one) : 'organisation non connectée'
  }
  const color = S.group && (await projectRow($, S.group))?.color
  if (color) next.groupColor = GROUP_COLORS[color]
  // La conversation part du programme du direct ou, là où il ne tourne pas, de la session du bail (copies.ts).
  const live = await watchedHere($), { isLive } = live, isTalk = live.isTalk || (await isNoted($, WATCHED_FILE, 'talks'))
  if (isLive || isTalk) next.watched = `${isLive && isTalk ? 'écran et conversation regardés' : isTalk ? 'conversation regardée' : 'écran regardé'} sur le site de yah`
  if (S.fiche) {
    const title = titleOf(S.fiche)
    next.role = `${key(title) === key(S.fiche.name) ? title : `${title} (${S.fiche.name})`}${S.fiche.isManager ? ' · manager' : ''}`
    // Celui qui n'est que dans une équipe n'a rien à y lire : son groupe le situe.
    if (S.fiche.helps) next.teams = `${S.fiche.team ? `${S.fiche.team}, ` : ''}aussi dans ${S.fiche.helps.team}`
    const twin = await twinOf($, S.fiche.name)
    if (S.heldBy) next.warn = `conversation déjà ouverte par le processus ${S.heldBy} : celle-ci ne s'inscrit pas`
    else if (twin) next.warn = `aussi tenu par ${twinLabel(twin)}`
  } else if (S.role) {
    next.warn = (await archivedNamed($, S.role)) ? `rôle « ${S.role} » archivé`
      : (await readReleve($)) ? `rôle « ${S.role} » : fiche introuvable` : 'fiches pas encore relevées de yah sur cette machine'
  }
  // Prime sur toute autre alerte : sans prompt.context, la session ne sait rien de son rôle.
  if (S.contextCut) next.warn = `cette session ne reçoit ni sa fiche ni l'annuaire : sur le profil ${S.claudeProfile ?? S.profile}, cc-plugin-sec-default bloque les consignes du mod`
  if (S.memoryWarn) next.memory = S.memoryWarn
  if (LOCAL.warn) next.local = LOCAL.warn
  // La pause que la personne a posée : aucune ligne ne devient un tour.
  const pause = await mailPause($)
  if (pause) next.mail = `courrier en pause depuis ${hhmm(pause.since)}`
  const mod = await modStatus($, () => publishedMod($)).catch((err: any) => `mod yah : ${err?.message ?? err}`)
  if (mod) next.mod = mod
  if (JSON.stringify(next) !== JSON.stringify(L.status)) {
    L.status = next
    $.ui.invalidate('ui.render')
  }
  await sayShown($, live)
}

// La personne ouvre la session sur le site : le signe se pose aussitôt, et ce qu'elle regarde part après lui. Le
// battement seul la ferait attendre plusieurs secondes.
let isLooking = false
export async function signWatched($: any) {
  if (isLooking || !S.sid || !S.base) return
  isLooking = true
  try {
    if (await isNewlyWatched($)) await showStatus($)
  } catch (err: any) {
    await logOnce($, `signe du direct : ${err?.message ?? err}`)
  } finally {
    isLooking = false
  }
}

export function statusRow($: any, e: any) {
  const { Box, Text } = $.ui.resolve(e)
  const items: any[] = []
  if (L.status.organisation) items.push(<Text key="organisation" dimColor>{L.status.organisation}</Text>)
  if (L.status.role) items.push(<Text key="role"><Text dimColor>rôle </Text><Text bold>{L.status.role}</Text></Text>)
  if (L.status.group) items.push(<Text key="group"><Text dimColor>groupe </Text><Text color={L.status.groupColor}>{L.status.group}</Text></Text>)
  if (L.status.teams) items.push(<Text key="teams"><Text dimColor>équipe </Text>{L.status.teams}</Text>)
  if (L.status.watched) items.push(<Text key="watched" color="warning">◉ {L.status.watched}</Text>)
  if (L.status.warn) items.push(<Text key="warn" color="warning">⚠ {L.status.warn}</Text>)
  if (L.status.mail) items.push(<Text key="mail" color="warning">✉ {L.status.mail}</Text>)
  if (L.status.memory) items.push(<Text key="memory" color="warning">⚠ {L.status.memory}</Text>)
  if (L.status.local) items.push(<Text key="local" color="warning">⚠ {L.status.local}</Text>)
  if (L.status.mod) items.push(<Text key="mod" color="warning">⬆ {L.status.mod}</Text>)
  if (!items.length) return null
  return (
    <Box key="session" flexDirection="row" gap={2}>
      {items}
    </Box>
  )
}

import { connections, followSession, isKnown, isSameOrg, isShared, labelOf, prepareConnections, presentConnections } from './connexions'
import type { Connection } from './connexions'
import { findRole } from './cards'
import { forgetNews } from './fils'
import { forgetHistory } from './historique'
import { retryForkRole } from './identity'
import { refreshTools } from './outils'
import { writeEntry } from './registry'
import { readReleve } from './store'
import { S } from './state'
import { clip, key } from './util'
import { logLine } from './yah'
import { forgetTwins } from './twins'
import { forgetBand } from './vues'

// ---------- L'organisation d'une conversation ----------
// Une conversation est de la première organisation, comme sur une machine qui n'en a qu'une. Sur une machine à deux
// connexions (connexions.ts), elle ne passe dans la seconde qu'en prenant son premier rôle, s'il n'existe que là-bas ; si
// le nom existe des deux côtés, la personne choisit. Une fois un rôle pris, elle n'en change plus. Une branche, une
// reprise ou un réveil ont celle de leur origine (identity.ts).

const CANCEL = 'Annuler'
let asking: Promise<void> | undefined
// La conversation et le nom déjà tranchés : la prise d'un rôle passe deux fois par ici, la personne ne répond qu'une.
let settled = ''

// Avant de prendre le rôle name : la conversation passe dans l'organisation qui le tient. Une seule question à la fois.
export function attach($: any, name: string): Promise<void> {
  asking ??= choose($, name).finally(() => { asking = undefined })
  return asking
}

async function choose($: any, name: string) {
  if (S.role || settled === `${S.sid}|${key(name)}`) return
  // Relues ici : une seconde posée depuis le démarrage compte dès ce rôle.
  await prepareConnections($)
  if (!isShared()) return
  const { sid } = S
  await retryForkRole($)
  if (S.role) return
  // Tant que les deux ne sont pas lues, rien n'est pris : un rôle cherché dans une seule serait pris là sans question.
  const unread: string[] = []
  for (const one of presentConnections()) if (!isKnown(one) || !(await readReleve($, one))) unread.push(one.isFirst ? 'client.json' : 'client-2.json')
  if (unread.length) {
    await logLine($, `yah : rôle « ${clip(name, 40)} » non pris, organisation pas encore lue : ${unread.join(', ')}`)
    throw new Error(`Rôle « ${name} » : une organisation de cette machine n'est pas encore lue (${unread.join(', ')}) ; réessaie dans une minute, et si elle ne vient pas, vérifie ce fichier. Rien n'est changé.`)
  }
  const holding: Connection[] = []
  for (const one of connections().filter(isKnown)) if (await findRole($, name, one)) holding.push(one)
  // Au journal : une organisation pas prête ne compte pas, et le rôle serait pris dans l'autre sans question.
  await logLine($, `yah : rôle « ${clip(name, 40)} » cherché dans ${presentConnections().length} organisation(s), trouvé dans ${holding.length}`)
  // Nulle part : la conversation reste où elle est (une fiche neuve s'y écrit).
  if (!holding.length) return
  const labels = holding.map(labelOf)
  const answer = holding.length === 1 ? labels[0]
    : await $.ui.ask(`Le rôle « ${name} » existe dans deux organisations : laquelle ? La conversation n'en changera plus.`, { options: [...labels, CANCEL], header: 'Organisation' }).catch(() => CANCEL)
  const one = holding[labels.indexOf(answer)]
  if (!one) throw new Error('Aucune organisation choisie : rien n\'est changé.')
  if (S.sid !== sid || S.role || !one.org) throw new Error('La conversation ou ses connexions ont changé pendant la question : rien n\'est changé.')
  settled = `${sid}|${key(name)}`
  if (isSameOrg(one.org, S.org)) return
  S.org = one.org
  followSession()
  await organisationChanged($)
  await writeEntry($)
}

// La conversation de ce processus n'est plus de la même organisation (choisie, ou une autre reprise par /resume) : ce qu'il
// gardait de l'ancienne s'oublie, car un numéro de demande ou un nom de rôle n'y désigne pas la même chose.
export async function organisationChanged($: any) {
  S.hasLeftOrg = true
  forgetTwins()
  forgetHistory()
  await forgetNews($)
  await forgetBand($)
  void refreshTools($)
}

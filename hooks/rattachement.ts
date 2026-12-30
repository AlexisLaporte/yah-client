import { connections, followSession, isKnown, isUnchosen, labelOf, presentConnections, refreshConnections } from './connexions'
import { forgetNews } from './fils'
import { forgetHistory } from './historique'
import { retryForkRole } from './identity'
import { refreshTools } from './outils'
import { writeEntry } from './registry'
import { S } from './state'
import { forgetTwins } from './twins'
import { forgetBand } from './vues'

// ---------- L'organisation d'une conversation ----------
// Sur une machine qui a deux connexions (connexions.ts), une conversation neuve n'est d'aucune organisation : rien ne la
// publie, et elle ne reçoit aucune consigne. La personne la choisit quand la conversation prend son premier rôle, ou parle
// à yah pour la première fois ; elle n'en change plus. Une branche, une reprise ou un réveil ont celle de leur origine
// (identity.ts).

const CANCEL = 'Annuler'
let asking: Promise<void> | undefined

// Rend une fois la conversation rattachée ; une erreur si elle ne l'est pas. Une seule question à la fois.
export function attach($: any): Promise<void> {
  asking ??= choose($).finally(() => { asking = undefined })
  return asking
}

async function choose($: any) {
  if (!isUnchosen()) return
  const { sid } = S
  await refreshConnections($, await $.clock.now(), true)
  await retryForkRole($)
  if (!isUnchosen()) return
  const ready = connections().filter(isKnown)
  if (!ready.length) throw new Error('Aucune organisation n\'est prête sur cette machine (yah n\'a pas encore répondu, ou sa configuration est refusée) : réessaie dans une minute.')
  const labels = ready.map(labelOf)
  // Une seule connexion en tout : rien à choisir. Deux dont une pas prête : la question se pose, l'autre était peut-être la bonne.
  const answer = presentConnections().length === 1 ? labels[0]
    : await $.ui.ask('De quelle organisation est cette conversation ? Elle n\'en changera plus.', { options: [...labels, CANCEL], header: 'Organisation' }).catch(() => CANCEL)
  const one = ready[labels.indexOf(answer)]
  if (!one) throw new Error('Aucune organisation choisie : rien n\'est changé.')
  if (S.sid !== sid || !isUnchosen() || !one.org) throw new Error('La conversation ou ses connexions ont changé pendant la question : rien n\'est changé.')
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

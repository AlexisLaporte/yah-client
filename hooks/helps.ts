import { loadGroups } from './groups'
import { actorRows } from './store'
import type { ActorRow, Helps } from './store'
import { S } from './state'
import type { Role } from './state'
import { key } from './util'

// ---------- Intervenir dans une seconde équipe ----------
// Un rôle est dans une équipe, dont le chef est son manager. Il peut intervenir dans une seconde (helps) : le chef de la
// sienne tient sa fiche et sa façon de travailler ; celui de l'autre dit quoi y faire et dans quel ordre. Dans une équipe
// de métier (craft), c'est l'inverse : le chef de la sienne (sa mission) dit quoi faire, celui du métier comment.

// Qui décide de quoi, pour un rôle qui intervient ailleurs. boss : le chef de sa propre équipe, s'il en a une.
function whoDecides(helps: Helps, boss: string | undefined): string {
  return `« ${helps.lead} » dit quoi y faire et dans quel ordre ; ta fiche et ta façon de travailler ${boss ? `restent à « ${boss} »` : 'n\'en dépendent pas'}`
}

// Le brief du groupe où le rôle intervient, avec ce qu'il ajoute pour ce rôle, sous ce qui dit qui décide ; '' dans son
// propre groupe. Un groupe que cette machine ne suit pas : c'est dit, sans son texte.
export async function helpedBrief($: any, boss: string | undefined): Promise<string> {
  const helps = S.fiche?.helps
  // Un métier : la phrase seule, sans le brief du groupe de son chef, que chaque rôle du métier recevrait.
  if (helps?.craft) return `## Ton métier : l'équipe « ${helps.team} »\n« ${helps.lead} » tient la façon de travailler de ton métier ; ta mission et tes tâches ${boss ? `restent à « ${boss} », qui dit quoi faire et dans quel ordre. En cas de désaccord entre les deux, demande à la personne.` : 'ne dépendent pas de lui.'}`
  if (!helps?.group || helps.group === S.fiche?.group) return ''
  const group = (await loadGroups($)).find(one => one.name === helps.group)
  const extra = [S.fiche!.name, ...S.fiche!.formerNames].map(one => group?.extra.get(key(one))).find(Boolean)
  const body = !group ? 'Cette machine ne suit pas ce groupe : son brief n\'est pas donné ici.' : [group.about, extra].filter(Boolean).join('\n\n') || 'Ce groupe n\'a pas de brief.'
  return `## Le groupe « ${helps.group} », où tu interviens\n(équipe « ${helps.team} » : ${whoDecides(helps, boss)})\n\n${body}`
}

// Ceux qui interviennent dans l'équipe de la session, même d'un groupe que cette machine ne suit pas (sans leur fiche) ;
// craftsmen : ceux dont elle tient le métier, qui restent dans leur mission.
export async function helpersOf($: any, all: Role[]): Promise<{ helpers: Role[]; craftsmen: Role[] }> {
  const me = S.fiche && key(S.fiche.name)
  if (!me) return { helpers: [], craftsmen: [] }
  const mine = (await actorRows($)).filter(one => one.status === 'active' && one.helps && key(one.helps.lead) === me)
    .sort((a, b) => (key(a.name) < key(b.name) ? -1 : 1))
  const role = (one: ActorRow) => all.find(found => key(found.name) === key(one.name)) ?? bareRole(one.name, one.group, one.team)
  return { helpers: mine.filter(one => !one.helps!.craft).map(role), craftsmen: mine.filter(one => one.helps!.craft).map(role) }
}

// Un rôle dont cette machine ne lit pas la fiche : son nom et son groupe.
export function bareRole(name: string, group: string | null, team?: string | null): Role {
  return { name, group: group ?? '', path: '', formerNames: [], ...(team ? { team } : {}) }
}

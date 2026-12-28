import { loadGroups } from './groups'
import { actorRows } from './store'
import type { Helps } from './store'
import { S } from './state'
import type { Role } from './state'
import { key } from './util'

// ---------- Intervenir dans une seconde équipe ----------
// Un rôle est dans une équipe, dont le chef est son manager. Il peut intervenir dans une seconde (helps) : le chef de la
// sienne tient sa fiche et sa façon de travailler ; celui de l'autre dit quoi y faire et dans quel ordre.

// Qui décide de quoi, pour un rôle qui intervient ailleurs. boss : le chef de sa propre équipe, s'il en a une.
function whoDecides(helps: Helps, boss: string | undefined): string {
  return `« ${helps.lead} » dit quoi y faire et dans quel ordre ; ta fiche et ta façon de travailler ${boss ? `restent à « ${boss} »` : 'n\'en dépendent pas'}`
}

// Le brief du groupe où le rôle intervient, avec ce qu'il ajoute pour ce rôle, sous ce qui dit qui décide ; '' dans son
// propre groupe. Un groupe que cette machine ne suit pas : c'est dit, sans son texte.
export async function helpedBrief($: any, boss: string | undefined): Promise<string> {
  const helps = S.fiche?.helps
  if (!helps?.group || helps.group === S.fiche?.group) return ''
  const group = (await loadGroups($)).find(one => one.name === helps.group)
  const extra = [S.fiche!.name, ...S.fiche!.formerNames].map(one => group?.extra.get(key(one))).find(Boolean)
  const body = !group ? 'Cette machine ne suit pas ce groupe : son brief n\'est pas donné ici.' : [group.about, extra].filter(Boolean).join('\n\n') || 'Ce groupe n\'a pas de brief.'
  return `## Le groupe « ${helps.group} », où tu interviens\n(équipe « ${helps.team} » : ${whoDecides(helps, boss)})\n\n${body}`
}

// Ceux qui interviennent dans l'équipe de la session, même d'un groupe que cette machine ne suit pas (sans leur fiche).
export async function helpersOf($: any, all: Role[]): Promise<Role[]> {
  const me = S.fiche && key(S.fiche.name)
  if (!me) return []
  return (await actorRows($)).filter(one => one.status === 'active' && one.helps && key(one.helps.lead) === me)
    .map(one => all.find(role => key(role.name) === key(one.name)) ?? bareRole(one.name, one.group, one.team))
    .sort((a, b) => (key(a.name) < key(b.name) ? -1 : 1))
}

// Un rôle dont cette machine ne lit pas la fiche : son nom et son groupe.
export function bareRole(name: string, group: string | null, team?: string | null): Role {
  return { name, group: group ?? '', path: '', formerNames: [], ...(team ? { team } : {}) }
}

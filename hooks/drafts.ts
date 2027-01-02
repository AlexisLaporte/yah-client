// Ce que la personne a commencé à taper dans la vue d'ensemble, par champ, et n'a pas envoyé (register.tsx). À part, pour
// qui doit savoir qu'elle écrit, sans rien lire de ce qu'elle écrit.
export const drafts = new Map<string, string>()

export function hasDraft(): boolean {
  return [...drafts.values()].some(one => one.trim())
}

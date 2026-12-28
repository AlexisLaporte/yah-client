import type { Header, Step } from './threads'

// ---------- Les étapes d'une demande (yah, docs/modele.md, « Les étapes ») ----------
// Une demande découpée (l'ensemble) porte ses étapes dans son en-tête ; une étape y nomme son ensemble. Un yah plus
// ancien ne rend pas ces champs : absents, ils valent « aucune étape ».

export function isClosedStep(step: Step): boolean {
  return step.status !== 'ouverte'
}

function closedCount(steps: Step[]): number {
  return steps.filter(isClosedStep).length
}

// L'avancement d'une demande découpée, à côté de son titre : « 1 sur 3 ».
export function progressText(steps: Step[]): string {
  return `${closedCount(steps)} sur ${steps.length}`
}

// Le même, dans la ligne qui l'annonce : « 1 sur 3 close », « 2 sur 3 closes ».
export function closedText(steps: Step[]): string {
  return `${progressText(steps)} close${closedCount(steps) > 1 ? 's' : ''}`
}

export function stepMark(step: Step): '✓' | '✗' | '○' {
  return step.status === 'faite' ? '✓' : step.status === 'abandonnee' ? '✗' : '○'
}

// Le dernier mouvement du fil vient de yah, parce que des étapes ont avancé : celle-ci démarre, ou celles de
// cet ensemble sont closes, bloquées ou en retard.
export function isStepsNote(one: Header): boolean {
  return one.last?.kind === 'rangee' && one.last.author === null && one.last.channel === 'etapes'
}

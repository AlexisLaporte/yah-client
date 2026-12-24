import type { Entry } from './state'
import { terminal } from './terminal'
import { logOnce } from './yah'

// ---------- Copie d'écran ----------
// Le texte visible du terminal d'une session regardée, pris par l'adaptateur (commande screen) ; copies.ts dit
// quand il part. Aucune touche n'est jamais envoyée au terminal. Un terminal que l'adaptateur ne sait pas copier :
// sa session est ignorée.

export const SCREEN_MAX = 65_536

export async function takeScreen($: any, entry: Entry): Promise<{ text: string } | undefined> {
  if (!entry.term?.place) return undefined
  try {
    return { text: plainScreen(await terminal($, 'screen', entry.term.place)) }
  } catch (err: any) {
    // Le message de l'adaptateur, jamais l'écran : la session est ignorée.
    await logOnce($, `copie d'écran : le terminal de la session ${entry.sid} ne se copie pas (${String(err?.message ?? err).slice(0, 200)})`)
    return undefined
  }
}

// Le texte brut d'un écran : sans séquence de couleur ni caractère de contrôle (hors saut de ligne et
// tabulation), sans blancs en fin de ligne ni lignes vides au bas ; trop long, sa fin (le bas de l'écran).
export function plainScreen(raw: string): string {
  const text = raw
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n+$/, '')
  const chars = [...text]
  return chars.length > SCREEN_MAX ? chars.slice(-SCREEN_MAX).join('') : text
}

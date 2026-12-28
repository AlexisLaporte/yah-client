import { S } from './state'

// ---------- Les réglages du poste ----------
// ~/.config/yah/local.json, à côté de client.json : ce que cette machine seule décide. yah ne l'écrit ni ne le lit, et ce
// qu'il règle (yah.ts, restMinutes) n'a pas de champ ici. screenCopy et talkCopy sont lus à part, et plus
// sévèrement : copies.ts et live/. Un champ absent prend sa valeur de départ ; un champ qui ne va pas aussi, et la
// ligne sous l'invite le dit, sans toucher aux autres.

export const LOCAL_FILE = 'local.json'

// Valeur de départ, minimum, maximum. bin/drift-lint tient les mêmes pour la mémoire (SETTINGS) ; le banc le vérifie.
export const LIMITS = {
  // L'index de la mémoire, relu à chaque session : une ligne courte par mémoire ; au-delà, il est devenu un contenu.
  memoryIndexChars: [8000, 500, 200_000],
  memoryIndexLines: [120, 10, 5000],
  // Un fichier de mémoire au-delà : un journal, à scinder ou dégraisser (skill yah:memory).
  memoryFileKb: [10, 1, 1000],
  // Les tâches au-dessus de l'invite : liste repliée, puis dépliée (par file).
  tasksShown: [5, 1, 20],
  tasksUnfolded: [20, 5, 100],
} as const
type Name = keyof typeof LIMITS
const NAMES = Object.keys(LIMITS) as Name[]
const start = () => Object.fromEntries(NAMES.map(name => [name, LIMITS[name][0]])) as Record<Name, number>

export const LOCAL = { ...start(), seen: '', warn: undefined as string | undefined }

// Relu quand sa date ou sa taille change.
export async function readLocalSettings($: any) {
  const path = `${S.home}/.config/yah/${LOCAL_FILE}`
  const stat = await $.fs.stat(path).catch(() => undefined)
  const seen = stat ? `${stat.mtimeMs}:${stat.size}` : ''
  if (seen === LOCAL.seen) return
  const raw = stat && (await $.fs.read(path).then(JSON.parse).catch(() => null))
  const isObject = !!raw && typeof raw === 'object' && !Array.isArray(raw)
  const values = start(), wrong: string[] = []
  if (stat && !isObject) wrong.push('illisible, réglages de départ gardés')
  for (const name of isObject ? NAMES : []) {
    const value = raw[name], [first, min, max] = LIMITS[name]
    if (value === undefined) continue
    if (Number.isInteger(value) && value >= min && value <= max) values[name] = value
    else wrong.push(`${name} : un entier de ${min} à ${max} attendu, ${first} gardé`)
  }
  Object.assign(LOCAL, values, { seen, warn: wrong.length ? `${LOCAL_FILE} : ${wrong.join(' ; ')}` : undefined })
  $.ui.invalidate('ui.render')
}

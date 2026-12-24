import type { Entry } from './state'
import { addLine, isFull, newTalk, turnsToSend, utf8Length } from './talk'
import type { Talk, Turn } from './talk'

// ---------- Copie de la conversation ----------
// Les derniers tours d'une session regardée (talk.ts), lus dans son transcript ; copies.ts dit quand ils partent.
// Le transcript se lit par sa fin : au premier envoi, une fenêtre de plus en plus grande jusqu'à en tirer assez de
// tours ; ensuite, seulement ce qui s'y est ajouté. Absent ou illisible : aucun tour, sans panne.
// since : depuis quand la session tient ce rôle dans ce groupe. Rien d'antérieur ne part : cela peut venir d'un
// groupe qui n'est pas permis. Inconnu, aucun tour.

const WINDOWS = [256 * 1024, 1024 * 1024, 3 * 1024 * 1024]

// Ce qui est lu de chaque conversation regardée, en mémoire seulement : jusqu'où (le début d'une ligne), et ses tours.
type Read = { path: string; since: number; upTo: number; talk: Talk }
const reads = new Map<string, Read>()

export async function takeTalk($: any, entry: Entry, since: number | undefined): Promise<{ turns: Turn[] }> {
  return { turns: since === undefined ? [] : await turnsOf($, entry, since) }
}

// Ce qui a été lu d'une session s'oublie dès que sa copie ne part plus (keep : celles qui partent).
export function forgetTalks(keep: string[]) {
  for (const sid of reads.keys()) if (!keep.includes(sid)) reads.delete(sid)
}

async function turnsOf($: any, { sid, transcript: path }: Entry, since: number) {
  try {
    const stat = path ? await $.fs.stat(path) : undefined
    if (stat?.kind !== 'file') throw new Error('pas un fichier')
    const known = reads.get(sid), size: number = stat.size
    const isFollowed = known?.path === path && known.since === since && size >= known.upTo && size - known.upTo <= WINDOWS.at(-1)!
    const read = isFollowed ? known : await readEnd($, path, size, since)
    if (isFollowed && size > read.upTo) read.upTo = addLines(read.talk, await $.fs.read(path, { offset: read.upTo, length: size - read.upTo }), size)
    reads.set(sid, read)
    return turnsToSend(read.talk)
  } catch {
    reads.delete(sid)
    return []
  }
}

async function readEnd($: any, path: string, size: number, since: number): Promise<Read> {
  for (const window of WINDOWS) {
    const offset = Math.max(0, size - window), talk = newTalk(since)
    const text: string = await $.fs.read(path, { offset, length: size - offset })
    // Le premier morceau de ligne n'a pas son début.
    const upTo = addLines(talk, offset ? text.slice(text.indexOf('\n') + 1) : text, size)
    if (isFull(talk) || !offset || window === WINDOWS.at(-1)) return { path, since, upTo, talk }
  }
  throw new Error('fenêtres de lecture vides')
}

// Ajoute les lignes entières d'un morceau qui finit à end ; rend où commence la ligne encore incomplète. Un
// caractère coupé à la fin du morceau compte trop long, jamais trop court : on relit alors un ou deux octets de la
// ligne d'avant, qui ne forment aucune ligne lisible.
function addLines(talk: Talk, text: string, end: number): number {
  const lines = text.split('\n'), rest = lines.pop()!
  for (const line of lines) addLine(talk, line)
  return end - utf8Length(rest)
}

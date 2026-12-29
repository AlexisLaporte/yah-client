import { plainText } from './util'

// ---------- Une conversation, en tours ----------
// Des lignes du transcript aux tours que le site montre : ce que la personne a tapé, ce que la session lui a
// écrit, et une ligne pour chaque suite d'outils. Une ligne d'outils ne dit que des nombres et des mots d'ici :
// jamais une commande, un chemin, un nom d'outil, une entrée ni un résultat. Tout ce qui n'est pas reconnu est
// ignoré, jamais recopié. Une question qui attend à l'écran n'y est pas : Claude Code n'écrit au transcript le
// message qui la pose qu'une fois la question répondue.

export type Turn = { who: 'person' | 'session' | 'step'; text: string; at: number | null }
// files : les fichiers modifiés, pour n'en compter chacun qu'une fois ; message : l'identifiant du message écrit.
type Tools = { total: number; files: Set<string>; counts: Partial<Record<Kind, number>> }
type Kept = Turn & { tools?: Tools; message?: string }
// since : rien d'antérieur n'est montré ; 0, tout. askedAt : quand a été écrit ce à quoi la session répond ;
// cut : le message de la session commencé avant since, écarté en entier.
export type Talk = { turns: Kept[]; since: number; askedAt: number; cut?: string }

const TURNS_MAX = 40
const TEXT_MAX = 8000
const BODY_MAX = 256 * 1024

type Kind = 'edit' | 'read' | 'command' | 'search' | 'agent' | 'ask' | 'yah'
const KIND_WORDS: [Kind, string, string][] = [
  ['edit', 'fichier modifié', 'fichiers modifiés'], ['read', 'lecture', 'lectures'], ['command', 'commande', 'commandes'],
  ['ask', 'question posée', 'questions posées'], ['search', 'recherche sur le web', 'recherches sur le web'], ['agent', 'travail confié à un agent', 'travaux confiés à des agents'], ['yah', 'geste dans yah', 'gestes dans yah'],
]
const TOOL_KINDS: Record<string, Kind> = {
  Edit: 'edit', Write: 'edit', NotebookEdit: 'edit', Read: 'read', Grep: 'read', Glob: 'read', Bash: 'command',
  WebSearch: 'search', WebFetch: 'search', Agent: 'agent', Task: 'agent', AskUserQuestion: 'ask',
  mcp__yah__send: 'yah', mcp__yah__task: 'yah', mcp__yah__ask: 'yah', mcp__yah__role: 'yah', mcp__yah__project: 'yah',
}

const FROM_YAH = 'Message reçu dans yah'

export function newTalk(since: number): Talk {
  return { turns: [], since, askedAt: 0 }
}

export function addLine(talk: Talk, line: string) {
  if (!/"type":"(?:user|assistant|queued_command)"/.test(line)) return
  let row: any
  try { row = JSON.parse(line) } catch { return }
  if (!row || typeof row !== 'object' || row.isSidechain) return
  const at = saidAt(row)
  if (row.type === 'assistant') {
    // Une réponse vaut l'heure de ce à quoi elle répond : commencée avant since et finie après, elle ne part pas.
    if (talk.askedAt < talk.since || (at ?? 0) < talk.since) talk.cut = row.message?.id
    else if (!talk.cut || row.message?.id !== talk.cut) addAssistant(talk, row, at)
    return
  }
  if (row.type === 'user' || row.attachment?.type === 'queued_command') talk.askedAt = at ?? 0
  if ((at ?? 0) < talk.since) return
  if (row.type === 'user') return addUser(talk, row, at)
  // Tapé, ou arrivé, pendant un tour.
  const queued = row.type === 'attachment' ? row.attachment : undefined
  if (queued?.type === 'queued_command') addSaid(talk, queued.origin?.kind, textOf(queued.prompt), at)
}

// Quand une ligne a été dite. Un message tapé pendant un tour, puis traité au suivant, porte l'heure de son
// traitement : sentAtMs dit celle de la frappe ; sans elle, l'heure est inconnue.
function saidAt(row: any): number | null {
  const written = Date.parse(row.timestamp), sent = row.sentAtMs
  if (!Number.isFinite(written) || (row.promptSource === 'queued' && typeof sent !== 'number')) return null
  return typeof sent === 'number' ? Math.min(written, sent) : written
}

function addAssistant(talk: Talk, row: any, at: number | null) {
  if (row.isApiErrorMessage || !Array.isArray(row.message?.content)) return
  for (const block of row.message.content) {
    if (block?.type === 'text' && typeof block.text === 'string') addText(talk, 'session', block.text, at, row.message.id)
    if (block?.type === 'tool_use') addTool(talk, String(block.name), block.input, at)
  }
}

function addUser(talk: Talk, row: any, at: number | null) {
  if (row.isCompactSummary || (row.isMeta && row.origin?.kind === 'plugin')) return
  const kind = row.origin?.kind, text = textOf(row.message?.content)
  if (kind !== undefined) return addSaid(talk, kind, text, at)
  const command = /^\s*<command-name>([^<]*)<\/command-name>/.exec(text)
  if (command && !row.isMeta) addText(talk, 'person', `${command[1]} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ''}`, at)
}

// Un texte entré dans la conversation, d'après celui qui l'a lancé : seul celui de la personne est montré.
function addSaid(talk: Talk, kind: unknown, text: string, at: number | null) {
  if (kind === 'human') return addText(talk, 'person', text, at)
  if (kind === 'plugin') {
    const isYah = /^The (?:yah|collab) plugin sent a message:/.test(text)
    return addStep(talk, !isYah ? 'Tour lancé par une extension' : text.includes('La personne a répondu depuis le bandeau') ? 'Réponse reçue du bandeau' : FROM_YAH, at)
  }
  if (kind === 'peer') return addStep(talk, 'Message reçu d\'une autre session', at)
  if (kind === 'task-notification') addStep(talk, 'Nouvelle d\'un travail en arrière-plan', at)
}

function addText(talk: Talk, who: 'person' | 'session', raw: string, at: number | null, message?: string) {
  const text = plainText(who === 'person' ? typedOnly(raw) : raw).trim()
  if (!text) return
  const last = talk.turns.at(-1)
  // Claude Code écrit chaque bloc d'un message sur sa propre ligne, sous le même message.id.
  if (message && last?.who === who && last.message === message) last.text = `${last.text}\n\n${text}`
  else push(talk, { who, text, at, ...(message ? { message } : {}) })
}

function addStep(talk: Talk, text: string, at: number | null) {
  const last = talk.turns.at(-1)
  if (last?.who === 'step' && last.text === text) last.at = at
  else push(talk, { who: 'step', text, at })
}

function addTool(talk: Talk, name: string, input: any, at: number | null) {
  let last = talk.turns.at(-1)
  if (!last?.tools) push(talk, last = { who: 'step', text: '', at, tools: { total: 0, files: new Set(), counts: {} } })
  const tools = last.tools!, kind = Object.hasOwn(TOOL_KINDS, name) ? TOOL_KINDS[name] : undefined
  tools.total++
  last.at = at
  if (kind === 'edit') tools.files.add(String(input?.file_path ?? input?.notebook_path ?? ''))
  if (kind) tools.counts[kind] = kind === 'edit' ? tools.files.size : (tools.counts[kind] ?? 0) + 1
  last.text = toolsText(tools)
}

// « 12 gestes : 3 fichiers modifiés, 5 commandes » ; ce qui n'a pas de mot ici ne compte que dans le total.
function toolsText({ total, counts }: Tools): string {
  const said = KIND_WORDS.flatMap(([kind, one, many]) => (counts[kind] ? [`${counts[kind]} ${counts[kind]! > 1 ? many : one}`] : []))
  return `${total} geste${total > 1 ? 's' : ''}${said.length ? ` : ${said.join(', ')}` : ''}`
}

function push(talk: Talk, turn: Kept) {
  talk.turns.push(turn)
  if (talk.turns.length > TURNS_MAX) talk.turns.shift()
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((one: any) => (one?.type === 'text' ? String(one.text ?? '') : one?.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n')
}

// Ce que la personne a tapé, sans les rappels du système ni les balises d'un collage.
function typedOnly(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, '').replace(/<\/?pasted_content[^>]*>/g, '')
}

export function isFull(talk: Talk) {
  return talk.turns.length >= TURNS_MAX
}

// Les tours à envoyer, du plus ancien au plus récent (addLine en garde TURNS_MAX) : chaque texte coupé à TEXT_MAX,
// les plus anciens retirés tant que le corps dépasse BODY_MAX.
export function turnsToSend(talk: Talk): Turn[] {
  const all = talk.turns.map(({ who, text, at }) => ({ who, text: cut(text), at }))
  let size = utf8Length('{"turns":[]}'), first = all.length
  while (first > 0) {
    size += utf8Length(JSON.stringify(all[first - 1])) + 1
    if (size > BODY_MAX) break
    first--
  }
  return all.slice(first)
}

function cut(text: string): string {
  if (text.length <= TEXT_MAX) return text
  const chars = [...text.slice(0, 2 * TEXT_MAX + 2)]
  return chars.length > TEXT_MAX ? `${chars.slice(0, TEXT_MAX - 1).join('')}…` : chars.join('')
}

export function utf8Length(text: string): number {
  let size = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    // Une paire de substitution fait 4 octets, comptés 1 avec sa seconde moitié à 3.
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code < 0xdc00 ? 1 : 3
  }
  return size
}

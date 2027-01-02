import { checkAwaits } from './awaits'
import { sessionConnection } from './connexions'
import type { Link } from './connexions'
import { hasDraft } from './drafts'
import { S, T } from './state'
import { exec, key } from './util'
import { askedClosings, logLine, logOnce, refuseClosing, takeClosing } from './yah'
import type { AskedClosing, ClosingCode } from './yah'

// ---------- Fermer à la demande du chef de l'équipe (yah.ts, « Fermetures demandées ») ----------
// yah vise une session par son identifiant entier. Elle seule la prend, et se ferme elle-même : aucune autre ne voit ce
// que la personne a commencé à écrire dans son invite. Prise, la demande n'est jamais réessayée : fermée, ou un code.

// Ce que rend « sessions stop-exact » quand il n'arrête rien.
const STOP_CODES: Record<number, ClosingCode> = { 3: 'working', 4: 'asking', 5: 'gone' }

// one.at est à l'heure de yah, la frappe à celle du poste : un écart entre les deux ne doit pas cacher un message.
const CLOCK_MARGIN_MS = 60_000

let isClosingNow = false

// À chaque battement, à côté de lui : l'échange avec yah ne le retient pas.
export async function closeIfAsked($: any) {
  if (isClosingNow || S.isOneShot || !S.isStarted || !S.role) return
  const via = sessionConnection()
  const one = (await askedClosings($, via)).find(other => other.sid === S.sid)
  if (!one) return
  isClosingNow = true
  void closeAsked($, one, via)
    .catch((err: any) => logOnce($, `fermeture demandée : ${err?.message ?? err}`, via))
    .finally(() => { isClosingNow = false })
}

// Exportée pour le banc, qui attend sa fin.
export async function closeAsked($: any, one: AskedClosing, via: Link) {
  // Sans réponse de yah, l'erreur remonte : rien ne se ferme.
  if (!(await takeClosing($, one, via))) return
  let code: ClosingCode | undefined, why = ''
  try {
    code = (await whyNot($, one)) ?? (await stopSelf($))
  } catch (err: any) {
    code = 'failed'
    why = ` : ${err?.message ?? err}`
  }
  if (!code) return
  await logLine($, `fermeture demandée de « ${one.role} » refusée (${code})${why}`)
  await refuseClosing($, one, code, via)
}

// Ce qui empêche de la fermer, relu ici au dernier moment ; un état illisible lève, et rien ne se ferme.
async function whyNot($: any, one: AskedClosing): Promise<ClosingCode | undefined> {
  // Passée à une autre conversation ou à un autre rôle depuis : ce n'est plus elle que son chef voyait.
  const isSame = () => S.sid === one.sid && !!S.role && key(S.role) === key(one.role)
  if (!isSame()) return 'gone'
  await checkAwaits($)
  const typed = (await $.prompt.read()).text
  if (typeof typed !== 'string') throw new Error('l\'invite est illisible')
  // Plus aucune attente à partir d'ici : l'état qui suit est celui du moment.
  if (!isSame()) return 'gone'
  if (S.busy || S.awaits) return 'working'
  if (S.askingSince || S.doneAt) return 'asking'
  return typed.trim() || hasDraft() || (T.personTurnAt ?? 0) > one.at - CLOCK_MARGIN_MS ? 'typing' : undefined
}

// L'arrêt ordinaire, pour cet identifiant et aucun autre ; il relit l'état que tient Claude Code juste avant d'agir.
// undefined : arrêtée (cette session ne le lit sans doute jamais).
async function stopSelf($: any): Promise<ClosingCode | undefined> {
  if (!S.pid || !S.configDir) throw new Error('son processus est inconnu')
  const root = (await $.process.hookEnv()).CLAUDE_PLUGIN_ROOT
  const request = { sid: S.sid, processFile: `${S.configDir}/sessions/${S.pid}.json` }
  const out = await exec($, [`${root}/bin/sessions`, 'stop-exact'], { stdin: JSON.stringify(request), timeoutMs: 60_000 })
  if (out.exitCode === 0) return undefined
  const code = STOP_CODES[out.exitCode]
  if (code) return code
  throw new Error((out.stderr || out.stdout).trim() || `code ${out.exitCode}`)
}

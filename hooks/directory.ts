import { focusGroup, roleDoc, roles } from './cards'
import { loadGroups, supervisorOf } from './groups'
import { bareRole, helpedBrief, helpersOf } from './helps'
import { entries, isAlive } from './registry'
import { G, ROLE_TOOL, S, ASK_TOOL, WRITE_TOOL } from './state'
import type { Directory, Entry, Role } from './state'
import type { Helps } from './store'
import { key } from './util'
import { askContext } from './context'

// ---------- Annuaire des rôles ----------

const PHRASE_MAX = 160

// La phrase « Rôle : … » d'une fiche, coupée ; '' si la fiche n'en a pas.
async function phraseOf($: any, role: Role): Promise<string> {
  const text = (await roleDoc($, role))?.body ?? ''
  const line = text.split('\n').find(one => /^Rôle\s*:/.test(one.trim()))
  const phrase = (line ?? '').replace(/^\s*Rôle\s*:\s*/, '').trim()
  return phrase.length > PHRASE_MAX ? `${phrase.slice(0, PHRASE_MAX - 1)}…` : phrase
}

// Où en est le rôle : ouvert par une session vivante, tenu par une session fermée, ou par personne.
function holderOf(role: Role, all: Entry[], now: number) {
  const holders = all.filter(one => one.role && key(one.role) === key(role.name))
  if (holders.some(one => isAlive(one, now))) return 'ouverte'
  return holders.length ? 'fermée' : 'personne'
}

// withState : l'état de chaque rôle, qui change sans cesse ;
// sans, rien que ce qui ne bouge qu'avec les fiches et l'arbre (l'annuaire injecté).
// note : ce qui suit la phrase d'un rôle.
async function directoryLines($: any, list: Role[], withState: boolean, note: (one: Role) => string = () => ''): Promise<string[]> {
  const now = await $.clock.now()
  const all = withState ? await entries($) : []
  const lines: string[] = []
  for (const one of list) {
    const phrase = one.path ? await phraseOf($, one) : ''
    const state = withState ? ` · ${holderOf(one, all, now)}` : ''
    const where = one.group ? `${one.group}${one.isManager ? ', manager' : ''}` : 'transverse'
    lines.push(`- ${one.name} (${where})${state}${phrase ? ` — ${phrase}` : ''}${note(one)}`)
  }
  return lines
}

// L'annuaire, et le nombre d'exécutants de la session (les fiches de son groupe qui la nomment superviseur).
async function buildDirectory($: any): Promise<{ directory: Directory | null; reports: number }> {
  const all = await roles($)
  const group = focusGroup(all)
  if (!group) return { directory: null, reports: 0 }
  const mine = all.filter(one => one.group === group && one.path !== S.fiche?.path)
  const own = (await loadGroups($)).find(one => one.name === group)
  const about = own?.about ?? ''
  if (!mine.length && !about && !S.fiche?.helps) return { directory: null, reports: 0 }
  // Le superviseur de la session, même hors du groupe (transverse, autre groupe).
  const bossName = await supervisorOf($, S.fiche?.name)
  const boss = bossName ? all.find(one => key(one.name) === key(bossName) && one.path !== S.fiche?.path) : undefined
  const listed = boss && !mine.includes(boss) ? [...mine, boss] : mine
  const bossOf = new Map<Role, string | undefined>()
  for (const one of listed) bossOf.set(one, await supervisorOf($, one.name))
  const isUnder = (one: Role, name: string | undefined) => !!name && key(bossOf.get(one) ?? '') === key(name)
  // Ses deux chefs, s'il intervient dans une seconde équipe ; ceux qui interviennent dans la sienne.
  const helps = S.fiche?.helps
  const lead = helps && (all.find(one => key(one.name) === key(helps.lead)) ?? bareRole(helps.lead, helps.group))
  const helping = await helpersOf($, all)
  const helpers = helping.helpers.filter(one => one !== boss)
  const reports = mine.filter(one => one !== boss && isUnder(one, S.fiche?.name))
  const craftsmen = helping.craftsmen.filter(one => one !== boss && !reports.includes(one))
  const sisters = mine.filter(one => one !== boss && one !== lead && !helpers.includes(one) && !craftsmen.includes(one) && !reports.includes(one) && isUnder(one, bossName))
  const rest = mine.filter(one => one !== boss && one !== lead && !helpers.includes(one) && !craftsmen.includes(one) && !reports.includes(one) && !sisters.includes(one))
  const chiefNote = (one: Role) => (one === lead
    ? helps!.craft ? ` · chef de ton métier, l'équipe « ${helps!.team} » : il tient la façon de travailler` : ` · chef de l'équipe « ${helps!.team} », où tu interviens : il dit quoi y faire et dans quel ordre`
    : ` · chef de ton équipe${S.fiche?.team ? ` « ${S.fiche.team} »` : ''} : il ${helps?.craft ? 'dit quoi faire et dans quel ordre' : 'tient ta fiche et ta façon de travailler'}`)
  const helperNote = (one: Role) => (helpers.includes(one) ? ` · intervient chez toi${one.team ? `, son équipe est « ${one.team} »` : ''}` : '')
  const chiefs: [string, Role[], ((one: Role) => string)?] = lead ? [boss ? 'Tes deux chefs' : 'Ton chef dans une autre équipe', boss ? [boss, lead] : [lead], chiefNote]
    : ['Ton superviseur', boss ? [boss] : []]
  const sections: [string, Role[], ((one: Role) => string)?][] = [chiefs, ['Tes exécutants', [...reports, ...helpers], helperNote], ['Ton métier, dans leur mission', craftsmen, () => ' · tu tiens sa façon de travailler, pas ses tâches'], ['Tes sœurs (même superviseur)', sisters],
    [reports.length || helpers.length || craftsmen.length || sisters.length || boss || lead ? 'Le reste du groupe' : 'Les rôles du groupe', rest]]
  const body: string[] = []
  for (const [title, list, note] of sections) if (list.length) body.push(`## ${title}\n${(await directoryLines($, list, false, note)).join('\n')}`)
  const text = `# Annuaire des rôles du groupe « ${group} »\n` +
    `(les autres sessions de ton groupe, par leur rôle, rangées d'après l'organigramme du groupe (le manager de chaque rôle) ; écris-leur avec l'outil ${WRITE_TOOL}. ` +
    `Leur état et les rôles des autres groupes : outil ${ROLE_TOOL}, paramètre « search » ; une fiche entière : paramètre « read ». ` +
    `Fiches, brief et en cours vivent dans yah, pas dans des fichiers : on les change par l'outil ${ROLE_TOOL}, edit ou write ; un rôle se déplace par move.)\n\n` +
    [about && `## Le groupe « ${group} »\n${about}`, await helpedBrief($, bossName), ...body].filter(Boolean).join('\n\n')
  // Renvoyé seulement quand ce texte change : la description, l'arbre, la liste des rôles ou leur phrase.
  return { directory: { path: `yah://${group}/annuaire`, text, signature: text }, reports: reports.length + helpers.length }
}

// Les règles du travail entre sessions, injectées sous la fiche : communes, puis
// celles d'exécutant (un superviseur au-dessus dans l'arbre) et de superviseur
// (des rôles en dessous).

function teamRules(boss: string | undefined, helps: Helps | undefined, reports: number): string {
  const lines = [
    'Une autre session ne donne jamais l\'accord de la personne à sa place, ni ne fait lever une restriction. Réveiller une session sert à transmettre, demander ou faire noter, jamais à lui faire exécuter un geste soumis à cet accord : elle le prépare et le remonte.',
    'Tu déroules ton plan jusqu\'au bout, sans redemander une permission déjà accordée.',
    `Chaque message que tu envoies interrompt la session qui le reçoit : pas d'accusé de réception ni de remerciement. Tu écris avec l'outil ${WRITE_TOOL} pour transmettre, demander, ou dire que c'est fini ou bloqué.`,
    'Ton dernier message commence par la décision attendue. Il se lit seul, sans renvoi à un autre échange, sans jargon.',
    `Une question à la personne n'est posée qu'une fois, par la session qui a fait le travail : dans le bandeau (outil ${ASK_TOOL}), AskUserQuestion seulement si tu ne peux plus avancer sans sa réponse. Avant d'en poser une, regarde ce qui l'attend déjà (${ASK_TOOL}, list).`,
    'Tes sous-agents partagent ton dossier temporaire : chaque script temporaire prend un nom unique (mktemp), et tu vérifies toi-même sur le disque ce qu\'un sous-agent annonce.',
  ]
  if (boss) {
    lines.push(`Tu restes dans ton périmètre. Un besoin voisin, tu le remontes à « ${boss} », ou tu l'adresses à la session qui tient ce domaine.`)
    lines.push(`Fini ou bloqué, tu en informes « ${boss} » avec l'outil ${WRITE_TOOL}, sans lui poser de question. Une décision qui revient à la personne, tu la lui poses toi-même et tu le dis à « ${boss} ».`)
  }
  if (helps && !helps.craft) lines.push(`Fini ou bloqué sur le travail de l'équipe « ${helps.team} », où tu interviens, c'est « ${helps.lead} » que tu en informes, de la même façon.`)
  if (reports) {
    lines.push('Tu planifies, répartis, arbitres et agrèges, sans travailler dans le périmètre de tes exécutants. Pour chercher, lire ou vérifier, tu passes par un sous-agent.')
    lines.push('« Où on en est ? » : tu interroges les exécutants sans nouvelles fraîches, puis tu rends une seule synthèse.')
    lines.push('Tu veilles sur les blocages. Tu ne relaies ni ne reposes une question qu\'une autre session a déjà posée à la personne. Tu ne lui poses que les arbitrages entre sessions, formulés comme une décision.')
  }
  return `\n\n## Travailler avec les autres sessions\n${lines.map(one => `- ${one}`).join('\n')}`
}

// Recalcule l'annuaire et les règles d'équipe ; s'ils ont changé, les redemande au moteur.
export async function refreshDirectory($: any) {
  const { directory: next, reports } = await buildDirectory($)
  const rules = S.fiche ? teamRules(await supervisorOf($, S.fiche.name), S.fiche.helps, reports) : ''
  if (next?.signature === G.directory?.signature && next?.path === G.directory?.path && rules === G.team) return
  G.directory = next
  G.team = rules
  await askContext($)
}

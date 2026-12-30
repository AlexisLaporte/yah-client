// Banc du changement de rôle par l'outil role : d'un groupe à l'autre, la personne est avertie avant sa réponse, et
// la session une fois le rôle pris ; rien pour un premier rôle, ni dans le même groupe.
// Lancé par test_bench.py : BENCH_HOME (un dossier vide), BENCH_MOD (la copie du mod).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, poste, run } from './poste.mts'

const at = poste(process.env.BENCH_HOME!, 'ici', (method, path) => (method === 'GET' && path.startsWith('/sessions') ? { status: 200, body: { seq: 1, machines: [] } } : { status: 404, body: {} }))
const GROUPS: Record<string, string | null> = { 'essai dev': 'atelier', 'essai ops': 'atelier', 'jardin dev': 'jardin', veilleur: null }
const feed = (items: any) => ({ since: 1, fullAt: 1, items }), names = Object.keys(GROUPS)
fs.writeFileSync(at.base + '/yah/adopted.json', JSON.stringify({ groups: ['atelier', 'jardin'] }))
fs.writeFileSync(at.base + '/yah/releve.json', JSON.stringify({ source: 'http://127.0.0.1:9|ici',
  projects: feed(Object.fromEntries(['atelier', 'jardin'].map(name => [name, { name, status: 'active', folder: null }]))),
  actors: feed(Object.fromEntries(names.map(name => [name, { name, group: GROUPS[name], manager: null, status: 'active', manages: true, formerNames: [], groupAt: 1 }]))),
  texts: feed(Object.fromEntries(names.map(name => [`card/${name}`, { kind: 'card', owner: name, version: 1, body: `# ${name}\nRôle : essai.` }]))) }))

// Une session neuve, qui tient from (ou aucun rôle), prend to ; la personne répond answer.
async function change(from: string | undefined, to: string, answer = 'Changer de rôle') {
  const one = await at.session(randomUUID(), { busy: false })
  if (from) await one.roles.takeRole(one.$, from)
  const asked: string[] = []
  one.$.ui.ask = async (text: string) => { asked.push(text); return answer }
  const said = await one.roles.takeRole(one.$, to).catch((err: any) => `refus : ${err.message}`)
  // Fermée : le rôle est libre pour l'essai suivant.
  await at.close(one)
  return { asked, said, role: one.S.role }
}

// La personne change elle-même le rôle, par /role <nom> ou son panneau : chooseRole, dans les deux cas.
async function choose(from: string | undefined, ...to: string[]) {
  const one = await at.session(randomUUID(), { busy: false })
  if (from) await one.roles.takeRole(one.$, from)
  const toasts: string[] = [], turns = at.asked.length, contexts = at.seen.contexts
  one.$.ui.toast = (text: string) => { toasts.push(text) }
  one.$.ui.ask = async () => { throw new Error('une question de plus') }
  for (const role of to) await one.roles.chooseRole(one.$, role)
  const card = one.roles.ficheText()
  // Reprise : un autre processus relit la conversation.
  const back = await at.session(randomUUID(), { busy: false })
  await back.identity.loadIdentity(back.$, one.S.sid, '')
  back.S.fiche = await back.cards.readFiche(back.$, back.S.role)
  const cardBack = back.S.fiche ? back.roles.ficheText() : ''
  await at.close(one)
  return { toasts, card, cardBack, turns: at.asked.length - turns, isContextAsked: at.seen.contexts > contexts, role: one.S.role }
}
const reuse = (left: string) => `\nTu changes de groupe : ne reprends rien ici de ce que tu as lu pour « ${left} ».\n\n#`

await run(async () => {
  const other = await change('essai dev', 'jardin dev')
  check('autre groupe : la personne est avertie avant de répondre', other.asked.join() === 'La session demande à quitter le rôle « essai dev » pour « jardin dev ». Cette session garde en mémoire ce qu\'elle a lu pour « atelier ». Si ce sont des données de clients, ouvre plutôt une session neuve pour « jardin dev ».', other)
  check('autre groupe : la session aussi, une fois le rôle pris', other.role === 'jardin dev' && other.said.startsWith('Rôle « jardin dev » pris') && other.said.endsWith('\nTu changes de groupe : ne reprends rien ici de ce que tu as lu pour « atelier ».'), other)
  const kept = await change('essai dev', 'jardin dev', 'Garder le rôle')
  check('autre groupe, la personne garde le rôle : rien n\'est changé', kept.role === 'essai dev' && kept.said === 'refus : La personne garde le rôle « essai dev ».', kept)
  const same = await change('essai dev', 'essai ops')
  check('même groupe : la question d\'avant, et rien de plus', same.role === 'essai ops' && same.asked.join() === 'La session demande à quitter le rôle « essai dev » pour « essai ops ».' && !same.said.includes('Tu changes'), same)
  const first = await change(undefined, 'jardin dev')
  check('premier rôle : ni question ni avertissement', first.role === 'jardin dev' && !first.asked.length && !first.said.includes('Tu changes'), first)
  const from = await change('veilleur', 'jardin dev')
  check('depuis un rôle transverse : nommé par son rôle', from.asked[0]!.includes('ce qu\'elle a lu pour « veilleur ».') && from.said.endsWith('lu pour « veilleur ».'), from)
  const to = await change('jardin dev', 'veilleur')
  check('vers un rôle transverse : averti', to.asked[0]!.includes('ce qu\'elle a lu pour « jardin ».') && to.role === 'veilleur', to)
  const asks = await choose('essai dev', 'jardin dev')
  check('/role, autre groupe : la personne est avertie en passant, sans question', asks.role === 'jardin dev' && asks.toasts.join('|') === 'Cette session garde en mémoire ce qu\'elle a lu pour « atelier ».|Si ce sont des données de clients, ouvre plutôt une session neuve pour « jardin dev ».', asks)
  check('/role, autre groupe : la session le lit dans sa fiche, sans tour lancé', asks.card.includes(reuse('atelier')) && asks.isContextAsked && asks.turns === 0, asks)
  check('/role, autre groupe : la ligne reste après une reprise', asks.cardBack.includes(reuse('atelier')), asks.cardBack.slice(0, 700))
  const near = await choose('essai dev', 'essai ops')
  check('/role, même groupe : rien de plus', near.role === 'essai ops' && !near.toasts.length && !near.card.includes('Tu changes'), near)
  const new1 = await choose(undefined, 'jardin dev')
  check('/role, premier rôle : rien de plus', new1.role === 'jardin dev' && !new1.toasts.length && !new1.card.includes('Tu changes'), new1)
  const twice = await choose('essai dev', 'jardin dev', 'essai ops', 'essai dev')
  check('/role, plusieurs fois : le dernier groupe quitté, un avertissement par changement de groupe', twice.toasts.length === 4 && twice.card.includes(reuse('jardin')) && !twice.card.includes('atelier ».\n\n#'), twice)
  if (at.errors()) console.log(at.errors())
})

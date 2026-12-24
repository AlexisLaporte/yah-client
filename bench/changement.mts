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
fs.writeFileSync(at.base + '/yah/releve.json', JSON.stringify({ source: 'essai',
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
  if (at.errors()) console.log(at.errors())
})

// Banc des équipes, contre un vrai yah : un rôle qui intervient dans une seconde équipe reçoit le brief de l'autre groupe
// et voit ses deux chefs, le second chef le voit parmi les siens, et ses consignes ne changent qu'une fois.
// Lancé par test_bench.py, qui a créé les rôles et les briefs : « serre » (chef : serre cto), « jardin » (chef : jardin cto).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, clock, poste, readJson, run } from './poste.mts'
import type { Session } from './poste.mts'

clock.isReal = true
const env = process.env, HERE = env.MACHINE_HERE!
const send = async (method: string, path: string, body: any, headers: Record<string, string> = {}) => {
  const answer = await fetch(env.YAH_URL + path, { method, headers: { ...headers, 'Content-Type': 'application/json', Authorization: `Bearer ${env.TOKEN_HERE}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await answer.text()
  return { status: answer.status, body: text ? JSON.parse(text) : undefined }
}
const here = poste(env.BENCH_HOME! + '/ici', HERE, send)
const adopt = (...groups: string[]) => fs.writeFileSync(here.base + '/yah/adopted.json', JSON.stringify({ groups }))

const chief = { 'Yah-Session': randomUUID(), 'Yah-Role': 'chief%20alpha' }
async function put(role: string, more: any) {
  const path = `/actors/${encodeURIComponent(role)}`, row = (await send('GET', path, undefined)).body
  const answer = await send('PUT', path, { group: row.group, manager: row.manager, status: row.status, ...more }, { ...chief, 'If-Match': `"${row.version}"` })
  if (answer.status !== 200) throw new Error(`« ${role} » : ${answer.status} ${JSON.stringify(answer.body)}`)
}
const start = async (role: string) => {
  const sid = randomUUID(), transcript = `${here.B}/transcripts/${sid}.jsonl`
  fs.writeFileSync(transcript, '{}\n')
  return here.session(sid, { role, name: role, transcript })
}
// Ce que reçoit une session : ses consignes, dans l'ordre où le mod les relit avant un tour.
const told = async (one: Session) => {
  await one.roles.refreshFiche(one.$); await one.directory.refreshDirectory(one.$)
  return { card: one.roles.ficheText(), book: one.G.directory?.text ?? '' }
}
const part = (text: string, title: string) => text.split('\n## ').find(one => one.startsWith(title)) ?? ''

await run(async () => {
  adopt('serre', 'jardin')
  const semis = await start('serre semis'), own = await start('serre cto'), other = await start('jardin cto'), plain = await start('serre eau')
  await here.pull(semis)
  // La ligne sous l'invite de la première session, telle qu'elle se dessine.
  const dir = `${here.B}/processus-1/hooks`, status = await import(`${dir}/status.tsx`)
  const words = (node: any): string => node == null || node === false ? '' : typeof node === 'object' ? [node.children].flat(Infinity).map(words).join('') : String(node)
  const line = async () => { await status.showStatus(semis.$); return words(status.statusRow({ ui: { resolve: () => ({ Box: 'Box', Text: 'Text' }) } }, {})) }
  check('ligne du bas, une seule équipe : rien de plus', !/équipe|aussi dans/.test(await line()), await line())
  const before = await told(semis), quiet = await told(plain), otherBefore = await told(other)
  check('sans seconde équipe : un superviseur, et rien d\'autre', part(before.book, 'Ton superviseur').includes('- serre cto (') && !/interviens|deux chefs|chef de/.test(before.book + before.card), before.book)

  // ---------- Les règles communes, écrites par un chef dans sa fiche ----------
  const write = async (role: string, body: string) => {
    const path = `/actors/${encodeURIComponent(role)}/card`, now = (await send('GET', path, undefined)).body
    const answer = await send('PUT', path, { body }, { ...chief, 'If-Match': `"${now.version}"` })
    if (answer.status !== 200) throw new Error(`fiche de « ${role} » : ${answer.status} ${JSON.stringify(answer.body)}`)
    await here.pull(semis)
  }
  const cardOf = (role: string) => `# ${role}\nRôle : tu tiens ${role}.\n`
  await write('serre cto', cardOf('serre cto') + '\n## Pour toute l’équipe autre\nPas celle-ci.\n')
  check('titre voisin : le texte injecté est celui d\'avant', JSON.stringify(await told(semis)) === JSON.stringify(before), (await told(semis)).card)
  await write('serre cto', cardOf('serre cto') + '\n## Pour toute l\'équipe\n- Arroser le soir.\n### Détail\nAu pied.\n\n## Autre chose\nPour moi seul.\n')
  const asked0 = here.seen.contexts
  const ruled = await told(semis)
  console.log(ruled.card)
  check('règles du chef : sous la fiche du rôle, jusqu\'au titre suivant, avant les règles entre sessions', ruled.card.includes('\n\n## Règles de ton équipe « serre », tenues par « serre cto »\n- Arroser le soir.\n### Détail\nAu pied.\n\n## Travailler avec les autres sessions') && !ruled.card.includes('Pour moi seul') && ruled.book === before.book, ruled.card)
  check('règles changées : les consignes sont redemandées', here.seen.contexts > asked0, [asked0, here.seen.contexts])
  const chiefSaid = await told(own), under = await told(plain)
  check('le chef ne se les voit pas répétées', !chiefSaid.card.includes('Règles de ton équipe'), chiefSaid.card)
  check('chaque rôle dont il est le chef les reçoit, pas un autre', under.card.includes('Arroser le soir.') && !(await told(other)).card.includes('Arroser'), under.card)
  const hint = await own.roles.takeRole(own.$, ''), none = await semis.roles.takeRole(semis.$, '')
  check('l\'outil role dit au chef où les écrire, à lui seul', hint.includes('sous le titre « ## Pour toute l\'équipe »') && !none.includes('sous le titre «'), [hint, none])
  // Deux niveaux : rien ne descend de plus haut.
  const deep = await start('serre tuyaux')
  check('rien ne descend de plus haut que le chef direct', !(await told(deep)).card.includes('Arroser'), (await told(deep)).card)
  await put('serre semis', { helps: 'jardin' })
  await write('jardin cto', cardOf('jardin cto') + '\n## Pour toute l\'équipe\nFermer le portillon.\n')
  const both = (await told(semis)).card
  check('seconde équipe : la section de son second chef aussi, sous le nom de cette équipe', both.indexOf('Arroser le soir.') > 0 && both.indexOf('## Règles de ton équipe « jardin », tenues par « jardin cto »\nFermer le portillon.') > both.indexOf('Arroser le soir.'), both)
  adopt('serre')
  check('second chef d\'un groupe non suivi : rien de lui', !(await told(semis)).card.includes('portillon') && (await told(semis)).card.includes('Arroser'), (await told(semis)).card)
  adopt('serre', 'jardin')
  await put('serre semis', { helps: null })
  await write('serre cto', cardOf('serre cto') + '\n## Pour toute l\'équipe\n\n')
  await write('jardin cto', cardOf('jardin cto'))
  check('section vide : le texte injecté est celui d\'avant', JSON.stringify(await told(semis)) === JSON.stringify(before), (await told(semis)).card)

  // ---------- La couleur que la personne donne au nom du groupe ----------
  const colorOf = async () => {
    await here.pull(semis); await line()
    const find = (node: any): any => node == null || typeof node !== 'object' ? undefined : words(node) === 'serre' && node.props.color ? node.props.color : [node.children].flat(Infinity).map(find).find(Boolean)
    return find(status.statusRow({ ui: { resolve: () => ({ Box: 'Box', Text: 'Text' }) } }, {}))
  }
  const paint = async (color: string | null) => (await send('PUT', '/projects/serre/color', { color }, { 'Yah-Surface': 'centre' })).status
  check('sans couleur choisie : le nom du groupe est dans celle du texte', (await colorOf()) === undefined, await colorOf())
  check('la couleur choisie dans le centre : le nom du groupe la prend', (await paint('violet')) === 200 && (await colorOf()) === '#af87ff', await colorOf())
  check('elle ne change rien à ses consignes', JSON.stringify(await told(semis)) === JSON.stringify(before), (await told(semis)).book)
  check('retirée : comme avant', (await paint(null)) === 200 && (await colorOf()) === undefined, await colorOf())

  // ---------- Il intervient dans l'équipe d'un autre groupe ----------
  await put('serre semis', { helps: 'jardin' })
  await here.pull(semis)
  const first = await told(semis), asked = here.seen.contexts
  await here.pull(semis)
  const again = await told(semis)
  check('ligne du bas : son équipe, et celle où il intervient aussi', (await line()).includes('équipe serre, aussi dans jardin'), await line())
  check('ses consignes ne changent qu\'une fois', first.book !== before.book && again.book === first.book && again.card === first.card && here.seen.contexts === asked)
  const chiefs = part(first.book, 'Tes deux chefs')
  check('ses deux chefs, chacun avec ce qu\'il décide', chiefs.includes('- serre cto (serre, manager) — tu tiens serre cto. · chef de ton équipe « serre » : il tient ta fiche et ta façon de travailler')
    && chiefs.includes('- jardin cto (jardin, manager) — tu tiens jardin cto. · chef de l\'équipe « jardin », où tu interviens : il dit quoi y faire et dans quel ordre') && !first.book.includes('Ton superviseur'), first.book)
  check('le brief de l\'autre groupe après le sien, avec qui décide et ce qu\'il ajoute pour lui', first.book.indexOf('Le brief de la serre.') < first.book.indexOf('Le brief du jardin.') && first.book.indexOf('Le brief du jardin.') > 0
    && first.book.includes('« jardin cto » dit quoi y faire et dans quel ordre ; ta fiche et ta façon de travailler restent à « serre cto »') && first.book.includes('Semer au jardin après mai.') && !first.book.includes('Pour les outils seulement.'), first.book)
  check('sous sa fiche : qui informer', first.card.includes('Fini ou bloqué, tu en informes « serre cto »') && first.card.includes('sur le travail de l\'équipe « jardin », où tu interviens, c\'est « jardin cto » que tu en informes'), first.card)
  const hers = await told(other), his = await told(own)
  check('le second chef le voit parmi les siens, avec son équipe', part(hers.book, 'Tes exécutants').includes('- serre semis (serre) — tu tiens serre semis. · intervient chez toi, son équipe est « serre »') && !otherBefore.book.includes('serre semis'), hers.book)
  check('le chef de son équipe : sans mention', part(his.book, 'Tes exécutants').includes('- serre semis (serre) — tu tiens serre semis.\n') || part(his.book, 'Tes exécutants').trimEnd().endsWith('tu tiens serre semis.'), his.book)
  check('un autre rôle : rien ne change', JSON.stringify(await told(plain)) === JSON.stringify(quiet))

  // ---------- Un groupe que la machine ne suit pas ----------
  adopt('serre')
  const alone = await told(semis)
  check('groupe non suivi : c\'est dit, sans son brief', alone.book.includes('Cette machine ne suit pas ce groupe : son brief n\'est pas donné ici.') && !alone.book.includes('Le brief du jardin.') && part(alone.book, 'Tes deux chefs').includes('- jardin cto (jardin) · chef de l\'équipe « jardin »'), alone.book)
  adopt('jardin')
  check('le second chef voit son nom, pas sa fiche', (await told(other)).book.includes('- serre semis (serre) · intervient chez toi, son équipe est « serre »'), (await told(other)).book)
  adopt('serre', 'jardin')

  // ---------- Son second chef change de nom ----------
  await put('jardin cto', { name: 'jardin chef' })
  await here.pull(semis)
  const renamed = await told(semis)
  check('second chef renommé : son nouveau nom partout', !/jardin cto/.test(renamed.card + renamed.book.replace(/tu tiens [^.]*\./g, '')) && renamed.book.includes('- jardin chef ('), renamed.book)

  // ---------- Dans son propre groupe ----------
  await put('serre semis', { helps: 'serre eau' })
  await here.pull(semis)
  const same = await told(semis)
  check('même groupe : ses deux chefs, sans second brief', part(same.book, 'Tes deux chefs').includes('- serre eau (') && !same.book.includes('où tu interviens\n(') && !same.book.includes('Le brief du jardin.') && same.book.split('- serre eau (').length === 2, same.book)

  // ---------- Une équipe de métier : sa mission dit quoi, le chef du métier comment ----------
  await put('serre semis', { helps: 'jardin' })
  await here.pull(semis)
  const craftPath = here.base + '/yah/releve.json', craftCache = readJson(craftPath)
  for (const one of Object.values(craftCache.actors.items) as any[]) if (one.helps) one.helps.craft = true
  fs.writeFileSync(craftPath, JSON.stringify(craftCache)); fs.utimesSync(craftPath, 2, 2)
  const craft = await told(semis)
  check('métier : la phrase, sans le brief du groupe de son chef', /« jardin [^»]+ » tient la façon de travailler de ton métier ; ta mission et tes tâches restent à « serre cto », qui dit quoi faire/.test(craft.book) && !craft.book.includes('Le brief du jardin.') && !craft.book.includes('dit quoi y faire'), craft.book)
  check('métier : le chef de sa mission dit quoi faire', part(craft.book, 'Tes deux chefs').includes('il dit quoi faire et dans quel ordre') && !craft.card.includes('où tu interviens'), [craft.book, craft.card])
  const master = await told(other)
  check('métier : son chef le voit à part, sans ses tâches', part(master.book, 'Ton métier, dans leur mission').includes('tu tiens sa façon de travailler, pas ses tâches') && !part(master.book, 'Tes exécutants').includes('serre semis'), master.book)

  // ---------- Il n'y intervient plus ; puis un yah qui ne connaît pas les équipes ----------
  await put('serre semis', { helps: null })
  await here.pull(semis)
  check('retiré : ses consignes d\'avant', JSON.stringify(await told(semis)) === JSON.stringify(before), (await told(semis)).book)
  check('retiré : la ligne du bas ne le dit plus', !(await line()).includes('aussi dans'), await line())
  const path = here.base + '/yah/releve.json', cache = readJson(path)
  for (const one of Object.values(cache.actors.items) as any[]) { delete one.team; delete one.helps }
  fs.writeFileSync(path, JSON.stringify(cache)); fs.utimesSync(path, 1, 1)
  check('sans ces champs : les mêmes consignes', JSON.stringify(await told(semis)) === JSON.stringify(before))
  check('aucune erreur au journal', !here.errors().trim(), here.errors())
})

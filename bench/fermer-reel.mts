// Banc d'une fermeture demandée, contre un vrai yah : il la donne, la prend une fois, apprend la fermeture ou le code.
// Lancé par test_bench.py, qui demande à la place du chef : il lit « a-demander ».
import fs from 'node:fs'
import { check, clock, poste, run } from './poste.mts'
import { beat, fauxClaude } from './faux-claude.mts'

clock.isReal = true
const env = process.env, HOME = env.BENCH_HOME!
const calls: string[] = []
const at = poste(HOME, env.MACHINE_HERE!, async (method, path, body, headers) => {
  const answer = await fetch(env.YAH_URL + path, { method, headers: { ...headers, 'Content-Type': 'application/json', Authorization: `Bearer ${env.TOKEN_HERE}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (path.includes('/closings/')) calls.push(`${path.split('/').at(-1)} ${answer.status}`)
  const text = await answer.text()
  return { status: answer.status, body: text ? JSON.parse(text) : undefined }
})
async function ask(role: string): Promise<string> {
  fs.writeFileSync(`${HOME}/a-demander`, role)
  for (let i = 0; i < 200 && !fs.existsSync(`${HOME}/reponse`); i++) await new Promise(r => setTimeout(r, 25))
  const said = fs.readFileSync(`${HOME}/reponse`, 'utf8')
  fs.rmSync(`${HOME}/reponse`)
  return said
}
const claude = fauxClaude(at)

await run(async () => {
  try {
    const boss = await claude.open('chief alpha'), idle = await claude.open('essai dev'), typing = await claude.open('essai ops')
    const pull = async () => { for (const one of [boss, idle, typing]) if (one.isRunning()) await one.registry.writeEntry(one.$); await at.pull(boss) }
    // La relève part à côté : la demande est là quand le poste l'a gardée.
    const arrives = async (sid: string) => {
      const kept = `${at.base}/yah/fermetures-demandees.json`
      for (let i = 0; i < 5 && !(fs.existsSync(kept) && fs.readFileSync(kept, 'utf8').includes(sid)); i++) await pull()
    }
    await pull()
    check('yah accepte la demande du chef', (await ask('essai dev')) === 'ok')
    await arrives(idle.sid); await beat(typing); await beat(idle)
    check('prise, fermée, sans code', !idle.isRunning() && calls.join() === 'take 200', [calls, at.errors()])
    let said = ''
    for (let i = 0; i < 5 && !said.includes('pas de session ouverte'); i++) { await pull(); said = await ask('essai dev') }
    check('yah la sait fermée', said.includes('pas de session ouverte'), said)
    typing.prompt.text = 'et si'
    check('une seconde demande', (await ask('essai ops')) === 'ok')
    await arrives(typing.sid); await beat(typing)
    check('le code est reçu, et elle reste ouverte', typing.isRunning() && calls.join() === 'take 200,take 200,refuse 204', [calls, at.errors()])
  } finally {
    claude.stop()
  }
})

// De quoi fermer pour de vrai, sans Claude Code : un serveur tmux à part, et dans chaque fenêtre un programme nommé
// « claude » dont l'état est tenu dans un fichier, comme Claude Code tient le sien. Commun à fermer.mts et fermer-reel.mts.
import fs from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Poste } from './poste.mts'

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

export function fauxClaude(at: Poste) {
  const socket = `${at.B}/tmux`
  // bin/sessions est lancé pour de vrai : il lit ce dossier personnel, et l'adaptateur de terminal du mod.
  process.env.HOME = at.B
  delete process.env.SESSION_TERMINAL
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', socket, '-f', '/dev/null', ...args], { encoding: 'utf8' }).trim()
  fs.mkdirSync(`${at.B}/programmes`, { recursive: true })
  fs.copyFileSync('/bin/bash', `${at.B}/programmes/claude`)
  fs.chmodSync(`${at.B}/programmes/claude`, 0o755)
  fs.mkdirSync(`${at.B}/.claude/sessions`, { recursive: true })

  async function open(role: string, command = 'read') {
    const sid = randomUUID(), transcript = `${at.B}/transcripts/${sid}.jsonl`
    fs.writeFileSync(transcript, '{}\n')
    const [session, window, pane, pid, server] = tmux('new-session', '-d', '-P', '-F', '#{session_id} #{window_id} #{pane_id} #{pane_pid} #{pid}', `exec ${at.B}/programmes/claude -c '${command}'`).split(' ')
    while (fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'claude') await wait(10)
    const stat = fs.readFileSync(`/proc/${server}/stat`, 'utf8')
    const started = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    const term = { place: { socket, server, started, session, window, pane }, window: 'tmux:essai', order: 0, visible: true, join: { kind: 'tmux', session: role }, renders: [] }
    const one = await at.session(sid, { role, name: role, transcript, pid: Number(pid), configDir: `${at.B}/.claude`, term })
    const prompt = { text: '' as unknown }
    one.$.prompt.read = async () => ({ text: prompt.text })
    const file = `${at.B}/.claude/sessions/${pid}.json`
    const status = (value: string, extra = {}) => fs.writeFileSync(file, JSON.stringify({ sessionId: sid, pid: Number(pid), status: value, ...extra }))
    status('idle')
    const fermeture = await one.load('fermeture')
    const isRunning = () => fs.existsSync(`/proc/${pid}`) && fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'claude'
    const entry = () => JSON.parse(fs.readFileSync(`${at.base}/sessions/${sid}.json`, 'utf8'))
    await one.registry.writeEntry(one.$)
    return { ...one, sid, term, prompt, file, enter: () => tmux('send-keys', '-t', pane!, 'Enter'), status, fermeture, isRunning, entry, split: () => tmux('split-window', '-d', '-t', window!, 'exec sleep 300') }
  }
  return { open, stop: () => spawnSync('tmux', ['-S', socket, 'kill-server']) }
}
export type Faux = Awaited<ReturnType<ReturnType<typeof fauxClaude>['open']>>

// Un battement de la session visée : elle prend sa demande et la traite, jusqu'au bout.
export async function beat(one: Faux) {
  await one.registry.writeEntry(one.$)
  const { sessionConnection } = await one.load('connexions')
  for (const asked of (await one.yah.askedClosings(one.$, sessionConnection())).filter((other: any) => other.sid === one.S.sid)) await one.fermeture.closeAsked(one.$, asked, sessionConnection()).catch((err: any) => one.yah.logOnce(one.$, String(err?.message ?? err)))
}

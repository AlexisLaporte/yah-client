// ---------- yah-live suit le mod ----------
// La session qui tient le bail de la machine installe ou met à jour le programme du direct (live/installer.sh), une
// fois par chargement du mod. Ce qu'il montre reste décidé par la machine (local.json) : l'installer n'ouvre rien.
import { machineDir } from './connexions'
import { S } from './state'
import { exec, readJson } from './util'
import { loadedMod } from './version'
import { logLine } from './yah'

const INSTALL_MS = 5 * 60_000
let isDone = false

export async function installLive($: any) {
  if (isDone || S.isOneShot || S.isBackground || !S.base) return
  if ((await readJson($, `${machineDir()}/leader.json`))?.sid !== S.sid) return
  isDone = true
  const script = `${(await $.process.hookEnv()).CLAUDE_PLUGIN_ROOT}/live/installer.sh`
  const note = `${machineDir()}/yah-live-installe`
  // Sans attendre : une installation dure, le battement non. Un échec se dit au journal, et se réessaie au chargement suivant.
  void exec($, ['env', `HOME=${S.home}`, script, await loadedMod($), note], { timeoutMs: INSTALL_MS })
    .then(async (done: any) => {
      if (done.exitCode !== 0) await logLine($, `yah : yah-live non installé (${done.exitCode}) : ${String(done.stderr).trim().slice(0, 300)}`)
    })
    .catch((err: any) => logLine($, `yah : yah-live non installé : ${String(err?.message ?? err).slice(0, 300)}`))
}

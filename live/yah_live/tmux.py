"""La lecture d'un volet tmux.

Une commande par image, sans jamais s'attacher : un client de contrôle attaché (tmux -C) accepterait send-keys malgré
« read-only », compterait parmi ceux qui affichent la session, et ferait dire au programme du volet, par tmux, qu'il a
le focus. Une seule fonction lance tmux, `_ask`, et elle ne sait dire que READ, figée ; seuls varient le serveur et le
volet, contrôlé avant.
"""
import asyncio
import os
import re
from dataclasses import dataclass

PANE = re.compile(r"%[0-9]+", re.ASCII)
# Un format figé : tmux en exécuterait un « #(commande) ». Les deux lectures se suivent dans le même appel.
STATE = "#{pane_id} #{pane_width} #{pane_height} #{cursor_x} #{cursor_y} #{cursor_flag} #{pane_tty}"
READ = ("display-message", "-p", "-t", "{pane}", STATE, ";", "capture-pane", "-p", "-e", "-t", "{pane}")
ANSWER_S = 5  # tmux bloqué : timeout (coreutils) met fin à la lecture
ENV = {name: value for name, value in os.environ.items() if name not in ("TMUX", "TMUX_PANE", "TMUX_TMPDIR")}


class Gone(Exception):
    """Le volet ou son serveur n'est plus là, ou ne répond plus."""


@dataclass(frozen=True)
class Shot:
    cols: int
    rows: int
    cursor: tuple[int, int] | None
    tty: str
    lines: list[str]


def started(pid: int) -> str:
    """L'heure de départ d'un processus : un pid resservi n'a pas la même. Vide : il est fini."""
    try:
        with open(f"/proc/{int(pid)}/stat") as file:
            stat = file.read()
        return stat[stat.rindex(")") + 2:].split(" ")[19]
    except (OSError, ValueError, IndexError):
        return ""


async def _ask(socket: str, pane: str) -> bytes:
    if not isinstance(pane, str) or not PANE.fullmatch(pane):
        raise ValueError(f"volet tmux refusé : {pane!r}")
    if not isinstance(socket, str) or not socket.startswith("/"):
        raise ValueError(f"serveur tmux refusé : {socket!r}")
    # -N : ne démarre jamais un serveur.
    process = await asyncio.create_subprocess_exec(
        "timeout", str(ANSWER_S), "tmux", "-N", "-S", socket, *(pane if one == "{pane}" else one for one in READ),
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, env=ENV)
    out, _ = await process.communicate()
    if process.returncode != 0:
        raise Gone(f"tmux : code {process.returncode}")
    return out


async def shot(socket: str, pane: str) -> Shot:
    lines = (await _ask(socket, pane)).decode("utf-8", "replace").removesuffix("\n").split("\n")
    state = lines[0].split(" ")
    # Un volet disparu : display-message répond pour un autre, ou à vide.
    if len(state) != 7 or state[0] != pane:
        raise Gone("volet disparu")
    cols, rows, x, y, flag = (int(one) for one in state[1:6])
    return Shot(cols, rows, (min(x, cols - 1), y) if flag else None, state[6], lines[1:])

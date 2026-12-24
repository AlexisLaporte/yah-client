"""tmux n'est que lu."""
import ast
import asyncio
from pathlib import Path

import pytest

import yah_live
from yah_live.tmux import READ, Gone, shot


def test_closed_list():
    commands = " ".join(READ).split(" ; ")
    assert [one.split(" ")[0] for one in commands] == ["display-message", "capture-pane"]
    assert "#(" not in " ".join(READ) and "\n" not in " ".join(READ)


def test_one_place_runs_tmux():
    """Dans tout le programme, un seul appel lance un processus ; ses arguments : READ, le serveur et le volet."""
    words = ("subprocess", "Popen", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "pty.", "eval", "exec")
    calls = [(path.name, ast.unparse(node)) for path in Path(yah_live.__file__).parent.glob("*.py") for node in ast.walk(ast.parse(path.read_text()))
             if isinstance(node, ast.Call) and any(word in ast.unparse(node.func) for word in words)]
    assert len(calls) == 1 and calls[0][0] == "tmux.py"
    assert calls[0][1].startswith("asyncio.create_subprocess_exec('timeout', str(ANSWER_S), 'tmux', '-N', '-S', socket, "
                                  "*(pane if one == '{pane}' else one for one in READ), stdin=asyncio.subprocess.DEVNULL")


@pytest.mark.parametrize("pane", ["%0 ; send-keys -t %0 x", ";", "%0\n", "0", "%", "%٣", "", None, 0, "-t", "$0", "{pane}"])
def test_pane_is_checked(desk, pane):
    desk.open()
    with pytest.raises(ValueError):
        asyncio.run(shot(desk.socket, pane))


@pytest.mark.parametrize("socket", ["", "-x", "relatif", None])
def test_server_is_checked(socket):
    with pytest.raises(ValueError):
        asyncio.run(shot(socket, "%0"))


def test_the_terminal_sees_nothing(desk):
    """Une session de 100 × 30, dont le programme demande à connaître le focus : ni taille, ni touche, ni client de plus."""
    sid = desk.open("sh -c 'printf \"\\033[?1004h\"; stty -echo -icanon; cat -v'", cols=100, rows=30)
    desk.tmux("set-option", "-g", "focus-events", "on")
    size = lambda: desk.tmux("display-message", "-p", "-t", desk.pane(sid), "#{window_width}x#{window_height} #{session_attached} #{session_last_attached}")
    before = size()

    async def go():
        for _ in range(20):
            seen = await shot(desk.socket, desk.pane(sid))
            assert not desk.tmux("list-clients")
        return seen
    seen = asyncio.run(go())
    assert "".join(seen.lines) == "" and (seen.cols, seen.rows) == (100, 30) and size() == before


def test_gone(desk):
    desk.open()
    for socket, pane in ((desk.socket, "%99"), (desk.socket + "-absent", "%0")):
        with pytest.raises(Gone):
            asyncio.run(shot(socket, pane))
    assert not Path(desk.socket + "-absent").exists()

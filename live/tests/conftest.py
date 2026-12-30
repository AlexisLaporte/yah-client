"""Un serveur tmux jetable, un faux yah, un dossier personnel à part. Jamais les fenêtres de la personne."""
import asyncio
import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

import pytest
from websockets.asyncio.server import serve as listen

from yah_live import main
from yah_live.tmux import started

COLS, ROWS = 80, 24


class Desk:
    def __init__(self, folder: Path):
        self.home = folder
        self.base = folder / ".local/state/claude-pool"
        (self.base / "sessions").mkdir(parents=True)
        (self.base / "yah/regardees-vues").mkdir(parents=True)
        (folder / ".config/yah").mkdir(parents=True)
        self.socket = str(folder / "tmux.sock")
        self.sids: list[str] = []
        self.allow({"screenCopy": True})
        self.roles({"essai dev": "atelier"})

    def tmux(self, *args: str) -> str:
        env = {name: value for name, value in os.environ.items() if not name.startswith("TMUX")}
        return subprocess.run(["tmux", "-S", self.socket, "-f", "/dev/null", *args], capture_output=True, text=True, check=True, env=env).stdout.strip()

    def allow(self, body: object, mode: int = 0o600) -> None:
        path = self.home / ".config/yah/local.json"
        path.write_text(body if isinstance(body, str) else json.dumps(body))
        path.chmod(mode)

    def roles(self, groups: dict[str, str | None], **more: object) -> None:
        items = {name: {"name": name, "group": group, "status": "active", **more} for name, group in groups.items()}
        (self.base / "yah/releve.json").write_text(json.dumps({"texts": {"items": {}}, "actors": {"items": items}, "projects": {"items": {}}}))

    def organisation(self, ident: str | None, source: str = "un") -> None:
        """L'organisation que yah dit être, et d'où vient la relève."""
        (self.base / "yah/reglages.json").write_text(json.dumps({"source": source, "organisationId": ident}))
        path = self.base / "yah/releve.json"
        path.write_text(json.dumps({**json.loads(path.read_text()), "source": "un"}))

    def open(self, command: str = "cat", role: str | None = "essai dev", cols: int = COLS, rows: int = ROWS) -> str:
        """Une session dans son volet, inscrite au registre comme le mod l'écrit."""
        sid = str(uuid.uuid4())
        self.tmux("new-session", "-d", "-s", f"s{len(self.sids)}", "-x", str(cols), "-y", str(rows), command)
        session, window, pane, pid, server = self.tmux("display-message", "-p", "-t", f"s{len(self.sids)}:", "#{session_id} #{window_id} #{pane_id} #{pane_pid} #{pid}").split(" ")
        place = {"socket": self.socket, "server": server, "started": started(int(server)), "session": session, "window": window, "pane": pane}
        self.sids.append(sid)
        self.entry(sid, pid=int(pid), role=role, term={"place": place})
        return sid

    def entry(self, sid: str, **fields: object) -> None:
        path = self.base / f"sessions/{sid}.json"
        before = json.loads(path.read_text()) if path.exists() else {"sid": sid}
        path.write_text(json.dumps({**before, "at": int(time.time() * 1000) + 600_000, **fields}))

    def pane(self, sid: str) -> str:
        return json.loads((self.base / f"sessions/{sid}.json").read_text())["term"]["place"]["pane"]

    def type(self, sid: str, text: str) -> None:
        self.tmux("send-keys", "-t", self.pane(sid), "-l", text)

    def noted(self, kind: str = "sids") -> list[str]:
        path = self.base / "yah/regardees-direct.json"
        return json.loads(path.read_text())[kind] if path.exists() else []


class Yah:
    """Un faux yah : ce qu'il reçoit, daté, et la liste qu'il envoie."""

    def __init__(self) -> None:
        self.got: list[tuple[float, dict]] = []
        self.links: list = []
        self.count = 0

    async def handle(self, link) -> None:
        self.count += 1
        self.path, self.headers = link.request.path, link.request.headers
        self.links.append(link)
        async for text in link:
            self.got.append((time.monotonic(), json.loads(text)))

    async def watch(self, *sids: str) -> None:
        """Comme un yah qui ne connaît que les écrans."""
        await self.say(watch=list(sids))

    async def talks(self, *sids: str) -> None:
        await self.say(watch=[], talks=list(sids))

    async def say(self, **message: object) -> None:
        await self.links[-1].send(json.dumps(message))

    def of(self, sid: str) -> list[dict]:
        return [one for _, one in self.got if one["sid"] == sid]

    async def until(self, what, seconds: float = 5.0):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            found = what()
            if found:
                return found
            await asyncio.sleep(0.01)
        raise AssertionError(f"rien après {seconds} s ; reçu : {[one for _, one in self.got][-3:]}")


@pytest.fixture
def desk():
    folder = Path(tempfile.mkdtemp(prefix="yl-"))
    one = Desk(folder)
    yield one
    subprocess.run(["tmux", "-S", one.socket, "kill-server"], capture_output=True)
    shutil.rmtree(folder)


def live(desk: Desk, scenario, shows: bool = True) -> None:
    """Le programme contre un faux yah ; shows : le mod répond au signe, comme dans chaque session."""
    async def go() -> None:
        yah = Yah()
        async with listen(yah.handle, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            client = desk.home / ".config/yah/client.json"
            client.write_text(json.dumps({"url": f"http://127.0.0.1:{port}", "machine": "ici", "token": "jeton-essai"}))
            client.chmod(0o600)

            async def mod() -> None:
                while True:
                    for answer in (*desk.noted(), *(f"{sid}.talk" for sid in desk.noted("talks"))):
                        (desk.base / f"yah/regardees-vues/{answer}").write_text(str(int(time.time() * 1000)))
                    await asyncio.sleep(0.02)
            tasks = [asyncio.create_task(main.serve(desk.home)), *([asyncio.create_task(mod())] if shows else [])]
            try:
                await yah.until(lambda: yah.links)
                await scenario(yah)
            finally:
                for one in tasks:
                    one.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
    asyncio.run(go())

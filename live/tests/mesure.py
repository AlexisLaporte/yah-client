"""Mesure, à lancer à la main : uv run python tests/mesure.py. Le temps entre un changement à l'écran et son arrivée
chez un yah local, et le processeur du programme et de ses lectures, sur des écrans de 200 × 50 en couleur."""
import asyncio
import json
import os
import random
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from conftest import Desk, Yah
from websockets.asyncio.server import serve

FILL = "for i in $(seq 48); do printf '\\033[1;38;5;%dmligne %d \\033[0;48;5;%dmdu texte assez long pour ressembler à un vrai écran de travail, avec du code et des chemins\\033[0m\\r\\n' $((i+20)) $i $((i+60)); done"
BUSY = f"bash -c \"{FILL}; while :; do printf '\\r%s' $EPOCHREALTIME; sleep 0.08; done\"".replace("$", "\\$")
CALM = f"bash -c \"{FILL}; cat\"".replace("$", "\\$")


def cpu(pid: int) -> float:
    fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    return sum(int(one) for one in fields[11:15]) / os.sysconf("SC_CLK_TCK")


async def measure(count: int) -> None:
    folder = Path(tempfile.mkdtemp(prefix="yl-"))
    desk, yah = Desk(folder), Yah()
    program = None
    try:
        async with serve(yah.handle, "127.0.0.1", 0) as server:
            client = folder / ".config/yah/client.json"
            client.write_text(json.dumps({"url": f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}", "machine": "ici", "token": "x"}))
            client.chmod(0o600)
            program = subprocess.Popen([sys.executable, "-c", "from yah_live.main import main; main()"], env={**os.environ, "HOME": str(folder)}, stderr=subprocess.DEVNULL)
            await yah.until(lambda: yah.links)

            async def mod() -> None:
                while True:
                    for sid in desk.noted():
                        (desk.base / f"yah/regardees-vues/{sid}").write_text(str(int(time.time() * 1000)))
                    await asyncio.sleep(0.5)
            showing = asyncio.create_task(mod())

            async def used(seconds: float) -> str:
                before, start, sent = cpu(program.pid), time.monotonic(), len(yah.got)
                await asyncio.sleep(seconds)
                spent = time.monotonic() - start
                return f"{(cpu(program.pid) - before) / spent * 100:.1f} % d'un cœur, {(len(yah.got) - sent) / spent / count:.1f} images/s par écran"
            idle = await used(5)
            calm = [desk.open(CALM, cols=200, rows=50) for _ in range(count)]
            await yah.watch(*calm)
            await yah.until(lambda: all(yah.of(sid) for sid in calm))
            still = await used(8)
            late = []
            for i in range(40):
                sid = random.choice(calm)
                mark = f"m{i:03d}"
                await asyncio.sleep(random.uniform(0.1, 0.3))
                await asyncio.to_thread(desk.type, sid, mark)
                start = time.monotonic()
                await yah.until(lambda sid=sid, mark=mark: mark in "".join(yah.of(sid)[-1]["lines"]))
                late.append((next(at for at, one in yah.got if one["sid"] == sid and mark in "".join(one["lines"])) - start) * 1000)
            busy = [desk.open(BUSY, cols=200, rows=50) for _ in range(count)]
            await yah.watch(*busy)
            await yah.until(lambda: all(yah.of(sid) for sid in busy))
            moving = await used(8)
            size = statistics.mean(len(json.dumps(one, ensure_ascii=False).encode()) for _, one in yah.got[-20:])
            showing.cancel()
        late.sort()
        print(f"{count} écran(s) : changement → arrivée {statistics.median(late):.0f} ms (médiane), {late[int(len(late) * 0.95)]:.0f} ms (95 %)")
        print(f"   personne ne regarde : {idle.split(',')[0]} ; écrans immobiles : {still} ; tous en mouvement : {moving} ; {size / 1024:.0f} Ko par image")
    finally:
        if program:
            program.terminate()
            program.wait()
        subprocess.run(["tmux", "-S", desk.socket, "kill-server"], capture_output=True)
        shutil.rmtree(folder)


for screens in (1, 4):
    asyncio.run(measure(screens))

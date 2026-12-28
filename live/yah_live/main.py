"""Le programme : une connexion à yah, qui dit quelles sessions la personne regarde ; en retour, leur écran, leur
conversation.

    yah-live            tourne jusqu'à l'arrêt (service systemd utilisateur)

yah ne peut dire qu'une chose, {"watch": [sid…], "talks": [sid…]}, les écrans et les conversations regardés (sans
« talks », un yah plus ancien : les écrans seuls) ; tout autre message ferme la connexion. Ces listes valent une minute :
yah les répète tant que la personne regarde, sinon le programme s'arrête de lui-même. Rien de ce qui part n'est écrit
sur le disque ni au journal.
"""
import asyncio
import contextlib
import fcntl
import json
import logging
import os
import random
import signal
import stat
import time
from pathlib import Path

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, WebSocketException

from .mask import hide
from .permit import SID, Heard, Permit, Place, has_tty
from .screen import cells_of, rendered
from .sign import Sign
from .tmux import Gone, Shot, shot
from .transcript import Transcripts

FRAME_S = 0.1  # 10 images par seconde au plus
CHECK_S = 0.5  # la relecture du réglage, du rôle et du terminal ; une conversation part deux fois par seconde au plus
RETRY_MAX_S = 30.0
OFFLINE_MAX_S = 5.0  # le même, tant que le réseau manque : la liaison revient peu après lui
ASLEEP_S = 5.0  # une machine arrêtée ce temps-là a dormi : sa connexion est tenue pour perdue
LASTED_S = 60.0  # une connexion qui a duré : le délai repart de zéro
RENEW = 4408  # le code par lequel yah ferme la connexion pour qu'elle repasse par son entrée
WATCH_MAX = 32
WATCH_S = 60.0  # la durée d'une liste ; yah la répète avant (toutes les 20 s)
log = logging.getLogger("yah-live")


class Settings:
    """client.json, lu comme le mod : à son propriétaire seul."""

    def __init__(self, home: Path):
        path = home / ".config/yah/client.json"
        info = path.stat()
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
            raise SystemExit(f"{path} doit n'être lisible que par son propriétaire (chmod 600)")
        raw = json.loads(path.read_text())
        url, self.machine = raw["url"].rstrip("/"), raw["machine"]
        if not url.startswith("https://") and not url.startswith("http://127.0.0.1:"):
            raise SystemExit(f"{path} : une adresse https est attendue")
        self.url = f"ws{url.removeprefix('http')}/machines/{self.machine}/screens/live?talks=1"
        self.headers = {"Authorization": f"Bearer {raw['token']}"}
        if raw.get("accessId"):
            self.headers |= {"CF-Access-Client-Id": raw["accessId"], "CF-Access-Client-Secret": raw["accessSecret"]}


def asleep() -> float:
    """Le temps que la machine a passé en veille depuis son démarrage."""
    return time.clock_gettime(time.CLOCK_BOOTTIME) - time.monotonic()


async def woken() -> None:
    """Rend la main quand la machine sort de veille."""
    before = asleep()
    while asleep() - before < ASLEEP_S:
        await asyncio.sleep(1)


def sids_of(value: object) -> list[str]:
    """Une liste de sessions, telle que yah la dit ; lève si elle a une autre forme."""
    if not isinstance(value, list) or len(value) > WATCH_MAX or not all(isinstance(one, str) and SID.fullmatch(one) for one in value):
        raise ValueError("message inattendu de yah")
    return list(dict.fromkeys(value))


def frame(sid: str, seen: Shot) -> str:
    """L'image d'un écran, masquée. Une erreur ici lève : rien ne part."""
    rows = cells_of(seen.lines[:seen.rows])
    hide(rows, seen.cols)
    return json.dumps({"sid": sid, "cols": seen.cols, "rows": seen.rows, "cursor": seen.cursor, "lines": rendered(rows)},
                      ensure_ascii=False, separators=(",", ":"))


class Live:
    """Une connexion : ce qui est regardé, ce qui a été envoyé."""

    def __init__(self, link: ClientConnection, permit: Permit, sign: Sign):
        self.link, self.permit, self.sign = link, permit, sign
        self.watched: list[str] = []
        self.talks: list[str] = []
        self.watched_until = 0.0
        self.changed, self.talks_changed = asyncio.Event(), asyncio.Event()
        self.sent: dict[str, str] = {}  # le dernier message de chaque session : une image, ou un refus
        self.raw: dict[str, Shot] = {}
        self.looks: dict[str, Place | str] = {}
        self.looked_at = 0.0
        self.told: dict[str, str] = {}  # de même pour chaque conversation
        self.transcripts = Transcripts()

    async def run(self) -> None:
        works = [asyncio.create_task(one()) for one in (self._listen, self._show, self._tell, self._sleep)]
        try:
            done, _ = await asyncio.wait(works, return_when=asyncio.FIRST_COMPLETED)
            for one in done:
                one.result()
        finally:
            for one in works:
                one.cancel()
            await asyncio.gather(*works, return_exceptions=True)
            self._rest()
            self._hush()

    async def _sleep(self) -> None:
        await woken()
        raise ConnectionError("la machine sort de veille")

    async def _listen(self) -> None:
        async for text in self.link:
            try:
                order = json.loads(text)
            except ValueError:
                order = None
            if not isinstance(order, dict) or set(order) not in ({"watch"}, {"watch", "talks"}):
                raise ValueError("message inattendu de yah")
            watched, talks = sids_of(order["watch"]), sids_of(order.get("talks", []))
            self.watched_until = time.monotonic() + WATCH_S
            if watched != self.watched:
                self.watched = watched
                self.looked_at = 0.0
                # Une page rouverte aussitôt n'a plus rien : tout lui est renvoyé.
                self.sent = {sid: message for sid, message in self.sent.items() if sid in watched}
                self.changed.set()
            if talks != self.talks:
                self.talks = talks
                self.told = {sid: message for sid, message in self.told.items() if sid in talks}
                self.talks_changed.set()

    def _rest(self) -> None:
        """Plus rien n'est regardé : le signe s'en va, tmux n'est plus lu."""
        self.sent, self.raw, self.looks = {}, {}, {}
        self.sign.note("sids", set())

    async def _show(self) -> None:
        while True:
            if self.watched and time.monotonic() > self.watched_until:
                log.info("yah ne répète plus sa liste : plus rien n'est regardé")
                self.watched = []
            if not self.watched:
                self._rest()
                self.changed.clear()
                if not self.watched:
                    await self.changed.wait()
                continue
            start = time.monotonic()
            has_sent = await self._round(start)
            if has_sent:
                # Une image attend que la précédente soit arrivée : réseau lent, seule la dernière part.
                await (await self.link.ping())
            await asyncio.sleep(max(0.0, FRAME_S - (time.monotonic() - start)))

    async def _round(self, now: float) -> bool:
        watched = list(self.watched)
        if now - self.looked_at >= CHECK_S:
            self.looked_at = now
            self.looks = {sid: self.permit.look(sid) for sid in watched}
            for kept in (self.sent, self.raw):
                for sid in [one for one in kept if one not in self.looks]:
                    del kept[sid]
            self.sign.note("sids", {sid for sid, look in self.looks.items() if isinstance(look, Place)})
        has_sent = False
        for sid in watched:
            look = self.looks.get(sid)
            message = await self._image(sid, look) if isinstance(look, Place) else self._refused(sid, look) if look else None
            # Pendant la capture, la personne a pu cesser de regarder.
            if message is None or message == self.sent.get(sid) or sid not in self.watched:
                continue
            self.sent[sid] = message
            await self.link.send(message)
            has_sent = True
        return has_sent

    def _refused(self, sid: str, reason: str) -> str:
        self.raw.pop(sid, None)
        return json.dumps({"sid": sid, "refused": reason})

    async def _image(self, sid: str, place: Place) -> str | None:
        if not self.sign.is_shown("sids", sid):
            self.raw.pop(sid, None)
            return self._refused(sid, "sign") if self.sign.is_late("sids", sid) else None
        try:
            seen = await shot(place.socket, place.pane)
        except Gone:
            return self._refused(sid, "terminal")
        if not has_tty(place.pid, seen.tty):
            return self._refused(sid, "terminal")
        if seen == self.raw.get(sid) and sid in self.sent:
            return self.sent[sid]
        try:
            message = frame(sid, seen)
        except Exception as error:  # quelle qu'elle soit : sans masque, rien ne part ; l'erreur n'est dite que par son type
            log.error("masque en échec pour %s (%s)", sid, type(error).__name__)
            return self._refused(sid, "mask")
        self.raw[sid] = seen
        return message


    # ---- les conversations

    def _hush(self) -> None:
        """Plus aucune conversation n'est regardée : le signe s'en va, ce qui en a été lu s'oublie."""
        self.told = {}
        self.transcripts.forget(set())
        self.sign.note("talks", set())

    async def _tell(self) -> None:
        while True:
            self.talks_changed.clear()
            if self.talks and time.monotonic() > self.watched_until:
                self.talks = []
            if not self.talks:
                self._hush()
                await self.talks_changed.wait()
                continue
            has_sent, is_waiting = await self._talks_round()
            if has_sent:
                await (await self.link.ping())
            # Le signe attendu se guette de plus près : la première conversation part dès qu'il est posé.
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.talks_changed.wait(), FRAME_S if is_waiting else CHECK_S)

    async def _talks_round(self) -> tuple[bool, bool]:
        """Envoie ce qui a changé ; rend si quelque chose est parti, et si une session doit encore poser son signe."""
        heard = {sid: self.permit.hear(sid) for sid in self.talks}
        permitted = {sid for sid, one in heard.items() if isinstance(one, Heard)}
        self.transcripts.forget(permitted)
        self.sign.note("talks", permitted)
        has_sent = is_waiting = False
        for sid, one in heard.items():
            if isinstance(one, Heard) and self.sign.is_shown("talks", sid):
                message = await self._heard(sid, one)
                if message is None:
                    continue
            elif isinstance(one, Heard) and not self.sign.is_late("talks", sid):
                is_waiting = True
                continue
            else:
                message = json.dumps({"sid": sid, "unsaid": "sign" if isinstance(one, Heard) else one})
            # Pendant la lecture, la personne a pu cesser de regarder.
            if message == self.told.get(sid) or sid not in self.talks:
                continue
            self.told[sid] = message
            await self.link.send(message)
            has_sent = True
        return has_sent, is_waiting


    async def _heard(self, sid: str, heard: Heard) -> str | None:
        try:
            # À part : lire la fin d'un long transcript ne doit pas retenir les écrans.
            return await asyncio.to_thread(self.transcripts.message, sid, heard.path, heard.since)
        except Exception as error:  # quelle qu'elle soit : rien ne part ; l'erreur n'est dite que par son type
            log.error("conversation illisible pour %s (%s)", sid, type(error).__name__)
            return None


async def serve(home: Path) -> None:
    settings, permit = Settings(home), Permit(home)
    sign = Sign(permit.base)
    sign.path.unlink(missing_ok=True)  # la note d'un programme tué
    wait = 1.0
    while True:
        started, is_renewed, most = time.monotonic(), False, RETRY_MAX_S
        try:
            async with connect(settings.url, additional_headers=settings.headers, user_agent_header="yah-live/0.2.0", max_size=65536,
                               compression="deflate", open_timeout=10, ping_interval=10, ping_timeout=10, close_timeout=2) as link:
                log.info("relié à yah")
                await Live(link, permit, sign).run()
            reason = "fermée par yah"
        except (OSError, TimeoutError, ValueError, WebSocketException) as error:
            reason = f"{type(error).__name__} : {str(error)[:200]}"
            if isinstance(error, OSError | TimeoutError):
                most = OFFLINE_MAX_S
            is_renewed = isinstance(error, ConnectionClosed) and error.rcvd is not None and error.rcvd.code == RENEW
        if time.monotonic() - started > LASTED_S:
            wait = 1.0
            if is_renewed:
                log.info("connexion renouvelée")
                continue
        wait = min(wait, most)
        log.info("connexion perdue (%s), nouvel essai dans %d s", reason, wait)
        try:
            await asyncio.wait_for(woken(), wait * random.uniform(0.8, 1.0))
            wait = 1.0
        except TimeoutError:
            wait = min(wait * 2, most)


async def until_stopped(home: Path) -> None:
    task = asyncio.ensure_future(serve(home))
    for one in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(one, task.cancel)
    with contextlib.suppress(asyncio.CancelledError):
        await task


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("websockets").setLevel(logging.WARNING)
    home = Path.home()
    base = home / ".local/state/claude-pool/yah"
    base.mkdir(parents=True, exist_ok=True)
    with open(base / "direct.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise SystemExit("yah-live tourne déjà sur cette machine") from None
        asyncio.run(until_stopped(home))

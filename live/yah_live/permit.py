"""Ce que cette machine permet de montrer, relu pendant le direct.

Deux réglages dans ~/.config/yah/local.json, `screenCopy` pour l'écran, `talkCopy` pour la conversation : chacun une liste
de groupes, ou true pour toutes les sessions ; l'un n'ouvre jamais l'autre. Le groupe est celui où yah range le rôle,
d'après la relève de la machine, jamais celui que la session déclare. Le programme ne parle qu'à la première connexion de
la machine (client.json) : une session d'une autre organisation ne se montre jamais, quel que soit le réglage. Tout ce qui ne se lit pas, ou d'une autre forme, ne
permet rien.
"""
import json
import os
import re
import stat
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from .tmux import PANE, started

GROUP = re.compile(r"[a-z0-9][a-z0-9_-]{0,62}")
SID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ENTRY_STALE_MS = 30_000


def key(name: str) -> str:
    return unicodedata.normalize("NFC", name).lower()


def read_json(path: Path) -> object:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


@dataclass(frozen=True)
class Place:
    """Le volet d'une session, sur son serveur tmux."""
    socket: str
    pane: str
    pid: int


@dataclass(frozen=True)
class Heard:
    """Le transcript d'une session, et depuis quand la montrer. Avec une liste de groupes : depuis qu'elle tient ce rôle
    dans ce groupe, ce qui précède peut venir d'un groupe qui n'est pas permis ; None si on ne le sait pas, et rien ne se
    montre. Avec true : tout, 0."""
    path: str | None
    since: int | None


class Permit:
    def __init__(self, home: Path):
        self.local = home / ".config/yah/local.json"
        self.second = home / ".config/yah/client-2.json"
        self.base = home / ".local/state/claude-pool"
        self._releve: tuple[int, dict[str, dict], dict[str, str]] = (0, {}, {})

    def allowed(self, setting: str) -> list[str] | bool:
        """Les groupes permis ; True : toutes les sessions ; une liste vide : rien."""
        try:
            file = open(self.local)
        except OSError:
            return []
        with file:
            fd = file.fileno()
            info = os.fstat(fd)
            is_ours = stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022
            # Une liste de droits étendue (ACL) peut laisser écrire quelqu'un d'autre sans que le mode le dise.
            if not is_ours or "system.posix_acl_access" in os.listxattr(fd):
                return []
            try:
                raw = json.load(file)
            except ValueError:
                return []
        value = raw.get(setting) if isinstance(raw, dict) else None
        if value is True:
            return True
        if isinstance(value, list) and all(isinstance(one, str) and GROUP.fullmatch(one) for one in value):
            return value
        return []

    def _actor(self, role: str) -> dict | None:
        path = self.base / "yah/releve.json"
        try:
            mtime = path.stat().st_mtime_ns
        except OSError:
            return None
        if mtime != self._releve[0]:
            raw = read_json(path)
            feeds = [raw.get(name) if isinstance(raw, dict) else None for name in ("texts", "actors", "projects")]
            is_ready = all(isinstance(one, dict) and isinstance(one.get("items"), dict) for one in feeds)
            items = feeds[1]["items"] if is_ready else {}
            renamed = {key(former): key(one["name"]) for one in items.values() for former in one.get("formerNames") or []
                       if key(former) not in items}
            self._releve = (mtime, items, renamed)
        _, items, renamed = self._releve
        return items.get(renamed.get(key(role), key(role)))

    def _organisation(self) -> str | None:
        """L'organisation de la relève : celle que yah a dite (GET /preferences), si les deux viennent du même yah."""
        said, releve = read_json(self.base / "yah/reglages.json"), read_json(self.base / "yah/releve.json")
        if not isinstance(said, dict) or not isinstance(releve, dict) or not said.get("source") or said["source"] != releve.get("source"):
            return None
        return said.get("organisationId") or None

    def _is_ours(self, entry: dict) -> bool:
        """La session est de l'organisation de la relève. Une machine à deux connexions, ou qui les a eues, le prouve : une
        organisation qui manque, d'un côté ou de l'autre, refuse. Avec une seule, elle manque chez un yah plus ancien."""
        ours, its = self._organisation(), entry.get("orgId")
        is_shared = os.path.lexists(self.second) or os.path.lexists(self.base / "yah/organisations")
        if is_shared or (ours and its is not None):
            return bool(ours) and ours == its
        return its != ""

    def _since(self, entry: dict, setting: str) -> int | None | str:
        """Depuis quand ce réglage permet de montrer cette session (Heard.since), ou « setting » s'il ne le permet pas."""
        if not self._is_ours(entry):
            return "setting"
        allowed = self.allowed(setting)
        if allowed is True:
            return 0
        actor = self._actor(entry["role"]) if allowed and isinstance(entry.get("role"), str) else None
        if not (actor and actor.get("status") == "active" and actor.get("group") in allowed):
            return "setting"
        dates = (entry.get("roleAt"), actor.get("groupAt"))
        return max(dates) if all(isinstance(one, int) and one > 0 for one in dates) else None

    def _entry(self, sid: str) -> dict | None:
        """L'inscription de cette session au registre, si elle est ouverte."""
        entry = read_json(self.base / f"sessions/{sid}.json") if SID.fullmatch(sid) else None
        if not isinstance(entry, dict) or entry.get("sid") != sid or entry.get("closedAt") or not isinstance(entry.get("pid"), int) \
                or not isinstance(entry.get("at"), int) or time.time() * 1000 - entry["at"] > ENTRY_STALE_MS or not started(entry["pid"]):
            return None
        return entry

    def hear(self, sid: str) -> Heard | str:
        """Où lire sa conversation, ou pourquoi elle ne se montre pas (« closed », « setting »)."""
        entry = self._entry(sid)
        since = self._since(entry, "talkCopy") if entry else "closed"
        if isinstance(since, str):
            return since
        path = entry.get("transcript")
        return Heard(path if isinstance(path, str) and path.startswith("/") else None, since)

    def look(self, sid: str) -> Place | str:
        """Où lire son écran, ou pourquoi il ne se montre pas (« closed », « setting », « terminal »)."""
        entry = self._entry(sid)
        since = self._since(entry, "screenCopy") if entry else "closed"
        if isinstance(since, str):
            return since
        place = entry["term"].get("place") if isinstance(entry.get("term"), dict) else None
        names = [place.get(name) for name in ("socket", "pane", "server", "started")] if isinstance(place, dict) else [None]
        if not all(isinstance(one, str) and one for one in names):
            return "terminal"
        socket, pane, server, since = names
        if not PANE.fullmatch(pane) or not server.isdigit() or started(int(server)) != since:
            return "terminal"
        return Place(socket, pane, entry["pid"])


def has_tty(pid: int, tty: str) -> bool:
    """Le processus de la session tourne bien dans ce volet : même terminal."""
    try:
        with open(f"/proc/{pid}/stat") as file:
            text = file.read()
        return int(text[text.rindex(")") + 2:].split(" ")[4]) == os.stat(tty).st_rdev
    except (OSError, ValueError, IndexError):
        return False

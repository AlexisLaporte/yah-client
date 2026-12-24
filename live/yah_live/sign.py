"""Le signe « écran regardé » sous l'invite de la session, posé avant tout envoi.

Le programme note les sessions regardées (yah/regardees-direct.json) ; le mod de chacune l'affiche et le dit
(yah/regardees-vues/<sid>, hooks/copies.ts). Sans cette réponse, ou si elle vieillit, rien ne part.
"""
import json
import os
import time
from pathlib import Path

FRESH_S = 15.0  # l'âge d'une réponse, et l'attente de la première
RENEW_S = 4.0


class Sign:
    def __init__(self, base: Path):
        self.path = base / "yah/regardees-direct.json"
        self.seen = base / "yah/regardees-vues"
        self.since: dict[str, float] = {}
        self.noted_at = 0.0

    def note(self, sids: set[str]) -> None:
        """Note ces sessions, et elles seules. Une écriture ratée lève : rien ne doit partir."""
        now = time.time()
        if sids == set(self.since) and (not sids or now - self.noted_at < RENEW_S):
            return
        since = {sid: self.since.get(sid, now) for sid in sids}
        self.since = {}  # l'écriture ratée, aucune session n'est tenue pour prévenue
        part = self.path.with_name(f"{self.path.name}.tmp-{os.getpid()}")
        with open(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as file:
            json.dump({"at": int(now * 1000), "sids": sorted(sids)}, file)
        os.replace(part, self.path)
        self.since, self.noted_at = since, now

    def is_shown(self, sid: str) -> bool:
        if sid not in self.since:
            return False
        try:
            at = int((self.seen / sid).read_text()) / 1000
        except (OSError, ValueError):
            return False
        return at >= self.since[sid] and abs(time.time() - at) < FRESH_S

    def is_late(self, sid: str) -> bool:
        """La session, notée depuis assez longtemps, aurait dû répondre : signe jamais posé, ou plus tenu."""
        return sid in self.since and time.time() - self.since[sid] > FRESH_S

"""Le signe sous l'invite de la session, « écran regardé », « conversation regardée », posé avant tout envoi.

Le programme note les sessions regardées (yah/regardees-direct.json : `sids` pour l'écran, `talks` pour la conversation) ;
le mod de chacune l'affiche et le dit (hooks/watched.ts), à part pour chacun des deux : yah/regardees-vues/<sid> et
<sid>.talk. Sans cette réponse, ou si elle vieillit, rien ne part.
"""
import json
import os
import time
from pathlib import Path
from typing import Literal

FRESH_S = 15.0  # l'âge d'une réponse, et l'attente de la première
RENEW_S = 4.0
Kind = Literal["sids", "talks"]
ANSWER = {"sids": "", "talks": ".talk"}


class Sign:
    def __init__(self, base: Path):
        self.path = base / "yah/regardees-direct.json"
        self.seen = base / "yah/regardees-vues"
        self.since: dict[Kind, dict[str, float]] = {"sids": {}, "talks": {}}
        self.noted_at = 0.0

    def note(self, kind: Kind, sids: set[str]) -> None:
        """Note ces sessions, et elles seules, pour cette copie. Une écriture ratée lève : rien ne doit partir."""
        now = time.time()
        if sids == set(self.since[kind]) and (not sids or now - self.noted_at < RENEW_S):
            return
        since = self.since | {kind: {sid: self.since[kind].get(sid, now) for sid in sids}}
        self.since = {"sids": {}, "talks": {}}  # l'écriture ratée, aucune session n'est tenue pour prévenue
        part = self.path.with_name(f"{self.path.name}.tmp-{os.getpid()}")
        with open(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as file:
            json.dump({"at": int(now * 1000), **{one: sorted(those) for one, those in since.items()}}, file)
        os.replace(part, self.path)
        self.since, self.noted_at = since, now

    def is_shown(self, kind: Kind, sid: str) -> bool:
        since = self.since[kind].get(sid)
        if since is None:
            return False
        try:
            at = int((self.seen / f"{sid}{ANSWER[kind]}").read_text()) / 1000
        except (OSError, ValueError):
            return False
        return at >= since and abs(time.time() - at) < FRESH_S

    def is_late(self, kind: Kind, sid: str) -> bool:
        """La session, notée depuis assez longtemps, aurait dû répondre : signe jamais posé, ou plus tenu."""
        since = self.since[kind].get(sid)
        return since is not None and time.time() - since > FRESH_S

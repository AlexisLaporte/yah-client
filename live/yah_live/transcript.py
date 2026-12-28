"""La lecture d'un transcript, par sa fin : d'abord une fenêtre de plus en plus grande, jusqu'à en tirer assez de tours ;
ensuite, seulement ce qui s'y est ajouté. Absent ou illisible : aucun tour, sans panne. Rien ne sort de la mémoire."""
import os
import stat
from dataclasses import dataclass

from .talk import Talk

WINDOWS = (256 * 1024, 1024 * 1024, 3 * 1024 * 1024)


@dataclass
class Read:
    path: str
    since: int
    seen: tuple[int, int, int]  # le fichier, sa taille et sa date à la dernière lecture
    up_to: int  # le début de la ligne encore incomplète
    talk: Talk
    message: str


class Transcripts:
    def __init__(self) -> None:
        self.reads: dict[str, Read] = {}

    def forget(self, keep: set[str]) -> None:
        self.reads = {sid: read for sid, read in self.reads.items() if sid in keep}

    def message(self, sid: str, path: str | None, since: int | None) -> str:
        """Le message à envoyer pour cette session, le même tant que rien n'a changé. since inconnu : aucun tour."""
        if since is None or path is None:
            self.reads.pop(sid, None)
            return Talk(0).message(sid)
        try:
            # Jamais bloqué par autre chose qu'un fichier ordinaire (un tube attendrait).
            with open(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC), "rb", buffering=0) as file:
                return self._message(sid, path, since, file)
        except OSError:
            self.reads.pop(sid, None)
            return Talk(0).message(sid)

    def _message(self, sid: str, path: str, since: int, file) -> str:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise OSError("pas un fichier")
        seen, size, known = (info.st_ino, info.st_size, info.st_mtime_ns), info.st_size, self.reads.get(sid)
        is_same = known is not None and (known.path, known.since, known.seen[0]) == (path, since, seen[0])
        if is_same and known.seen == seen:
            return known.message
        # Plus court, ou réécrit à la même taille : relu depuis la fin.
        if is_same and known.seen[1] < size and size - known.up_to <= WINDOWS[-1]:
            talk, up_to = known.talk, _add(known.talk, _part(file, known.up_to, size), size)
        else:
            talk, up_to = _end(file, size, since)
        self.reads[sid] = Read(path, since, seen, up_to, talk, talk.message(sid))
        return self.reads[sid].message


def _part(file, start: int, end: int) -> bytes:
    file.seek(start)
    parts = []
    while start < end and (part := file.read(end - start)):
        parts.append(part)
        start += len(part)
    if start < end:
        raise OSError("fichier raccourci pendant la lecture")
    return b"".join(parts)


def _end(file, size: int, since: int) -> tuple[Talk, int]:
    for window in WINDOWS:
        start, talk = max(0, size - window), Talk(since)
        part = _part(file, start, size)
        # Le premier morceau de ligne n'a pas son début.
        up_to = _add(talk, part[part.find(b"\n") + 1:] if start else part, size)
        if talk.is_full() or not start:
            break
    return talk, up_to


def _add(talk: Talk, part: bytes, end: int) -> int:
    """Ajoute les lignes entières d'un morceau qui finit à end ; rend où commence la ligne encore incomplète."""
    *lines, rest = part.split(b"\n")
    for line in lines:
        talk.add(line.decode("utf-8", "replace"))
    return end - len(rest)

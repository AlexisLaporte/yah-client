"""Une conversation, en tours : des lignes du transcript à ce que le site montre.

Ce que la personne a tapé, ce que la session lui a écrit, et une ligne pour chaque suite d'outils. Une ligne d'outils ne
dit que des nombres et des mots d'ici : jamais une commande, un chemin, un nom d'outil, une entrée ni un résultat. Tout
ce qui n'est pas reconnu est ignoré, jamais recopié. Une question qui attend à l'écran n'y est pas : Claude Code n'écrit
au transcript le message qui la pose qu'une fois la question répondue.
"""
import json
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime

from .mask import hidden

TURNS_MAX = 40
TEXT_MAX = 8000
BODY_MAX = 256 * 1024
KIND_WORDS = {
    "edit": ("fichier modifié", "fichiers modifiés"), "read": ("lecture", "lectures"), "command": ("commande", "commandes"),
    "ask": ("question posée", "questions posées"), "search": ("recherche sur le web", "recherches sur le web"),
    "agent": ("travail confié à un agent", "travaux confiés à des agents"), "yah": ("geste dans yah", "gestes dans yah"),
}
TOOL_KINDS = {
    "Edit": "edit", "Write": "edit", "NotebookEdit": "edit", "Read": "read", "Grep": "read", "Glob": "read", "Bash": "command",
    "WebSearch": "search", "WebFetch": "search", "Agent": "agent", "Task": "agent", "AskUserQuestion": "ask",
    "mcp__yah__send": "yah", "mcp__yah__task": "yah", "mcp__yah__ask": "yah", "mcp__yah__role": "yah",
}
WANTED = re.compile(r'"type":"(?:user|assistant|queued_command)"')
BREAKS = re.compile("\r\n?|[\x85\u2028\u2029\v\f]")
COMMAND = re.compile(r"\s*<command-name>([^<]*)</command-name>")
ARGS = re.compile(r"<command-args>(.*?)</command-args>", re.DOTALL)
# Les rappels du système et les balises d'un collage, que la personne n'a pas tapés.
NOT_TYPED = re.compile(r"<system-reminder>.*?(?:</system-reminder>|\Z)|</?pasted_content[^>]*>", re.DOTALL)
FROM_YAH = re.compile(r"The (?:yah|collab) plugin sent a message:")


@dataclass
class Turn:
    who: str  # person, session, step
    text: str
    at: int | None
    message: str | None = None  # l'identifiant du message écrit
    counts: dict[str, int] | None = None  # une suite d'outils ; « total » : tous
    files: set[str] = field(default_factory=set)  # les fichiers modifiés, pour n'en compter chacun qu'une fois


def _dict(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def _plain(text: str) -> str:
    """Du texte brut : une seule façon de passer à la ligne, ni contrôle ni format, sauf la tabulation, ni moitié de caractère."""
    text = BREAKS.sub("\n", text).encode("utf-8", "replace").decode()
    return "".join(one for one in text if one in "\n\t" or unicodedata.category(one) not in ("Cc", "Cf"))


def _text_of(content: object) -> str:
    if isinstance(content, str):
        return content
    parts = [_dict(one) for one in content] if isinstance(content, list) else []
    said = [str(one.get("text") or "") if one.get("type") == "text" else "[image]" if one.get("type") == "image" else "" for one in parts]
    return "\n".join(one for one in said if one)


def _said_at(row: dict) -> int | None:
    """Quand une ligne a été dite. Un message tapé pendant un tour, puis traité au suivant, porte l'heure de son
    traitement : sentAtMs dit celle de la frappe ; sans elle, l'heure est inconnue."""
    try:
        written = int(datetime.fromisoformat(row["timestamp"]).timestamp() * 1000)
    except (KeyError, TypeError, ValueError, OverflowError):
        return None
    sent = row.get("sentAtMs")
    is_known = isinstance(sent, int | float) and not isinstance(sent, bool)
    if row.get("promptSource") == "queued" and not is_known:
        return None
    return min(written, int(sent)) if is_known else written


class Talk:
    """since : rien d'antérieur n'est montré ; 0, tout."""

    def __init__(self, since: int):
        self.since = since
        self.turns: list[Turn] = []
        self.asked_at = 0  # quand a été écrit ce à quoi la session répond
        self.cut: str | None = None  # le message de la session commencé avant since, écarté en entier

    def is_full(self) -> bool:
        return len(self.turns) >= TURNS_MAX

    def add(self, line: str) -> None:
        if not WANTED.search(line):
            return
        try:
            row = json.loads(line)
        except (ValueError, RecursionError):
            return
        if not isinstance(row, dict) or row.get("isSidechain"):
            return
        at, message = _said_at(row), _dict(row.get("message"))
        if row.get("type") == "assistant":
            # Une réponse vaut l'heure de ce à quoi elle répond : commencée avant since et finie après, elle ne part pas.
            if self.asked_at < self.since or (at or 0) < self.since:
                self.cut = message.get("id")
            elif not self.cut or message.get("id") != self.cut:
                self._assistant(row, message, at)
            return
        queued = _dict(row.get("attachment")) if row.get("type") == "attachment" else {}
        is_queued = queued.get("type") == "queued_command"
        if row.get("type") != "user" and not is_queued:
            return
        self.asked_at = at or 0
        if (at or 0) < self.since:
            return
        if is_queued:  # tapé, ou arrivé, pendant un tour
            self._said(_dict(queued.get("origin")).get("kind"), _text_of(queued.get("prompt")), at)
        else:
            self._user(row, message, at)

    def _assistant(self, row: dict, message: dict, at: int | None) -> None:
        if row.get("isApiErrorMessage") or not isinstance(message.get("content"), list):
            return
        for block in map(_dict, message["content"]):
            if block.get("type") == "text" and isinstance(block.get("text"), str):
                self._write("session", block["text"], at, message.get("id"))
            elif block.get("type") == "tool_use":
                self._tool(str(block.get("name")), _dict(block.get("input")), at)

    def _user(self, row: dict, message: dict, at: int | None) -> None:
        kind = _dict(row.get("origin")).get("kind")
        if row.get("isCompactSummary") or (row.get("isMeta") and kind == "plugin"):
            return
        text = _text_of(message.get("content"))
        if kind is not None:
            return self._said(kind, text, at)
        command = COMMAND.match(text)
        if command and not row.get("isMeta"):
            args = ARGS.search(text)
            self._write("person", f"{command[1]} {args[1] if args else ''}", at)

    def _said(self, kind: object, text: str, at: int | None) -> None:
        """Un texte entré dans la conversation, d'après celui qui l'a lancé : seul celui de la personne est montré."""
        if kind == "human":
            self._write("person", NOT_TYPED.sub("", text), at)
        elif kind == "plugin":
            self._step("Tour lancé par une extension" if not FROM_YAH.match(text)
                       else "Réponse reçue du bandeau" if "La personne a répondu depuis le bandeau" in text else "Message reçu dans yah", at)
        elif kind == "peer":
            self._step("Message reçu d'une autre session", at)
        elif kind == "task-notification":
            self._step("Nouvelle d'un travail en arrière-plan", at)

    def _write(self, who: str, raw: str, at: int | None, message: str | None = None) -> None:
        text = hidden(_plain(raw).strip())
        if not text:
            return
        last = self.turns[-1] if self.turns else None
        # Claude Code écrit chaque bloc d'un message sur sa propre ligne, sous le même message.id.
        if message and last and last.who == who and last.message == message:
            last.text = f"{last.text}\n\n{text}"
        else:
            self._push(Turn(who, text, at, message))

    def _step(self, text: str, at: int | None) -> None:
        last = self.turns[-1] if self.turns else None
        if last and last.who == "step" and last.text == text:
            last.at = at
        else:
            self._push(Turn("step", text, at))

    def _tool(self, name: str, given: dict, at: int | None) -> None:
        last = self.turns[-1] if self.turns else None
        if last is None or last.counts is None:
            last = Turn("step", "", at, counts={"total": 0})
            self._push(last)
        kind, counts = TOOL_KINDS.get(name), last.counts
        counts["total"] += 1
        last.at = at
        if kind == "edit":
            last.files.add(str(given.get("file_path") or given.get("notebook_path") or ""))
            counts[kind] = len(last.files)
        elif kind:
            counts[kind] = counts.get(kind, 0) + 1
        # « 12 gestes : 3 fichiers modifiés, 5 commandes » ; ce qui n'a pas de mot ici ne compte que dans le total.
        said = [f"{counts[one]} {words[counts[one] > 1]}" for one, words in KIND_WORDS.items() if counts.get(one)]
        last.text = f"{counts['total']} geste{'s' if counts['total'] > 1 else ''}{' : ' + ', '.join(said) if said else ''}"

    def _push(self, turn: Turn) -> None:
        self.turns.append(turn)
        if len(self.turns) > TURNS_MAX:
            self.turns.pop(0)

    def message(self, sid: str) -> str:
        """Ce qui part : les tours du plus ancien au plus récent, chaque texte coupé à TEXT_MAX, les plus anciens
        retirés tant que le tout dépasse BODY_MAX."""
        head, tail = f'{{"sid":{json.dumps(sid)},"turns":[', "]}"
        kept: list[str] = []
        size = len(head) + len(tail)
        for one in reversed(self.turns):
            text = one.text if len(one.text) <= TEXT_MAX else f"{one.text[:TEXT_MAX - 1]}…"
            said = json.dumps({"who": one.who, "text": text, "at": one.at}, ensure_ascii=False, separators=(",", ":"))
            size += len(said.encode()) + 1
            if size > BODY_MAX:
                break
            kept.append(said)
        return head + ",".join(reversed(kept)) + tail

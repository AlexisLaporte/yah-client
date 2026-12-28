"""Les tours tirés d'un transcript, ce qui ne doit jamais en sortir, les plafonds, et la lecture par la fin."""
import json
import os
import time
import uuid
from datetime import UTC, datetime

import pytest

from yah_live import transcript
from yah_live.mask import hidden
from yah_live.talk import Talk
from yah_live.transcript import Transcripts

SECRET = "sesame-1234"
START = 1_700_000_000
clock = iter(range(1, 10_000_000))


def stamp(second: float) -> str:
    return datetime.fromtimestamp(second, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def row(**more) -> str:
    return json.dumps({"uuid": str(uuid.uuid4()), "timestamp": stamp(START + next(clock)), "isSidechain": False, **more}, ensure_ascii=False, separators=(",", ":")) + "\n"


def typed(content, **more) -> str:
    return row(**{"type": "user", "origin": {"kind": "human"}, "message": {"role": "user", "content": content}, **more})


def came(kind, content, **more) -> str:
    return typed(content, origin={"kind": kind}, **more)


def said(block, message=None, **more) -> str:
    return row(**{"type": "assistant", "message": {"id": message or str(uuid.uuid4()), "role": "assistant", "content": [block]}, **more})


def wrote(text, message=None, **more) -> str:
    return said({"type": "text", "text": text}, message, **more)


def tool(name, given, one="t") -> str:
    return said({"type": "tool_use", "id": one, "name": name, "input": given})


def result(one, content) -> str:
    return row(type="user", message={"role": "user", "content": [{"type": "tool_result", "tool_use_id": one, "content": content}]}, toolUseResult={"stdout": content})


def queued(prompt) -> str:
    return row(type="attachment", attachment={"type": "queued_command", "prompt": prompt, "commandMode": "prompt", "origin": {"kind": "human"}})


def turns(text: str, since: int = 0) -> list[dict]:
    talk = Talk(since)
    for line in text.split("\n"):
        talk.add(line)
    return json.loads(talk.message("s"))["turns"]


def shown(text: str, since: int = 0) -> list[str]:
    return [f"{one['who']}: {one['text']}" for one in turns(text, since)]


TOOLS = (tool("Bash", {"command": f'curl -H "Authorization: {SECRET}"', "description": SECRET}, "o1") + result("o1", SECRET)
         + tool("Edit", {"file_path": f"/{SECRET}/a", "old_string": SECRET}) + tool("Edit", {"file_path": f"/{SECRET}/a"}) + tool("Write", {"file_path": "/b", "content": SECRET})
         + tool("Read", {"file_path": f"/{SECRET}"}) + tool(f"mcp__{SECRET}__x", {"x": SECRET}) + tool("constructor", {}) + tool("WebFetch", {"url": SECRET}) + tool("Bash", {"command": SECRET}))


@pytest.mark.parametrize("text, wanted", [
    (typed(f'Bonjour<system-reminder>\nrappel {SECRET}\n</system-reminder> et <pasted_content id="a1">un collage</pasted_content>'), ["person: Bonjour et un collage"]),
    (typed([{"type": "text", "text": "Regarde"}, {"type": "image", "source": {"data": SECRET}}]), ["person: Regarde\n[image]"]),
    (queued("Attends"), ["person: Attends"]),
    (row(type="user", message={"content": "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>haiku</command-args>"})
     + row(type="user", message={"content": f"<local-command-stdout>{SECRET}</local-command-stdout>"}), ["person: /model haiku"]),
    (said({"type": "thinking", "thinking": SECRET}, "m1") + wrote("Un.", "m1") + wrote("Deux.", "m1") + wrote("Trois.", "m2"), ["session: Un.\n\nDeux.", "session: Trois."]),
    (typed(SECRET, origin=None, isCompactSummary=True) + wrote(SECRET, "m", isSidechain=True) + typed(SECRET, origin=None, isMeta=True) + wrote(SECRET, "n", isApiErrorMessage=True)
     + row(type="system", content=SECRET), []),
    (came("plugin", f"The yah plugin sent a message: ✉ {SECRET}") + came("plugin", f"The yah plugin sent a message: La personne a répondu depuis le bandeau : {SECRET}")
     + came("plugin", f"The autre plugin sent a message: {SECRET}") + came("peer", SECRET, isMeta=True) + came("task-notification", f"<task-notification>{SECRET}</task-notification>"),
     ["step: Message reçu dans yah", "step: Réponse reçue du bandeau", "step: Tour lancé par une extension", "step: Message reçu d'une autre session", "step: Nouvelle d'un travail en arrière-plan"]),
    (came("inconnu", SECRET), []),
    (TOOLS, ["step: 9 gestes : 2 fichiers modifiés, 1 lecture, 2 commandes, 1 recherche sur le web"]),
    (tool("Bash", {}) + wrote("Fait.") + tool("Autre", {}), ["step: 1 geste : 1 commande", "session: Fait.", "step: 1 geste"]),
    (tool("AskUserQuestion", {"questions": [{"question": SECRET}]}, "q1") + result("q1", "Bleu"), ["step: 1 geste : 1 question posée"]),
    ('{"type":"user"\nnull\n{"type":"assistant","message":null}\n{"type":"user","message":{"content":5}}\n[{"type":"user"}]\n', []),
    (wrote("a\r\nb\x1b[31mc\u202ed\te"), ["session: a\nb[31mcd\te"]),
    (row(type="assistant", message={"id": "s", "content": [{"type": "text", "text": "x"}]}).replace('"x"', '"moitié \\ud83d"'), ["session: moitié ?"]),
], ids=["rappels", "image", "pendant un tour", "commande", "blocs et réflexion", "ni résumé ni sous-agent", "lancés par d'autres", "origine inconnue", "outils", "suite coupée", "question répondue", "illisibles", "contrôles", "demi-caractère"])
def test_turns(text, wanted):
    assert shown(text) == wanted


LIMIT = (START + 100) * 1000


def when(second: float, line: str) -> str:
    return json.dumps({**json.loads(line), "timestamp": stamp(START + second)}, separators=(",", ":")) + "\n"


BEFORE = when(10, typed("AVANT")) + when(20, wrote("AVANT", "a1")) + when(30, tool("Bash", {}, "b1")) + when(31, result("b1", "x"))


@pytest.mark.parametrize("text, wanted", [
    (BEFORE + when(110, typed("Après")) + when(111, wrote("Fait")), ["person: Après", "session: Fait"]),
    (BEFORE + when(120, typed("AVANT", promptSource="queued", sentAtMs=LIMIT - 5000)) + when(121, wrote("AVANT")) + when(130, typed("Après")), ["person: Après"]),
    (when(120, typed("AVANT", promptSource="queued")) + when(130, typed("Après", promptSource="queued", sentAtMs=LIMIT + 25_000)), ["person: Après"]),
    (when(110, typed("Après")) + when(90, queued("AVANT")), ["person: Après"]),
    (when(90, typed("AVANT")) + when(105, wrote("AVANT", "m1")) + when(106, result("z", "x")) + when(107, wrote("AVANT", "m1")) + when(108, wrote("Après", "m2")), ["session: Après"]),
    (BEFORE + when(140, typed("AVANT", origin=None, isCompactSummary=True)) + when(15, typed("AVANT")) + when(16, wrote("AVANT")) + when(150, typed("Après")), ["person: Après"]),
    (typed("AVANT", timestamp="hier"), []),
], ids=["précède", "tapé avant, traité après", "sans l'heure de la frappe", "tapé pendant un tour", "réponse à cheval", "résumé", "sans heure"])
def test_nothing_from_before(text, wanted):
    assert shown(text, LIMIT) == wanted


def test_limits():
    many = turns("".join(wrote(f"n{i}") for i in range(60)))
    assert [one["text"] for one in many] == [f"n{i}" for i in range(20, 60)]
    long = turns(wrote("😀" * 9000))[0]["text"]
    assert len(long) == 8000 and long.endswith("😀…")
    talk = Talk(0)
    for i in range(40):
        talk.add(wrote(f"{i} {'漢' * 7000}"))
    size = len(talk.message("s").encode())
    assert 235 * 1024 < size <= 256 * 1024 and json.loads(talk.message("s"))["turns"][-1]["text"].startswith("39 ")


def test_secrets_are_hidden():
    key = "ghp_" + "Zq9" * 12
    text = shown(typed(f"la clé {key} et password=abcdefghij") + wrote(f"https://moi:motdepasse@hote {key}"))
    assert text == ["person: la clé •••••••• et password=••••••••", "session: https://moi:••••••••@hote ••••••••"]
    assert shown(wrote("x " * 3995 + key))[0].count("Zq9") == 0  # caché avant d'être coupé
    assert hidden("rien à cacher") == "rien à cacher"


@pytest.mark.parametrize("text", ["://" * 100_000, "password " * 60_000, "a" * 500_000, "secret" + " " * 300_000, "-----BEGIN PRIVATE KEY-----" * 15_000, "eyJ" * 150_000], ids=range(6))
def test_mask_stays_quick(text):
    start = time.process_time()
    hidden(text)
    assert time.process_time() - start < 2


# ---- la lecture du transcript


@pytest.fixture
def read(tmp_path, monkeypatch):
    """Un transcript, son lecteur, et les octets lus."""
    path, done, real = tmp_path / "t.jsonl", [], transcript._part

    def part(file, start, end):
        done.append(end - start)
        return real(file, start, end)
    monkeypatch.setattr(transcript, "_part", part)
    reader = Transcripts()

    def texts(since: int | None = 0) -> list[str]:
        done.clear()
        return [one["text"] for one in json.loads(reader.message("s", str(path), since))["turns"]]
    return path, texts, done


def test_read_from_the_end(read):
    path, texts, done = read
    path.write_text(wrote("Trop ancien") + (tool("Bash", {"command": SECRET}, "g") + result("g", f"{SECRET} {'x' * 100_000}")) * 120
                    + "".join(typed(f"Demande {i} é") + wrote(f"Réponse {i}") for i in range(50)) + TOOLS)
    first = texts()
    assert len(first) == 40 and first[-2] == "Réponse 49" and sum(done) <= 256 * 1024
    assert texts() == first and not done  # rien de neuf : rien n'est relu
    late = wrote("Été fini").encode()
    cut = late.index("É".encode()) + 1  # une ligne en deux fois, coupée au milieu d'un caractère
    with open(path, "ab") as file:
        file.write(late[:cut])
        file.flush()
        assert texts()[-1] == first[-1]
        file.write(late[cut:])
    assert texts()[-2:] == [first[-1], "Été fini"] and sum(done) <= len(late)
    path.write_bytes(path.read_bytes()[-50_000:])  # réécrit, plus court
    assert texts()[-1] == "Été fini"
    path.unlink()
    assert texts() == []


def test_wider_window(read):
    path, texts, done = read
    path.write_text(wrote("Loin") + result("g", "x" * 200_000) + wrote("Près"))
    assert texts() == ["Loin", "Près"] and len(done) == 2


def test_same_size_rewritten(read):
    path, texts, _ = read
    path.write_text(wrote("Avant"))
    assert texts() == ["Avant"]
    path.write_text(path.read_text().replace("Avant", "Apres"))
    os.utime(path, (1, 1))
    assert texts() == ["Apres"]


def test_since_moves(read):
    path, texts, _ = read
    path.write_text(when(10, typed("ancien")) + when(110, typed("récent")))
    assert (texts(0), texts(LIMIT), texts(None)) == (["ancien", "récent"], ["récent"], [])


def test_not_a_file(read, tmp_path):
    path, texts, _ = read
    os.mkfifo(path)
    assert texts() == []
    assert json.loads(Transcripts().message("s", str(tmp_path), 0))["turns"] == []

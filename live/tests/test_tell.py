"""La conversation, du programme à yah : ce qui part, quand, et surtout ce qui ne part pas."""
import asyncio
import json
import os
import time
import uuid

import pytest
from conftest import live
from test_talk import SECRET, TOOLS, typed, wrote

from yah_live import main, sign
from yah_live.talk import Talk

DAY = 86_400_000


@pytest.fixture
def talked(desk, tmp_path):
    """Une session et son transcript."""
    desk.allow({"talkCopy": True})
    sid, path = desk.open(), tmp_path / "t.jsonl"
    path.write_text(typed("Bonjour") + wrote("Me voici."))
    desk.entry(sid, transcript=str(path))
    return sid, path


def texts(message: dict) -> list[str]:
    return [one["text"] for one in message["turns"]]


def add(path, line: str) -> None:
    with open(path, "a") as file:
        file.write(line)


def test_told_then_changed(desk, talked):
    sid, path = talked

    async def go(yah):
        await asyncio.sleep(0.3)
        assert not yah.got and not desk.noted("talks")
        start = time.monotonic()
        await yah.talks(sid)
        assert texts((await yah.until(lambda: yah.of(sid)))[0]) == ["Bonjour", "Me voici."] and time.monotonic() - start < 0.4
        assert desk.noted("talks") == [sid] and not desk.noted()
        await asyncio.sleep(0.7)
        assert len(yah.got) == 1  # rien n'a changé : rien ne part
        for i in range(20):  # un transcript qui bouge sans cesse : deux envois par seconde au plus
            add(path, wrote(f"n{i}"))
            await asyncio.sleep(0.05)
        await yah.until(lambda: texts(yah.of(sid)[-1])[-1] == "n19")
        assert len(yah.got) <= 5
        await yah.talks()
        await yah.until(lambda: not desk.noted("talks"))
        count = len(yah.got)
        add(path, wrote("encore"))
        await asyncio.sleep(0.7)
        assert len(yah.got) == count
    live(desk, go)


def test_page_reopened_at_once(desk, talked):
    """Fermée puis rouverte entre deux tours de boucle : la page n'a plus rien, tout repart."""
    sid, _ = talked
    desk.allow({"talkCopy": True, "screenCopy": True})

    async def go(yah):
        await yah.say(watch=[sid], talks=[sid])
        await yah.until(lambda: len(yah.of(sid)) == 2)
        await yah.say(watch=[], talks=[])
        await yah.say(watch=[sid], talks=[sid])
        await yah.until(lambda: len(yah.of(sid)) == 4)
        assert sum("turns" in one for one in yah.of(sid)) == 2
    live(desk, go)


def test_machine_that_wakes_up(desk, talked, monkeypatch):
    slept = [0.0]
    monkeypatch.setattr(main, "asleep", lambda: slept[0])
    sid, _ = talked

    async def go(yah):
        await asyncio.sleep(0.2)
        slept[0] = 600.0
        await yah.until(lambda: yah.count == 2, 4)
        await yah.talks(sid)
        await yah.until(lambda: yah.of(sid))
    live(desk, go)


def test_reading_that_fails(desk, talked, monkeypatch, caplog):
    sid, path = talked
    path.write_text(typed("Parole-unique"))

    def fails(self, line):
        raise KeyError(line)
    monkeypatch.setattr(Talk, "add", fails)

    async def go(yah):
        await yah.talks(sid)
        await yah.until(lambda: "KeyError" in caplog.text)
        await asyncio.sleep(0.3)
        assert not yah.got and yah.count == 1
    live(desk, go)
    assert "Parole-unique" not in caplog.text


def test_both_at_once(desk, talked):
    sid, _ = talked
    desk.allow({"talkCopy": True, "screenCopy": True})

    async def go(yah):
        await yah.say(watch=[sid], talks=[sid])
        await yah.until(lambda: {key for one in yah.of(sid) for key in one} >= {"lines", "turns"})
        assert desk.noted() == desk.noted("talks") == [sid]
        await yah.say(watch=[], talks=[sid])
        await yah.until(lambda: not desk.noted())
        assert desk.noted("talks") == [sid]
    live(desk, go)


def test_machine_without_tmux(desk, tmp_path, monkeypatch):
    """Une session directement dans kitty, tmux absent : sa conversation part, son écran se refuse."""
    monkeypatch.setenv("PATH", str(tmp_path))
    desk.allow({"talkCopy": True, "screenCopy": True})
    sid = str(uuid.uuid4())
    (tmp_path / "ailleurs").mkdir()
    real, path = tmp_path / "ailleurs/t.jsonl", tmp_path / "lien.jsonl"
    real.write_text(typed("Bonjour"))
    path.symlink_to(real)
    desk.entry(sid, pid=os.getpid(), role="essai dev", transcript=str(path), term={"place": {"listen": "unix:/x", "win": 1}})

    async def go(yah):
        await yah.say(watch=[sid], talks=[sid])
        await yah.until(lambda: len(yah.of(sid)) == 2)
        assert {"sid": sid, "refused": "terminal"} in yah.of(sid) and ["Bonjour"] in [texts(one) for one in yah.of(sid) if "turns" in one]
        await asyncio.sleep(0.6)
        assert yah.count == 1 and len(yah.got) == 2
    live(desk, go)


def test_an_older_yah_says_only_the_screens(desk, talked):
    sid, _ = talked
    desk.allow({"talkCopy": True, "screenCopy": True})

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.of(sid))
        await asyncio.sleep(0.7)
        assert all("lines" in one for _, one in yah.got) and yah.count == 1
    live(desk, go)


@pytest.mark.parametrize("message", [{"talks": []}, {"watch": [], "talks": "x"}, {"watch": [], "talks": ["x"]}, {"watch": [], "autre": []}, {"watch": [], "talks": ["0" * 36] * 40}])
def test_anything_else_closes(desk, message):
    async def go(yah):
        await yah.say(**message)
        await yah.until(lambda: yah.count == 2)
        assert not yah.got
    live(desk, go)


def test_nothing_before_its_own_sign(desk, talked):
    """Un mod plus ancien ne répond que pour l'écran : la conversation ne part pas sur cette réponse."""
    sid, _ = talked

    async def go(yah):
        await yah.talks(sid)
        await yah.until(lambda: desk.noted("talks") == [sid])
        seen = desk.base / f"yah/regardees-vues/{sid}"
        seen.write_text(str(int(time.time() * 1000)))
        await asyncio.sleep(0.7)
        assert not yah.got
        seen.with_name(f"{sid}.talk").write_text(str(int(time.time() * 1000)))
        await yah.until(lambda: yah.of(sid))
    live(desk, go, shows=False)


def test_sign_never_set(desk, talked, monkeypatch):
    monkeypatch.setattr(sign, "FRESH_S", 1.0)
    sid, _ = talked

    async def go(yah):
        await yah.talks(sid)
        await yah.until(lambda: yah.got)
        await asyncio.sleep(0.7)
        assert [one for _, one in yah.got] == [{"sid": sid, "unsaid": "sign"}]
    live(desk, go, shows=False)


def test_note_that_fails(desk, talked):
    sid, _ = talked
    folder = desk.base / "yah"

    async def go(yah):
        folder.chmod(0o500)
        try:
            await yah.talks(sid)
            await asyncio.sleep(0.8)
            assert not yah.got
        finally:
            folder.chmod(0o700)
    live(desk, go)


def test_list_that_yah_stops_repeating(desk, talked, monkeypatch):
    monkeypatch.setattr(main, "WATCH_S", 0.8)
    sid, path = talked

    async def go(yah):
        await yah.talks(sid)
        await yah.until(lambda: yah.of(sid))
        await yah.until(lambda: not desk.noted("talks"), 3)
        add(path, wrote("encore"))
        await asyncio.sleep(0.7)
        assert len(yah.got) == 1
    live(desk, go)


@pytest.mark.parametrize("setting, unsaid", [
    ({"screenCopy": True}, "setting"), ({"talkCopy": "atelier"}, "setting"), ({"talkCopy": []}, "setting"), ({"talkCopy": ["jardin"]}, "setting"),
    ({"talkCopy": ["atelier", "*"]}, "setting"), ({"talkCopy": ["atelier"]}, None), ({"talkCopy": True}, None)])
def test_setting(desk, talked, setting, unsaid):
    sid, _ = talked
    desk.allow(setting)

    async def go(yah):
        await yah.talks(sid)
        first = (await yah.until(lambda: yah.of(sid)))[0]
        assert first == {"sid": sid, "unsaid": unsaid} if unsaid else "turns" in first
        assert desk.noted("talks") == ([] if unsaid else [sid])
    live(desk, go)


def test_true_opens_every_session(desk, talked):
    """Sans rôle, ou d'un rôle que yah ne connaît pas : permise par true, jamais par une liste."""
    sid, _ = talked
    desk.entry(sid, role=None)

    async def go(yah):
        await yah.talks(sid)
        assert "turns" in (await yah.until(lambda: yah.of(sid)))[0]
        desk.allow({"talkCopy": ["atelier"]})
        await yah.until(lambda: yah.of(sid)[-1] == {"sid": sid, "unsaid": "setting"}, 2)
        await yah.until(lambda: not desk.noted("talks"))
    live(desk, go)


@pytest.mark.parametrize("change", ["retiré de la liste", "liste vidée", "réglage ôté", "groupe", "archive", "fermée"])
def test_stops_while_watched(desk, talked, change):
    sid, path = talked
    desk.allow({"talkCopy": ["atelier", "jardin"]})

    async def go(yah):
        await yah.talks(sid)
        await yah.until(lambda: yah.of(sid))
        if change == "retiré de la liste":
            desk.allow({"talkCopy": ["jardin"]})
        elif change == "liste vidée":
            desk.allow({"talkCopy": []})
        elif change == "réglage ôté":
            desk.allow({})
        elif change == "groupe":
            desk.roles({"essai dev": "serre"})
        elif change == "archive":
            desk.roles({"essai dev": "atelier"}, status="archived")
        else:
            desk.entry(sid, closedAt=1)
        await yah.until(lambda: yah.of(sid)[-1] == {"sid": sid, "unsaid": "closed" if change == "fermée" else "setting"}, 2)
        count = len(yah.got)
        add(path, wrote("encore"))
        await asyncio.sleep(0.7)
        assert len(yah.got) == count
    live(desk, go)


@pytest.mark.parametrize("role_at, group_at, wanted", [(-DAY, -DAY, ["ancien", "récent"]), (-1_800_000, -DAY, ["récent"]), (-DAY, -1_800_000, ["récent"]), (None, -DAY, []), (-DAY, None, [])])
@pytest.mark.parametrize("is_all", [False, True])
def test_since_when(desk, talked, role_at, group_at, wanted, is_all):
    """Avec une liste, depuis la prise du rôle dans ce groupe ; avec true, tout."""
    sid, path = talked
    now = int(time.time() * 1000)
    line = [json.loads(typed(text)) | {"timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - ago))} for text, ago in (("ancien", 3600), ("récent", 60))]
    path.write_text("".join(json.dumps(one, separators=(",", ":")) + "\n" for one in line))
    desk.allow({"talkCopy": True if is_all else ["atelier"]})
    desk.roles({"essai dev": "atelier"}, **({"groupAt": now + group_at} if group_at else {}))
    desk.entry(sid, roleAt=now + role_at if role_at else None)

    async def go(yah):
        await yah.talks(sid)
        assert texts((await yah.until(lambda: yah.of(sid)))[0]) == (["ancien", "récent"] if is_all else wanted)
    live(desk, go)


def test_nothing_on_the_disk_nor_in_the_log(desk, talked, caplog):
    sid, path = talked
    path.write_text(typed("Parole-unique") + TOOLS)

    async def go(yah):
        await yah.talks(sid)
        await yah.until(lambda: yah.of(sid))
        assert SECRET not in json.dumps(yah.got)
        assert not [one for one in desk.home.rglob("*") if one.is_file() and "Parole-unique" in one.read_text(errors="replace")]
    live(desk, go)
    assert "Parole-unique" not in caplog.text

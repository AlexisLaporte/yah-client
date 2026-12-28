"""Le programme entier : ce qui part, et surtout ce qui ne part pas."""
import asyncio
import time

import pytest
from conftest import live

from yah_live import main, sign, tmux


@pytest.fixture
def reads(monkeypatch):
    """Les lectures de tmux, une date chacune."""
    done = []

    async def noted(*args):
        done.append(time.monotonic())
        return await tmux.shot(*args)
    monkeypatch.setattr(main, "shot", noted)
    return done


def test_shown_then_changed(desk, reads):
    sid = desk.open()

    async def go(yah):
        assert yah.path == "/machines/ici/screens/live?talks=1" and yah.headers["Authorization"] == "Bearer jeton-essai"
        await asyncio.sleep(0.4)
        assert not yah.got and not reads  # personne ne regarde : aucune capture
        await yah.watch(sid)
        first = await yah.until(lambda: yah.of(sid))
        assert (first[0]["cols"], first[0]["rows"], first[0]["cursor"], len(first[0]["lines"])) == (80, 24, [0, 0], 24)
        await asyncio.sleep(0.5)
        assert len(yah.got) == 1  # rien n'a changé : rien ne part
        desk.type(sid, "bonjour")
        last = await yah.until(lambda: [one for one in yah.of(sid) if one["lines"][0] == "bonjour"])
        assert last[0]["cursor"] == [7, 0]
        await yah.watch()
        await yah.until(lambda: not desk.noted())
        count, done = len(yah.got), len(reads)
        desk.type(sid, " encore")
        await asyncio.sleep(0.4)
        assert len(yah.got) == count and len(reads) == done
    live(desk, go)


def test_nothing_before_the_sign(desk):
    sid = desk.open()

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: desk.noted() == [sid])
        await asyncio.sleep(0.8)
        assert not yah.got
        seen = desk.base / f"yah/regardees-vues/{sid}"
        seen.write_text(str(int(time.time() * 1000) - 60_000))  # une réponse d'avant
        await asyncio.sleep(0.5)
        assert not yah.got
        seen.write_text(str(int(time.time() * 1000)))
        await yah.until(lambda: yah.of(sid))
        seen.unlink()  # le signe n'est plus là
        await asyncio.sleep(0.3)
        count = len(yah.got)
        desk.type(sid, "x")
        await asyncio.sleep(0.5)
        assert len(yah.got) == count
    live(desk, go, shows=False)


def test_sign_never_set(desk, monkeypatch):
    monkeypatch.setattr(sign, "FRESH_S", 1.0)
    sid = desk.open()
    desk.type(sid, "ne doit pas sortir")

    async def go(yah):
        await yah.watch(sid)
        await asyncio.sleep(0.6)
        assert not yah.got
        await yah.until(lambda: yah.got)
        await asyncio.sleep(0.4)
        assert [one for _, one in yah.got] == [{"sid": sid, "refused": "sign"}]
        (desk.base / f"yah/regardees-vues/{sid}").write_text(str(int(time.time() * 1000)))
        await yah.until(lambda: "lines" in yah.of(sid)[-1])  # posé enfin : l'écran part
    live(desk, go, shows=False)


def test_list_that_yah_stops_repeating(desk, reads, monkeypatch):
    monkeypatch.setattr(main, "WATCH_S", 0.8)
    sid = desk.open()

    async def go(yah):
        for _ in range(4):  # répétée : le direct continue, sans renvoyer l'image
            await yah.watch(sid)
            await asyncio.sleep(0.4)
        assert len(yah.got) == 1 and desk.noted() == [sid]
        await yah.until(lambda: not desk.noted(), 2)
        done = len(reads)
        desk.type(sid, "x")
        await asyncio.sleep(0.5)
        assert len(yah.got) == 1 and len(reads) == done
        await yah.watch(sid)
        await yah.until(lambda: yah.of(sid)[-1]["lines"][0] == "x")
    live(desk, go)


def test_note_that_fails(desk):
    sid = desk.open()
    folder = desk.base / "yah"

    async def go(yah):
        folder.chmod(0o500)
        try:
            await yah.watch(sid)
            await asyncio.sleep(0.8)
            assert not yah.got
        finally:
            folder.chmod(0o700)
    live(desk, go)


@pytest.mark.parametrize("change", ["rien", "liste", "forme", "droits", "groupe", "archive", "sans rôle"])
def test_setting_is_read_again(desk, change):
    desk.allow({"screenCopy": ["atelier"]})
    sid = desk.open()

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.of(sid))
        if change == "rien":
            desk.allow({})
        elif change == "liste":
            desk.allow({"screenCopy": ["jardin"]})
        elif change == "forme":
            desk.allow({"screenCopy": ["atelier", "*"]})
        elif change == "droits":
            desk.allow({"screenCopy": ["atelier"]}, 0o666)
        elif change == "groupe":
            desk.roles({"essai dev": "jardin"})
        elif change == "archive":
            desk.roles({"essai dev": "atelier"}, status="archived")
        else:
            desk.entry(sid, role=None)
        await yah.until(lambda: yah.of(sid)[-1] == {"sid": sid, "refused": "setting"}, 2)
        assert not desk.noted()
        count = len(yah.got)
        desk.type(sid, "secret")
        await asyncio.sleep(0.5)
        assert len(yah.got) == count
        desk.allow({"screenCopy": ["atelier"]})
        desk.roles({"essai dev": "atelier"})
        desk.entry(sid, role="essai dev")
        assert (await yah.until(lambda: yah.of(sid)[-1].get("lines"), 3))[0] == "secret"  # permise de nouveau, sans rien d'autre qui change
    live(desk, go)


def test_refusals(desk):
    ended, moved, other = desk.open(), desk.open(), desk.open()
    desk.entry(ended, closedAt=1)
    desk.entry(moved, term=None)
    desk.entry(other, pid=1)  # un processus qui n'est pas dans ce volet
    unknown = "00000000-0000-4000-8000-000000000000"

    async def go(yah):
        await yah.watch(ended, moved, other, unknown)
        await yah.until(lambda: len(yah.got) == 4)
        await asyncio.sleep(0.8)
        assert {one["sid"]: one["refused"] for _, one in yah.got} == {ended: "closed", moved: "terminal", other: "terminal", unknown: "closed"} and len(yah.got) == 4
    live(desk, go)


def test_mask_that_fails(desk, monkeypatch, caplog):
    sid = desk.open()
    desk.type(sid, "ne doit pas sortir")
    monkeypatch.setattr(main, "hide", lambda rows, cols: 1 / 0)

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.got)
        await asyncio.sleep(0.4)
        assert [one for _, one in yah.got] == [{"sid": sid, "refused": "mask"}]
    live(desk, go)
    assert "ne doit pas" not in caplog.text


def test_secret_never_leaves(desk):
    sid = desk.open()

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.got)
        desk.type(sid, "x" * 70 + " ghp_" + "Zq9" * 12)
        await yah.until(lambda: "•" in "".join(yah.of(sid)[-1]["lines"]))
        assert "Zq9Zq9" not in str([one["lines"] for _, one in yah.got])
    live(desk, go)


@pytest.mark.parametrize("order", ['{"watch": ["%0"]}', '{"watch": [], "keys": "x"}', '{"send": "x"}', "[]", "x", '{"watch": "a"}'])
def test_yah_says_only_watch(desk, order):
    sid = desk.open()

    async def go(yah):
        await yah.links[-1].send(order)
        await yah.links[-1].wait_closed()
        assert not yah.got
    live(desk, go)
    assert sid


def test_lost_then_back(desk, reads):
    sid = desk.open()

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.of(sid))
        await yah.links[-1].close()
        await yah.until(lambda: not desk.noted(), 1)
        count, done = len(yah.got), len(reads)
        await yah.until(lambda: yah.count == 2, 3)
        await asyncio.sleep(0.4)
        assert len(yah.got) == count and len(reads) == done  # la nouvelle connexion n'a encore rien demandé
        await yah.watch(sid)
        await yah.until(lambda: len(yah.got) > count)
    live(desk, go)


@pytest.mark.parametrize("lasted, seconds", [(0.2, 0.5), (60.0, 3)])
def test_renewed(desk, monkeypatch, lasted, seconds):
    """Fermée pour être renouvelée : reliée aussitôt ; si elle n'a pas duré, avec le délai d'une panne."""
    monkeypatch.setattr(main, "LASTED_S", lasted)
    sid = desk.open()

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.of(sid))
        await asyncio.sleep(0.3)
        start = time.monotonic()
        await yah.links[-1].close(4408, "à renouveler")
        await yah.until(lambda: yah.count == 2, seconds)
        assert (time.monotonic() - start < 0.5) == (lasted < 1)
        count = len(yah.got)
        await yah.watch(sid)
        await yah.until(lambda: len(yah.got) > count)
    live(desk, go)


def test_ten_a_second_and_the_last(desk):
    sid = desk.open("sh -c 'i=0; while [ $i -lt 3000 ]; do i=$((i+1)); printf \"\\r%s \" $i; sleep 0.005; done; printf fini; cat'")

    async def go(yah):
        await yah.watch(sid)
        await yah.until(lambda: yah.got)
        start, count = time.monotonic(), len(yah.got)
        await asyncio.sleep(2)
        assert 10 <= len(yah.got) - count <= 21, len(yah.got) - count
        assert time.monotonic() - start < 2.5
    live(desk, go)


def test_slow_network(desk):
    """Une image attend que la précédente soit arrivée : le réseau coupé une seconde, il n'en reste pas dix en route."""
    sid = desk.open()

    async def go(yah):
        link = yah.links[-1]
        await yah.watch(sid)
        await yah.until(lambda: yah.got)
        count = len(yah.got)
        link.transport.pause_reading()
        for i in range(10):
            desk.type(sid, str(i))
            await asyncio.sleep(0.1)
        link.transport.resume_reading()
        await yah.until(lambda: yah.of(sid)[-1]["lines"][0] == "0123456789")
        assert len(yah.got) - count <= 3
    live(desk, go)

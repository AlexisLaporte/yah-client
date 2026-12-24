"""Les cases, le masque et ce qui peut sortir."""
import importlib.util
import os
import re

import pytest

from yah_live import mask
from yah_live.screen import cells_of, rendered

SGR_ONLY = re.compile(r"(?:[^\x00-\x1f\x7f-\x9f]|\x1b\[[0-9;:]+m)*")
KEY = "ghp_" + "a1B2" * 9


def shown(lines: list[str], cols: int = 40) -> list[str]:
    rows = cells_of(lines)
    mask.hide(rows, cols)
    return rendered(rows)


def plain(lines: list[str]) -> str:
    return "\n".join(re.sub(r"\x1b\[[0-9;:]*m", "", one) for one in lines)


def test_colours_and_styles_stay():
    lines = ["\x1b[1;38;5;208mgras\x1b[0m puis \x1b[4:3;58:2::1:2:3msouligné", "suite\x1b[39m"]
    out = shown(lines)
    assert out[0] == "\x1b[0;1;38;5;208mgras\x1b[0m puis \x1b[0;4:3;58;2;1;2;3msouligné\x1b[0m"
    assert out[1] == "\x1b[0;4:3;58;2;1;2;3msuite\x1b[0m"  # chaque ligne se suffit


@pytest.mark.parametrize("line", ["\x1b]8;;https://exemple.fr\x1b\\lien\x1b]8;;\x1b\\", "\x1b]52;c;QUJD\x07x", "\x1b[2Jx", "a\x07b\x9bc", "\x1b[38;2;999;1;1mx",
                                  "\x1b[>4;2mx", "\x1bPq#0\x1b\\x", "\x1b", "\x1b[", "\x1b]sans fin", "\x0elqk\x0f", "\x1b[;;;mx", "\x1b[4:9mx"])
def test_only_style_codes_leave(line):
    for one in shown([line]):
        assert SGR_ONLY.fullmatch(one), repr(one)


def test_line_drawing():
    assert shown(["\x0elqk\x0f ok"]) == ["┌─┐ ok"]


def test_secret_split_by_colours():
    line = f"jeton \x1b[31m{KEY[:9]}\x1b[32m{KEY[9:]}\x1b[0m fin"
    out = shown([line], 80)
    assert KEY[4:] not in plain(out) and plain(out) == f"jeton {'•' * len(KEY)} fin"
    assert "\x1b[0;31m" in out[0] and "\x1b[0;32m" in out[0]


@pytest.mark.parametrize("before", [0, 5, 20, 35, 39])
def test_secret_split_by_the_edge(before):
    whole = "." * before + " " + KEY + " fin"
    out = plain(shown([whole[i:i + 40] for i in range(0, len(whole), 40)]))
    assert not re.search(r"a1B2", out) and out.replace("\n", "").endswith(" fin")


def test_secret_after_a_full_line():
    assert "a1B2" not in plain(shown(["x" * 40, KEY]))  # recollé, il n'aurait plus de début de mot


@pytest.mark.parametrize("text", ["password: hunter2hunter2", "postgres://moi:motdepasse9@hote/base", 'API_KEY="abcdefgh12345"', "Authorization: Bearer abcdefghijklmnop",
                                  "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl", "AKIAABCDEFGHIJKLMNOP", "Mot 漢字 token=漢字漢字漢字漢字漢"])
def test_known_forms(text):
    out = plain(shown([text], 80))
    assert "•" in out and out != text


def test_key_block_to_the_bottom():
    out = plain(shown(["avant", "-----BEGIN RSA PRIVATE KEY-----", "MIIabc", "suite", ""]))
    assert out.startswith("avant\n•") and "MII" not in out and "suite" not in out


def test_wide_cells_keep_their_place():
    rows = cells_of(["token=漢字漢字漢字漢字漢 fin"])
    mask.hide(rows, 80)
    assert sum(one.width for one in rows[0]) == 6 + 18 + 4 and "".join(one.char for one in rows[0]) == "token=" + "•" * 18 + " fin"


@pytest.mark.skipif("YAH_COPIES" not in os.environ, reason="YAH_COPIES : le chemin de yah/copies.py")
def test_same_forms_as_yah():
    spec = importlib.util.spec_from_file_location("copies", os.environ["YAH_COPIES"])
    theirs = importlib.util.module_from_spec(spec)
    import sys
    sys.modules["copies"] = theirs
    spec.loader.exec_module(theirs)
    assert (mask.SECRETS.pattern, mask.SECRETS.flags, mask.NAMED.pattern) == (theirs.SECRETS.pattern, theirs.SECRETS.flags, theirs.NAMED.pattern)

"""Les cases, le masque et ce qui peut sortir."""
import importlib.util
import os
import re
import time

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
    # Fini pile au bord, rien ne dit que le secret s'arrête là : le mot suivant part avec lui.
    assert not re.search(r"a1B2", out) and out.replace("\n", "").endswith(" •••" if before == 39 else " fin")


# De fausses clés, montées ici : aucune n'est écrite d'un trait.
FORMS = [head + "a1B2" * 9 for head in ("whsec_", "npm_", "GOCSPX-", "ya29.", "re_a1B2a1B2_")] + ["SG." + "a1B2" * 5 + "." + "a1B2" * 9]


@pytest.mark.parametrize("key", FORMS)
def test_key_alone_or_split_by_the_edge(key):
    assert plain(shown([key], 80)) == "•" * len(key)
    for before in range(40):
        whole = "." * before + " " + key + " fin"
        out = plain(shown([whole[i:i + 40] for i in range(0, len(whole), 40)]))
        assert "a1B2" not in out, before


@pytest.mark.parametrize("text", ["re_lire_le_fichier_de_configuration", "npm_config", "SG.fr", "le re_calcul_des_totaux"])
def test_short_or_plain_words_stay(text):
    assert plain(shown([text], 80)) == text


def test_secret_after_a_full_line():
    assert "a1B2" not in plain(shown(["x" * 40, KEY]))  # recollé, il n'aurait plus de début de mot


@pytest.mark.parametrize("text", ["password: hunter2hunter2", "postgres://moi:motdepasse9@hote/base", 'API_KEY="abcdefgh12345"', "Authorization: Bearer abcdefghijklmnop",
                                  "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl", "AKIAABCDEFGHIJKLMNOP", "SCW_SECRET_KEY=11111111-2222-3333-4444-555555555555",
                                  "aws_secret_access_key = exemple/exemple/exemple", '"client_secret": "abcdefgh12345678"', "Mot de passe : azertyuiop", "Mot 漢字 token=漢字漢字漢字漢字漢"])
def test_known_forms(text):
    out = plain(shown([text], 80))
    assert "•" in out and out != text


def test_key_block_to_the_bottom():
    out = plain(shown(["avant", "-----BEGIN RSA PRIVATE KEY-----", "MIIabc", "suite", ""]))
    assert out.startswith("avant\n•") and "MII" not in out and "suite" not in out


def test_value_alone_is_hidden():
    out = plain(shown(["DB_PASSWORD=p@ss@word1234 autre", "postgres://moi:court@hote/base", "redis://:motdepasse@hote"], 80))
    assert out == f"DB_PASSWORD={'•' * 13} autre\npostgres://moi:{'•' * 5}@hote/base\nredis://:{'•' * 10}@hote"


@pytest.mark.parametrize("text", ["Le token expire demain, pense au secret de la recette", "password: requis", "le mot de passe a changé", "http://localhost:5010/equipe"])
def test_ordinary_text_stays(text):
    assert plain(shown([text, "suite du texte"], 80)) == f"{text}\nsuite du texte"


def test_secret_wrapped_by_a_program():
    """Le premier mot de la ligne suivante part avec un secret qui touche la fin de la sienne, retrait et cadre compris."""
    assert plain(shown([f"  cle {KEY[:20]}", f"  {KEY[20:]} fin"], 80)) == f"  cle {'•' * 20}\n  {'•' * (len(KEY) - 20)} fin"
    assert "a1B2" not in plain(shown([f"│ {KEY[:20]} │", f"│ {'a1B2' * 5} │", "│ a1B2a1B2 fin       │"], 80))
    assert plain(shown([f"token={'a' * 12}", "un", "deux"], 80)).endswith("\n••\ndeux")
    assert plain(shown([f"token={'a' * 12} fin", "suite"], 80)).endswith(" fin\nsuite")


@pytest.mark.parametrize("cols", [500, 499])  # lignes pleines, ou coupées par un programme
@pytest.mark.parametrize("piece", ["secret_", "token-", "://a:", "://:", "eyJaaaaaaaa-", "-----BEGIN ", "api_key", "password ", "bearer ", "token=aaaaaaaa ", " ", "a", "re_aaaaaaaa_", "SG.", "SG.aaaaaaaaaaaaaaaa.", "ya29."])
def test_time_follows_the_size_alone(piece, cols):
    whole = (piece * (100_000 // len(piece) + 1))[:cols * 200]
    lines = [whole[i:i + cols] for i in range(0, len(whole), cols)]
    ends = [f"{'x' * 480} token=aaaaaaaa"] * 200  # un secret au bout de chaque ligne
    for screen in (lines, ends):
        start = time.monotonic()
        shown(screen, 500)
        assert time.monotonic() - start < 3


def test_hidden_text_is_blank():
    assert plain(shown(["vu \x1b[8mcaché 漢\x1b[28m vu"])) == "vu " + " " * 8 + " vu"


def test_wide_cells_keep_their_place():
    rows = cells_of(["token=漢字漢字漢字漢字漢 fin"])
    mask.hide(rows, 80)
    assert sum(one.width for one in rows[0]) == 6 + 18 + 4 and "".join(one.char for one in rows[0]) == "token=" + "•" * 18 + " fin"


@pytest.mark.skipif("YAH_MASK" not in os.environ, reason="YAH_MASK : le chemin de yah/mask.py")
def test_same_forms_as_yah():
    spec = importlib.util.spec_from_file_location("yah_mask", os.environ["YAH_MASK"])
    theirs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(theirs)
    assert (mask.SECRETS.pattern, mask.SECRETS.flags, mask.NAMED.pattern) == (theirs.SECRETS.pattern, theirs.SECRETS.flags, theirs.NAMED.pattern)

"""Le masque des secrets, sur l'écran entier, avant l'envoi.

Les mêmes formes que yah (yah/copies.py), qu'un essai compare. Un filet, pas une garantie : une valeur sans forme
propre, coupée par le bord de l'écran ou par la mise en page d'un programme, passe.
"""
import re

from .screen import Cell, is_full

SECRETS = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)"
    r"|\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?"
    r"|\b(?:sk-|sk_live_|rk_live_|yah_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abeprs]-|ops_|SCW|AKIA|AIza)[\w-]{12,}"
    r"|(?i:(?<=bearer )[\w.~+/=-]{12,})", re.DOTALL)
NAMED = re.compile(r"""(://[^\s:/@]+:|(?i:password|passwd|secret|token|api_?key)["']?\s*[=:]\s*["']?)[^\s"'@]{8,}""")
DOT = "•"


def _spans(whole: str) -> list[tuple[int, int]]:
    return [found.span() for found in SECRETS.finditer(whole)] + [(found.end(1), found.end()) for found in NAMED.finditer(whole)]


def hide(rows: list[list[Cell]], cols: int) -> None:
    """Remplace sur place chaque case d'un secret par un point, sans changer la mise en page. Le texte est cherché sans
    couleur, deux fois : les lignes pleines recollées à la suivante (un secret coupé par le bord s'y lit d'un trait),
    puis ligne à ligne (recollé à un mot qui le précède, un secret n'aurait plus son début)."""
    found: list[Cell] = []
    for is_joined in (True, False):
        text: list[str] = []
        places: list[Cell | None] = []
        for row in rows:
            text += [one.char for one in row]
            places += row
            if not (is_joined and is_full(row, cols)):
                text.append("\n")
                places.append(None)
        for start, end in _spans("".join(text)):
            found += [one for one in places[start:end] if one is not None]
    for one in found:
        if one.char != " ":
            one.char = DOT * one.width

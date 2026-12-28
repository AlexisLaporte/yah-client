"""Le masque des secrets, sur l'écran entier et sur chaque texte d'une conversation, avant l'envoi.

Les mêmes formes que yah (yah/mask.py), qu'un essai compare. Un filet, pas une garantie : une valeur sans forme ni
nom connus passe. L'écran est relu dix fois par seconde : le temps du masque suit la taille de l'écran, quel que soit
son texte.
"""
import re

from .screen import HIDDEN, Cell, is_full

# Ceux dont la forme se reconnaît.
SECRETS = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)"
    r"|\beyJ[\w-]{8,1000}\.[\w-]{8,}(?:\.[\w-]*)?"
    r"|\b(?:sk-|sk_live_|rk_live_|yah_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abeprs]-|ops_|whsec_|npm_|GOCSPX-|ya29\.|SCW|AKIA|AIza)[\w-]{12,}"
    r"|\bre_[A-Za-z0-9]{8}_[\w-]{12,}|\bSG\.[\w-]{16,}\.[\w-]{16,}"
    r"|(?i:(?<=bearer )[\w.~+/=-]{12,})", re.DOTALL)
# Ceux que seul leur nom trahit : le mot de passe d'une adresse, et la valeur d'un nom comme SCW_SECRET_KEY.
NAMED = re.compile(
    r"""(://[^\s:/@]*:)[^\s"'@]{4,200}(?=@)"""
    r"""|((?i:(?:passw(?:or)?d|mot de passe|secret|token|(?:api|access|private)[_-]?key)[\w-]{0,40})["']?\s*[=:]\s*["']?)[^\s"']{8,}""")
DOT = "•"
Place = tuple[int, int]  # la ligne, la case


def _spans(whole: str) -> list[tuple[int, int]]:
    return [found.span() for found in SECRETS.finditer(whole)] + [(found.end(found.lastindex), found.end()) for found in NAMED.finditer(whole)]


def hidden(text: str) -> str:
    """Le texte, chaque secret remplacé par huit points : ni sa valeur ni sa longueur."""
    out, last = [], 0
    for start, end in sorted(_spans(text)):
        if end > last:
            out += [text[last:max(last, start)], DOT * 8 if start >= last else ""]
            last = end
    return "".join(out) + text[last:]


def _is_margin(cell: Cell) -> bool:
    """Un blanc, ou le trait d'un cadre : ce qu'un programme met autour de son texte."""
    return cell.char.isspace() or "\u2500" <= cell.char <= "\u259f"


def _follow(rows: list[list[Cell]], ends: list[int], last: Place, seen: set[Place]) -> list[Place]:
    """Un secret qui touche la fin de sa ligne peut avoir été coupé là par un programme : le premier mot de la ligne
    suivante part avec lui, et ainsi de suite tant que ce mot va aussi loin que la ligne d'avant. ends : la dernière
    case écrite de chaque ligne ; seen : les fins déjà suivies."""
    out: list[Place] = []
    y, x = last
    while x >= ends[y] and y + 1 < len(rows) and (y, x) not in seen:
        seen.add((y, x))
        edge, y, row = x, y + 1, rows[y + 1]
        start = next((i for i, one in enumerate(row) if not _is_margin(one)), None)
        if start is None:
            break
        end = next((i for i in range(start, len(row)) if _is_margin(row[i])), len(row))
        out += [(y, i) for i in range(start, end)]
        x = end - 1
        if x < edge:
            break
    return out


def hide(rows: list[list[Cell]], cols: int) -> None:
    """Remplace sur place chaque case d'un secret par un point, et chaque case de texte caché par un blanc, sans changer
    la mise en page. Le texte est cherché sans couleur, deux fois : les lignes pleines recollées à la suivante (un secret
    coupé par le bord s'y lit d'un trait), puis ligne à ligne (recollé à un mot qui le précède, il n'aurait plus son
    début)."""
    found: set[Place] = set()
    seen: set[Place] = set()
    ends = [next((x for x in range(len(row) - 1, -1, -1) if not _is_margin(row[x])), -1) for row in rows]
    for is_joined in (True, False):
        text: list[str] = []
        places: list[Place | None] = []
        for y, row in enumerate(rows):
            text += [one.char for one in row]
            places += [(y, x) for x in range(len(row))]
            if not (is_joined and is_full(row, cols)):
                text.append("\n")
                places.append(None)
        for start, end in _spans("".join(text)):
            inside = [one for one in places[start:end] if one is not None]
            found.update(inside, _follow(rows, ends, inside[-1], seen) if inside else ())
    for y, x in found:
        if rows[y][x].char != " ":
            rows[y][x].char = DOT * rows[y][x].width
    for row in rows:
        for one in row:
            if HIDDEN in one.style.flags:
                one.char = " " * one.width

"""Un écran de tmux en cases (un caractère, son style), et le retour en lignes.

Ce qui part est écrit d'après les cases, jamais recopié : seuls des codes de couleur et de style (SGR) peuvent sortir,
et chaque ligne se suffit (elle part sans style et finit sans style).
"""
import re
import unicodedata
from dataclasses import dataclass, replace

# Les séquences que capture-pane -e écrit : SGR, liens (OSC 8), et toute autre, retirée.
SEQUENCE = re.compile(r"\x1b\[([0-9;:]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_].*?(?:\x07|\x1b\\|\Z)|\x1b[ -/]*[0-~]|\x1b")
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
# Entre SO et SI, tmux donne le tracé de cadres du VT100.
LINES = str.maketrans("`afgjklmnopqrstuvwxyz{|}~", "◆▒°±┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·")
HIDDEN = 8  # le style du texte caché
ON = {1: "bold", 2: "dim", 3: "italic", 5: "blink", 7: "reverse", 8: "hidden", 9: "strike", 53: "overline"}
OFF = {22: ("bold", "dim"), 23: ("italic",), 25: ("blink",), 27: ("reverse",), 28: ("hidden",), 29: ("strike",), 55: ("overline",)}


@dataclass(frozen=True)
class Style:
    flags: frozenset[int] = frozenset()
    underline: int = 0  # 0 sans, 1 simple, 2 double, 3 ondulé, 4 pointillé, 5 tirets
    fg: str = ""
    bg: str = ""
    line: str = ""  # la couleur du souligné

    def code(self) -> str:
        parts = ["0", *(str(one) for one in sorted(self.flags))]
        if self.underline:
            parts.append("4" if self.underline == 1 else f"4:{self.underline}")
        return f"\x1b[{';'.join([*parts, *(one for one in (self.fg, self.bg, self.line) if one)])}m"


PLAIN = Style()


@dataclass(slots=True)
class Cell:
    char: str
    style: Style
    width: int


def width_of(char: str) -> int:
    if unicodedata.combining(char) or unicodedata.category(char) in ("Mn", "Me", "Cf"):
        return 0
    return 2 if unicodedata.east_asian_width(char) in ("W", "F") else 1


def _color(base: int, args: list[int]) -> str:
    """« 38;5;n » ou « 38;2;r;v;b », ou rien si elle ne se lit pas."""
    if args[:1] == [5] and len(args) == 2 and args[1] < 256:
        return f"{base};5;{args[1]}"
    if args[:1] == [2] and len(args) == 4 and max(args[1:]) < 256:
        return f"{base};2;{args[1]};{args[2]};{args[3]}"
    return ""


def styled(style: Style, params: str) -> Style:
    fields = params.split(";") if params else ["0"]
    i = 0
    while i < len(fields):
        parts = [int(one) if one else 0 for one in fields[i].split(":")]
        code, args = parts[0], parts[1:]
        i += 1
        if code in (38, 48, 58):
            if args:  # 38:5:n, 38:2:r:v:b ou 38:2::r:v:b
                args = [args[0], *args[-3:]] if args[0] == 2 else args
            else:
                size = {"5": 2, "2": 4}.get(fields[i] if i < len(fields) else "", 0)
                args = [int(one) if one.isdigit() else 0 for one in fields[i:i + size]]
                i += size
            style = replace(style, **{{38: "fg", 48: "bg", 58: "line"}[code]: _color(code, args)})
        elif code == 0:
            style = PLAIN
        elif code == 4:
            style = replace(style, underline=min(args[0], 5) if args else 1)
        elif code == 21:
            style = replace(style, underline=2)
        elif code == 24:
            style = replace(style, underline=0)
        elif code in ON:
            style = replace(style, flags=style.flags | {code})
        elif code in OFF:
            off = {flag for flag, name in ON.items() if name in OFF[code]}
            style = replace(style, flags=style.flags - off)
        elif 30 <= code <= 37 or 90 <= code <= 97:
            style = replace(style, fg=str(code))
        elif 40 <= code <= 47 or 100 <= code <= 107:
            style = replace(style, bg=str(code))
        elif code in (39, 49, 59):
            style = replace(style, **{{39: "fg", 49: "bg", 59: "line"}[code]: ""})
    return style


def cells_of(lines: list[str]) -> list[list[Cell]]:
    """Les cases de chaque ligne ; le style court d'une ligne à la suivante, comme tmux l'écrit."""
    rows, style = [], PLAIN
    for line in lines:
        row: list[Cell] = []
        at, is_drawing = 0, False
        while at < len(line):
            char = line[at]
            if char == "\x1b":
                found = SEQUENCE.match(line, at)
                if found.group(1) is not None:
                    style = styled(style, found.group(1))
                at = found.end()
                continue
            at += 1
            if char in "\x0e\x0f":
                is_drawing = char == "\x0e"
            elif not CONTROL.match(char):
                row.append(Cell(char.translate(LINES) if is_drawing else char, style, width_of(char)))
        rows.append(row)
    return rows


def is_full(row: list[Cell], cols: int) -> bool:
    """La ligne va jusqu'au bord : la suivante peut en être la suite. Une case large peut laisser la dernière vide."""
    used = sum(one.width for one in row)
    return used >= cols or (used == cols - 1 and cols > 1)


def rendered(rows: list[list[Cell]]) -> list[str]:
    out = []
    for row in rows:
        text, last = [], PLAIN
        for one in row:
            if one.style != last:
                text.append(one.style.code())
                last = one.style
            text.append(one.char)
        out.append("".join(text) + ("\x1b[0m" if last != PLAIN else ""))
    return out

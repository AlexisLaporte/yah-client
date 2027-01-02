"""Les bancs du mod. Ils demandent un dossier du serveur yah, dont ils prennent les fixtures ; depuis ce dossier :

    BENCH=<ce dossier> PYTHONPATH=tests:$BENCH uv run python -m pytest -p conftest -q --rootdir . $BENCH/test_bench.py

Chaque essai a son dossier personnel vide, sa copie du mod et sa base.
"""
import contextlib
import importlib
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

import psycopg
import pytest
import uvicorn
from conftest import Machine, actor, make_app, pg_bin, seat, text
from fastapi.testclient import TestClient
from yah.app import create_app
from yah.auth import new_token, token_digest
from yah.entry import ByPassword, new_hash

HERE = Path(__file__).resolve().parent
ROLES = ("essai dev", "essai ops", "essai nuit", "essai règles", "essai calculs", "essai pages", "essai doc")


def run(name: str, tmp_path: Path, **env: str) -> None:
    home, mod = tmp_path / "maison", tmp_path / "mod"
    home.mkdir()
    shutil.copytree(HERE.parent, mod, ignore=shutil.ignore_patterns(".git", ".venv", "node_modules", "types", "bench"))
    # Un substitut de « claude-code » : hors d'une session, le mod n'a pas le vrai.
    shutil.copytree(HERE / "claude-code", mod / "node_modules" / "claude-code")
    done = subprocess.run(["npx", "-y", "tsx", str(HERE / name)], capture_output=True, text=True, timeout=120,
                          env={**os.environ, **env, "BENCH_HOME": str(home), "BENCH_MOD": str(mod)}, cwd=home)
    print(done.stdout[-30000:], done.stderr[-6000:])
    assert done.returncode == 0


def test_classement(tmp_path):
    run("classement.mts", tmp_path)


def test_renommage(tmp_path):
    run("renommage.mts", tmp_path)


def test_depart(tmp_path):
    run("depart.mts", tmp_path)


def test_reveil_rate(tmp_path):
    run("reveil-rate.mts", tmp_path)


def test_fermeture(tmp_path):
    run("fermeture.mts", tmp_path)


def test_ouvrir(tmp_path):
    run("ouvrir.mts", tmp_path)


def test_attente(tmp_path):
    run("attente.mts", tmp_path)


def test_organisations(tmp_path):
    run("organisations.mts", tmp_path)


def test_seule(tmp_path):
    run("seule.mts", tmp_path)


def test_masque(tmp_path):
    run("masque.mts", tmp_path)


def test_file(tmp_path):
    run("file.mts", tmp_path)


def test_infos(tmp_path):
    run("infos.mts", tmp_path)


def test_tenue(tmp_path):
    run("tenue.mts", tmp_path)


def test_direct(tmp_path):
    run("direct.mts", tmp_path)


def test_dossiers(tmp_path):
    run("dossiers.mts", tmp_path)


def test_reglages(tmp_path):
    run("reglages.mts", tmp_path)


def test_rappel(tmp_path):
    run("rappel.mts", tmp_path)


def test_outils(app_database, machines, tmp_path):
    here, other = machines.values()
    seat(here, "essai", "essai dev", "essai cto")
    run_with_yah("outils.mts", app_database, machines, tmp_path)


@pytest.mark.skipif(importlib.util.find_spec("yah.departures") is None, reason="ce yah ne sait ni renommer ni dater un départ")


def test_suivi(app_database, machines, tmp_path):
    here, _ = machines.values()
    seat(here, "essai", *ROLES)
    assert actor(here, "essai ops", manager="essai dev").status_code == 200
    for role in ("chief alpha", *ROLES):
        assert text(here, f"/actors/{role.replace(' ', '%20')}/card", f"# {role}\nRôle : tu tiens {role}.\n").status_code == 200
    run_with_yah("suivi.mts", app_database, machines, tmp_path)


@pytest.mark.skipif(importlib.util.find_spec("yah.teams") is None, reason="ce yah ne connaît pas les équipes")
def test_equipes(app_database, machines, tmp_path):
    here, _ = machines.values()
    briefs = {"serre": "# serre\n\nLe brief de la serre.\n",
              "jardin": "# jardin\n\nLe brief du jardin.\n\n## serre semis\nSemer au jardin après mai.\n\n## jardin outils\nPour les outils seulement.\n"}
    seats = {"serre": ("serre cto", "serre semis", "serre eau"), "jardin": ("jardin cto", "jardin outils")}
    for group, roles in seats.items():
        seat(here, group, *roles, boss=roles[0])
        assert text(here, f"/projects/{group}/brief", briefs[group]).status_code == 200
        for role in roles:
            assert text(here, f"/actors/{role.replace(' ', '%20')}/card", f"# {role}\nRôle : tu tiens {role}.\n").status_code == 200
    seat(here, "serre", "serre tuyaux", boss="serre eau")
    assert text(here, "/actors/serre%20tuyaux/card", "# serre tuyaux\nRôle : tu tiens serre tuyaux.\n").status_code == 200
    run_with_yah("equipes.mts", app_database, machines, tmp_path)


@contextmanager
def asking(app_database, tmp_path, asks):
    """Pose à yah, à la place d'une page ou d'un chef, la demande que le banc écrit dans « a-demander »."""
    from fastapi import HTTPException
    from psycopg.rows import dict_row

    done = threading.Event()

    def answer():
        asked, said = tmp_path / "maison" / "a-demander", tmp_path / "maison" / "reponse"
        while not done.wait(0.02):
            if not asked.exists() or not (role := asked.read_text()):
                continue
            asked.unlink()
            with psycopg.connect(app_database, row_factory=dict_row) as conn:
                try:
                    asks(conn, role)
                    told = "ok"
                except HTTPException as refused:
                    told = refused.detail
            (tmp_path / "reponse").write_text(told)
            (tmp_path / "reponse").rename(said)

    thread = threading.Thread(target=answer, daemon=True)
    thread.start()
    try:
        yield
    finally:
        done.set()
        thread.join()


@pytest.mark.skipif(importlib.util.find_spec("yah.openings") is None, reason="ce yah n'ouvre rien à la demande")
def test_ouvrir_reel(app_database, machines, tmp_path):
    from yah import openings

    here, _ = machines.values()
    seat(here, "essai", *ROLES)
    with asking(app_database, tmp_path, lambda conn, role: openings.ask(conn, role, "camille")):
        run_with_yah("ouvrir-reel.mts", app_database, machines, tmp_path)


def test_fermer(tmp_path):
    run("fermer.mts", tmp_path)


@pytest.mark.skipif(importlib.util.find_spec("yah.closings") is None, reason="ce yah ne ferme rien à la demande")
def test_fermer_reel(app_database, machines, tmp_path):
    from yah import closings
    from yah.moves import Speaker

    here, _ = machines.values()
    seat(here, "essai", *ROLES)
    chief = Speaker(key="chief alpha", channel="session", machine=here.name, session=None)
    with asking(app_database, tmp_path, lambda conn, role: closings.ask(conn, chief, role)):
        run_with_yah("fermer-reel.mts", app_database, machines, tmp_path)


def run_with_yah(name, app_database, machines, tmp_path):
    here, other = machines.values()
    with served(app_database) as url:
        run(name, tmp_path, YAH_URL=url, MACHINE_HERE=here.name, TOKEN_HERE=here.token,
            MACHINE_OTHER=other.name, TOKEN_OTHER=other.token)


@contextmanager
def served(app_database, **options):
    """yah sur une base, à une adresse de ce poste, le temps d'un banc."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    app = create_app(app_database, entry=ByPassword("Camille", new_hash("mot de passe d'essai")), **options)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=server.run, daemon=True).start()
    while not server.started:
        time.sleep(0.05)
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True


def knows_organisation() -> bool:
    if importlib.util.find_spec("yah.space") is None:
        return False
    return "id" in importlib.import_module("yah.space").Space.__dataclass_fields__


@pytest.mark.skipif(not knows_organisation(), reason="ce yah ne rend pas l'identifiant de son organisation")
def test_connexions(server, tmp_path):
    """Deux organisations : deux bases, deux serveurs, les mêmes noms de rôle et les mêmes numéros de demande."""
    from yah.space import Space

    env = {}
    with contextlib.ExitStack() as open_until_end:
        for place, name in (("ONE", "atelier"), ("TWO", "jardin")):
            base = f"b_{uuid.uuid4().hex[:12]}"
            with psycopg.connect(server["admin"], autocommit=True) as conn:
                conn.execute(f"CREATE DATABASE {base} TEMPLATE yah_template OWNER yah_owner")
            ident, token = str(uuid.uuid4()), new_token()
            owner = f"postgresql://yah_owner@/{base}?host={server['sock']}"
            with psycopg.connect(owner) as conn:
                # Copiées du même modèle, les deux bases ont le même identifiant.
                conn.execute("UPDATE identity SET id = %s", (ident,))
                conn.execute("INSERT INTO machines (name, token_sha256) VALUES (%s, %s)", (f"poste-{name}", token_digest(token)))
            address = f"postgresql://yah_app@/{base}?host={server['sock']}"
            client = open_until_end.enter_context(TestClient(make_app(address)))
            here = Machine(client, f"poste-{name}", token)
            seat(here, "essai", "essai dev", "essai ops")
            for role in ("chief alpha", "essai dev", "essai ops"):
                assert text(here, f"/actors/{role.replace(' ', '%20')}/card", f"# {role}\nRôle : tu tiens {role}, au {name}.\n").status_code == 200
            url = open_until_end.enter_context(served(address, space=Space(name=name)))
            env |= {f"URL_{place}": url, f"BASE_{place}": owner, f"ORG_{place}": ident, f"MACHINE_{place}": here.name, f"TOKEN_{place}": token}
        run("connexions.mts", tmp_path, PSQL=pg_bin("psql"), **env)


def test_ecriture(tmp_path):
    run("ecriture.mts", tmp_path)


def test_conversation(tmp_path):
    run("conversation.mts", tmp_path)


def test_changement(tmp_path):
    run("changement.mts", tmp_path)


def test_kitty(tmp_path):
    """Près d'une session d'un centre, l'adaptateur kitty ouvre hors de vue, sous un nom que le centre connaît ; ailleurs, un
    onglet comme avant. kitty est factice : il rend « ls » et note le reste."""
    fake = tmp_path / "kitty"
    fake.write_text(f"""#!/usr/bin/env python3
import json, sys
args = sys.argv[4:]
if args[0] == "ls":
    print(open({str(tmp_path / "ls.json")!r}).read())
else:
    with open({str(tmp_path / "calls.jsonl")!r}, "a") as out: out.write(json.dumps(args) + "\\n")
    print(70)
""")
    fake.chmod(0o755)

    def opened(*windows, count=1):
        (tmp_path / "ls.json").write_text(json.dumps([{"id": 1, "tabs": [{"id": 1, "windows": [{"id": i, "user_vars": one} for i, one in enumerate(windows, 1)]}]}]))
        calls = tmp_path / "calls.jsonl"
        calls.unlink(missing_ok=True)
        tabs = [{"cwd": str(tmp_path), "command": "true", "name": "essai dev"}] * count
        done = subprocess.run([str(HERE.parent / "terminals" / "kitty"), "open"], input=json.dumps({"near": {"listen": "unix:x", "win": 2}, "title": None, "tabs": tabs}),
                              text=True, capture_output=True, env={**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}"})
        assert done.returncode == 0, done.stderr
        return [json.loads(line) for line in calls.read_text().splitlines()], done.stdout

    calls, said = opened({}, {})
    assert len(calls) == 1 and "--type=tab" in calls[0] and "--keep-focus" not in calls[0] and not said
    calls, said = opened({"centre": "liste"}, {"centre_session": "essai dev (kitty)"}, count=2)
    assert len(calls) == 4 and all("--keep-focus" in one for one in calls) and "hors de vue" in said
    assert [one[-2:] for one in calls[::2]] == [["sleep", "infinity"]] * 2 and all("window_id:2" in one for one in calls[::2])
    assert [next(x for x in one if x.startswith("centre_session=")) for one in calls[1::2]] == ["centre_session=essai dev (kitty) 2", "centre_session=essai dev (kitty) 3"]
    assert all("window_id:70" in one for one in calls[1::2])


def test_kitty_sans_voisine(tmp_path):
    """Aucune fenêtre à rejoindre : un centre ouvert reçoit la session, d'abord celui qui suit son projet ; sinon une fenêtre à elle.
    kitty et systemd-run sont factices ; une instance fermée ne répond pas."""
    calls, runtime = tmp_path / "calls.jsonl", tmp_path / "run"
    runtime.mkdir()
    for name, body in (("kitty", """
to, args = sys.argv[3], sys.argv[4:]
at = to.removeprefix("unix:") + ".json"
if not os.path.exists(at): sys.exit("fermée")
if args[0] == "ls": print(open(at).read())
else:
    open(CALLS, "a").write(json.dumps([to.rsplit("/", 1)[1], *args]) + "\\n"); print(70)
"""), ("systemd-run", 'open(CALLS, "a").write(json.dumps(["fenêtre"]) + "\\n")')):
        fake = tmp_path / name
        fake.write_text(f"#!/usr/bin/env python3\nimport json, os, sys\nCALLS = {str(calls)!r}\n{body}")
        fake.chmod(0o755)

    def kitty(name, *windows):
        (runtime / name).touch()
        (runtime / f"{name}.json").write_text(json.dumps([{"id": 1, "tabs": [{"id": 1, "windows": [{"id": i, **one} for i, one in enumerate(windows, 1)]}]}]))

    def center(name, ident, everything, *projects):
        kitty(name, {"user_vars": {"centre": "liste"}, "cmdline": ["python3", "/x/bin/vps-centre-liste", ident]})
        (runtime / f"vps-centre-{ident}.choix.json").write_text(json.dumps({"vue": {"tout": everything, "projets": projects}}))

    def opened(group, own=None):
        calls.unlink(missing_ok=True)
        env = {k: v for k, v in os.environ.items() if not k.startswith("KITTY")} | {"PATH": f"{tmp_path}:{os.environ['PATH']}", "HOME": str(tmp_path), "XDG_RUNTIME_DIR": str(runtime)}
        done = subprocess.run([str(HERE.parent / "terminals" / "kitty"), "open"], text=True, capture_output=True, env=env | ({"KITTY_LISTEN_ON": f"unix:{runtime}/{own}"} if own else {}),
                              input=json.dumps({"near": None, "title": group, "tabs": [{"cwd": str(tmp_path), "command": "true", "name": "essai dev"}]}))
        assert done.returncode == 0, done.stderr
        return [json.loads(line)[0] for line in calls.read_text().splitlines()], done.stdout

    (runtime / "kitty-1").touch()  # une instance fermée
    kitty("kitty-2", {"user_vars": {}})
    assert opened("serre") == (["fenêtre"], "")
    center("kitty-3", "33", False, "jardin")
    where, said = opened("serre")
    assert where == ["kitty-3"] * 2 and "hors de vue" in said
    center("kitty-4", "44", True)
    assert opened("serre")[0] == ["kitty-4"] * 2
    center("kitty-5", "55", False, "serre")
    assert opened("serre")[0] == ["kitty-5"] * 2 and opened("jardin")[0] == ["kitty-3"] * 2
    center("kitty-6", "66", True)
    assert opened("ailleurs", own="kitty-6")[0] == ["kitty-6"] * 2
    assert opened(None)[0] == ["kitty-4"] * 2
    (runtime / "vps-centre-44.choix.json").write_text("illisible")
    assert opened(None)[0] == ["kitty-6"] * 2

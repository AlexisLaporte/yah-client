"""Ce que la machine permet : le réglage, son fichier, le groupe où yah range le rôle."""
import pytest

from yah_live.permit import Permit

G = ["atelier"]


def look(desk, sid):
    found = Permit(desk.home).look(sid)
    return found if isinstance(found, str) else "permise"


@pytest.mark.parametrize("name,setting,groups,more,role,expected", [
    ("son groupe", G, {"essai dev": "atelier"}, {}, "essai dev", "permise"),
    ("un autre groupe", G, {"essai dev": "jardin"}, {}, "essai dev", "setting"),
    ("liste vide", [], {"essai dev": "atelier"}, {}, "essai dev", "setting"),
    ("absent", None, {"essai dev": "atelier"}, {}, "essai dev", "setting"),
    ("true", True, {"essai dev": "jardin"}, {}, "essai dev", "permise"),
    ("true, sans rôle", True, {}, {}, None, "permise"),
    ("« true » en texte", "true", {"essai dev": "atelier"}, {}, "essai dev", "setting"),
    ("1", 1, {"essai dev": "atelier"}, {}, "essai dev", "setting"),
    ("autre chose dans la liste", ["atelier", 3], {"essai dev": "atelier"}, {}, "essai dev", "setting"),
    ("rôle transverse", G, {"essai dev": None}, {}, "essai dev", "setting"),
    ("« _ » n'ouvre pas les transverses", ["_"], {"essai dev": None}, {}, "essai dev", "setting"),
    ("sans rôle", G, {"essai dev": "atelier"}, {}, None, "setting"),
    ("rôle inconnu", G, {"essai ops": "atelier"}, {}, "essai dev", "setting"),
    ("rôle archivé", G, {"essai dev": "atelier"}, {"status": "archived"}, "essai dev", "setting"),
    ("rôle renommé", G, {"essai nuit": "atelier"}, {"formerNames": ["essai dev"]}, "Essai dev", "permise"),
], ids=lambda one: one if isinstance(one, str) else "")
def test_groups(desk, name, setting, groups, more, role, expected):
    desk.allow({"screenCopy": setting})
    desk.roles(groups, **more)
    assert look(desk, desk.open(role=role)) == expected


@pytest.mark.parametrize("name", ["écrit par d'autres", "illisible", "pas un objet", "dossier", "pas de relève"])
def test_files(desk, name):
    sid = desk.open()
    desk.allow({"screenCopy": G})
    assert look(desk, sid) == "permise"
    path = desk.home / ".config/yah/local.json"
    if name == "écrit par d'autres":
        path.chmod(0o620)
    elif name == "illisible":
        path.write_text("{")
    elif name == "pas un objet":
        path.write_text("[true]")
    elif name == "dossier":
        path.unlink()
        path.mkdir()
    else:
        (desk.base / "yah/releve.json").unlink()
    assert look(desk, sid) == "setting"


def test_declared_group_does_not_count(desk):
    desk.allow({"screenCopy": G})
    desk.roles({"essai dev": "jardin"})
    sid = desk.open()
    desk.entry(sid, group="atelier")
    assert look(desk, sid) == "setting"


@pytest.mark.parametrize("change", [{"at": 0}, {"at": "x"}, {"closedAt": 1}, {"pid": None}, {"pid": 2**22 + 1}])
def test_closed(desk, change):
    sid = desk.open()
    desk.entry(sid, **change)
    assert look(desk, sid) == "closed"


@pytest.mark.parametrize("term", [None, "x", {}, {"place": "x"}, {"place": {"listen": "unix:x", "win": 1}}])
def test_not_tmux(desk, term):
    sid = desk.open()
    desk.entry(sid, term=term)
    assert look(desk, sid) == "terminal"


ONE, TWO = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"


@pytest.mark.parametrize("setting", [G, True], ids=["groupes", "true"])
@pytest.mark.parametrize("shared", ["", "fichier", "dossier"])
@pytest.mark.parametrize("ours,its,alone,both", [
    (ONE, {"orgId": ONE}, "permise", "permise"),
    (ONE, {"orgId": TWO}, "setting", "setting"),
    # Pas encore choisie.
    (ONE, {"orgId": ""}, "setting", "setting"),
    (None, {"orgId": ""}, "setting", "setting"),
    # Une seule connexion, et un yah ou un mod plus ancien : comme avant.
    (ONE, {}, "permise", "setting"),
    (None, {"orgId": ONE}, "permise", "setting"),
    (None, {}, "permise", "setting"),
])
def test_organisation(desk, setting, shared, ours, its, alone, both):
    desk.allow({"screenCopy": setting, "talkCopy": setting})
    desk.organisation(ours)
    if shared == "fichier":
        (desk.home / ".config/yah/client-2.json").write_text("{}")
    elif shared == "dossier":
        (desk.base / f"yah/organisations/{TWO}").mkdir(parents=True)
    sid = desk.open()
    desk.entry(sid, **its)
    expected = both if shared else alone
    assert look(desk, sid) == expected
    assert (Permit(desk.home).hear(sid) == "setting") == (expected == "setting")


def test_organisation_of_another_source(desk):
    """Des réglages gardés d'un autre yah ne disent pas l'organisation de la relève."""
    desk.allow({"screenCopy": True})
    desk.organisation(ONE, source="deux")
    (desk.home / ".config/yah/client-2.json").write_text("{}")
    sid = desk.open()
    desk.entry(sid, orgId=ONE)
    assert look(desk, sid) == "setting"

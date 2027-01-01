"""installer.sh avec de faux `uv`, `systemctl` et `getent` : rien n'est installé sur la machine."""
import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "installer.sh"


@pytest.fixture
def machine(tmp_path):
    bin_, home = tmp_path / "bin", tmp_path / "home"
    bin_.mkdir(), home.mkdir()
    calls = tmp_path / "calls"

    def fake(name, body):
        (bin_ / name).write_text(f"#!/bin/sh\n{body}\n")
        (bin_ / name).chmod(0o755)

    fake("getent", f'echo "x:x:1:1::{home}:/bin/sh"')
    fake("uv", f'echo "uv $2" >> {calls}')
    fake("systemctl", f'echo "$2 $3" >> {calls}; case $2 in is-enabled|is-failed) exit 1;; esac')

    def run(version, as_home=home):
        calls.write_text("")
        env = {"PATH": f"{bin_}:{os.environ['PATH']}", "HOME": str(as_home)}
        subprocess.run([str(SCRIPT), version, str(tmp_path / "note")], env=env, check=True)
        return calls.read_text().splitlines()

    run.unit = home / ".config/systemd/user/yah-live.service"
    run.note = tmp_path / "note"
    return run


def redo(machine):
    """La note d'une version dont le code différait."""
    machine.note.write_text("1.0.0 autre\n")


def test_first_install_enables(machine):
    assert machine("1.0.0") == ["uv install", "daemon-reload ", "enable --now"]
    assert machine.unit.is_file()


def test_update_restarts_only_what_runs(machine):
    machine("1.0.0")
    redo(machine)
    assert machine("1.0.1")[-1] == "try-restart yah-live"


def test_same_code_or_older_version_changes_nothing(machine):
    machine("1.0.0")
    assert machine("1.0.1") == []
    assert machine.note.read_text().startswith("1.0.1 ")
    redo(machine)
    assert machine("0.9.9") == []


def test_removed_unit_stays_removed(machine):
    machine("1.0.0")
    machine.unit.unlink()
    redo(machine)
    assert machine("1.0.1") == []
    assert not machine.unit.exists()


def test_masked_unit_stays_masked(machine):
    machine.unit.parent.mkdir(parents=True)
    machine.unit.symlink_to("/dev/null")
    assert machine("1.0.0") == []


def test_another_home_touches_nothing(machine, tmp_path):
    assert machine("1.0.0", as_home=tmp_path) == []
    assert not machine.note.exists()

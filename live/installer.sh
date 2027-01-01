#!/bin/sh
# Installe ou met à jour yah-live depuis ce dossier, avec le mod. Appelé par la session qui tient le bail de la machine.
#   installer.sh <version du mod> <note>
# La note dit la version du mod et l'empreinte de live/ déjà posées. Jamais de retour à une version plus ancienne.
# Ce qui a été coupé à la main le reste : un service arrêté n'est pas redémarré, une unité retirée ou masquée n'est
# pas reposée.
set -eu
version=$1 note=$2
here=$(cd "$(dirname "$0")" && pwd)

# Seulement pour le vrai dossier personnel de l'utilisateur : un essai qui en prend un autre ne touche pas la machine.
[ "$HOME" = "$(getent passwd "$(id -u)" | cut -d: -f6)" ] || exit 0

unit=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/yah-live.service
done_version='' done_code=''
if [ -f "$note" ]; then read -r done_version done_code < "$note" || true; fi
if [ -n "$done_version" ] && [ "$(printf '%s\n%s\n' "$done_version" "$version" | sort -V | tail -n 1)" = "$done_version" ]; then
  exit 0
fi
code=$(cd "$here" && cat pyproject.toml yah-live.service yah_live/*.py | sha256sum | cut -d ' ' -f 1)

removed=''
if [ -L "$unit" ] || { [ -n "$done_version" ] && [ ! -e "$unit" ]; }; then removed=1; fi

if [ "$code" != "$done_code" ] && [ -z "$removed" ]; then
  uv tool install --quiet --force --reinstall "$here"
  is_new=''
  [ -e "$unit" ] || is_new=1
  mkdir -p "$(dirname "$unit")"
  cp "$here/yah-live.service" "$unit"
  systemctl --user daemon-reload
  if [ -n "$is_new" ]; then
    systemctl --user enable --now yah-live
  elif systemctl --user is-enabled --quiet yah-live && systemctl --user is-failed --quiet yah-live; then
    systemctl --user restart yah-live
  else
    systemctl --user try-restart yah-live
  fi
fi
printf '%s %s\n' "$version" "$code" > "$note"

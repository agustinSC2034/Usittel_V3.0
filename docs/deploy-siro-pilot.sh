#!/bin/bash
set -eu
umask 077
export MI_USITTEL_CONFIG=/home4/usittel/mi-usittel-private/config.php
export MI_USITTEL_RUNTIME=/home4/usittel/mi-usittel-private/runtime
dest=/home4/usittel/public_html
base=61565faaf5516deada5783715f8957b146be47d9
cd "$(dirname "$0")/.."
files=$(git diff --name-only "$base" HEAD -- autogestion | grep -v '^autogestion/tests/')
test -n "$files"
for f in $files; do
  case "$f" in *.js|*.css|*.php|autogestion/index.html) ;; *) exit 2 ;; esac
  test -f "$f"
  if test -f "$dest/$f"; then
    if cmp -s "$f" "$dest/$f"; then continue; fi
    if git cat-file -e "df765c0:$f" 2>/dev/null && test "$(git hash-object "$dest/$f")" = "$(git rev-parse "df765c0:$f")"; then continue; fi
    if git cat-file -e "6a1353e:$f" 2>/dev/null && test "$(git hash-object "$dest/$f")" = "$(git rev-parse "6a1353e:$f")"; then continue; fi
    expected=$(git rev-parse "$base:$f") || exit 3
    if test "$(git hash-object "$dest/$f")" != "$expected"; then echo "Revisar archivo publicado: $f"; exit 3; fi
  elif git cat-file -e "$base:$f" 2>/dev/null; then echo "Falta archivo publicado: $f"; exit 3
  fi
done
/opt/cpanel/ea-php82/root/usr/bin/php docs/provision-siro-pilot.php
stage=$(mktemp -d "$MI_USITTEL_RUNTIME/siro-release.XXXXXXXX")
# Install dependencies before exposing routes or the billing navigation.
ordered=$(printf '%s\n' $files | grep -vE '^autogestion/(js/(app|views)\.js|index\.html|server/(Api|router|Core)\.php)$')
for f in $ordered autogestion/server/Api.php autogestion/server/router.php autogestion/server/Core.php autogestion/js/views.js autogestion/js/app.js autogestion/index.html; do
  mkdir -p "$stage/new/$(dirname "$f")" "$stage/previous/$(dirname "$f")"
  if test -f "$dest/$f"; then cp -p "$dest/$f" "$stage/previous/$f"; fi
  install -m 0644 "$f" "$stage/new/$f"
done
for f in $ordered autogestion/server/Api.php autogestion/server/router.php autogestion/server/Core.php autogestion/js/views.js autogestion/js/app.js autogestion/index.html; do
  mv "$stage/new/$f" "$dest/$f"
done
echo "Piloto publicado para servicios 1 y 5."

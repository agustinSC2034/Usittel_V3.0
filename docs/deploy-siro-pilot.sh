#!/bin/bash
set -eu
umask 077
export MI_USITTEL_CONFIG=/home4/usittel/mi-usittel-private/config.php
export MI_USITTEL_RUNTIME=/home4/usittel/mi-usittel-private/runtime
dest=/home4/usittel/public_html
base=1c9f8dcda394580404d26a7f5feb4ec50bdac265
cd "$(dirname "$0")/.."
files=$(git diff --name-only "$base" HEAD -- autogestion | grep -v '^autogestion/tests/')
test -n "$files"
for f in $files; do
  case "$f" in *.js|*.css|*.php|autogestion/index.html) ;; *) exit 2 ;; esac
  test -f "$f"
  if test -f "$dest/$f"; then
    if cmp -s "$f" "$dest/$f"; then continue; fi
    expected=$(git rev-parse "$base:$f") || exit 3
    if test "$(git hash-object "$dest/$f")" != "$expected"; then echo "Revisar archivo publicado: $f"; exit 3; fi
  elif git cat-file -e "$base:$f" 2>/dev/null; then echo "Falta archivo publicado: $f"; exit 3
  fi
done
stage=$(mktemp -d "$MI_USITTEL_RUNTIME/siro-release.XXXXXXXX")
for f in $files; do
  mkdir -p "$stage/new/$(dirname "$f")" "$stage/previous/$(dirname "$f")"
  cp -p "$dest/$f" "$stage/previous/$f"
  install -m 0644 "$f" "$stage/new/$f"
done
for f in $files; do
  mv "$stage/new/$f" "$dest/$f"
done
/opt/cpanel/ea-php82/root/usr/bin/php docs/provision-siro-pilot.php

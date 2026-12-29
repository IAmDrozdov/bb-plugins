#!/usr/bin/env bash
# Plants one problem per throwaway repository and expects check.sh to name it, and only it.
set -uo pipefail
check=$(cd "$(dirname "$0")" && pwd)/check.sh
root=$(mktemp -d); trap 'rm -rf "$root"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 TZ=UTC
unset $(git rev-parse --local-env-vars)
# trufflehog takes seconds to start: a stand-in that finds nothing and, like the real one, clones the repository.
mkdir "$root/bin" "$root/private"; printf '#!/bin/sh\n[ "$1" != git ] || git clone -q "$2" "$(mktemp -d "%s/clone.XXXX")"\n' "$root" >"$root/bin/trufflehog"; chmod +x "$root/bin/trufflehog"; PATH=$root/bin:$PATH
printf 'zorbcorp\nсекретник\n' >"$root/private/words.txt"
git init -q -b main "$root/clean"; cd "$root/clean" || exit 1
git config user.name Someone; git config user.email 1+someone@users.noreply.github.com; git config bb-plugins.private "$root/private"
mkdir scripts; cp "$check" scripts/; printf '*\n!*/\n!*.md\n!*.sh\n!*.png\n!*.sha256\n!.gitignore\n' >.gitignore
echo hello >a.md; git add .; git commit -q -m first

picture() { # <chunk name> <bytes after it>: an approved image
  { printf '\x89PNG\r\n\x1a\n%s' "$1"; yes | head -c "$2"; } >a.png # with line ends, as in a real image: grep stops at them
  shasum -a 256 a.png >screenshots.sha256; git add .
}
list() { mkdir "$PWD.list"; printf "$1" >"$PWD.list/words.txt"; git config bb-plugins.private "$PWD.list"; }
number=0; failed=0
expect() { # <what the check must say, or ok> <name> <how to plant it>
  number=$((number + 1)); cp -R "$root/clean" "$root/$number"; cd "$root/$number" || exit 1
  local out code; out=$(eval "$3" >/dev/null; ./scripts/check.sh 2>&1); code=$?
  if [ "$1" = ok ]; then [ $code = 0 ]; else
    [ $code = 1 ] && [ "$(grep -c '^✗' <<<"$out")" = "${4:-1}" ] && grep -q "^✗.*$1" <<<"$out"
  fi && echo "✓ $2" || { echo "✗ $2: exit $code"; sed 's/^/      /' <<<"$out"; failed=1; }
}
expect ok "clean repository" true
expect ok "clean, no commits yet" 'git update-ref -d HEAD'
expect ok "large image without metadata" 'picture IDAT 400000'
expect "Image carries metadata" "metadata in a small image" 'picture eXIf 10'
expect "Image carries metadata" "metadata in a large image" 'picture eXIf 400000'
expect "did not finish" "broken line in the word list" 'list "fine\nzorb(\n"' 4
expect "did not finish" "word list of empty lines" 'list "\n\n"' 4
expect "Private words:" "word in a file" 'echo "made at ZorbCorp" >b.md; git add .'
expect "Private words:" "Cyrillic word in another case, C locale" 'export LC_ALL=C; echo "это СЕКРЕТНИК" >b.md; git add .'
expect "Private words:" "Cyrillic word in another case, UTF-8 locale" 'export LC_ALL=en_US.UTF-8; echo "это СЕКРЕТНИК" >b.md; git add .'
expect "Private words:" "Cyrillic word beside a broken byte" 'printf "секретник \\377\\n" >b.md; git add .'
expect "Private words:" "word that must start the line" 'list "^grumble\n"; echo grumble >b.md; git add .'
expect ok "a number in the list is not a line number" 'list "^1\n:1:\n"'
expect "Private words:" "back reference in a later line of the list" 'list "(x)y\n(z)orb\\\\1\n"; echo zorbz >b.md; git add .'
expect "did not finish" "word list in another encoding" 'mkdir "$PWD.list"; echo секретник | iconv -t CP1251 >"$PWD.list/words.txt"; git config bb-plugins.private "$PWD.list"' 4
expect "words in file names" "Cyrillic word in a file name" 'echo x >Секретник.md; git add .'
expect "words in commit messages" "Cyrillic word in a commit message" 'git commit -q --allow-empty -m "для Секретника"'
expect "words in the history" "Cyrillic word removed later" 'echo Секретник >b.md; git add .; git commit -q -m add; git rm -q b.md; git commit -q -m remove'
# As a hook: the check must leave alone what is being committed.
cp -R "$root/clean" "$root/commit"; cd "$root/commit" || exit 1
cp scripts/check.sh .git/hooks/pre-commit; echo one >a.md; echo two >b.md; git add .
git commit -q -m "only a" -- a.md 2>/dev/null
[ "$(git show --format= --name-only HEAD)" = a.md ] && echo "✓ a commit of chosen files keeps them" || { echo "✗ a commit of chosen files loses them"; failed=1; }
exit $failed

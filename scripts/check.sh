#!/usr/bin/env bash
# Refuses to let private or stray content into git. Reads the index and the history, not the folder.
# scripts/install.sh copies it into .git/hooks: a hook that ran from the tree would run a stranger's branch.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
cd "$(git rev-parse --show-toplevel)"
bad=0
fail() { echo "✗ $1" >&2; [ -z "${2:-}" ] || echo "$2" | cut -c1-200 | head -20 | sed 's/^/    /' >&2; bad=1; }
git rev-parse -q --verify HEAD >/dev/null && commits=1 || commits=0
cmp -s scripts/check.sh "$here" || echo "! scripts/check.sh differs from the installed hook: read the change, then run scripts/install.sh --hooks" >&2

# 1. Only files the allowlist in .gitignore names, even after `git add -f`.
stray=$(git ls-files --cached --ignored --exclude-standard)
[ -z "$stray" ] || fail "Files outside the .gitignore allowlist:" "$stray"
big=$(git ls-files -s | awk '{print $2}' | sort -u | git cat-file --batch-check='%(objectsize) %(objectname)' | awk '$1 > 2097152')
[ -z "$big" ] || fail "Blobs over 2 MiB:" "$big"
hosts=$(git grep --cached -h -o -E '"resolved": "https?://[^/"]+' -- '*package-lock.json' | sort -u | grep -v '"https://registry.npmjs.org$')
[ -z "$hosts" ] || fail "Packages from another registry:" "$hosts"

# 2. Private words: one extended regex per line, kept outside the repository.
# Perl, not grep: grep skips a list with a broken line, and in some locales tells "Слово" from "СЛОВО".
read -r -d '' scan <<'PERL'
use strict; use warnings; use Encode ();
open(my $in, "<:raw", shift) or die "The word list cannot be read.\n";
my @words;
while (my $word = <$in>) {
  utf8::decode($word) && $word !~ /\0/ or die "The word list is not UTF-8.\n";
  $word =~ s/^\x{FEFF}|[\r\n]+$//g;
  next unless $word =~ /\S/;
  $word =~ s/\\[<>]|\[\[:[<>]:\]\]/\\b/g;
  push @words, eval { qr/$word/i } // die "Line $. of the word list is not a valid regular expression.\n";
}
@words or die "The word list is empty.\n";
while (my $line = <STDIN>) {
  my $where = $line =~ s/^([^\0]*)\0(\d+)\0// ? "$1:$2:" : ""; # from git grep -z -n
  my $text = $line =~ /[^\x00-\x7f]/ ? Encode::decode("UTF-8", $line) : $line; # a bad byte spoils itself, not the line
  for my $word (@words) { if ($text =~ $word) { print $where, $line; last } }
}
PERL
look() { # <what was found> <command that prints the text to search>
  local title=$1 hits; shift
  hits=$("$@" | perl -e "$scan" "$words") || { fail "The search for private words did not finish, so nothing is proven. $title not checked."; return; }
  [ -z "$hits" ] || fail "$title:" "$hits"
}
contents() { git grep --cached -z -n -I -e '' -- . ':!*package-lock.json'; [ $? -le 1 ]; } # 1: no text files yet
words=$(git config --path --get bb-plugins.private)/words.txt
if [ ! -s "$words" ]; then
  fail "No private word list. Ask the user which names must never be published, write them to words.txt (one regex per line) in a folder outside the repository, and run: git config bb-plugins.private <folder>"
else
  look "Private words" contents
  look "Private words in file names" git -c core.quotePath=false ls-files
  if [ $commits = 1 ]; then
    # A push publishes every old version too.
    look "Private words in commit messages or authors" git log --all --format='%h %an %cn %s %b'
    look "Private words in the history" git -c core.quotePath=false log --all -p --format='commit %h' -- . ':!*package-lock.json'
  fi
fi

# 3. Commits carry a noreply address and no time zone.
emails=$({ git var GIT_AUTHOR_IDENT; git var GIT_COMMITTER_IDENT; } | sed -E 's/.*<(.*)>.*/\1/')
[ $commits = 0 ] || emails="$emails"$'\n'"$(git log --all --format='%ae%n%ce')"
emails=$(echo "$emails" | sort -u | grep -v -E '@users\.noreply\.github\.com$|^noreply@')
[ -z "$emails" ] || fail "Commit e-mails that are not noreply (git config user.email):" "$emails"
zones=$([ $commits = 0 ] || git log --all --date=format:%z --format='%h %ad %cd' | grep -v ' +0000 +0000$')
[ -z "$zones" ] || fail "Commits that tell the time zone:" "$zones"
[ "$(basename "$0")" != pre-commit ] || git var GIT_AUTHOR_IDENT | grep -q ' +0000$' || fail "This commit would tell the time zone: run TZ=UTC git commit"

# 4. Every image was looked at: its hash is in screenshots.sha256.
while read -r image; do
  sum=$(git show ":$image" | shasum -a 256 | cut -d' ' -f1)
  git show :screenshots.sha256 2>/dev/null | grep -q "^$sum  $image\$" ||
    fail "Image not approved: $image. Look at it at full size, then run scripts/approve-images.sh."
  # Not grep -q: it stops at the first match, git show then fails on a large image, and pipefail hides the find.
  marks=$(git show ":$image" | LC_ALL=C grep -a -c -E 'eXIf|tEXt|iTXt|zTXt')
  [ "$marks" = 0 ] || fail "Image carries metadata: $image"
done < <(git ls-files '*.png')

# 5. A reminder, not a failure: the interface changed in what is not pushed yet, its screenshots did not.
changed=$(git diff --cached --name-only; ! git rev-parse -q --verify '@{upstream}' >/dev/null || git diff --name-only '@{upstream}...HEAD')
retake=$(echo "$changed" | sort -u | awk -F/ '$1 == "plugins" && $3 == "screenshots" { shot[$2] = 1 }
  $1 == "plugins" && $NF ~ /\.(tsx|css)$/ && $NF !~ /\.test\.tsx$/ { ui[$2] = 1 }
  END { for (id in ui) if (!(id in shot)) print id }' | sort | while read -r id; do
    [ -z "$(git ls-files "plugins/$id/screenshots/*.png")" ] || printf '%s ' "$id"; done)
[ -z "$retake" ] || echo "! Interface changed, screenshots did not: ${retake% }. If it shows in them: scripts/demo/reshoot.sh ${retake% }" >&2

# 6. Secrets.
if command -v trufflehog >/dev/null; then
  list() { grep -o '"DetectorName":"[^"]*"\|"file":"[^"]*"'; }
  tmp=$(mktemp -d); git checkout-index -a --prefix="$tmp/"
  found=$(trufflehog filesystem "$tmp" --no-update --no-verification --json 2>/dev/null | list)
  rm -rf "$tmp"
  # It clones the repository, and with the variable of `git commit <files>` the clone would overwrite what is being committed.
  [ $commits = 0 ] || found="$found$(env -u GIT_INDEX_FILE trufflehog git "file://$PWD" --no-update --no-verification --json 2>/dev/null | list)"
  [ -z "$found" ] || fail "Possible secrets:" "$found"
else
  fail "trufflehog is not installed: brew install trufflehog"
fi

[ $bad -eq 0 ] && echo "✓ $(git ls-files | wc -l | tr -d ' ') files checked, nothing private found"
exit $bad

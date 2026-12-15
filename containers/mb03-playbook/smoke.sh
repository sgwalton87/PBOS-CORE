#!/bin/sh
set -eu

# Offline-only audit of the exact, separately scoped Playbook worker image.
test "$(uname -m)" = x86_64
for executable in git python3 runuser useradd sha256sum; do command -v "$executable" >/dev/null; done
# Exercise the privileged command boundary used by Sandbox bootstrap and collection.
sudo -n -- python3 -I -c 'import os, sys; sys.exit(os.geteuid() != 0)'
# The controller drops privileges for worker commands. Fail if that user can regain root.
sudo -n -- runuser -u nobody -- python3 -I -c 'import os, sys; sys.exit(os.geteuid() == 0)'
if runuser -u nobody -- sudo -n -- id -u; then
    echo 'Unprivileged worker surrogate unexpectedly obtained sudo access' >&2
    exit 1
fi
test "$(stat -c '%u:%g:%a' /usr/local/bin/codex)" = 0:0:755
printf '%s  %s\n' \
  b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0 /usr/local/bin/codex | sha256sum -c -

source=/opt/pbos-source
sha=${1:-b2c2259d67f30ca068f32cd1889542991f294e42}
case "$sha" in
  b2c2259d67f30ca068f32cd1889542991f294e42|1c313d5f1ce98569a2db940ee7a64e311459c1bf) ;;
  *) echo "Unreviewed Playbook source revision" >&2; exit 1 ;;
esac
test "$(git -C "$source" rev-parse HEAD)" = "$sha"
test "$(git -C "$source" rev-parse --abbrev-ref HEAD)" = HEAD
test "$(git -C "$source" remote get-url origin)" = https://github.com/sgwalton87/playbook-platform.git
test -z "$(git -C "$source" status --porcelain)"

for mission in MB03-MISSION-001 MB03-MISSION-002; do
  path="docs/pbos-missions/$mission.md"
  file="$source/$path"
  test -f "$file"
  test ! -L "$file"
  test "$(git -C "$source" ls-files --stage -- "$path" | cut -d' ' -f1)" = 100644
  grep -q "NOT EXECUTED, NOT ACCEPTED" "$file"
done

test ! -e /var/lib/pbos
test ! -e /var/run/pbos-operator
printf '%s\n' 'PASS: exact Playbook source, both inert mission targets, Codex digest, no mounted Genesis or credentials.'
printf '%s\n' 'NON-AUTHORIZING: no model call, sandbox launch, mission execution, image publication, PR creation or deployment.'

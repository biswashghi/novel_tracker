#!/usr/bin/env bash
# Pinned, simulator-only tool. Run in an unprivileged capture job.
set -euo pipefail
mkdir -p build/hinge
cd build/hinge
base=https://raw.githubusercontent.com/artemnovichkov/hinge/06cb720276281da7f1aadd3874acb0d0ae5eb2b5/skills/hinge/scripts
for file in hinge hinge_helper.m; do
  curl --fail --silent --show-error --retry 3 "$base/$file" -o "$file"
done
shasum -a 256 -c <<'SUMS'
76d2233b12d6c8be067b83d265dae15d9d98e6dd875863ff56a3cb0beebf767b  hinge
623d9ddc8e0668de344cc243455277e89ef20ae526dd55e8eefa677f6ed10fb3  hinge_helper.m
SUMS
chmod +x hinge

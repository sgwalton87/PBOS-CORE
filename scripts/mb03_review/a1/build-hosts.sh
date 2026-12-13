#!/usr/bin/env bash
set -euo pipefail
docker build --platform linux/amd64 -f Dockerfile.mb03-a1-hosts -t mb03-a1-hosts:test .
test "$(docker run --rm --network=none mb03-a1-hosts:test)" = A1_HOSTS_INERT
docker run --rm --network=none mb03-a1-hosts:test -e '
  if (process.getuid() === 0) process.exit(1);
  for (const role of ["issuer","cloud-run-host","publisher-host","mutation-service","retrospective"]) {
    require("./scripts/mb03_review/a1/"+role+".ts");
  }
'

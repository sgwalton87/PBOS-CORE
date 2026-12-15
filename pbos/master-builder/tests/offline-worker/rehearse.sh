#!/usr/bin/env bash
# Boot the built OCI userland on its own Linux kernel. Docker's outer syscall
# filter blocks the nested namespaces required by the pinned CLI in CI.
set -euo pipefail
fixture=pbos/master-builder/tests/offline-worker
work=$(mktemp -d)
container=
vm=
cleanup() {
  if [[ -n "$vm" ]]; then kill "$vm" 2>/dev/null || true; wait "$vm" 2>/dev/null || true; fi
  if [[ -n "$container" ]]; then docker rm "$container" >/dev/null; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
image=pbos-mb03-playbook:ci
container=$(docker create "$image")
# Test instrumentation is root-only and exists solely in the ephemeral guest copy.
./node_modules/.bin/esbuild "$fixture/broker.ts" --bundle --platform=node --format=cjs --outfile="$work/broker.cjs"
docker cp "$work/broker.cjs" "$container:/root/mb03-broker.cjs"
docker cp -L "$(command -v node)" "$container:/root/mb03-node"
docker cp "$fixture/guest.py" "$container:/ci-init.py"
docker cp pbos/master-builder/tests/fixture-codex-tool-turn.py "$container:/tmp/mb03-tool-fixture.py"
# Build the guest disk inside a networkless container. Only the disposable
# output directory is mounted. No host directory is shared with the guest.
docker export "$container" | docker run --rm -i --network none -v "$work:/out" --entrypoint /bin/sh "$image" -ec '
  mkdir /tmp/rootfs
  tar -xpf - -C /tmp/rootfs
  truncate -s 5G /out/worker.ext4
  /usr/sbin/mkfs.ext4 -q -d /tmp/rootfs /out/worker.ext4
  chown "$1:$2" /out/worker.ext4
' sh "$(id -u)" "$(id -g)"
kernel=$(find /boot -maxdepth 1 -type f -name 'vmlinuz-*-generic' | sort -V | tail -1)
test -n "$kernel"
version=${kernel##*/vmlinuz-}
sudo install -m 0444 "$kernel" "$work/kernel"
sudo install -m 0444 "/boot/initrd.img-$version" "$work/initrd"
export MB03_OFFLINE_VM_SOCKET="$work/control.sock"
# This VM has no network device, host mounts, cloud identity, or mission credentials.
qemu-system-x86_64 -enable-kvm -cpu host -m 2048 -smp 2 -display none -nodefaults -no-reboot \
  -kernel "$work/kernel" -initrd "$work/initrd" -append 'root=/dev/vda rw console=ttyS0 panic=1 init=/ci-init.py' \
  -drive "if=virtio,format=raw,file=$work/worker.ext4" -nic none -monitor none \
  -serial "file:$work/boot.log" -serial "unix:$MB03_OFFLINE_VM_SOCKET,server=on,wait=on" &
vm=$!
# Consume the guest's startup message before handing the serial channel to Vitest.
if ! python3 - <<'PY'
import json, os, socket, time
path = os.environ["MB03_OFFLINE_VM_SOCKET"]
deadline = time.monotonic() + 90
while not os.path.exists(path) and time.monotonic() < deadline:
    time.sleep(0.1)
with socket.socket(socket.AF_UNIX) as sock:
    sock.settimeout(max(1, deadline - time.monotonic()))
    sock.connect(path)
    if json.loads(sock.makefile("rb").readline()) != {"ready": True}:
        raise SystemExit("Offline VM never reported ready")
PY
then tail -60 "$work/boot.log"; exit 1; fi
MB03_OFFLINE_IMAGE_TEST=1 ./node_modules/.bin/vitest run \
  pbos/master-builder/tests/mb03-playbook-vercel-provider.test.ts \
  pbos/master-builder/tests/mb03-model-broker-http-stream.test.ts

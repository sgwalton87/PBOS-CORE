"""Local evidence storage for a single disposable credential handoff."""
import json
import os
import tempfile
from pathlib import Path

# Keep cleanup space physically allocated while the timed credentials are active.
RESERVE_BYTES = 1024 * 1024


def sync_directory(directory):
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(path, record):
    """Publish complete JSON once. Preserve prior evidence, even on interruption."""
    path = Path(path)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temporary = Path(out.name)
        try:
            out.write(json.dumps(record, indent=2, allow_nan=False).encode())
            out.flush()
            os.fsync(out.fileno())
            os.link(temporary, path)
            sync_directory(path.parent)
        finally:
            temporary.unlink(missing_ok=True)


class RetirementReserve:
    def __init__(self, directory):
        self.path = Path(directory) / "retirement-space.reserve"
        self.acquired = False

    def acquire(self):
        # Write real blocks. A truncate-only probe may succeed on a full volume.
        with self.path.open("xb") as out:
            try:
                out.write(os.urandom(RESERVE_BYTES))
                out.flush()
                os.fsync(out.fileno())
                sync_directory(self.path.parent)
                if self.path.stat().st_blocks * 512 < RESERVE_BYTES:
                    raise OSError("Retirement space was not physically allocated")
            except BaseException:
                self.path.unlink(missing_ok=True)
                raise
        self.acquired = True

    def release(self):
        if self.acquired:
            self.path.unlink()
            self.acquired = False

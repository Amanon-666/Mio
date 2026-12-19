"""Build the credential-free client ZIP from the three launchers only."""

from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


def package(output: Path):
    folder = Path(__file__).resolve().parent / "portable"
    with ZipFile(output, "w") as archive:
        for name in ("Mio.command", "Mio.ps1", "mio"):
            entry = ZipInfo("Mio/" + name)
            entry.create_system = 3
            entry.external_attr = (0o100644 if name.endswith(".ps1") else 0o100755) << 16
            archive.writestr(entry, (folder / name).read_bytes(), compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    package(Path(sys.argv[1]))

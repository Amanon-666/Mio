"""Pinned Herdr Core packages for the local app and paired Linux hosts."""
from contextlib import contextmanager
import hashlib
import tempfile
import urllib.request

RELEASE = "0.1.23"
PACKAGES = {
    "macos-aarch64": "42627cb9328d181b80aaa82f64e4f404fd7df12f9f8c723269d7208d5ea76d09",
    "macos-x86_64": "e0fb56a1ed6209bfff082ad78344e2b5847fbe3122db55df355d5bbb4c2a8e33",
    "linux-aarch64": "7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d",
    "linux-x86_64": "c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d",
}


@contextmanager
def package(target):
    digest = PACKAGES[target]
    url = f"https://releases.herdr.dev/core/{RELEASE}/herdr-core-{target}.tar.gz"
    request = urllib.request.Request(url, headers={"User-Agent": "Mio (macOS; installer)"})
    with tempfile.TemporaryFile() as tmp:
        checksum = hashlib.sha256()
        with urllib.request.urlopen(request, timeout=90) as response:
            while chunk := response.read(1024 * 1024):
                checksum.update(chunk)
                tmp.write(chunk)
        if checksum.hexdigest() != digest:
            raise ValueError("Herdr Core 校验失败")
        tmp.seek(0)
        yield tmp

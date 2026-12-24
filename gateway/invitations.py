"""Short-lived, single-use handoff. The decrypting key travels only in a
URL fragment. Neither the reusable device key nor the invite goes to disk."""

import asyncio
from pathlib import Path
import secrets

from aiohttp import web
from cryptography.fernet import Fernet

from share_policy import fingerprint

PATH = "/connect"
TTL = 600


def landing():
    nonce = secrets.token_urlsafe(18)
    page = Path(__file__).with_name("connect.html").read_text().replace("__NONCE__", nonce)
    return web.Response(text=page, content_type="text/html", headers={
        "Cache-Control": "private, no-store, no-transform",
        "Content-Security-Policy": (
            f"default-src 'none'; style-src 'nonce-{nonce}'; script-src 'nonce-{nonce}'; "
            "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        ),
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
    })


class Invitations:
    def __init__(self):
        self.items = {}

    def create(self, origin, key, entry, model):
        self.forget(entry["id"])
        secret = Fernet.generate_key()
        code = secret.decode().rstrip("=")
        index = fingerprint(code)
        loop = asyncio.get_running_loop()
        timer = loop.call_later(TTL, self.items.pop, index, None)
        self.items[index] = (entry["id"], origin, model, Fernet(secret).encrypt(key.encode()), timer)
        return origin + PATH + "#" + code

    def forget(self, uid):
        for index, item in list(self.items.items()):
            if item[0] == uid:
                self.items.pop(index)[-1].cancel()

    def redeem(self, code, origin, entries):
        item = self.items.pop(fingerprint(code), None)
        if not item:
            return None
        uid, original, model, sealed, timer = item
        timer.cancel()
        entry = next((k for k in entries if k["id"] == uid and k["active"]), None)
        if not entry or origin != original or asyncio.get_running_loop().time() >= timer.when():
            return None
        key = Fernet((code + "=").encode()).decrypt(sealed).decode()
        return key, entry, model

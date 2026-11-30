"""Serve the design trial on its own loopback port and database."""

import argparse
from contextlib import closing
from hashlib import sha256
from http.server import ThreadingHTTPServer
from ipaddress import ip_address, ip_network
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlparse

import calendar_app as app
import export_web
import watch_sources


HERE = app.ROOT / "preview"
SERVER_REVISION = sha256(Path(__file__).read_bytes()).hexdigest()
PREVIEW_ASSETS = {
    "/preview.css": ("preview.css", "text/css; charset=utf-8"),
    "/preview.js": ("preview.js", "text/javascript; charset=utf-8"),
    "/preview-interactions.js": ("preview-interactions.js", "text/javascript; charset=utf-8"),
    "/gsap.min.js": ("vendor/gsap.min.js", "text/javascript; charset=utf-8"),
    "/preview-art.webp": ("preview-art.webp", "image/webp"),
    "/signature.png": ("signature.png", "image/png"),
}
PHONE_ROUTES = {"/public", "/app.js", "/style.css", "/icon.svg", "/deadline-art.webp", *PREVIEW_ASSETS}


def prepare_database():
    original = app.STATE.resolve()
    workspace = app.ROOT / "data" / "design-preview.sqlite3"
    new = not workspace.exists()
    if new and original.is_file():
        with TemporaryDirectory(dir=workspace.parent) as folder:
            snapshot = Path(folder) / "snapshot.sqlite3"
            with closing(sqlite3.connect(original.as_uri() + "?mode=ro", uri=True)) as source:
                with closing(sqlite3.connect(snapshot)) as copy:
                    source.backup(copy)
            snapshot.replace(workspace)
    app.STATE = workspace
    app.init_db()
    if new:
        with app.database() as db:
            db.execute("UPDATE scan_runs SET status='interrupted' WHERE status='running'")
            db.execute("DELETE FROM settings WHERE key='scan_state' AND value='running'")


class PreviewHandler(app.Handler):
    phone_only = False

    def do_GET(self):
        if not self.safe_host():
            self.send_error(403)
            return
        self.server.last_activity = time.monotonic()
        path = urlparse(self.path).path
        if path == "/preview-health":
            self.json_response(200, {"preview": True, "server_revision": SERVER_REVISION})
        elif path in ("/", "/public"):
            page = (app.ROOT / "web" / "index.html").read_text(encoding="utf-8")
            assets = (
                '  <link rel="stylesheet" href="/preview.css">\n'
                '  <script src="/gsap.min.js" defer></script>\n'
                '  <script src="/preview.js" defer></script>\n'
                '  <script src="/preview-interactions.js" defer></script>\n'
            )
            page = page.replace('  <script src="/app.js" defer>', assets+'  <script src="/app.js" defer>')
            if path == "/public":
                payload = self.server.phone_snapshot if self.phone_only else export_web.public_snapshot()
                page = page.replace("</body>", f'<script type="application/json" id="public-calendar-data">{payload}</script>\n</body>')
                if self.phone_only:
                    page = page.replace("<body>", '<body data-phone-preview>')
            self.send_bytes(200, page.encode("utf-8"), "text/html; charset=utf-8")
        elif path in PREVIEW_ASSETS:
            relative, mime = PREVIEW_ASSETS[path]
            file = HERE / relative
            if file.is_file():
                self.send_bytes(200, file.read_bytes(), mime)
            elif path == "/preview-art.webp":
                self.send_bytes(200, (app.ROOT / "web" / "deadline-art.webp").read_bytes(), mime)
            else:
                self.send_error(404)
        else:
            super().do_GET()


class PhonePreviewHandler(PreviewHandler):
    phone_only = True

    def safe_host(self):
        return self.headers.get("Host") in self.server.phone_hosts

    def do_GET(self):
        if not self.safe_host():
            self.send_error(403)
            return
        path = urlparse(self.path).path
        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/public")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        elif path in PHONE_ROUTES:
            super().do_GET()
        else:
            self.send_error(404)

    def do_POST(self):
        self.send_error(405)


def serve_phone(address, port, *, tailnet_address=None):
    with ThreadingHTTPServer((address, 0 if tailnet_address else port), PhonePreviewHandler) as server:
        local = f"{address}:{server.server_port}"
        public = f"{tailnet_address}:{port}" if tailnet_address else local
        server.phone_hosts = {local, public}
        server.phone_snapshot = export_web.public_snapshot()
        server.timeout = 1
        server.last_activity = time.monotonic()
        forwarder = None
        try:
            if tailnet_address:
                # Foreground Serve is private to the tailnet and ends with this preview.
                forwarder = subprocess.Popen(
                    ["tailscale", "serve", f"--tcp={port}", f"tcp://{local}"],
                    stdout=subprocess.DEVNULL,
                )
            print(f"http://{public}/public", flush=True)
            while time.monotonic() - server.last_activity < 3600:
                if forwarder is not None and forwarder.poll() is not None:
                    raise RuntimeError("Tailscale Serve could not keep the private preview open.")
                server.handle_request()
        finally:
            if forwarder is not None and forwarder.poll() is None:
                forwarder.terminate()
                forwarder.wait(timeout=5)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8766)
    phone = parser.add_mutually_exclusive_group()
    phone.add_argument("--phone-ip")
    phone.add_argument("--tailnet", action="store_true")
    args = parser.parse_args()
    if args.tailnet:
        address = ip_address(subprocess.check_output(["tailscale", "ip", "-4"], text=True).strip())
        if address not in ip_network("100.64.0.0/10"):
            parser.error("Tailscale did not provide a tailnet IPv4 address.")
        serve_phone("127.0.0.1", args.port, tailnet_address=str(address))
        return
    if args.phone_ip:
        address = ip_address(args.phone_ip)
        if not any(address in ip_network(network) for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            parser.error("The phone preview requires a private IPv4 address on this computer.")
        serve_phone(str(address), args.port)
        return
    scanner = watch_sources.run_scan

    def run_isolated_scan(scan_id, *, publish_after=False):
        # In this process all checks stay in the preview database.
        return scanner(scan_id, publish_after=False)

    watch_sources.run_scan = run_isolated_scan
    with ThreadingHTTPServer(("127.0.0.1", args.port), PreviewHandler) as server:
        prepare_database()
        server.timeout = 1
        server.last_activity = time.monotonic()
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            while True:
                server.handle_request()
                if app.UPDATE_THREAD and app.UPDATE_THREAD.is_alive():
                    server.last_activity = time.monotonic()
                elif time.monotonic() - server.last_activity >= 480:
                    break
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

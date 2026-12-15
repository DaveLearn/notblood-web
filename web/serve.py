#!/usr/bin/env python3
"""Development server for build/web.

Like `python -m http.server`, but sends Cache-Control: no-cache so a rebuilt
engine or page is never served stale, and makes sure .wasm goes out as
application/wasm (needed for streaming compilation). Production hosting:
see web/README.md.
"""
import functools
import os
import http.server
import sys

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".wasm": "application/wasm", ".js": "text/javascript", ".mjs": "text/javascript", ".pk3": "application/octet-stream",
                      ".wad": "application/octet-stream"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    # Byte ranges (one range only), so the page can read a few files out of
    # a big pk3 without downloading all of it.
    def send_head(self):
        rng = self.headers.get("Range", "")
        path = self.translate_path(self.path)
        if not rng.startswith("bytes=") or "," in rng or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        a, _, b = rng[6:].partition("-")
        start, end = (int(a), int(b) if b else size - 1) if a else (size - int(b), size - 1)
        end = min(end, size - 1)
        if start > end:
            self.send_error(416)
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        return _Limited(f, end - start + 1)


class _Limited:
    """A file object that stops after n bytes (for copyfile)."""
    def __init__(self, f, n): self.f, self.n = f, n
    def read(self, size=-1):
        size = self.n if size < 0 else min(size, self.n)
        data = self.f.read(size)
        self.n -= len(data)
        return data
    def close(self): self.f.close()

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    root = sys.argv[2] if len(sys.argv) > 2 else "build/web"
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=root))
    print(f"Serving {root} on http://localhost:{port}/")
    server.serve_forever()

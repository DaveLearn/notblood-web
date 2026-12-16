#!/usr/bin/env python3
"""Assemble the site in build/site: the page, the engine, NotBlood's own
extras and the licences. build/site is also the gh-pages checkout that
publish_site.sh pushes, so its .git is kept.

Blood's files are NOT copied: only web/blood-files.json, the list of their
names, sizes and fingerprints. `stage.py --fingerprint DIR` remakes that list
from an installed copy.
"""
import hashlib
import json
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENGINE = os.path.join(ROOT, "engine")
OUT = os.path.join(ROOT, "build", "site")
WEB = os.path.join(ROOT, "web")
LIST = os.path.join(WEB, "blood-files.json")
PIECE = 8 * 1024 * 1024   # must match peerfiles.js

# What each file is for: the game needs "base"; the rest add things.
KINDS = [
    ("base", r"(BLOOD|GUI|SOUNDS)\.RFF|BLOOD\.INI|TILES\d{3}\.ART|(SURFACE|VOXEL)\.DAT"),
    ("cryptic", r"CRYPTIC\.(INI|SMK|WAV)|CP(\d\d|SL|BB\d\d)\.MAP|CPART\d\d\.AR_"),
    ("movies", r"(LOGO|GTI)\.SMK|(LOGO811M|GTI)\.WAV"),
    ("music", r"BLOOD\d\d\.OGG"),
]


def read(*path):
    with open(os.path.join(*path), "rb") as f:
        return f.read()


def fingerprint(folder):
    out = []
    for kind, pattern in KINDS:
        for name in sorted(os.listdir(folder)):
            if re.fullmatch(pattern, name, re.I):
                data = read(folder, name)
                out.append({"name": name, "size": len(data), "need": kind,
                            "pieces": [hashlib.sha256(data[i:i + PIECE]).hexdigest() for i in range(0, len(data), PIECE)]})
    with open(LIST, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print(f"{len(out)} files, {sum(f['size'] for f in out) / 1e6:.0f} MB")


def main():
    os.makedirs(OUT, exist_ok=True)
    for name in os.listdir(OUT):
        path = os.path.join(OUT, name)
        if name != ".git":
            shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    for ext in ("js", "wasm"):
        src = os.path.join(ROOT, "build", "client", f"notblood.{ext}")
        if not os.path.exists(src):
            sys.exit(f"missing {src}: run `pixi run build` first")
        shutil.copy(src, OUT)
    shutil.copy(os.path.join(ENGINE, "notblood.pk3"), OUT)
    scripts = ("peerfiles.js", "netplay.js", "files.js", "art.js", "menu.js")
    for f in scripts + ("p2p.js", "SOURCE.md", "blood-files.json"):
        shutil.copy(os.path.join(WEB, f), OUT)
    shutil.copytree(os.path.join(WEB, "vendor"), os.path.join(OUT, "vendor"))
    lic = os.path.join(OUT, "licenses")
    os.makedirs(lic)
    shutil.copy(os.path.join(ENGINE, "source", "blood", "gpl-2.0.txt"), lic)
    shutil.copy(os.path.join(ENGINE, "source", "build", "buildlic.txt"), lic)
    open(os.path.join(OUT, ".nojekyll"), "w").close()

    # The page asks for everything with ?v=<build>, so a new build is never
    # mixed with cached files from an old one.
    h = hashlib.sha256(read(WEB, "index.html"))
    for name in sorted(os.listdir(OUT)):
        if os.path.isfile(os.path.join(OUT, name)):
            h.update(read(OUT, name))
    build = h.hexdigest()[:12]
    page = read(WEB, "index.html").decode().replace("@BUILD@", build)
    for f in scripts:
        page = page.replace(f'src="{f}"', f'src="{f}?v={build}"')
    with open(os.path.join(OUT, "index.html"), "w") as f:
        f.write(page)
    total = sum(os.path.getsize(os.path.join(d, n)) for d, _, ns in os.walk(OUT) if ".git" not in d.split(os.sep) for n in ns)
    print(f"build {build}: {total / 1e6:.1f} MB in {OUT}")


if __name__ == "__main__":
    fingerprint(sys.argv[2]) if sys.argv[1:2] == ["--fingerprint"] else main()

# notblood-web

[NotBlood](https://github.com/clipmove/NotBlood), for playing Blood (1997), in the
browser: compiled to WebAssembly, with peer-to-peer multiplayer joined by an invite link.

Blood itself is not included. Players supply the files (a folder, a zip, or GOG's
Linux download as it comes) from their own copy of
Blood 1.21 (for example One Unit Whole Blood on GOG). A player joining a match
without them is asked whether they own a licensed copy; only if they confirm
it does the host send the files, directly over WebRTC.

## Build

Everything runs through [pixi](https://pixi.sh). Emscripten 7.0.5 is taken
from `../qcde-claude/.emsdk` (change `EMSDK_DIR` in `pixi.toml` to use another).

    git submodule update --init
    pixi run build          # engine -> build/client
    pixi run serve          # assembles build/site, http://localhost:8100
    pixi run publish-site   # pushes build/site to gh-pages

To unpack a GOG installer: `pixi run -e unpack build-innoextract`, then run
`build/innoextract/out/innoextract` on it.

To profile: `NB_CMAKE=-DPROFILE=ON pixi run build` keeps function names.

## How it fits together

- `engine/`: NotBlood, with small changes behind `__EMSCRIPTEN__`.
- `port/web.cpp`: shows the software renderer's 8-bit frames through WebGL 2,
  and waits for the browser. While the tab is hidden a Worker keeps time, so a
  host in the background doesn't hold everyone up.
- `port/net_web.cpp`: ENet's socket layer on top of WebRTC data channels.
- `web/netplay.js`: invite links, connections and the lobby channel.
- `web/files.js`, `web/peerfiles.js`: the player's files, and sending them.
- `web/menu.js`, `web/art.js`: the page's look. Its menu is drawn with the art
  in the player's own installed files; before that, with code alone.
- `web/blood-files.json`: names, sizes and SHA-256 of the 1.21 files, made by
  `python3 web/stage.py --fingerprint <folder>`.

Blood's netcode starts with a fixed set of players, so everyone gathers in a
lobby on the page and nobody can join later. Every player's machine runs the
same simulation, which is why all need exactly the same .RFF and .ART files.

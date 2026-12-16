// Finds the host of an invite link and connects to it directly, over WebRTC.
// The same file is in qz-web, armagetron-web, notblood-web and openra-web
// (https://github.com/DaveLearn): change it in all of them.
//
// Browsers need someone to pass on the first few messages. Trystero does that
// over public Nostr relays or BitTorrent trackers, encrypted with the room
// code. Those are run by strangers and come and go, so:
//
// - both networks are used at once, and the first connection wins;
// - an attempt that isn't getting anywhere is followed by a fresh one. It has
//   to come from what looks like a new player: for 23 to 57 seconds Trystero
//   won't have another go at one it has already failed to reach.
//
// Each side's connection details say whether it is the host or a guest, so
// that guests, or one guest's own attempts, don't connect to each other.
//
// On each connection the two sides first talk over the 'hello' channel:
//   host:  'host'   until answered
//   guest: 'here'   this is the connection I'm keeping
//   host:  'ok'     and my channels are there, so you can start

// Both sides have to use the same ones. These all passed a test on 2026-12-16;
// 6 of Trystero's 30 relays and 2 of its 5 trackers did not.
const SERVERS = {
  nostr: ['wss://nostr-01.yakihonne.com', 'wss://bucket.coracle.social', 'wss://yabu.me', 'wss://fanfares.nostr1.com',
    'wss://relay.mostro.network', 'wss://relay.nostr.com', 'wss://relay.primal.net'],
  torrent: ['wss://open.ftorrent.com', 'wss://tracker.openwebtorrent.com', 'wss://tracker.webtorrent.dev'],
};
const HELLO = 900;                     // negotiated channel number
const PATIENCE = [6, 8, 10, 15];        // seconds until the next attempt; the last one repeats

export function newCode() {
  const abc = '23456789abcdefghjkmnpqrstuvwxyz';
  const r = crypto.getRandomValues(new Uint8Array(12));
  return [0, 4, 8].map(i => Array.from(r.slice(i, i + 4), b => abc[b % abc.length]).join('')).join('-');
}

// Each copy of the library is a new player
let source;
async function library() {
  source ??= fetch(new URL('./vendor/trystero-0.27.0.mjs', import.meta.url)).then(r => { if (!r.ok) throw new Error(`trystero: ${r.status}`); return r.text(); });
  let text;
  try { text = await source; } catch (e) { source = undefined; throw e; }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  try { return await import(url); } finally { URL.revokeObjectURL(url); }
}

// Goes into the room on one network. onPeer(pc, hello, id) is called for
// everyone who turns up, onGone(id) when they go, and onAnswer when someone
// has answered, whether or not a connection comes of it. role: 'host' or 'guest'.
async function enter(role, network, code, { app, lan, log }, { onPeer, onGone, onAnswer = () => {} }) {
  const lib = (await library())[network];
  class Labelled extends RTCPeerConnection {
    // The session's name, which browsers ignore and leave as '-'
    get localDescription() {
      const d = super.localDescription;
      return d && { type: d.type, sdp: d.sdp.replace(/^s=.*$/m, `s=${role}`) };
    }
    setRemoteDescription(d) {
      if (!d.sdp.includes(`\ns=${role === 'host' ? 'guest' : 'host'}`)) return new Promise(() => {});    // not for us
      onAnswer();
      return super.setRemoteDescription({ type: d.type, sdp: d.sdp.replace(/^s=.*$/m, 's=-') });
    }
  }
  const room = lib.joinRoom({
    appId: app, password: code, rtcPolyfill: Labelled,
    relayConfig: { urls: SERVERS[network], warnOnRelayFailure: false },
    ...(lan ? { rtcConfig: { iceServers: [] } } : {}),
  }, code);
  room.onError(e => log(`[net] ${network}: ${e.code || ''} ${e.message || e}`));
  room.onPeerJoin(({ peerId }) => {
    const pc = room.getPeers()[peerId]?.connection;
    if (pc) onPeer(pc, pc.createDataChannel('hello', { negotiated: true, id: HELLO, ordered: true }), peerId);
  });
  room.onPeerLeave(({ peerId }) => onGone(peerId));
  return {
    leave: () => Promise.resolve(room.leave()).catch(() => {}),
    reachable: () => Object.values(lib.getRelaySockets()).some(s => s?.readyState === 1),
  };
}

const networks = via => (SERVERS[via] ? [via] : Object.keys(SERVERS));
const send = (c, text) => { if (c.readyState === 'open') c.send(text); };

// Host: opens the room. onGuest(id, pc) is called once for each player, to
// make the game's channels on pc; onLeave(id) when they have gone.
// options: app (a name for the game), via (only 'nostr' or 'torrent'), lan (no STUN), log(text).
// Resolves to the room's code.
export async function host(options, { onGuest, onLeave }) {
  const code = newCode();
  let next = 1;
  const entered = await Promise.allSettled(networks(options.via).map(network => {
    const here = new Map();
    const gone = peerId => { const leave = here.get(peerId); here.delete(peerId); leave?.(); };
    return enter('host', network, code, options, {
      onGone: gone,
      onPeer: (pc, hello, peerId) => {
        let id = 0;
        const beat = setInterval(() => send(hello, 'host'), 250);
        here.set(peerId, () => { clearInterval(beat); if (id) onLeave(id); });
        hello.addEventListener('open', () => send(hello, 'host'));
        hello.addEventListener('close', () => gone(peerId));
        hello.addEventListener('message', ({ data }) => {
          if (data !== 'here') return;
          clearInterval(beat);
          if (!id) { id = next++; options.log(`[net] player ${id} connected (${network})`); onGuest(id, pc); }
          send(hello, 'ok');
        });
      },
    });
  }));
  if (entered.every(e => e.status === 'rejected')) throw entered[0].reason;
  return code;
}

// Guest: keeps trying until connected to the host. setup(pc) is called once,
// to make the game's channels; resolves to what it returned, when the host has
// made theirs. onLost() is called if the host goes after that.
// onStatus(text, {attempt, answered}) says how it is going, and is called with
// '' at the end. The returned promise has retry(), for a button.
export function connect(code, options, { setup, onLost = () => {}, onStatus = () => {} }) {
  let chosen = false, attempt = 0, answered = false, timer, live = [];
  const { promise, resolve } = Promise.withResolvers?.() ?? (() => { let r; const p = new Promise(ok => (r = ok)); return { promise: p, resolve: r }; })();

  const report = () => {
    if (chosen) return;
    const online = live.some(a => a.rooms.some(r => r.reachable()));
    const again = attempt > 1;
    const text = !online && again ? "Can't reach the servers that help players find each other. Trying again…"
      : answered && attempt > 2 ? "Found the host, but the two browsers can't reach each other. Still trying…"
      : answered ? (again ? 'Found the host. Trying to connect again…' : 'Found the host. Connecting…')
      : again ? 'Still looking for the host. Is their game open?'
      : 'Looking for the host… They need to keep their game open.';
    onStatus(text, { attempt, answered });
  };

  const give_up = a => { a.over = true; for (const r of a.rooms) if (r !== a.keep) r.leave(); };

  const choose = (a, network, pc, hello, peerId) => {
    chosen = true;
    clearTimeout(timer);
    a.kept = peerId;
    const here = () => send(hello, 'here');
    const beat = setInterval(here, 250);
    let lost = false;
    a.lost = () => { if (lost) return; lost = true; clearInterval(beat); onLost(); };
    hello.addEventListener('close', a.lost);
    const channels = setup(pc);
    hello.addEventListener('message', ({ data }) => {
      if (data !== 'ok') return;
      clearInterval(beat);
      options.log(`[net] connected to the host (${network}, attempt ${a.number})`);
      onStatus('', { attempt, answered: true });
      resolve(channels);
      for (const other of live) give_up(other);
    });
    here();
  };

  const start = () => {
    if (chosen) return;
    clearTimeout(timer);
    const a = { number: ++attempt, rooms: [], over: false };
    live.push(a);
    // The last attempt may still make it, so leave it running beside the new one
    while (live.length > 2) give_up(live.shift());
    for (const network of networks(options.via)) {
      let room;
      enter('guest', network, code, options, {
        onAnswer: () => { if (!answered) { answered = true; report(); } },
        onGone: peerId => { if (a.kept === peerId && a.keep === room) a.lost(); },
        onPeer: (pc, hello, peerId) => {
          hello.addEventListener('message', ({ data }) => {
            if (data !== 'host' || chosen || a.over) return;
            a.keep = room;
            choose(a, network, pc, hello, peerId);
          });
        },
      }).then(r => { room = r; a.rooms.push(r); if (a.over || chosen) r.leave(); }, e => options.log(`[net] ${network}: ${e.message ?? e}`));
    }
    report();
    timer = setTimeout(start, 1000 * PATIENCE[Math.min(attempt, PATIENCE.length) - 1]);
  };
  const watch = setInterval(() => { if (chosen) clearInterval(watch); else report(); }, 2000);

  // Otherwise the host only notices after a timeout
  addEventListener('pagehide', () => { for (const a of live) for (const r of a.rooms) r.leave(); });
  start();
  return Object.assign(promise, { retry: start });
}

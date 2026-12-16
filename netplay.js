// Peer-to-peer multiplayer for games where one player's own engine is the
// server and everyone must be there before the match starts.
//
// Based on the invite link and WebRTC code in armagetron-web and qz-web
// (https://github.com/DaveLearn). Nothing here knows which game it is.
//
// The engine can't use UDP in a browser, so it gets a Module.qznet bridge
// (see port/net_web.cpp): packets out go to qznet.send(addr, data), packets
// in are pushed onto qznet.inbox, and the addresses of players who have left
// onto qznet.gone. Addresses are virtual: the host is
// 10.0.0.1, guests are 10.0.1.N.
//
// Each guest has three data channels to the host: 'game' (like UDP), 'lobby'
// (reliable JSON messages, used before the match) and, opened by the page,
// the file channel in peerfiles.js.
'use strict';

const netplay = (() => {
  const PORT = 23513;
  const HOST_IP = '10.0.0.1', HOST_ADDR = `${HOST_IP}:${PORT}`;
  const GAME_CHANNEL_ID = 1000, LOBBY_CHANNEL_ID = 1002;   // negotiated ids; p2p.js has one too

  function deliver(net, from, data) {
    net.inbox.push({ from, data });
    if (net.wake) net.wake();   // ends the engine's wait, if it is in one
  }

  // p2p.js finds the other players and connects to them.
  const p2p = (opts) => import(`./p2p.js?v=${opts.build}`);
  const room = ({ appId, via, lan, log }) => ({ app: appId, via, lan, log });
  // connect() with a retry() that works from the start
  function finding(opts, code, handlers) {
    let found = null;
    const p = p2p(opts).then((m) => (found = m.connect(code, room(opts), { onStatus: opts.onStatus, ...handlers })));
    p.retry = () => { if (found) found.retry(); };
    return p;
  }

  function openChannels(pc) {
    const game = pc.createDataChannel('game', { negotiated: true, id: GAME_CHANNEL_ID, ordered: false, maxRetransmits: 0 });
    const lobby = pc.createDataChannel('lobby', { negotiated: true, id: LOBBY_CHANNEL_ID, ordered: true });
    game.binaryType = 'arraybuffer';
    return { pc, game, lobby };
  }
  const allOpen = (chs) => Promise.all(chs.map((c) => new Promise((ok) => { if (c.readyState === 'open') ok(); else c.addEventListener('open', ok, { once: true }); })));
  const onJson = (ch, fn) => ch.addEventListener('message', ({ data }) => {
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (m && typeof m === 'object') fn(m);
  });
  const sendJson = (ch, m) => { if (ch.readyState === 'open') ch.send(JSON.stringify(m)); };

  // Host: opens a room. Callbacks: onConnection(pc, guest) as soon as there
  // is a connection, onMessage(guest, m), onLeave(guest).
  // A guest is {id, addr, send(m)}.
  async function host(opts) {
    const guests = new Map();   // virtual address -> guest
    const byPeer = new Map();
    const net = { inbox: [], gone: [], wake: null, send: (to, data) => {
      const g = guests.get(to);
      if (g && g.ch.game.readyState === 'open') g.ch.game.send(data);
    } };
    let next = 1, closed = false;
    const leave = (id) => {
      const g = byPeer.get(id);
      if (!g) return;
      byPeer.delete(id);
      guests.delete(g.addr);
      net.gone.push(g.addr);
      opts.log(`[net] ${g.id} left`);
      opts.onLeave(g);
    };
    const onGuest = (id, pc) => {
      const ch = openChannels(pc);
      const g = { id: `player ${id}`, addr: `10.0.1.${next++}:${PORT}`, ch, send: (m) => sendJson(ch.lobby, m) };
      if (closed) { allOpen([ch.lobby]).then(() => g.send({ t: 'late' })); return; }
      byPeer.set(id, g);
      guests.set(g.addr, g);
      ch.game.addEventListener('message', (e) => deliver(net, g.addr, new Uint8Array(e.data)));
      ch.lobby.addEventListener('close', () => leave(id));
      onJson(ch.lobby, (m) => opts.onMessage(g, m));
      opts.onConnection(ch.pc, g);
      opts.log(`[net] ${g.id} connected as ${g.addr}`);
    };
    const code = await (await p2p(opts)).host(room(opts), { onGuest, onLeave: leave });
    return { net, invite: { join: code },
      // No more players: those who arrive now are told the match has begun.
      close: () => { closed = true; } };
  }

  // Guest: resolves once connected, with {net, pc, send(m)}. Has retry().
  // Callbacks: onStatus(text) while looking for the host, onConnection(pc)
  // before the channels open, onMessage(m), onLost().
  function connect(code, opts) {
    let lost = () => {};
    const found = finding(opts, code, { onLost: () => lost(), setup: (pc) => {
      const ch = openChannels(pc);
      const net = { inbox: [], gone: [], wake: null, send: (to, data) => { if (ch.game.readyState === 'open') ch.game.send(data); } };
      let gone = false;
      lost = () => { if (gone) return; gone = true; net.gone.push(HOST_ADDR); opts.onLost(); };
      ch.game.addEventListener('message', (e) => deliver(net, HOST_ADDR, new Uint8Array(e.data)));
      onJson(ch.lobby, opts.onMessage);
      ch.lobby.addEventListener('close', lost);
      opts.onConnection(ch.pc);
      // Otherwise the host only notices after a timeout.
      addEventListener('pagehide', () => { ch.lobby.close(); ch.game.close(); ch.pc.close(); });
      return { ch, net };
    } });
    const open = found.then(async ({ ch, net }) => { await allOpen([ch.game, ch.lobby]); return { net, pc: ch.pc, send: (m) => sendJson(ch.lobby, m) }; });
    return Object.assign(open, { retry: found.retry });
  }

  return { HOST_IP, host, connect };
})();

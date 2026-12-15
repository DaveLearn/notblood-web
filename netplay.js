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
  const GAME_CHANNEL_ID = 1000, LOBBY_CHANNEL_ID = 1002;   // negotiated ids; Trystero's own channel is auto-numbered

  function deliver(net, from, data) {
    net.inbox.push({ from, data });
    if (net.wake) net.wake();   // ends the engine's wait, if it is in one
  }

  function newRoomCode() {
    const abc = '23456789abcdefghjkmnpqrstuvwxyz';
    const r = crypto.getRandomValues(new Uint8Array(12));
    return [0, 4, 8].map((i) => Array.from(r.slice(i, i + 4), (b) => abc[b % abc.length]).join('')).join('-');
  }

  // Trystero passes the WebRTC connection details over public Nostr relays
  // or BitTorrent trackers, encrypted with the room code.
  // opts: appId, via ('torrent' or the default 'nostr'), lan (no STUN), log
  async function joinRoom(code, opts) {
    const trystero = await import('./vendor/trystero-0.27.0.mjs');
    const config = { appId: opts.appId, password: code };
    if (opts.lan) config.rtcConfig = { iceServers: [] };
    const room = trystero[opts.via === 'torrent' ? 'torrent' : 'nostr'].joinRoom(config, code);
    room.onError((e) => opts.log(`[net] ${e.code || ''} ${e.message || e}`));
    return room;
  }
  function openChannels(room, peerId) {
    const peer = room.getPeers()[peerId];
    if (!peer || !peer.connection) return null;
    const pc = peer.connection;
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
    const code = newRoomCode();
    const room = await joinRoom(code, opts);
    const self = await room.getSelf();
    const guests = new Map();   // virtual address -> guest
    const byPeer = new Map();
    const net = { inbox: [], gone: [], wake: null, send: (to, data) => {
      const g = guests.get(to);
      if (g && g.ch.game.readyState === 'open') g.ch.game.send(data);
    } };
    let next = 1, closed = false;
    const leave = (peerId) => {
      const g = byPeer.get(peerId);
      if (!g) return;
      byPeer.delete(peerId);
      guests.delete(g.addr);
      net.gone.push(g.addr);
      opts.log(`[net] ${g.id} left`);
      opts.onLeave(g);
    };
    room.onPeerJoin(({ peerId }) => {
      const ch = openChannels(room, peerId);
      if (!ch) { opts.log(`[net] no direct connection to ${peerId.slice(0, 6)}`); return; }
      const g = { id: peerId.slice(0, 6), addr: `10.0.1.${next++}:${PORT}`, ch, send: (m) => sendJson(ch.lobby, m) };
      if (closed) { allOpen([ch.lobby]).then(() => g.send({ t: 'late' })); return; }
      byPeer.set(peerId, g);
      guests.set(g.addr, g);
      ch.game.addEventListener('message', (e) => deliver(net, g.addr, new Uint8Array(e.data)));
      ch.lobby.addEventListener('close', () => leave(peerId));
      onJson(ch.lobby, (m) => opts.onMessage(g, m));
      opts.onConnection(ch.pc, g);
      opts.log(`[net] ${g.id} connected as ${g.addr}`);
    });
    room.onPeerLeave(({ peerId }) => leave(peerId));
    return { net, invite: { join: code, h: self.peerId },
      // No more players: those who arrive now are told the match has begun.
      close: () => { closed = true; } };
  }

  // Guest: resolves once connected, with {net, pc, send(m)}. Callbacks:
  // onConnection(pc) before the channels open, onMessage(m), onLost().
  async function connect(code, hostId, opts) {
    const room = await joinRoom(code, opts);
    return new Promise((resolve) => {
      room.onPeerJoin(({ peerId }) => {
        if (peerId !== hostId) return;   // other guests: not needed
        const ch = openChannels(room, peerId);
        if (!ch) { opts.log('[net] could not connect directly to the host'); return; }
        const net = { inbox: [], gone: [], wake: null, send: (to, data) => { if (ch.game.readyState === 'open') ch.game.send(data); } };
        ch.game.addEventListener('message', (e) => deliver(net, HOST_ADDR, new Uint8Array(e.data)));
        onJson(ch.lobby, opts.onMessage);
        ch.lobby.addEventListener('close', () => { net.gone.push(HOST_ADDR); opts.onLost(); });
        opts.onConnection(ch.pc);
        allOpen([ch.game, ch.lobby]).then(() => { opts.log('[net] connected to host'); resolve({ net, pc: ch.pc, send: (m) => sendJson(ch.lobby, m) }); });
        // Otherwise the host only notices after a timeout.
        addEventListener('pagehide', () => { ch.lobby.close(); ch.game.close(); ch.pc.close(); });
      });
    });
  }

  return { HOST_IP, host, connect };
})();

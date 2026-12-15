// Sends big game files from the host to players who don't have them yet,
// straight over WebRTC. Knows nothing about which game it is.
//
// Both sides open the same reliable, ordered data channel (PEERFILES_CHANNEL)
// next to the game's own. The guest drives it:
//
//   guest: {"t":"own"}                       only where the host requires it: the
//                                           player says they own the game
//   guest: {"t":"list"}                      what can you send?
//   host:  {"t":"list","files":[{name,size}]}
//   guest: {"t":"get","name":..,"i":n}       the n'th piece of a file, please
//   host:  {"t":"piece","name":..,"i":n,"size":bytes}, then the bytes in
//          binary messages; or {"t":"error","text":..}
//
// The guest checks each piece against the SHA-256 that its own copy of the
// site lists for it, so it can't be handed a damaged or altered file.
'use strict';

const PEERFILES_CHANNEL = 1001;            // negotiated id
const PEERFILES_PIECE = 8 * 1024 * 1024;   // must match stage.py
const PEERFILES_MESSAGE = 64 * 1024;       // what every browser accepts
const PEERFILES_BUFFER = 2 * 1024 * 1024;  // queued at once: keeps the link busy without stalling a frame

function peerFilesChannel(connection) {
  const ch = connection.createDataChannel('files', { negotiated: true, id: PEERFILES_CHANNEL, ordered: true });
  ch.binaryType = 'arraybuffer';
  return ch;
}

// Host side. files: Map of name -> Blob. onProgress(bytes sent so far).
// mustOwn: send nothing, not even the list, until the guest has confirmed
// that they own the game.
function peerFilesServe(ch, files, { log = () => {}, onProgress = () => {}, mustOwn = false } = {}) {
  let allowed = !mustOwn;
  let queue = Promise.resolve(), sent = 0;
  ch.bufferedAmountLowThreshold = PEERFILES_BUFFER / 2;
  const open = () => ch.readyState === 'open';
  const drained = () => new Promise((resolve) => {
    const done = () => { ch.removeEventListener('bufferedamountlow', done); ch.removeEventListener('close', done); resolve(); };
    ch.addEventListener('bufferedamountlow', done);
    ch.addEventListener('close', done);
  });
  async function piece({ name, i }) {
    const blob = files.get(name);
    const start = i * PEERFILES_PIECE;
    if (!blob || !Number.isInteger(i) || i < 0 || start >= blob.size) { ch.send(JSON.stringify({ t: 'error', text: `The host can't send ${name}.` })); return; }
    const data = new Uint8Array(await blob.slice(start, start + PEERFILES_PIECE).arrayBuffer());
    if (!open()) return;
    ch.send(JSON.stringify({ t: 'piece', name, i, size: data.length }));
    for (let at = 0; at < data.length; at += PEERFILES_MESSAGE) {
      if (ch.bufferedAmount > PEERFILES_BUFFER) await drained();
      if (!open()) return;
      ch.send(data.subarray(at, at + PEERFILES_MESSAGE));
    }
    sent += data.length;
    onProgress(sent);
  }
  ch.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') return;
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (m.t === 'own') { allowed = true; log('[files] the player confirmed they own the game'); }
    if (!allowed) return;
    if (m.t === 'list') ch.send(JSON.stringify({ t: 'list', files: [...files].map(([name, b]) => ({ name, size: b.size })) }));
    // One piece at a time, in the order asked for.
    if (m.t === 'get') queue = queue.then(() => piece(m)).catch((e) => {
      log('[files] ' + e);
      if (open()) ch.send(JSON.stringify({ t: 'error', text: 'The host could not read ' + m.name + '.' }));
    });
  });
}

// Guest side.
class PeerFilesClient {
  constructor(ch) {
    this.ch = ch;
    this.waiting = new Map();   // "name:i" -> {resolve, reject}
    this.current = null;        // the piece whose bytes are arriving
    this.onBytes = () => {};
    ch.addEventListener('message', ({ data }) => this.receive(data));
    ch.addEventListener('close', () => this.fail(new Error('The connection to the host was lost.')));
  }
  fail(error) {
    this.error = error;
    if (this.listed) this.listed.reject(error);
    for (const w of this.waiting.values()) w.reject(error);
    this.waiting.clear();
  }
  receive(data) {
    if (typeof data === 'string') {
      const m = JSON.parse(data);
      if (m.t === 'list' && this.listed) this.listed.resolve(m.files);
      if (m.t === 'error') this.fail(new Error(m.text));
      if (m.t === 'piece') {
        if (!(m.size > 0 && m.size <= PEERFILES_PIECE)) { this.fail(new Error('The host sent something unexpected.')); return; }
        this.current = { key: `${m.name}:${m.i}`, bytes: new Uint8Array(m.size), got: 0 };
      }
      return;
    }
    const c = this.current;
    if (!c || c.got + data.byteLength > c.bytes.length) return;
    c.bytes.set(new Uint8Array(data), c.got);
    c.got += data.byteLength;
    this.onBytes(data.byteLength);
    if (c.got < c.bytes.length) return;
    this.current = null;
    const w = this.waiting.get(c.key);
    this.waiting.delete(c.key);
    if (w) w.resolve(c.bytes);
  }
  // Call once the player has said they own the game.
  confirmOwned() { this.owned = true; }
  // What the host offers. Asks again each second, as the host may open its
  // end of the channel a little later.
  async list(timeout = 15000) {
    let timer, giveUp;
    const ask = () => {
      if (this.ch.readyState !== 'open') return;
      if (this.owned) this.ch.send('{"t":"own"}');
      this.ch.send('{"t":"list"}');
    };
    try {
      return await new Promise((resolve, reject) => {
        this.listed = { resolve, reject };
        ask();
        timer = setInterval(ask, 1000);
        giveUp = setTimeout(() => reject(new Error("The host didn't offer its files.")), timeout);
      });
    } finally { clearInterval(timer); clearTimeout(giveUp); this.listed = null; }
  }
  get(name, i) {
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      this.waiting.set(`${name}:${i}`, { resolve, reject });
      this.ch.send(JSON.stringify({ t: 'get', name, i }));
    });
  }
  // Downloads one file {name, size, pieces: [sha256 hex, ...]}, passing its
  // bytes in order to write(). Two pieces are on order at any time, so the
  // link never waits for a request.
  async download(file, write, signal) {
    const count = Math.ceil(file.size / PEERFILES_PIECE);
    if (!file.pieces || file.pieces.length !== count) throw new Error(`No fingerprints for ${file.name}.`);
    const order = (i) => { const p = i < count ? this.get(file.name, i) : null; if (p) p.catch(() => {}); return p; };
    let now = order(0), next = order(1);
    for (let i = 0; i < count; i++) {
      for (let attempt = 0; ; attempt++) {
        const bytes = await now;
        if (signal && signal.aborted) throw new Error('Cancelled.');
        const want = Math.min(PEERFILES_PIECE, file.size - i * PEERFILES_PIECE);
        const hash = bytes.length === want && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
        if (hash === file.pieces[i]) { await write(bytes); break; }
        if (attempt) throw new Error(`The host's ${file.name} isn't the version this game needs.`);
        now = this.get(file.name, i);
      }
      now = next;
      next = order(i + 2);
    }
  }
}

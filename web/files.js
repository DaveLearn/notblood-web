// The player's own Blood files: what is needed, where they are kept (this
// browser's private storage) and how they get there.
//
// manifest.json lists each file with its size and the SHA-256 of every
// 8 MB piece, made from a retail copy of Blood 1.21. The files themselves
// are never part of this site.
'use strict';

const bloodFiles = (() => {
  let list = [];       // [{name, size, pieces, need}]
  let dir = null;
  const hex = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

  async function open(files) {
    list = files;
    if (!navigator.storage || !navigator.storage.getDirectory) throw new Error("This browser can't store the game files. Try a current Chrome, Edge or Firefox, outside private browsing.");
    dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notblood-files', { create: true });
    if (navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  // Text and level files differ between editions of 1.21, so those only have
  // to be there; the rest must be the exact files the game rules depend on.
  const exact = (f) => /\.(rff|art|ar_)$/i.test(f.name);
  async function get(f) {
    try {
      const file = await (await dir.getFileHandle(f.name)).getFile();
      return file.size && (!exact(f) || file.size === f.size) ? file : null;
    } catch (e) { return null; }
  }
  async function writer(f) {
    const w = await (await dir.getFileHandle(f.name, { create: true })).createWritable();
    return {
      write: (b) => w.write(b), close: () => w.close(),
      // An interrupted save leaves an empty file, which doesn't count as one.
      abort: () => w.abort().catch(() => {}),
    };
  }
  async function missing(need) {
    const out = [];
    for (const f of list) if ((!need || f.need === need) && !(await get(f))) out.push(f);
    return out;
  }
  async function all() {
    const out = new Map();
    for (const f of list) { const b = await get(f); if (b) out.set(f.name, b); }
    return out;
  }
  async function matches(f, blob) {
    if (blob.size !== f.size) return false;
    for (let i = 0; i < f.pieces.length; i++)
      if (await hex(await blob.slice(i * PEERFILES_PIECE, (i + 1) * PEERFILES_PIECE).arrayBuffer()) !== f.pieces[i]) return false;
    return true;
  }
  // Those a guest can check against their own list.
  async function shareable() {
    const out = new Map();
    for (const f of list) { const b = await get(f); if (b && await matches(f, b)) out.set(f.name, b); }
    return out;
  }

  // Takes what it recognises from the files given. Returns {added, wrong}.
  async function add(files, report) {
    const wanted = new Map(list.map((f) => [f.name.toLowerCase(), f]));
    let added = 0;
    const wrong = [];
    for (const file of files) {
      const f = wanted.get(file.name.toLowerCase());
      if (!f) continue;
      report(`Checking ${f.name}…`);
      if (exact(f) && !(await matches(f, file))) { wrong.push(f.name); continue; }
      const w = await writer(f);
      try { await w.write(file); await w.close(); } catch (e) { await w.abort(); throw e; }
      added++;
    }
    return { added, wrong };
  }
  // Every file in what was dropped, looking inside folders.
  async function dropped(data) {
    const out = [];
    const walk = async (entry) => {
      if (entry.isFile) out.push(await new Promise((ok, bad) => entry.file(ok, bad)));
      else if (entry.isDirectory) {
        const r = entry.createReader();
        for (;;) {
          const some = await new Promise((ok, bad) => r.readEntries(ok, bad));
          if (!some.length) break;
          for (const e of some) await walk(e);
        }
      }
    };
    const entries = [...data.items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!entries.length) return [...data.files];
    for (const e of entries) await walk(e);
    return out;
  }

  // Copies files from the host. client: a PeerFilesClient whose player has
  // confirmed they own the game. Files the host lacks are skipped unless the
  // game can't start without them.
  async function fromHost(client, files, onProgress, signal) {
    const offered = new Map((await client.list()).map((f) => [f.name, f.size]));
    for (const f of files) if (f.need === 'base' && offered.get(f.name) !== f.size) throw new Error(`The host can't share ${f.name}.`);
    const take = files.filter((f) => offered.get(f.name) === f.size);
    const total = take.reduce((n, f) => n + f.size, 0);
    let got = 0;
    client.onBytes = (n) => { got += n; if (!signal.aborted) onProgress(Math.min(got, total), total); };
    for (const f of take) {
      const w = await writer(f);
      try { await client.download(f, (b) => w.write(b), signal); await w.close(); } catch (e) { await w.abort(); throw e; }
    }
  }
  return { open, get, missing, all, shareable, add, dropped, fromHost };
})();

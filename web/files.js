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

  // The entries of a zip, as [{name, size, blob()}]. GOG's Linux installers
  // (.sh) are a script with a zip on the end, so this reads those too.
  async function readZip(file) {
    const u8 = async (a, b) => new DataView(await file.slice(a, b).arrayBuffer());
    const tailAt = Math.max(0, file.size - 65557), tail = await u8(tailAt, file.size);
    let e = tail.byteLength - 22;
    while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) return null;
    const count = tail.getUint16(e + 10, true), dirSize = tail.getUint32(e + 12, true), dirAt = tail.getUint32(e + 16, true);
    if (count === 0xffff || dirAt === 0xffffffff) throw new Error('This zip is too big to read here. Unpack it and choose the folder.');
    // Offsets may or may not count what comes before the zip.
    const start = tailAt + e - dirSize, shift = start - dirAt;
    if (start < 0 || shift < 0) throw new Error('The zip is damaged.');
    const d = await u8(start, start + dirSize), out = [], text = new TextDecoder();
    for (let at = 0; at + 46 <= d.byteLength && d.getUint32(at, true) === 0x02014b50;) {
      const flags = d.getUint16(at + 8, true), method = d.getUint16(at + 10, true), packed = d.getUint32(at + 20, true), size = d.getUint32(at + 24, true);
      const n = d.getUint16(at + 28, true), where = d.getUint32(at + 42, true) + shift;
      const path = text.decode(new Uint8Array(d.buffer, at + 46, n));
      at += 46 + n + d.getUint16(at + 30, true) + d.getUint16(at + 32, true);
      out.push({ name: path.split(/[\\/]/).pop(), size, blob: async () => {
        if (flags & 1) throw new Error('This zip has a password. Unpack it and choose the folder.');
        if (method !== 0 && method !== 8) throw new Error('This zip is packed in a way this page can\'t read. Unpack it and choose the folder.');
        const h = await u8(where, where + 30), from = where + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const data = file.slice(from, from + packed);
        return method ? new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob() : data;
      } });
    }
    return out;
  }

  // Takes what it recognises from the files given, looking inside zips and
  // GOG's Linux installers. Returns {added, wrong, installer}: installer is
  // true if there was a Windows installer, which this can't read.
  async function add(files, report) {
    const wanted = new Map(list.map((f) => [f.name.toLowerCase(), f]));
    const added = new Set(), wrong = new Set();
    let installer = false;
    const save = async (name, getBlob) => {
      const f = wanted.get(name.toLowerCase());
      if (!f || added.has(f.name)) return;
      report(`Installing ${f.name}, ${added.size + 1} of ${list.length}`, added.size / list.length);
      const blob = await getBlob();
      if (!blob.size || (exact(f) && !(await matches(f, blob)))) { wrong.add(f.name); return; }
      const w = await writer(f);
      try { await w.write(blob); await w.close(); } catch (e) { await w.abort(); throw e; }
      added.add(f.name);
    };
    const archive = /\.(zip|sh)$/i;
    // GOG's Linux download is a zip with the installer in it.
    const unpack = async (name, blob, depth) => {
      report(`Looking inside ${name}…`);
      for (const entry of await readZip(blob) || [])
        if (!archive.test(entry.name)) await save(entry.name, entry.blob);
        else if (depth < 2 && entry.size > 1e6) await unpack(entry.name, await entry.blob(), depth + 1);
    };
    for (const file of files) {
      if (archive.test(file.name)) await unpack(file.name, file, 0);
      else if (/^setup_.*\.exe$/i.test(file.name)) installer = true;
      else await save(file.name, async () => file);
    }
    // A folder can hold several versions of a file; one good one is enough.
    for (const n of added) wrong.delete(n);
    return { added: added.size, wrong: [...wrong], installer };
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

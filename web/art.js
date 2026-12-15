// Reads Blood's own art out of the player's installed files, so the page's
// menu can be drawn with it. None of that art is part of this site.
//
//   const art = await BloodArt.open(files)   // Map of name -> Blob
//   await art.load([2046, 2038])             // tiles
//   art.draw(ctx, tile, x, y, {shade})       // at its top left corner
//   art.text(string, font, shade)            // a canvas
'use strict';

class BloodArt {
  static async open(files) {
    const a = new BloodArt();
    a.files = files;
    a.arts = [];        // {blob, first, last, head}
    a.tiles = new Map();
    a.drawn = new Map();
    for (const [name, blob] of files) {
      if (!/^TILES\d{3}\.ART$/i.test(name)) continue;
      const h = new DataView(await blob.slice(0, 16).arrayBuffer());
      a.arts.push({ blob, first: h.getInt32(8, true), last: h.getInt32(12, true) });
    }
    await a.openArchive([...files].find(([n]) => /^BLOOD\.RFF$/i.test(n))[1]);
    a.pal = await a.resource('BLOOD', 'PAL');
    a.shades = await a.resource('NORMAL', 'PLU');   // 64 rows of 256
    return a;
  }

  // ---- BLOOD.RFF: a dictionary of named resources, lightly scrambled
  static unscramble(bytes, length, key) {
    for (let i = 0; i < length; i++) bytes[i] ^= ((key + i) & 0xffff) >> 1;
  }
  async openArchive(blob) {
    const h = new DataView(await blob.slice(0, 32).arrayBuffer());
    const version = h.getUint16(4, true), at = h.getUint32(8, true), count = h.getUint32(12, true);
    const raw = new Uint8Array(await blob.slice(at, at + count * 48).arrayBuffer());
    if ((version & 0xff00) === 0x300) BloodArt.unscramble(raw, raw.length, at + (version & 0xff) * at);
    const d = new DataView(raw.buffer), text = (o, n) => String.fromCharCode(...raw.subarray(o, o + n)).replace(/\0.*$/, '');
    this.archive = blob;
    this.entries = new Map();
    for (let o = 0; o < raw.length; o += 48)
      this.entries.set(`${text(o + 36, 8)}.${text(o + 33, 3)}`.toUpperCase(), { at: d.getUint32(o + 16, true), size: d.getUint32(o + 20, true), scrambled: raw[o + 32] & 16 });
  }
  async resource(name, type) {
    const e = this.entries.get(`${name}.${type}`);
    if (!e) throw new Error(`${name}.${type} is missing from BLOOD.RFF`);
    const b = new Uint8Array(await this.archive.slice(e.at, e.at + e.size).arrayBuffer());
    if (e.scrambled) BloodArt.unscramble(b, Math.min(256, b.length), 0);
    return b;
  }

  // ---- TILES###.ART: 8-bit pictures, stored in columns
  async load(numbers) {
    for (const n of numbers) {
      if (this.tiles.has(n)) continue;
      const f = this.arts.find((x) => n >= x.first && n <= x.last);
      if (!f) continue;
      if (!f.at) {
        const c = f.last - f.first + 1, d = new DataView(await f.blob.slice(16, 16 + c * 8).arrayBuffer());
        f.size = []; f.anim = []; f.at = [];
        let at = 16 + c * 8;
        for (let i = 0; i < c; i++) {
          const w = d.getInt16(i * 2, true), h = d.getInt16((c + i) * 2, true);
          f.size.push([w, h]); f.anim.push(d.getUint32((c + i) * 4, true)); f.at.push(at);
          at += w * h;
        }
      }
      const i = n - f.first, [w, h] = f.size[i];
      this.tiles.set(n, { w, h, ox: (f.anim[i] >> 8) << 24 >> 24, oy: (f.anim[i] >> 16) << 24 >> 24,
        data: w && h ? new Uint8Array(await f.blob.slice(f.at[i], f.at[i] + w * h).arrayBuffer()) : null });
    }
  }
  // A tile as a canvas. shade: 0 as painted, 63 black.
  picture(n, shade = 0) {
    const t = this.tiles.get(n);
    if (!t || !t.data) return null;
    shade = Math.max(0, Math.min(63, Math.round(shade)));
    const key = n * 64 + shade;
    if (this.drawn.has(key)) return this.drawn.get(key);
    const c = document.createElement('canvas');
    c.width = t.w; c.height = t.h;
    const x = c.getContext('2d'), img = x.createImageData(t.w, t.h), out = new Uint32Array(img.data.buffer);
    for (let i = 0; i < t.w; i++) for (let j = 0; j < t.h; j++) {
      const p = t.data[i * t.h + j];
      if (p === 255) continue;
      const q = this.shades[shade * 256 + p] * 3;
      out[j * t.w + i] = (255 << 24 | this.pal[q + 2] << 16 | this.pal[q + 1] << 8 | this.pal[q]) >>> 0;
    }
    x.putImageData(img, 0, 0);
    this.drawn.set(key, c);
    return c;
  }
  draw(ctx, n, x, y, { shade = 0 } = {}) { const p = this.picture(n, shade); if (p) ctx.drawImage(p, x, y); }

  // ---- Lettering. Fonts are 96 tiles each, from the space character on.
  static FONTS = [{ tile: 4096, space: 0 }, { tile: 4192, space: 1 }, { tile: 4288, space: 1 }, { tile: 4384, space: 1 }];
  async loadFont(i) {
    const f = BloodArt.FONTS[i], ns = Array.from({ length: 96 }, (_, k) => f.tile + k);
    await this.load(ns);
    f.height = Math.max(...ns.map((n) => (this.tiles.get(n) || { h: 0 }).h));
  }
  text(string, font = 1, shade = 0) {
    const f = BloodArt.FONTS[font], c = document.createElement('canvas');
    const glyphs = [...string].map((ch) => f.tile + ((ch.charCodeAt(0) - 32) & 127)).filter((n) => { const t = this.tiles.get(n); return t && t.w && t.h; });
    c.width = Math.max(1, glyphs.reduce((w, n) => w + this.tiles.get(n).w + f.space, 1));
    c.height = f.height + 1;
    const x = c.getContext('2d');
    // With the game's own one-pixel shadow.
    for (const [d, s] of [[1, 63], [0, shade]]) { let at = d; for (const n of glyphs) { this.draw(x, n, at, d, { shade: s }); at += this.tiles.get(n).w + f.space; } }
    return c;
  }

  // ---- QAV animations, such as BDRIP, the blood along the top of the menu
  async loadAnimation(name) {
    const b = await this.resource(name, 'QAV'), d = new DataView(b.buffer, b.byteOffset);
    const count = d.getInt32(8, true), a = { ticks: d.getInt32(12, true), length: d.getInt32(16, true), x: d.getInt32(20, true), y: d.getInt32(24, true), frames: [] };
    const used = new Set();
    for (let i = 0; i < count; i++) {
      const tiles = [];
      for (let k = 0; k < 8; k++) {
        const o = 36 + i * 204 + 12 + k * 24, n = d.getInt32(o, true);
        if (n <= 0) continue;
        used.add(n);
        tiles.push({ n, x: d.getInt32(o + 4, true), y: d.getInt32(o + 8, true), scale: d.getInt32(o + 12, true) / 65536, stat: d.getInt32(o + 16, true), shade: d.getInt8(o + 20), angle: d.getUint16(o + 22, true) });
      }
      a.frames.push(tiles);
    }
    await this.load(used);
    return a;
  }
  // time in seconds; dx moves the whole animation.
  drawAnimation(ctx, a, time, dx = 0) {
    const frame = a.frames[Math.min(a.frames.length - 1, Math.floor(time * 120 % a.length / a.ticks))];
    for (const s of frame) {
      const p = this.picture(s.n, s.shade), t = this.tiles.get(s.n);
      if (!p) continue;
      ctx.save();
      ctx.translate(a.x + s.x + dx, a.y + s.y);
      if (s.angle) ctx.rotate(s.angle * Math.PI / 1024);
      ctx.scale(s.scale, s.stat & 4 ? -s.scale : s.scale);
      if (s.stat & 33) ctx.globalAlpha = 0.6;
      if (s.stat & 16) ctx.drawImage(p, 0, 0); else ctx.drawImage(p, -((t.w >> 1) + t.ox), -((t.h >> 1) + t.oy));
      ctx.restore();
    }
  }
}

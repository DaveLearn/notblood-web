// How the page looks: a dripping backdrop, stone titles and menu lettering.
// With the game installed it is all drawn from the player's own files (see
// art.js). Before that, from nothing but the code below.
'use strict';

const bloodMenu = (() => {
  const TITLE = 2046, PLATE = 2038;   // the gargoyle, and the bar behind menu titles
  let art = null, drip = null, scene, home = false, running = false;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Sizes a canvas in the game's pixels, which are 1.2 times as tall as wide.
  const fit = (c, scale = 1) => { c.style.width = `calc(var(--u) * ${c.width * scale / 1.2})`; c.style.height = `calc(var(--u) * ${c.height * scale})`; return c; };
  const make = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

  // A repeatable random number from 0 to 1.
  const noise = (n) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

  // ---- Drawn from scratch
  let wall = null;
  function makeWall(w) {
    wall = make(w, 200);
    const x = wall.getContext('2d'), img = x.createImageData(w, 200), d = img.data;
    for (let j = 0; j < 200; j++) for (let i = 0; i < w; i++) {
      const row = Math.floor(j / 20), at = i + (row % 2) * 22, col = Math.floor(at / 44);
      const edge = j % 20 === 0 || at % 44 === 0, lit = j % 20 === 1 || at % 44 === 1;
      let v = 15 + noise(row * 57 + col * 131) * 10 + noise(i * 3.1 + j * 71.7) * 7 + (lit ? 7 : 0);
      if (edge) v = 3;
      const fade = Math.max(0, 1 - Math.hypot((i - w / 2) / (w * 0.6), (j - 90) / 150));
      const o = (j * w + i) * 4;
      d[o] = v * fade * 1.25; d[o + 1] = v * fade * 0.95; d[o + 2] = v * fade * 0.85; d[o + 3] = 255;
    }
    x.putImageData(img, 0, 0);
  }
  const REDS = ['#3c0000', '#6e0303', '#a30a08', '#d8231a'];
  function ownDrips(x, w, time) {
    for (let i = 0; i < w; i++) {
      const slow = 6 + 3 * Math.sin(i * 0.11 + time * 0.25) + 2 * Math.sin(i * 0.37 + 2) + noise(Math.floor(i / 3)) * 2;
      const k = Math.floor(i / 17), mid = k * 17 + 4 + Math.floor(noise(k) * 9), off = Math.abs(i - mid);
      const run = off < 3 ? (14 + noise(k + 40) * 26) * (0.5 + 0.5 * Math.sin(time * (0.15 + noise(k + 9) * 0.2) + k)) * (1 - off * off / 12) : 0;
      const h = Math.round(slow + Math.max(0, run));
      x.fillStyle = REDS[1]; x.fillRect(i, 0, 1, h);
      x.fillStyle = REDS[2]; x.fillRect(i, 0, 1, Math.max(0, h - 3));
      x.fillStyle = REDS[0]; x.fillRect(i, h - 1, 1, 1);
      if (off === 1 && run > 4) { x.fillStyle = REDS[3]; x.fillRect(i, h - 5, 1, 3); }
    }
    for (let k = 0; k < w / 34; k++) {
      const life = 2.2 + noise(k + 70) * 3, t = (time + noise(k + 5) * life) % life, n = Math.floor((time + noise(k + 5) * life) / life);
      const px = Math.floor(noise(k * 7 + n) * w), py = 12 + t * t * 60;
      x.fillStyle = REDS[2]; x.fillRect(px, py, 2, 3); x.fillRect(px, py - 1, 1, 1);
      x.fillStyle = REDS[3]; x.fillRect(px, py + 1, 1, 1);
    }
  }
  // The word as carved stone, with blood running out of the letters.
  function carved(word) {
    const w = 190, h = 74, c = make(w, h), x = c.getContext('2d', { willReadFrequently: true });
    x.font = '900 58px Georgia, "Times New Roman", "DejaVu Serif", serif';
    x.textAlign = 'center'; x.textBaseline = 'alphabetic';
    x.fillText(word, w / 2, 50, w - 8);
    const img = x.getImageData(0, 0, w, h), d = img.data, solid = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) solid[i] = d[i * 4 + 3] > 110 ? 1 : 0;
    const on = (i, j) => i >= 0 && j >= 0 && i < w && j < h && solid[j * w + i];
    d.fill(0);
    const put = (i, j, r, g, b) => { if (i < 0 || j < 0 || i >= w || j >= h) return; const o = (j * w + i) * 4; d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255; };
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (on(i, j)) {
        let v = 92 + noise(i * 1.7 + j * 93.1) * 34 - j * 0.5;
        if (!on(i - 1, j) || !on(i, j - 1)) v += 60;
        if (!on(i + 1, j) || !on(i, j + 1)) v -= 50;
        put(i, j, v, v * 0.97, v * 0.93);
      } else if (on(i - 1, j - 1) || on(i - 2, j - 2)) put(i, j, 8, 4, 4);
    }
    for (let k = 0; k < 13; k++) {
      const i = 12 + Math.floor(noise(k + 300) * (w - 24)); let j = 8 + Math.floor(noise(k + 400) * 34);
      while (j < h && !on(i, j)) j++;
      const len = 10 + noise(k + 500) * 26;
      for (let n = 0; n < len && j + n < h - 1; n++) { put(i, j + n, 168, 12, 8); put(i + 1, j + n, 104, 4, 4); if (n > len - 5) put(i - 1, j + n, 130, 8, 6); }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  // ---- The backdrop, 200 lines high and as wide as the window's shape
  function paint(ms) {
    if (!running) return;
    if (!reduced) setTimeout(() => requestAnimationFrame(paint), 50);
    const w = Math.max(160, Math.round(240 * innerWidth / Math.max(1, innerHeight)));
    if (scene.width !== w || scene.height !== 200) { scene.width = w; scene.height = 200; wall = null; }
    const x = scene.getContext('2d'), time = ms / 1000;
    x.imageSmoothingEnabled = false;
    x.fillStyle = '#000'; x.fillRect(0, 0, w, 200);
    if (!art) {
      if (!wall) makeWall(w);
      x.drawImage(wall, 0, 0);
      ownDrips(x, w, time);
      return;
    }
    const left = Math.round((w - 320) / 2);
    if (!home) art.draw(x, TITLE, left, 0, { shade: 44 });
    for (let dx = left - 320 * Math.ceil(Math.max(0, left) / 320); dx < w; dx += 320) art.drawAnimation(x, drip, time, dx);
  }

  // ---- Titles and menu items. Their text stays in the page for screen
  // readers; what is seen is a picture of it.
  function dress(el) {
    const text = el.dataset.text || (el.dataset.text = el.textContent.trim());
    if (el.classList.contains('logo')) {
      const c = art ? make(320, 200) : carved(text.toUpperCase());
      if (art) art.draw(c.getContext('2d'), TITLE, 0, 0);
      el.replaceChildren(fit(c, art ? 0.62 : 1));
      el.setAttribute('aria-label', text);
      return;
    }
    if (!art) { el.textContent = text; el.classList.remove('drawn'); return; }
    let c = art.text(text.toUpperCase(), 1, 0);
    if (el.classList.contains('plate')) {
      const p = make(Math.max(142, c.width + 16), 22), x = p.getContext('2d'), bar = art.picture(PLATE);
      // Wider words get a longer bar: its ends, and a stretched middle.
      x.imageSmoothingEnabled = false;
      x.drawImage(bar, 0, 0, 20, 22, 0, 0, 20, 22);
      x.drawImage(bar, 20, 0, 102, 22, 20, 0, p.width - 40, 22);
      x.drawImage(bar, 122, 0, 20, 22, p.width - 20, 0, 20, 22);
      x.drawImage(c, Math.round((p.width - c.width) / 2), 4);
      c = p;
    }
    el.replaceChildren(fit(c));
    el.classList.add('drawn');
    el.setAttribute('aria-label', text);
  }
  const label = (el, text) => { if (el.dataset.text === text) return; el.dataset.text = text; dress(el); };
  const dressAll = () => { for (const el of document.querySelectorAll('.logo, .plate, .item')) dress(el); };

  return {
    start(canvas) { scene = canvas; running = true; dressAll(); requestAnimationFrame(paint); },
    stop() { running = false; },
    resume() { if (!running) { running = true; requestAnimationFrame(paint); } },
    // Which screen is up: the title screen has the gargoyle in front.
    screen(isHome) { home = isHome; if (reduced && scene) requestAnimationFrame(paint); },
    label,
    async useFiles(files) {
      if (art) return;
      const a = await BloodArt.open(files);
      await a.load([TITLE, PLATE]);
      await a.loadFont(1);
      drip = await a.loadAnimation('BDRIP');
      art = a;
      dressAll();
      if (reduced) requestAnimationFrame(paint);
    },
  };
})();

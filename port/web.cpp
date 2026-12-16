// Display, waiting and quitting in the browser.
#include "web.h"
#include <emscripten.h>

EM_JS(void, js_show, (const uint8_t *pix, int w, int h, const uint8_t *pal, float gamma, float contrast, float saturation), {
    let s = Module.nbScreen;
    const began = performance.now();
    if (!s) {
        const canvas = Module.canvas;
        const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true });
        const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o);
            if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
        const p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, '#version 300 es\n' +
            'out vec2 uv; void main(){ vec2 a = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; uv = vec2(a.x, 1.0 - a.y); gl_Position = vec4(a * 2.0 - 1.0, 0, 1); }'));
        gl.attachShader(p, sh(gl.FRAGMENT_SHADER, '#version 300 es\n' +
            'precision highp float; precision highp usampler2D; uniform usampler2D pix; uniform sampler2D pal; uniform vec3 gcs; in vec2 uv; out vec4 o;\n' +
            'void main(){ ivec2 size = textureSize(pix, 0); ivec2 at = min(ivec2(uv * vec2(size)), size - 1);\n' +
            'vec3 c = texelFetch(pal, ivec2(int(texelFetch(pix, at, 0).r), 0), 0).rgb;\n' +
            'c = max(c * gcs.y - (gcs.y - 1.0) * 0.5, 0.0); c = pow(c, vec3(1.0 / gcs.x));\n' +
            'o = vec4(mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, gcs.z), 1); }'));
        gl.linkProgram(p); gl.useProgram(p);
        const tex = (unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
            for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
            for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE); };
        tex(1); tex(0);
        gl.uniform1i(gl.getUniformLocation(p, 'pix'), 0);
        gl.uniform1i(gl.getUniformLocation(p, 'pal'), 1);
        gl.bindVertexArray(gl.createVertexArray());
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        s = Module.nbScreen = { gl, w: 0, h: 0, frames: 0, work: 0, gcs: gl.getUniformLocation(p, 'gcs') };
    }
    const gl = s.gl, canvas = gl.canvas;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, HEAPU8, pal);
    gl.activeTexture(gl.TEXTURE0);
    if (s.w !== w || s.h !== h) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, w, h, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, HEAPU8, pix);
        s.w = w; s.h = h;
        if (Module.nbResized) Module.nbResized(w, h);
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED_INTEGER, gl.UNSIGNED_BYTE, HEAPU8, pix);
    gl.uniform3f(s.gcs, gamma, contrast, saturation);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    s.frames++;
    if (Module.nbLast) s.work += performance.now() - Module.nbLast;   // ms spent on frames, for the console's fps line
    s.upload = performance.now() - began;
});

// Waits for the display's next frame, and keeps an even rhythm. On a fast
// display (144 Hz, say) drawing can take longer than one refresh but less than
// two. Showing each picture as soon as it's done would leave some up for one
// refresh and others for two, which looks like stutter; so then every picture
// gets two. Never fewer than about 60 a second: the page lowers the
// resolution instead (see index.html).
//
// Browsers stop display frames for hidden tabs and slow page timers to one a
// second, so while hidden the beat comes from a timer in a small Worker.
EM_ASYNC_JS(void, js_next_frame, (), {
    await new Promise((resolve) => {
        const p = Module.nbPace ??= { beat: 1000 / 60, every: 1, most: 1, slow: 0, typical: 0, began: 0, last: 0, held: 0, good: 0, need: 3, gaps: [], work: [] };
        if (Module.nbLast) p.work.push(performance.now() - Module.nbLast - p.held);
        p.held = 0;
        if (p.work.length >= 90) {
            p.slow = p.work.sort((a, b) => a - b)[80];      // 9 in 10 are faster than this
            p.typical = p.work[45];
            p.work = [];
            p.most = Math.max(1, Math.floor(17.5 / p.beat));
            const fits = Math.ceil(p.slow / (0.97 * p.beat));
            // Faster again only after a while with room to spare, and longer each time it didn't last
            if (fits > p.every) { if (p.every < p.most) p.need = Math.min(40, p.need * 2); p.every = Math.min(p.most, fits); p.good = 0; }
            else if (Math.ceil(p.slow / (0.85 * p.beat)) < p.every) { if (++p.good >= p.need) { p.every--; p.good = 0; } }
            else p.good = 0;
        }
        if (!Module.nbBeat) {
            Module.nbBeat = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 16)'], { type: 'text/javascript' })));
            Module.nbBeat.onmessage = () => { if (document.hidden && Module.nbWake && performance.now() - Module.nbLast >= 30) Module.nbWake(); };
        }
        let id = 0;
        const done = () => { Module.nbWake = null; cancelAnimationFrame(id); Module.nbLast = performance.now(); resolve(); };
        const refresh = (t) => {
            // The display's own rhythm is the shortest gap that keeps coming back
            const gap = t - p.last;
            p.last = t;
            if (gap > 2 && gap < 40) p.gaps.push(gap);
            if (p.gaps.length >= 60) { p.beat = p.gaps.sort((a, b) => a - b)[12]; p.gaps = []; }
            if (t - p.began < (p.every - 0.5) * p.beat) { id = requestAnimationFrame(refresh); return; }
            p.began = t;
            done();
        };
        Module.nbWake = done;
        id = requestAnimationFrame(refresh);
    });
});

// When each picture gets two refreshes, one that's done early would also be
// seen a refresh early. Returns whether to hold it back until the next.
EM_JS(int, js_early, (), {
    const p = Module.nbPace;
    return p && p.every > 1 && !document.hidden && performance.now() - p.began < (p.every - 1) * p.beat ? 1 : 0;
});
EM_ASYNC_JS(void, js_hold, (), {
    const from = performance.now();
    await new Promise((resolve) => {
        const id = requestAnimationFrame((t) => { Module.nbPace.last = t; clearTimeout(late); resolve(); });
        const late = setTimeout(() => { cancelAnimationFrame(id); resolve(); }, 50);    // the tab was hidden meanwhile
    });
    Module.nbPace.held = performance.now() - from;
});

EM_ASYNC_JS(void, js_breathe, (), {
    await new Promise((resolve) => {
        if (!Module.nbPort) { Module.nbPort = new MessageChannel(); }
        Module.nbPort.port1.onmessage = resolve;
        Module.nbPort.port2.postMessage(0);
    });
});

static double lastYield;
static bool drawing;   // between web_BeginFrame and web_ShowFrame
unsigned web_turns = 1;

void web_ShowFrame(const uint8_t *pixels, int w, int h, const uint8_t *palette, float gamma, float contrast, float saturation)
{
    drawing = false;
    if (js_early()) js_hold();
    if (pixels) js_show(pixels, w, h, palette, gamma, contrast, saturation);
    js_next_frame();
    web_turns++;
    lastYield = emscripten_get_now();
}

void web_BeginFrame(void) { drawing = true; }

void web_Yield(void)
{
    // Letting the browser go on while a picture is being made would make it miss
    // its refresh, or be drawn over before it was ever seen. If it takes this
    // long, something is waiting.
    if (drawing && emscripten_get_now() - lastYield < 250) return;
    drawing = false;
    if (emscripten_get_now() - lastYield < 8) return;
    js_breathe();
    web_turns++;
    lastYield = emscripten_get_now();
}

EM_JS(int, js_in_match, (), { return Module.qznet ? 1 : 0; });
bool web_InMatch(void) { return js_in_match(); }
EM_JS(void, js_ended, (int code), { Module.nbEnded(code); });
void web_Ended(int code) { js_ended(code); }

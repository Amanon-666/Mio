// A background of your own. The picture is scaled, measured and stored once in
// this browser and never uploaded. Both light and dark colours come from those
// measurements, so changing mode, accent or strength reads no pixels again.
window.MioBackdrop = (() => {
  const root = document.documentElement;
  const key = "mio.backdrop.v1";
  const initialStrength = .5;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  /* Colour. Hues are compared in OKLab, contrast is the WCAG ratio. */
  const linear = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  const gamma = c => c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055;
  function lab([r, g, b]) {
    [r, g, b] = [linear(r), linear(g), linear(b)];
    const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
    const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
    const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
    return [.2104542553 * l + .793617785 * m - .0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + .4505937099 * s,
      .0259040371 * l + .7827717662 * m - .808675766 * s];
  }
  // Give up chroma, never lightness, when a colour falls outside sRGB.
  function ink(L, C, hue) {
    for (;; C *= .92) {
      const a = C * Math.cos(hue * Math.PI / 180), b = C * Math.sin(hue * Math.PI / 180);
      const l = (L + .3963377774 * a + .2158037573 * b) ** 3;
      const m = (L - .1055613458 * a - .0638541728 * b) ** 3;
      const s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
      const rgb = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
        -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
      if (C < .002 || rgb.every(c => c > -.001 && c < 1.001)) return rgb.map(c => gamma(clamp(c, 0, 1)));
    }
  }
  const light = ([r, g, b]) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  function contrast(a, b) {
    const [x, y] = [light(a), light(b)];
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  }
  const mix = (a, b, share) => a.map((c, i) => c * share + b[i] * (1 - share));
  const hex = rgb => rgb.map(c => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
  const apart = (a, b) => Math.abs((a - b + 540) % 360 - 180);
  // Yellow turns to mud once it is dark enough to read on white. There it
  // steps aside to amber or leaf green. Dark mode keeps the yellow itself.
  const steady = hue => hue > 72 && hue < 122 ? hue < 97 ? 60 : 136 : hue;
  /* Sand, straw and olive make fine pictures and dull interfaces: the light
     theme can only show them as brown, and whole panels tinted with them look
     stained. Unless someone picks such a colour, controls take Mio's own
     violet there, and the neutrals always stay on the cool side. */
  const iris = [288, .135], drab = hue => hue > 38 && hue < 142;
  const offered = meta => drab(meta.hues[0][0]) ? [...meta.hues, iris] : meta.hues;
  // Records from before the violet kept 0 for a colour nobody had chosen.
  const chosen = meta => meta.chosen || meta.pick > 0;
  function picked(meta) {
    const hues = offered(meta);
    return chosen(meta) && hues[meta.pick] ? meta.pick : hues === meta.hues ? 0 : hues.length - 1;
  }

  // How much of the picture is left at night (backdrop.css dims it as well).
  const night = .62;

  // How much of the surface colour each area lays over the picture. The loop
  // tests the least favourable part of this very picture. The upper bound
  // keeps the picture recognisable even behind text.
  const derived = new Map();
  function derive(meta, dark) {
    const name = [meta.id, picked(meta), dark].join();
    if (!derived.has(name)) {
      if (derived.size > 24) derived.clear();
      derived.set(name, solve(meta, dark));
    }
    return derived.get(name);
  }
  function solve(meta, dark) {
    const [found, accentChroma] = offered(meta)[picked(meta)];
    const cool = !drab(meta.base[0]), hue = cool ? meta.base[0] : drab(found) ? iris[0] : found;
    const tint = cool ? clamp(meta.base[1] / .045, .25, 1) : .7;
    const accentHue = dark ? found : steady(found);
    const tone = (L, C) => ink(L, C * tint, hue);
    const bg = dark ? tone(.215, .022) : tone(.985, .008);
    const panel = dark ? tone(.265, .026) : tone(.997, .003);
    const rail = dark ? tone(.2, .024) : tone(.962, .016);
    // Ink a little stronger than usual needs less of a veil to be read on.
    const text = dark ? tone(.95, .012) : tone(.235, .03);
    const muted = dark ? tone(.83, .022) : tone(.38, .034);
    const seen = colour => dark ? mix(colour, bg, night) : colour;
    const worst = seen(dark ? meta.high : meta.low), middling = seen(mix(meta.low, meta.high, .5));
    function cover(base, least, most, body, note) {
      let share = least;
      for (; share < most; share += .01) {
        const under = mix(base, worst, share);
        if (contrast(text, under) >= body && contrast(muted, under) >= note) break;
      }
      return Math.min(share, most);
    }
    // "read" is the column of a conversation, "top" the strip of its title.
    const wash = {read:cover(bg, dark ? .54 : .42, dark ? .66 : .57, 4.5, 3), top:cover(bg, .26, .44, 4, 2.4),
      rail:cover(rail, .54, .7, 5.5, 3.6), doc:cover(bg, .76, .88, 7, 4.5)};
    const grounds = [panel, mix(bg, middling, wash.read), mix(rail, middling, wash.rail)];
    // Move only in lightness until every reading surface can carry the colour.
    function strong(chroma, at) {
      for (let L = dark ? .78 : .54; ; L += dark ? .01 : -.01) {
        const colour = ink(L, chroma, at);
        if (L < .24 || L > .95 || grounds.every(ground => contrast(colour, ground) >= 4.5)) return colour;
      }
    }
    const accent = strong(clamp(accentChroma * 1.15, dark ? .075 : .085, dark ? .13 : .17), accentHue);
    const link = strong(.105, apart(accentHue, 242) < 24 ? 218 : 242);
    const warn = strong(.16, apart(accentHue, 36) < 24 ? 72 : 36);
    return {wash, accent, inks:[bg, panel, rail, text, muted, accent,
      dark ? tone(.335, .024) : tone(.9, .02), dark ? tone(.19, .016) : tone(.977, .01),
      link, strong(.1, 158), warn].map(hex).join("")};
  }

  /* One small look at the picture: its hues, its extremes and its subject. */
  function study(pixels, w, h) {
    const cells = [], bins = Array.from({length:36}, () => ({weight:0, chroma:0, x:0, y:0}));
    let a = 0, b = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255], c = lab(rgb);
      const chroma = Math.hypot(c[1], c[2]), hue = (Math.atan2(c[2], c[1]) * 180 / Math.PI + 360) % 360;
      cells.push({rgb, L:c[0], chroma, hue, y:light(rgb)});
      a += c[1]; b += c[2];
      if (chroma < .03 || c[0] < .2 || c[0] > .96) continue;
      // Skin and paper are large and pale. They set the mood, not the accent.
      const pale = hue > 40 && hue < 85 && chroma < .09 && c[0] > .7;
      const weight = chroma ** 1.3 * (pale ? .3 : 1), bin = bins[Math.floor(hue / 10) % 36];
      bin.weight += weight; bin.chroma += chroma * weight;
      bin.x += Math.cos(hue * Math.PI / 180) * weight; bin.y += Math.sin(hue * Math.PI / 180) * weight;
    }
    const near = i => [-1, 0, 1].map(d => bins[(i + d + 36) % 36]);
    const totals = bins.map((_, i) => near(i).reduce((sum, bin) => sum + bin.weight, 0));
    const hues = [], strongest = Math.max(...totals);
    for (const i of totals.map((_, i) => i).sort((x, y) => totals[y] - totals[x])) {
      if (!totals[i] || totals[i] < strongest * .05 || hues.length === 5) break;
      const sum = field => near(i).reduce((total, bin) => total + bin[field], 0);
      const hue = (Math.atan2(sum("y"), sum("x")) * 180 / Math.PI + 360) % 360;
      if (hues.every(([other]) => apart(other, hue) >= 32 && apart(steady(other), steady(hue)) >= 24)) hues.push([+hue.toFixed(1), +(sum("chroma") / totals[i]).toFixed(3)]);
    }
    // A black and white picture keeps Mio's own violet.
    if (!hues.length) hues.push([300, .1]);
    a /= cells.length; b /= cells.length;
    const amount = Math.hypot(a, b);
    const base = amount > .006 ? [+((Math.atan2(b, a) * 180 / Math.PI + 360) % 360).toFixed(1), +amount.toFixed(3)] : [hues[0][0], .012];

    const order = [...cells].sort((x, y) => x.y - y.y), edge = Math.max(1, Math.round(cells.length * .03));
    const mean = part => [0, 1, 2].map(i => +(part.reduce((sum, cell) => sum + cell.rgb[i], 0) / part.length).toFixed(3));

    // Detail and colour mark the subject. The edges count for less, and skin
    // beside something dark counts for more: that is usually a face and hair.
    const at = (x, y) => cells[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];
    const pull = cells.map((cell, i) => {
      const x = i % w, y = Math.floor(i / w);
      const centre = Math.exp(-1.6 * ((x / w - .5) ** 2 + (y / h - .45) ** 2));
      const skin = cell.hue > 20 && cell.hue < 85 && cell.chroma > .02 && cell.chroma < .11 && cell.L > .66;
      const face = skin && [[-3, 0], [3, 0], [0, -3], [0, 3]].some(([dx, dy]) => at(x + dx, y + dy).L < cell.L - .3);
      return (Math.abs(cell.L - at(x + 1, y).L) + Math.abs(cell.L - at(x, y + 1).L) + cell.chroma * .5 + (face ? .12 : 0)) * centre;
    });
    const bar = pull.reduce((sum, p) => sum + p, 0) / pull.length * 1.5;
    const columns = Array(w).fill(0), rows = Array(h).fill(0);
    pull.forEach((p, i) => { if (p > bar) { columns[i % w] += p; rows[Math.floor(i / w)] += p; } });
    function reach(line, share) {
      const goal = line.reduce((sum, p) => sum + p, 0) * share;
      let sum = 0, i = 0;
      if (goal) while ((sum += line[i]) < goal && i < line.length - 1) i++;
      return +((goal ? i + .5 : line.length * share) / line.length).toFixed(3);
    }
    // Across, the middle of the subject. Down, where it starts and ends.
    return {hues, base, low:mean(order.slice(0, edge)), high:mean(order.slice(-edge)),
      across:reach(columns, .5), down:[reach(rows, .08), reach(rows, .88)]};
  }

  // Where the picture sits in the window. Only the window's size counts, so the
  // framing is the same on every page and holds still while panels open, the
  // list folds away or a conversation begins. The subject belongs beside the
  // list and above the composer.
  const list = () => innerWidth > 980 ? clamp(innerWidth * .21, 242, 268) : 0;
  const middle = meta => meta.hand || [meta.across, (meta.down[0] + meta.down[1]) / 2];
  const upright = meta => meta.width / meta.height < (innerWidth - list()) / innerHeight * .55;
  function compose(meta) {
    const {width:w, height:h, hand} = meta, W = innerWidth, H = innerHeight;
    // An upright picture in a wide window stands whole at the side.
    if (upright(meta)) return {left:W - H * w / h, top:0, width:H * w / h, height:H};
    const upper = Math.min(56, H * .1), lower = H - clamp(H * .27, 130, 220);
    const target = [(list() + W) / 2, (upper + lower) / 2], base = Math.max(W / w, H / h);
    const point = middle(meta).map(v => clamp(v, .02, .98));
    let scale = base;
    if (hand) {
      // Zoom only as far as the point needs to arrive, so that placing it also
      // works when the picture has nothing to spare in one direction.
      const reachable = Math.max(...[[w, W], [h, H]].flatMap(([size, view], i) =>
        [target[i] / (point[i] * size), (view - target[i]) / ((1 - point[i]) * size)]));
      scale = clamp(reachable, base, base * 1.35);
    } else {
      // Left alone, the picture only covers the window. What has to go is taken
      // from the floor: the measured top, with room for hair, stays in view.
      const top = Math.max(0, meta.down[0] - .08), free = (lower - upper) / (base * h);
      point[1] = Math.min(point[1], top + free / 2);
    }
    const shift = (size, view, i) => -clamp(point[i] * size * scale - target[i], 0, Math.max(0, size * scale - view));
    return {left:shift(w, W, 0), top:shift(h, H, 1), width:w * scale, height:h * scale};
  }

  /* The picture itself lives in IndexedDB; a few numbers beside it. */
  function box(mode, run) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("mio-backdrop", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("image");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, work = db.transaction("image", mode), result = run(work.objectStore("image"));
        work.oncomplete = () => { db.close(); resolve(result.result); };
        work.onabort = () => { db.close(); reject(work.error); };
      };
    });
  }
  // The record holds a thumbnail, so a held arrow key must not write it at every
  // step. Whoever reads the record first receives what is still waiting.
  let waiting, timer;
  function save(meta) {
    clearTimeout(timer);
    waiting = null;
    localStorage.setItem(key, JSON.stringify(meta));
  }
  function flush() {
    if (!waiting) return;
    try { save(waiting); }
    catch { notice = "本机存储空间不足，背景设置没有保存。"; redraw(); }
  }
  function later(meta) {
    waiting = meta;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  }
  function read() {
    flush();
    try {
      const meta = JSON.parse(localStorage.getItem(key));
      if (!meta?.id || !meta.hues?.length || !meta.thumb) return null;
      meta.strength = Number.isFinite(meta.strength) ? clamp(meta.strength, 0, 1) : initialStrength;
      return meta;
    } catch { return null; }
  }
  function share(meta) {
    MioAppearance.setPhoto(meta.id, derive(meta, false).inks, derive(meta, true).inks);
  }
  function scaled(image, limit) {
    const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const pen = canvas.getContext("2d", {willReadFrequently:limit < 200});
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    return {canvas, pen};
  }
  function look(image) {
    const {canvas:{width, height}, pen} = scaled(image, 72), {data} = pen.getImageData(0, 0, width, height);
    return {data, width, height, facts:study(data, width, height)};
  }
  function mark(pixels, w, h) {
    let hash = 2166136261 ^ w ^ h << 12;
    for (const value of pixels) hash = Math.imul(hash ^ value, 16777619);
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  async function take(source, {apply = true} = {}) {
    // Use the exact image already on screen, even if the file has changed since.
    const preview = source instanceof HTMLImageElement;
    const image = preview ? source : new Image();
    let meta, blob, url;
    try {
      if (!preview) {
        const file = source instanceof Blob ? source : new Blob([source]);
        if (file.size > 80 * 1024 * 1024) throw Error("图片超过 80 MB，请换一张小一些的。");
        image.src = url = URL.createObjectURL(file);
        try { await image.decode(); } catch { throw Error("无法读取这张图片，请换用 JPEG、PNG 或 WebP。"); }
      }
      const {naturalWidth:w, naturalHeight:h} = image;
      if (Math.min(w, h) < 240) throw Error("图片太小，铺满窗口会模糊。");
      const {data, facts} = look(image);
      const {canvas} = scaled(image, 2560);
      blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .9));
      if (!blob) throw Error("图片处理失败，请换一张试试。");
      const before = read(), palette = root.dataset.palette;
      // The same picture again keeps the colour and the position chosen for it.
      // A new one is meant to be seen, even if the last was turned down to 0.
      const id = mark(data, w, h), again = before?.id === id && before.down;
      meta = {id, width:canvas.width, height:canvas.height, ...facts,
        pick:again ? before.pick : 0, chosen:again ? before.chosen : undefined, hand:again ? before.hand : undefined,
        strength:again ? before.strength : before?.strength || initialStrength,
        thumb:scaled(image, 360).canvas.toDataURL("image/jpeg", .74),
        previous:palette === "photo" ? before?.previous || "mio" : palette};
    } finally { if (url) URL.revokeObjectURL(url); }
    try {
      // Temporary WebKit stores accept bytes but can reject file-backed Blobs.
      const jpeg = await blob.arrayBuffer();
      await box("readwrite", store => store.put({id:meta.id, jpeg}, "current"));
      save(meta);
    } catch (error) {
      if (error.name === "QuotaExceededError") throw Error("本机存储空间不足，背景没有保存。");
      throw Error("无法保存背景，请检查此窗口的本地存储权限。");
    }
    navigator.storage?.persist?.().catch(() => {});
    share(meta);
    if (apply) MioAppearance.usePalette("photo");
    await show();
    redraw();
    return {width:meta.width, height:meta.height, tone:light(mix(meta.low, meta.high, .5)) > .3 ? "light" : "dark",
      colors:offered(meta).map((_, pick) => "#" + hex(derive({...meta, pick, chosen:true}, false).accent))};
  }
  // Two imports in a row finish in the order they were asked for.
  let queue = Promise.resolve();
  function bring(file, options) {
    const run = queue.then(() => take(file, options));
    queue = run.catch(() => {});
    return run;
  }
  function pick() {
    return new Promise((resolve, reject) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.hidden = true;
      input.onchange = () => {
        input.remove();
        if (input.files[0]) bring(input.files[0]).then(resolve, reject);
        else resolve(null);
      };
      input.oncancel = () => { input.remove(); resolve(null); };
      // WebKit may drop a detached input while its file panel is still open.
      document.body.append(input);
      input.click();
    });
  }
  async function reset() {
    const meta = read();
    if (root.dataset.palette === "photo") MioAppearance.usePalette(Object.hasOwn(MioAppearance.palettes, meta?.previous) ? meta.previous : "mio");
    MioAppearance.setPhoto("");
    localStorage.removeItem(key);
    clear();
    redraw();
    await box("readwrite", store => store.delete("current")).catch(() => {});
  }

  /* One still picture behind every page. Moving between pages, scrolling and
     incoming text never touch it. */
  let layer, address, picture, framed, shown = "", ticket = 0, synced = false;
  function clear() {
    ticket++;
    layer?.remove();
    if (address) URL.revokeObjectURL(address);
    layer = address = picture = framed = null;
    shown = "";
    clearTimeout(frostTimer);
    frostTimer = 0;
    frosted = "";
    root.style.removeProperty("--mio-frost");
    delete root.dataset.backdrop;
  }
  // The veils protect text over the picture at full strength. Opacity then
  // fades the picture beneath them, which can only make reading easier.
  function wash(meta) {
    const {wash:cover} = derive(meta, /dark/.test(root.dataset.theme));
    MioAppearance.veil(meta.id, cover);
  }
  function fade(meta) {
    if (!layer) return;
    layer.style.opacity = meta.strength;
    if (meta.strength && !layer.hasAttribute("data-asked")) develop();
    frost();
  }
  function place(meta) {
    framed = meta;
    const image = layer?.firstChild;
    if (!image) return;
    layer.dataset.fit = upright(meta) ? "side" : "cover";
    for (const [side, size] of Object.entries(compose(meta))) image.style[side] = size.toFixed(1) + "px";
    frost();
  }

  /* Frosted glass without a live blur. What lies behind the window's frame
     never moves, so it is blurred once: the picture as it is shown, at an
     eighth of the window, saturated a little and spread three times. Frames
     lay this plate under their tint with a fixed attachment, so it lines up
     with the picture and costs nothing per frame. Menus and dialogs float
     over changing content and keep a real backdrop filter (glass.css). */
  let frostTimer = 0, frosted = "";
  function frost() {
    // Sample the latest framing and opacity during a continuous drag.
    // Restarting the timer on every input would freeze the plate until release.
    if (MioAppearance.backdrop || frostTimer) return;
    frostTimer = setTimeout(paintFrost, frosted ? 90 : 0);
  }
  function blurPass(src, dst, w, h, r, step, span, count) {
    // A running box sum along one axis, clamped at the edges.
    const size = r * 2 + 1;
    for (let line = 0; line < count; line++) {
      const base = line * span;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += src[(base + clamp(i, 0, w - 1) * step) * 4 + c];
        for (let i = 0; i < w; i++) {
          dst[(base + i * step) * 4 + c] = sum / size;
          sum += src[(base + Math.min(w - 1, i + r + 1) * step) * 4 + c] - src[(base + Math.max(0, i - r) * step) * 4 + c];
        }
      }
    }
  }
  function paintFrost() {
    frostTimer = 0;
    const image = layer?.firstChild;
    if (!image?.naturalWidth || !framed) return;
    const scale = 1 / 8, W = Math.max(24, Math.round(innerWidth * scale)), H = Math.max(16, Math.round(innerHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const pen = canvas.getContext("2d", {willReadFrequently: true});
    const style = getComputedStyle(root);
    pen.fillStyle = style.getPropertyValue("--palette-bg").trim() || "#fcfcfe";
    pen.fillRect(0, 0, W, H);
    const box = compose(framed), dark = /dark/.test(root.dataset.theme);
    pen.globalAlpha = clamp(Number(layer.style.opacity) || 0, 0, 1) * (dark ? night : 1);
    pen.imageSmoothingQuality = "high";
    const x = box.left * scale, y = box.top * scale, w = box.width * scale, h = box.height * scale;
    if (layer.dataset.fit === "side") {
      // The same melt into the page as the sharp picture (backdrop.css).
      const piece = document.createElement("canvas");
      piece.width = Math.max(1, Math.round(w)); piece.height = Math.max(1, Math.round(h));
      const p = piece.getContext("2d");
      p.drawImage(image, 0, 0, piece.width, piece.height);
      const fade = p.createLinearGradient(0, 0, piece.width, 0);
      fade.addColorStop(0, "#0000"); fade.addColorStop(.34, "#000");
      p.globalCompositeOperation = "destination-in";
      p.fillStyle = fade; p.fillRect(0, 0, piece.width, piece.height);
      pen.drawImage(piece, x, y);
    } else pen.drawImage(image, x, y, w, h);
    const pixels = pen.getImageData(0, 0, W, H), data = pixels.data, spare = new Uint8ClampedArray(data.length);
    // Glass deepens colour a little, as a vibrant material does.
    for (let i = 0; i < data.length; i += 4) {
      const grey = data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722;
      for (let c = 0; c < 3; c++) data[i + c] = grey + (data[i + c] - grey) * 1.32;
      spare[i + 3] = 255;
    }
    const r = 2;
    for (let pass = 0; pass < 3; pass++) {
      blurPass(data, spare, W, H, r, 1, W, H);
      blurPass(spare, data, H, W, r, W, 1, W);
    }
    pen.globalAlpha = 1;
    pen.putImageData(pixels, 0, 0);
    const url = 'url("' + canvas.toDataURL("image/png") + '")';
    if (url === frosted) return;
    frosted = url;
    root.style.setProperty("--mio-frost", url);
  }
  // WebKit partitions IndexedDB by the top document. The desktop can hand
  // the existing JPEG to the workspace frame without involving either server.
  async function current() {
    const record = await box("readonly", store => store.get("current")).catch(() => null);
    // Previous wallpapers already contain a Blob. Keep them in place.
    return record?.jpeg ? {id:record.id, blob:new Blob([record.jpeg], {type:"image/jpeg"})} : record;
  }
  const desktop = MioAppearance.backdrop && window.webkit?.messageHandlers?.mioBackdrop;
  let placement;
  function desktopPlacement(id) {
    if (placement?.id !== id) {
      const request = desktop.postMessage({id, metadata:true}).catch(() => null);
      placement = {id, request};
      request.finally(() => { if (placement?.request === request) placement = null; });
    }
    return placement.request;
  }
  async function photoData(id, metadata) {
    if (MioAppearance.backdrop || MioAppearance.photo()?.id !== id) return null;
    if (metadata) return read();
    const record = picture?.id === id ? picture : await current();
    if (record?.id !== id) return null;
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(record.blob);
    });
  }
  // Read and decoded once, when there is something to see.
  async function develop() {
    const here = layer, {id} = framed;
    here.dataset.asked = "";
    const record = desktop ? null : await current();
    if (here !== layer) return;
    const image = new Image();
    image.alt = "";
    if (record?.id === id) {
      picture = record;
      image.src = address = URL.createObjectURL(record.blob);
    } else if (MioAppearance.backdrop) {
      const data = await desktop?.postMessage({id, metadata:false}).catch(() => null);
      if (here !== layer) return;
      image.src = data || framed.thumb;
    } else return clear();
    const good = await image.decode().then(() => true, () => false);
    if (here !== layer) return;
    if (!good) return clear();
    here.append(image);
    place(framed);
  }
  // Pictures chosen before the framing existed are looked at once more.
  async function renew(meta) {
    const image = new Image(), hue = offered(meta)[picked(meta)][0];
    image.src = meta.thumb;
    if (!await image.decode().then(() => true, () => false)) return false;
    Object.assign(meta, look(image).facts);
    derived.clear();
    delete meta.focus;
    const hues = offered(meta);
    if (chosen(meta)) meta.pick = hues.reduce((best, [other], i) => apart(other, hue) < apart(hues[best][0], hue) ? i : best, 0);
    if (!MioAppearance.backdrop) save(meta);
    return true;
  }
  async function show() {
    const turn = ++ticket, id = MioAppearance.photo()?.id;
    if (root.dataset.palette !== "photo" || !id) return clear();
    // In a persistent WKWebView even localStorage may be partitioned. Ask
    // for placement separately so each picture crosses the bridge only once.
    const meta = desktop ? await desktopPlacement(id) : read();
    if (turn !== ticket) return;
    if (meta?.id !== id) return clear();
    if (!meta.down) {
      const good = await renew(meta);
      if (turn !== ticket) return;
      if (!good) return clear();
    }
    if (!synced && !MioAppearance.backdrop) {
      // The cookie carries finished colours. Refresh it when they are now
      // derived differently, without asking for the picture again.
      synced = true;
      const {light:day, dark:night} = MioAppearance.photo();
      if (day !== derive(meta, false).inks || night !== derive(meta, true).inks) share(meta);
      if (turn !== ticket) return;
    }
    wash(meta);
    if (shown !== meta.id) {
      // Without its rules the layer would be an ordinary image in the page.
      if (!await styled) return;
      if (!document.body) await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, {once:true}));
      if (turn !== ticket) return;
      clear();
      layer = document.createElement("div");
      layer.id = "mio-backdrop";
      layer.ariaHidden = "true";
      document.body.append(layer);
      shown = meta.id;
      root.dataset.backdrop = "";
    }
    place(meta);
    fade(meta);
  }

  /* Controls inside the existing theme menu. */
  let slot, notice = "";
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (tag === "button") node.type = "button";
    if (text != null) node.textContent = text;
    return node;
  };
  async function attempt(run) {
    notice = "";
    try { await run(); }
    catch (error) { notice = error.message; }
    redraw();
  }
  const choose = () => attempt(pick);
  // The open menu takes a picture from Finder or the clipboard as well. Only
  // files count: never a path, a link or text. Outside the menu nothing listens.
  function receive(menu) {
    const catcher = el("textarea", "mio-photo-paste");
    catcher.tabIndex = -1;
    catcher.ariaLabel = "粘贴背景图片";
    menu.append(catcher);
    const accept = (data, empty) => attempt(() => {
      const found = [...data.files].filter(file => file.type.startsWith("image/"));
      if (!found.length) throw Error(empty);
      if (found.length > 1) throw Error("一次放一张图片就好。");
      return bring(found[0]);
    });
    const over = on => menu.toggleAttribute("data-photo-over", on);
    menu.ondragenter = menu.ondragover = event => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
      over(true);
    };
    // WebKit does not say where the pointer went, so ask where it is.
    menu.ondragleave = ({clientX:x, clientY:y}) => {
      const box = menu.getBoundingClientRect();
      if (x <= box.left || x >= box.right || y <= box.top || y >= box.bottom) over(false);
    };
    menu.ondrop = event => {
      over(false);
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      accept(event.dataTransfer, "这里只能放图片。");
    };
    // WebKit pastes only where text could go. On ⌘V an unseen field takes the
    // focus for that one paste, then hands it back.
    let before;
    const back = () => {
      catcher.value = "";
      if (document.activeElement === catcher && before?.isConnected) before.focus({preventScroll:true});
      before = null;
    };
    menu.addEventListener("keydown", event => {
      if (event.key.toLowerCase() !== "v" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.target === catcher) return;
      before = document.activeElement;
      catcher.focus({preventScroll:true});
    });
    catcher.onkeyup = back;
    menu.onpaste = event => {
      event.preventDefault();
      event.stopPropagation();
      accept(event.clipboardData, "剪贴板里没有图片。");
      back();
    };
    menu.addEventListener("toggle", event => {
      if (event.newState !== "closed") return;
      over(false);
      flush();
      layer?.removeAttribute("data-live");
    });
  }
  // One change can announce itself several times: draw once, and only while
  // the menu is open. A closed one is drawn when it opens next.
  let stale = true, queued = false;
  function redraw() {
    stale = true;
    if (queued || !slot?.closest("#mio-appearance").matches(":popover-open")) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (stale) build(); });
  }
  function build() {
    stale = false;
    const meta = read(), on = root.dataset.palette === "photo";
    const active = document.activeElement, kept = slot.contains(active) && active.dataset.part;
    slot.replaceChildren();
    if (!meta) {
      const add = el("button", "mio-photo-add");
      add.dataset.part = "pick";
      add.append(el("strong", "", "用自己的图片做背景"), el("small", "", "也可以拖入或粘贴，图片只留在这台电脑"));
      add.onclick = choose;
      slot.append(add);
    } else {
      // One picture, its few settings beside it.
      const set = el("div", "mio-photo-set"), side = el("div", "mio-photo-side");
      const view = el("div", "mio-photo-view"), image = new Image(), auto = el("button", "", "自动取景");
      const whole = upright(meta);
      auto.hidden = !on || !meta.hand;
      view.tabIndex = 0;
      view.dataset.part = "view";
      view.role = on ? "group" : "button";
      view.ariaLabel = on ? "画面重心，拖动或用方向键调整" : "使用我的背景";
      view.title = !on ? "使用我的背景" : whole ? "这张竖图会完整显示" : "点按或拖动，选择要突出的位置";
      view.classList.toggle("on", on);
      view.classList.toggle("whole", whole);
      view.style.aspectRatio = meta.width + " / " + meta.height;
      view.style.width = Math.round(136 * meta.width / meta.height) + "px";
      image.src = meta.thumb;
      image.alt = "";
      image.draggable = false;
      const dot = el("i", "mio-photo-focus");
      function aim() {
        const [x, y] = meta.down ? middle(meta) : [.5, .5];
        dot.style.left = x * 100 + "%"; dot.style.top = y * 100 + "%";
        auto.hidden = !on || !meta.hand;
      }
      aim();
      view.append(image, dot);
      function move(x, y) {
        if (whole) return;
        meta.hand = [+clamp(x, 0, 1).toFixed(3), +clamp(y, 0, 1).toFixed(3)];
        aim(); place(meta);
      }
      auto.onclick = () => { delete meta.hand; aim(); place(meta); save(meta); view.focus({preventScroll:true}); };
      // Measure once per drag and move at most once per frame.
      let area, frame = 0, spot;
      const at = event => {
        spot = [(event.clientX - area.left) / area.width, (event.clientY - area.top) / area.height];
        frame ||= requestAnimationFrame(() => { frame = 0; move(...spot); });
      };
      const drop = () => {
        if (!area) return;
        cancelAnimationFrame(frame);
        frame = 0; area = null;
        move(...spot);
        later(meta);
      };
      if (on) {
        view.onpointerdown = event => { view.setPointerCapture(event.pointerId); area = view.getBoundingClientRect(); at(event); };
        view.onpointermove = event => { if (area) at(event); };
        view.onpointerup = event => { if (area) { at(event); drop(); } };
        view.onpointercancel = drop;
        view.onkeydown = event => {
          const step = {ArrowLeft:[-.05, 0], ArrowRight:[.05, 0], ArrowUp:[0, -.05], ArrowDown:[0, .05]}[event.key];
          if (!step) return;
          event.preventDefault();
          const [x, y] = middle(meta);
          move(x + step[0], y + step[1]);
          later(meta);
        };
      } else {
        view.onclick = () => MioAppearance.usePalette("photo");
        view.onkeydown = event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); view.click(); } };
      }
      set.append(view, side);
      slot.append(set);
      if (on) {
        const row = el("div", "mio-photo-row"), dots = el("div", "mio-photo-dots");
        dots.role = "group";
        dots.ariaLabel = "主题色";
        const dark = /dark/.test(root.dataset.theme);
        offered(meta).forEach((_, index) => {
          const button = el("button", "mio-photo-dot");
          button.dataset.part = "dot" + index;
          button.title = button.ariaLabel = "主题色 " + (index + 1);
          button.setAttribute("aria-pressed", String(index === picked(meta)));
          button.style.setProperty("--dot", "#" + hex(derive({...meta, pick:index, chosen:true}, dark).accent));
          button.onclick = () => { meta.pick = index; meta.chosen = true; save(meta); share(meta); };
          dots.append(button);
        });
        const range = el("input", "mio-photo-range");
        range.type = "range";
        range.dataset.part = "range";
        range.min = 0; range.max = 100; range.step = 1;
        range.value = Math.round(meta.strength * 100);
        range.ariaLabel = "背景不透明度";
        const amount = el("span", "mio-photo-share");
        amount.ariaHidden = "true";
        const tell = () => { amount.textContent = range.ariaValueText = range.value + "%"; };
        tell();
        // The layer has a surface of its own only while this menu may fade it.
        range.onpointerenter = range.onfocus = () => layer?.setAttribute("data-live", "");
        range.oninput = () => {
          meta.strength = range.value / 100;
          framed = meta;
          tell(); fade(meta); later(meta);
        };
        row.append(el("span", "", "背景不透明度"), amount, range);
        side.append(dots, row);
      }
      const acts = el("div", "mio-photo-acts"), change = el("button", "", "换一张"), remove = el("button", "", "移除");
      change.dataset.part = "pick";
      change.title = "选择图片，也可以拖到这里或直接粘贴";
      change.onclick = choose;
      remove.onclick = reset;
      acts.append(change, remove, auto);
      side.append(acts);
    }
    if (notice) {
      const line = el("p", "mio-photo-note", notice);
      line.role = "alert";
      slot.append(line);
    }
    if (kept) slot.querySelector(`[data-part="${kept}"]`)?.focus({preventScroll:true});
  }
  function panel(target) {
    if (slot === target && !stale) return;
    if (slot !== target) receive(target.closest("#mio-appearance"));
    slot = target;
    build();
  }

  const sheet = document.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = "/arts/backdrop.css";
  const styled = new Promise(resolve => {
    sheet.onload = () => resolve(true);
    sheet.onerror = () => resolve(false);
  });
  document.head.append(sheet);
  addEventListener("mio:appearance", () => { show(); redraw(); });
  // Another window has the last word over anything still waiting here.
  addEventListener("storage", event => { if (event.key === key) { waiting = null; show(); redraw(); } });
  addEventListener("pagehide", flush);
  addEventListener("resize", () => { if (layer) place(framed); });
  show();
  return {bring, pick, reset, panel, show, photoData};
})();

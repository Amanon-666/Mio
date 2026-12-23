// A background of your own. The picture is scaled, measured and stored once in
// this browser and never uploaded. Both light and dark colours come from those
// measurements, so changing mode, accent or strength reads no pixels again.
window.MioBackdrop = (() => {
  const root = document.documentElement;
  const key = "mio.backdrop.v1";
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

  // How much of the surface colour each area needs over the picture. The caps
  // are taste; the loop is the guarantee. It tests the least favourable part
  // of this very picture, so a busy or dark one simply shows through less.
  const derived = new Map();
  function derive(meta, dark) {
    const name = [meta.id, meta.pick, dark].join();
    if (!derived.has(name)) {
      if (derived.size > 24) derived.clear();
      derived.set(name, solve(meta, dark));
    }
    return derived.get(name);
  }
  function solve(meta, dark) {
    const [hue, amount] = meta.base, tint = clamp(amount / .045, .25, 1);
    const [found, accentChroma] = meta.hues[meta.pick] || meta.hues[0];
    const accentHue = dark ? found : steady(found);
    const tone = (L, C) => ink(L, C * tint, hue);
    const bg = dark ? tone(.205, .018) : tone(.985, .008);
    const panel = dark ? tone(.255, .022) : tone(.997, .003);
    const rail = dark ? tone(.175, .016) : tone(.957, .018);
    const text = dark ? tone(.925, .014) : tone(.27, .032);
    const muted = dark ? tone(.785, .024) : tone(.45, .034);
    const worst = dark ? meta.high : meta.low;
    function cover(base, least, body, note) {
      for (let share = least; share < .97; share += .01) {
        const under = mix(base, worst, share);
        if (contrast(text, under) >= body && (!note || contrast(muted, under) >= note)) return share;
      }
      return .97;
    }
    // "home" carries only the toolbar icons and "art" nothing at all, because
    // every word on the start page sits on a surface of its own.
    const wash = {main:cover(bg, .74, 7, 4.5), rail:cover(rail, .62, 7, 4.5), doc:cover(bg, .88, 7, 4.5),
      home:cover(bg, .2, 3.2), art:dark ? .28 : .03};
    const grounds = [panel, mix(bg, worst, wash.main), mix(rail, worst, wash.rail)];
    // Move only in lightness until every reading surface can carry the colour.
    function strong(chroma, at) {
      for (let L = dark ? .78 : .54; ; L += dark ? .01 : -.01) {
        const colour = ink(L, chroma, at);
        if (L < .24 || L > .95 || grounds.every(ground => contrast(colour, ground) >= 4.5)) return colour;
      }
    }
    const accent = strong(clamp(accentChroma * 1.15, dark ? .075 : .085, dark ? .13 : .17), accentHue);
    const link = strong(.105, apart(accentHue, 242) < 24 ? 218 : 242);
    const warn = strong(.135, apart(accentHue, 45) < 24 ? 72 : 45);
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

  // Where the picture sits in a room of W by H. The composer rests along the
  // bottom of the start page, so the subject belongs in the space above it.
  const middle = meta => meta.hand || [meta.across, (meta.down[0] + meta.down[1]) / 2];
  const upright = (meta, W, H) => meta.width / meta.height < W / H * .55;
  function compose(meta, W, H, below) {
    const {width:w, height:h, hand} = meta;
    // An upright picture in a wide room stands whole at the side.
    if (upright(meta, W, H)) return {left:W - H * w / h, top:0, width:H * w / h, height:H};
    const upper = Math.min(56, H * .1), lower = Math.max(H * .4, H - clamp(H * .27, 130, 220) - below);
    const target = [W / 2, (upper + lower) / 2], base = Math.max(W / w, H / h);
    const point = middle(meta).map(v => clamp(v, .02, .98));
    let most = hand ? 1.3 : 1;
    if (!hand) {
      // A subject taller than the space keeps its top. Heads are never cut
      // to show more floor.
      const free = (lower - upper) / (base * h);
      if (meta.down[1] - meta.down[0] > free) point[1] = meta.down[0] + free / 2;
      // One that would still rest against the composer is lifted a little.
      if (H - (1 - point[1]) * h * base > target[1] + (lower - upper) / 4) most = 1.15;
    }
    // Zoom only as far as the point needs to arrive, so that placing it by
    // hand also works when the picture has nothing to spare in one direction.
    const reachable = Math.max(...[[w, W], [h, H]].flatMap(([size, view], i) =>
      [target[i] / (point[i] * size), (view - target[i]) / ((1 - point[i]) * size)]));
    const scale = clamp(reachable, base, base * most);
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
      meta.strength = Number.isFinite(meta.strength) ? clamp(meta.strength, 0, 1) : .85;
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
  // A frosted copy for everything people read on. It is blurred here once, in
  // a few thousand pixels, so no filter ever runs on the page.
  function soften(image) {
    const {canvas, pen} = scaled(image, 160), {width:w, height:h} = canvas;
    const frame = pen.getImageData(0, 0, w, h), {data} = frame, line = new Float32Array(Math.max(w, h));
    function sweep(lines, stride, count, step) {
      for (let n = 0; n < lines; n++) for (let c = 0; c < 3; c++) {
        const from = n * stride + c;
        for (let i = 0; i < count; i++) {
          let sum = 0;
          for (let d = -3; d <= 3; d++) sum += data[from + clamp(i + d, 0, count - 1) * step];
          line[i] = sum / 7;
        }
        for (let i = 0; i < count; i++) data[from + i * step] = line[i];
      }
    }
    for (let pass = 0; pass < 2; pass++) { sweep(h, w * 4, w, 4); sweep(w, 4, h, w * 4); }
    // Averaging greys colours out. Put a little of them back.
    for (let i = 0; i < data.length; i += 4) {
      const grey = data[i] * .3 + data[i + 1] * .59 + data[i + 2] * .11;
      for (let c = 0; c < 3; c++) data[i + c] = grey + (data[i + c] - grey) * 1.25;
    }
    pen.putImageData(frame, 0, 0);
    return canvas;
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
        pick:again ? before.pick : 0, hand:again ? before.hand : undefined,
        strength:again ? before.strength : before?.strength || .85,
        thumb:scaled(image, 360).canvas.toDataURL("image/jpeg", .74),
        previous:palette === "photo" ? before?.previous || "mio" : palette};
    } finally { if (url) URL.revokeObjectURL(url); }
    try {
      await box("readwrite", store => store.put({id:meta.id, blob}, "current"));
      save(meta);
    } catch { throw Error("本机存储空间不足，背景没有保存。"); }
    navigator.storage?.persist?.().catch(() => {});
    share(meta);
    if (apply) MioAppearance.usePalette("photo");
    await show();
    redraw();
    return {width:meta.width, height:meta.height, tone:light(mix(meta.low, meta.high, .5)) > .3 ? "light" : "dark",
      colors:meta.hues.map((_, pick) => "#" + hex(derive({...meta, pick}, false).accent))};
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

  /* One still layer behind the page: the frosted copy under everything and the
     picture itself in the room beside the list. Nothing runs while you scroll. */
  let layer, address, framed, shown = "", ticket = 0, synced = false, home = false, watched = new WeakSet();
  const room = {left:0, width:innerWidth, height:innerHeight, below:0};
  const sizes = new ResizeObserver(measure), changes = new MutationObserver(survey);
  const desk = () => [...document.querySelector(".shell")?.children || []].filter(el => el.matches(".main,.mi-room"));
  const tasks = el => [...el.children].find(child => child.matches(".mi-fresh-tasks"));
  function watch(el, options, sized) {
    if (!el || watched.has(el)) return;
    watched.add(el);
    if (options) changes.observe(el, options);
    if (sized) sizes.observe(el);
  }
  // Is a start page open? Only direct children and class names are watched. A
  // :has() rule on the page would be tested again for every word of a reply.
  function survey() {
    if (!layer) return;
    const log = document.getElementById("session-log"), {classList} = root;
    watch(root, {attributeFilter:["class"]});
    watch(document.querySelector(".shell"), {childList:true});
    watch(log, {childList:true});
    let fresh = false;
    for (const el of desk()) {
      const own = el.matches(".mi-room");
      watch(el, own && {attributeFilter:["class", "hidden"], childList:true}, true);
      if (!own) continue;
      watch(tasks(el), null, true);
      if (el.matches(".mi-fresh:not([hidden])")) fresh = true;
    }
    const blank = log?.childElementCount === 1 && log.firstElementChild.matches(".empty-state,.dual-welcome");
    log?.closest(".main")?.toggleAttribute("data-mio-fresh", !!blank);
    const now = innerWidth > 720 && !classList.contains("mb-open")
      && (fresh || !!blank && !classList.contains("mi-open") && !classList.contains("mio-split"));
    if (now === home) return;
    home = now;
    if (home) { place(framed); fade(framed); }
    reveal();
  }
  // Dragging the list, folding it away, opening a panel or work appearing
  // under the composer all end up here. Typing does not.
  function measure() {
    let open, below = 0;
    for (const el of desk()) {
      below = Math.max(below, tasks(el)?.offsetHeight || 0);
      if (!open && el.offsetWidth) open = el.getBoundingClientRect();
    }
    const next = open && {left:open.left, width:open.width, height:open.height, below};
    if (next && Object.keys(next).some(name => next[name] !== room[name])) {
      Object.assign(room, next);
      if (framed) place(framed);
    }
    survey();
  }
  function clear() {
    ticket++;
    sizes.disconnect(); changes.disconnect();
    watched = new WeakSet();
    layer?.remove();
    if (address) URL.revokeObjectURL(address);
    layer = address = framed = null;
    shown = ""; home = false;
    delete root.dataset.backdrop;
  }
  // The veils keep text readable over the picture at full strength. Opacity
  // then fades the picture beneath them, which can only make reading easier.
  function wash(meta) {
    const {wash:cover} = derive(meta, /dark/.test(root.dataset.theme));
    for (const [name, share] of Object.entries(cover)) {
      const property = "--mio-wash-" + name, value = (share * 100).toFixed(1) + "%";
      if (root.style.getPropertyValue(property) !== value) root.style.setProperty(property, value);
    }
  }
  function fade(meta) {
    if (!layer) return;
    layer.style.opacity = meta.strength;
    if (home && meta.strength && !layer.lastChild.firstChild) develop();
  }
  function place(meta) {
    framed = meta;
    if (!layer) return;
    const [soft, art] = layer.children, image = art.firstChild, {left, width, height} = room;
    soft.style.objectPosition = middle(meta).map(v => (v * 100).toFixed(1) + "%").join(" ");
    // Out of sight the picture keeps its last place until a start page opens.
    if (!home || !image) return;
    const box = compose(meta, width, height, room.below);
    layer.dataset.fit = upright(meta, width, height) ? "side" : "cover";
    Object.assign(art.style, {left:left + "px", width:width + "px"});
    for (const side of ["left", "top", "width", "height"]) image.style[side] = box[side].toFixed(1) + "px";
  }
  const reveal = () => layer?.toggleAttribute("data-home", home && !!layer.lastChild.firstChild);
  // The large picture is read and decoded when a start page first needs it.
  async function develop() {
    const here = layer, {id} = framed;
    if (here.developing) return;
    here.developing = true;
    const record = await box("readonly", store => store.get("current")).catch(() => null);
    if (here !== layer) return;
    if (record?.id !== id) return clear();
    const url = URL.createObjectURL(record.blob), image = new Image();
    image.alt = "";
    image.src = url;
    const good = await image.decode().then(() => true, () => false);
    if (here !== layer || !good) {
      URL.revokeObjectURL(url);
      if (here === layer) clear();
      return;
    }
    address = url;
    here.lastChild.append(image);
    place(framed);
    reveal();
  }
  // Pictures chosen before the framing existed are looked at once more.
  async function renew(meta) {
    const image = new Image(), hue = (meta.hues[meta.pick] || meta.hues[0])[0];
    image.src = meta.thumb;
    if (!await image.decode().then(() => true, () => false)) return false;
    Object.assign(meta, look(image).facts);
    derived.clear();
    delete meta.focus;
    meta.pick = meta.hues.reduce((best, [other], i) => apart(other, hue) < apart(meta.hues[best][0], hue) ? i : best, 0);
    save(meta);
    return true;
  }
  async function show() {
    const turn = ++ticket, meta = read();
    if (root.dataset.palette !== "photo" || !meta || meta.id !== MioAppearance.photo()?.id) return clear();
    if (!meta.down) {
      const good = await renew(meta);
      if (turn !== ticket) return;
      if (!good) return clear();
    }
    if (!synced) {
      // The cookie carries finished colours. Refresh it when they are now
      // derived differently, without asking for the picture again.
      synced = true;
      const {light:day, dark:night} = MioAppearance.photo();
      if (day !== derive(meta, false).inks || night !== derive(meta, true).inks) share(meta);
      if (turn !== ticket) return;
    }
    wash(meta);
    if (shown === meta.id) { fade(meta); return place(meta); }
    // Without its rules the layer would be an ordinary image in the page.
    if (!await styled || turn !== ticket) return;
    if (!document.body) await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, {once:true}));
    const small = new Image();
    small.src = meta.thumb;
    const good = await small.decode().then(() => true, () => false);
    if (turn !== ticket) return;
    if (!good) return clear();
    const next = document.createElement("div"), art = document.createElement("div");
    next.id = "mio-backdrop";
    next.ariaHidden = "true";
    art.className = "mio-art";
    next.append(soften(small), art);
    layer?.remove();
    if (address) URL.revokeObjectURL(address);
    layer = next; address = null; shown = meta.id; home = false;
    fade(meta);
    place(meta);
    document.body.append(next);
    root.dataset.backdrop = "";
    survey();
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
      const whole = upright(meta, room.width, room.height);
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
        meta.hues.forEach((_, index) => {
          const button = el("button", "mio-photo-dot");
          button.dataset.part = "dot" + index;
          button.title = button.ariaLabel = "主题色 " + (index + 1);
          button.setAttribute("aria-pressed", String(index === meta.pick));
          button.style.setProperty("--dot", "#" + hex(derive({...meta, pick:index}, dark).accent));
          button.onclick = () => { meta.pick = index; save(meta); share(meta); };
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
  show();
  return {bring, pick, reset, panel};
})();

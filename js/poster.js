import { difficulty, routeDays } from './route.js';

const WIDTH = 480, HEIGHT = 600, SCALE = 2.5;
const SANS = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const MONO = '"SF Mono", Menlo, Consolas, monospace';
const FONTS = {
  serif: { title: '"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif', numbers: 'Georgia, serif', weight: 600 },
  sans: { title: SANS, numbers: SANS, weight: 700 },
  mono: { title: `${MONO}, ${SANS}`, numbers: MONO, weight: 600 }
};
const TEMPLATES = {
  editorial: {
    font: 'serif', size: 46, background: '#1b2923', tint: '#527363', ink: '#fbf4e5', accent: '#f1c995', rule: '#e7ddc177',
    map: '#1b2b25ed', grid: '#bad0be25', mode: 'solid',
    photo: [0, 0, 480, 600], title: [34, 59, 412, 96], date: [36, 37, 230, 17],
    location: [36, 160, 407, 18], route: [221, 237, 223, 233], metrics: [3, 36, 570, 126, 46, 15]
  },
  album: {
    font: 'sans', size: 36, background: '#f6f1e6', tint: '#92a99a', ink: '#223e32', accent: '#4c6858', rule: '#7d8d787d',
    map: '#e1e8dc', grid: '#69847432', mode: 'solid', light: true,
    photo: [24, 24, 432, 258], title: [28, 318, 424, 74], date: [29, 296, 230, 16],
    location: [29, 390, 423, 18], route: [251, 418, 201, 151], metrics: [2, 29, 572, 98, 39, 13]
  },
  night: {
    font: 'mono', size: 43, background: '#161c28', tint: '#425c70', ink: '#f2f3ea', accent: '#b7e9d8', rule: '#b2cbd360',
    map: '#202c39', grid: '#a2b9ce27', mode: 'progress',
    photo: [0, 0, 480, 373], title: [32, 59, 416, 96], date: [33, 37, 230, 17],
    location: [33, 157, 414, 18], route: [32, 225, 263, 322], metrics: [1, 321, null, 127, 43, 0]
  }
};
const clamp = (value, max = 1) => Math.max(0, Math.min(max, value));

function project(points) {
  const origin = points[0].lng;
  const coords = points.map(p => [((p.lng - origin + 540) % 360 - 180) * Math.PI / 180,
    -Math.log(Math.tan(Math.PI / 4 + p.lat * Math.PI / 360))]);
  const x = coords.map(p => p[0]), y = coords.map(p => p[1]);
  const minX = Math.min(...x), maxX = Math.max(...x), minY = Math.min(...y), maxY = Math.max(...y);
  return { coords, center: [(minX + maxX) / 2, (minY + maxY) / 2], span: [maxX - minX, maxY - minY] };
}

function kilometers(points, interval) {
  if (!interval) return [];
  const total = points.at(-1).distance;
  const markers = [];
  // Keep long records legible by displaying a subset of the requested multiples.
  const step = interval * Math.max(1, Math.ceil(total / interval / 36));
  let index = 1;
  for (let at = step; at < total; at += step) {
    while (points[index].distance < at) index++;
    const before = points[index - 1].distance;
    markers.push({ index, fraction: (at - before) / (points[index].distance - before), km: at / 1000 });
  }
  return markers;
}

function mapColor(fraction, light) {
  const hue = fraction < .5 ? 180 - 112 * fraction : 124 - 176 * (fraction - .5);
  return `hsl(${hue} 63% ${light ? 32 : 70}%)`;
}

function paintMap(ctx, w, h, geometry, stats, theme, style) {
  const { coords, center, span } = geometry;
  const radius = 9, inset = style.marker === 'number' && style.step ? 23 : 17;
  const lower = style.mode === 'solid' ? inset : inset + 12;
  const scale = Math.min((w - 2 * inset) / Math.max(span[0], 1e-9), (h - inset - lower) / Math.max(span[1], 1e-9));
  const mapped = coords.map(([x, y]) => [w / 2 + (x - center[0]) * scale, (h + inset - lower) / 2 + (y - center[1]) * scale]);

  ctx.save();
  ctx.beginPath(); ctx.roundRect(.5, .5, w - 1, h - 1, radius); ctx.clip();
  ctx.fillStyle = theme.map; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = theme.grid; ctx.lineWidth = .65; ctx.beginPath();
  for (let x = w / 2 % 17; x < w; x += 17) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = h / 2 % 17; y < h; y += 17) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.stroke();
  ctx.restore();
  ctx.beginPath(); ctx.roundRect(.5, .5, w - 1, h - 1, radius); ctx.strokeStyle = theme.rule; ctx.lineWidth = .8; ctx.stroke();

  const points = stats.points;
  const path = new Path2D();
  mapped.forEach(([x, y], i) => { if (points[i].start) path.moveTo(x, y); else path.lineTo(x, y); });
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = 5.5; ctx.strokeStyle = theme.light ? '#fbfcf3dd' : '#091811ac'; ctx.stroke(path);
  ctx.lineWidth = 2.8;
  if (style.mode === 'solid') {
    ctx.strokeStyle = style.stroke; ctx.stroke(path);
  } else {
    const buckets = Array.from({ length: 12 }, () => new Path2D());
    const missing = new Path2D();
    for (let i = 1; i < points.length; i++) {
      const point = points[i];
      if (point.start) continue;
      const t = style.mode === 'progress' ? point.distance / (stats.distance || 1)
        : point.ele == null ? null : (point.ele - stats.min) / (stats.max - stats.min);
      const edge = t == null ? missing : buckets[Math.round(clamp(t) * (buckets.length - 1))];
      edge.moveTo(...mapped[i - 1]); edge.lineTo(...mapped[i]);
    }
    ctx.strokeStyle = theme.accent; ctx.stroke(missing);
    buckets.forEach((line, i) => { ctx.strokeStyle = mapColor(i / (buckets.length - 1), theme.light); ctx.stroke(line); });
  }

  ctx.fillStyle = theme.accent; ctx.font = `8px ${MONO}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.fillText('N', 12, 12);
  ctx.beginPath(); ctx.moveTo(9, 22); ctx.lineTo(12, 17); ctx.lineTo(15, 22); ctx.closePath(); ctx.fill();
  if (style.mode !== 'solid') {
    const gradient = ctx.createLinearGradient(w / 2 - 22, 0, w / 2 + 22, 0);
    for (const stop of [0, .5, 1]) gradient.addColorStop(stop, mapColor(stop, theme.light));
    ctx.fillStyle = gradient; ctx.fillRect(w / 2 - 22, h - 11, 44, 2);
    ctx.fillStyle = theme.accent;
    ctx.textAlign = 'right'; ctx.fillText(style.mode === 'elevation' ? `${Math.round(stats.min)} m` : '起点', w / 2 - 27, h - 10);
    ctx.textAlign = 'left'; ctx.fillText(style.mode === 'elevation' ? `${Math.round(stats.max)} m` : '终点', w / 2 + 27, h - 10);
  }

  const occupied = style.endpoints ? [mapped[0], mapped.at(-1)] : [];
  const gap = style.marker === 'dot' ? 7 : 21;
  for (const { index, fraction, km } of kilometers(points, style.step)) {
    const [ax, ay] = mapped[index - 1], [bx, by] = mapped[index];
    const x = ax + (bx - ax) * fraction, y = ay + (by - ay) * fraction;
    if (occupied.some(([ox, oy]) => Math.hypot(ox - x, oy - y) < gap)) continue;
    occupied.push([x, y]);
    ctx.fillStyle = theme.ink;
    if (style.marker === 'dot') {
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 2 * Math.PI); ctx.fill();
    } else {
      const label = `${km}k`;
      const wide = ctx.measureText(label).width + 6;
      ctx.beginPath(); ctx.roundRect(x - wide / 2, y - 6, wide, 12, 4); ctx.fill();
      ctx.fillStyle = theme.background; ctx.textAlign = 'center'; ctx.fillText(label, x, y + .4);
    }
  }
  if (style.endpoints) {
    ctx.fillStyle = theme.ink; ctx.strokeStyle = theme.ink; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(...mapped[0], 3, 0, 2 * Math.PI); ctx.fill();
    ctx.beginPath(); ctx.arc(...mapped.at(-1), 5, 0, 2 * Math.PI); ctx.stroke();
  }
}

function photoExcess(image, w, h) {
  if (!image) return [0, 0];
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  return [Math.max(0, image.naturalWidth * scale - w), Math.max(0, image.naturalHeight * scale - h)];
}

function paintBackground(ctx, template, image, crop) {
  const theme = TEMPLATES[template];
  const [x, y, w, h] = theme.photo;
  ctx.fillStyle = theme.background; ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (image) {
    const [extraX, extraY] = photoExcess(image, w, h);
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.drawImage(image, x - extraX * crop[0], y - extraY * crop[1], w + extraX, h + extraY);
    ctx.restore();
  } else {
    const fill = ctx.createLinearGradient(x, y, x + w, y + h);
    fill.addColorStop(0, theme.tint); fill.addColorStop(1, theme.light ? '#526f62' : theme.background);
    ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
  }
  if (theme.light) return;
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, `${theme.background}a6`); shade.addColorStop(.28, `${theme.background}64`);
  shade.addColorStop(.59, `${theme.background}24`);
  shade.addColorStop(1, template === 'night' ? theme.background : `${theme.background}f0`);
  ctx.fillStyle = shade; ctx.fillRect(x, y, w, h);
}

function ellipsis(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  const letters = Array.from(text);
  while (letters.length && ctx.measureText(`${letters.join('')}…`).width > width) letters.pop();
  return `${letters.join('').trimEnd()}…`;
}

function paintTitle(ctx, text, [x, y, w, h], theme, font) {
  let size = Math.min(theme.size, Math.floor(h / 2.08));
  let lines;
  for (; size >= 24; size -= 2) {
    ctx.font = `${font.weight} ${size}px ${font.title}`;
    lines = [''];
    for (const char of text) {
      const last = lines.at(-1);
      if (last && ctx.measureText(last + char).width > w) lines.push(char.trimStart());
      else lines[lines.length - 1] += char;
    }
    if (lines.length <= 2 || size < 26) break;
  }
  ctx.fillText(lines[0].trim(), x, y);
  if (lines.length > 1) ctx.fillText(ellipsis(ctx, lines.slice(1).join('').trim(), w), x, y + size * 1.04);
}

function overLightPhoto(theme, [x, y, w, h]) {
  const [left, top, width, height] = theme.photo;
  return theme.light && x + w / 2 >= left && x + w / 2 <= left + width && y + h / 2 >= top && y + h / 2 <= top + height;
}

function paintMetric(ctx, box, [label, value, unit], theme, font) {
  const [x, y, w, h] = box, overPhoto = overLightPhoto(theme, box);
  ctx.save();
  if (overPhoto) { ctx.shadowColor = '#10271a99'; ctx.shadowBlur = 6; }
  ctx.strokeStyle = overPhoto ? '#fff9ea8c' : theme.rule; ctx.lineWidth = .8;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.stroke();
  ctx.fillStyle = overPhoto ? '#fff9ea' : theme.accent; ctx.font = `10px ${SANS}`; ctx.fillText(label, x, y + 4);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = overPhoto ? '#fff9ea' : theme.ink; ctx.font = `${font.weight} ${theme.light ? 22 : 26}px ${font.numbers}`;
  const room = w - (unit ? 29 : 0);
  ctx.fillText(value, x, y + h - 1, room);
  if (unit) {
    const shift = Math.min(room, ctx.measureText(value).width) + 4;
    ctx.font = `10px ${SANS}`; ctx.fillText(unit, x + shift, y + h - 1, w - shift);
  }
  ctx.restore();
}

function recordMetrics(route, stats) {
  const days = routeDays(route).days;
  const score = stats.partialElevation ? null : difficulty(stats.distance, stats.ascent, days);
  const time = stats.duration == null ? null : `${Math.floor(stats.duration / 3600000)}h ${Math.floor(stats.duration / 60000) % 60}m`;
  return Object.entries({
    distance: ['距离', (stats.distance / 1000).toFixed(2), 'km'], ascent: [stats.partialElevation ? '已知爬升' : '累计爬升', stats.ascent, 'm'],
    duration: ['记录时长', time, ''], max: ['最高海拔', stats.max, 'm'], descent: [stats.partialElevation ? '已知下降' : '累计下降', stats.descent, 'm'],
    speed: ['平均速度', stats.speed?.toFixed(1), 'km/h'], days: ['天数', days, '天'], difficulty: ['难度分数', score, '']
  }).filter(([, [, value]]) => value != null).map(([key, [label, value, unit]]) =>
    [key, [label, typeof value === 'number' ? Math.round(value).toLocaleString('zh-CN') : value, unit]]);
}

let editor;

export function openPoster(route, stats, photos) {
  const dialog = document.getElementById('poster-dialog');
  const $ = id => dialog.querySelector(`#poster-${id}`);
  editor?.abort();
  editor = new AbortController();
  const { signal } = editor;
  const on = (node, event, handler) => node.addEventListener(event, handler, { signal });
  const settings = $('settings'), inputs = settings.elements, sheet = $('sheet'), canvas = $('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  const map = document.createElement('canvas'), mapCtx = map.getContext('2d');
  const picker = $('photos'), file = $('file'), photoStatus = $('photo-status'), download = $('download');
  const status = $('status'), local = $('local');
  const presetButtons = [...$('templates').querySelectorAll('button')];
  const geometry = project(stats.points), metrics = recordMetrics(route, stats);
  const firstTime = Math.min(...stats.points.map(p => p.time ?? Infinity));
  const date = Number.isFinite(firstTime) ? new Date(firstTime).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '';
  const content = [['title', '标题'], ['route', '路线图'], ['date', '日期', date || false], ['location', '地区', route.location || false],
    ...metrics.map(([key, [label, value, unit]]) => [key, label, `${value} ${unit}`.trim()])];
  const initial = new Set(['title', 'route', 'date', 'location', 'distance', 'ascent', 'duration']);
  const layers = new Map(), checks = new Map(), positions = new Map();
  let template, image, crop = [.5, .5], photoVersion = 0;
  let mapKey, frame, drag, loading = false, exporting = false;

  function report(node, message = '') { node.textContent = message; node.hidden = !message; }
  function updateDownload() { download.disabled = loading || exporting; }
  function addLayer(key, label) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = 'poster-layer'; node.dataset.layer = key;
    node.title = label; node.setAttribute('aria-label', label); node.hidden = true;
    layers.set(key, node); sheet.append(node);
  }

  settings.reset();
  inputs.title.value = route.name;
  inputs.mode.querySelector('[value="elevation"]').disabled = stats.min == null || stats.max === stats.min;
  $('content').replaceChildren(); picker.replaceChildren();
  sheet.replaceChildren(canvas);
  addLayer('photo', '照片构图');
  for (const [key, label, available = true] of content) {
    if (!available) continue;
    const wrapper = document.createElement('label'), input = document.createElement('input');
    wrapper.className = 'poster-check'; input.type = 'checkbox'; input.checked = initial.has(key);
    wrapper.append(input, label); $('content').append(wrapper);
    checks.set(key, input); addLayer(key, available === true ? label : `${label} ${available}`);
  }

  function routeRect(theme, statsTop) {
    const [left, top, width, height] = theme.route, zoom = inputs.size.valueAsNumber / 100;
    const w = Math.round(width * zoom), h = Math.round(height * zoom);
    const corner = inputs.position.value;
    if (corner !== 'template' && corner !== 'custom') {
      const x = corner.endsWith('right') ? WIDTH - w - 25 : 25;
      const y = corner.startsWith('bottom') ? HEIGHT - h - 25 : 25;
      return [x, y, w, h];
    }
    const x = template === 'night' ? left : left + width - w;
    const y = template === 'editorial' ? Math.min(top, statsTop - 14 - h) : top;
    return [x, y, w, h];
  }

  function put(key, [x, y, w, h]) {
    const layer = layers.get(key);
    if (key !== 'photo') {
      [x, y] = positions.get(key) || [x, y];
      x = 12 + clamp(x - 12, WIDTH - w - 24); y = 12 + clamp(y - 12, HEIGHT - h - 24);
      if (positions.has(key)) positions.set(key, [x, y]);
    }
    Object.assign(layer.style, { left: `${x / WIDTH * 100}%`, top: `${y / HEIGHT * 100}%`, width: `${w / WIDTH * 100}%`, height: `${h / HEIGHT * 100}%` });
    layer.hidden = false;
    return [x, y, w, h];
  }

  function draw() {
    const theme = TEMPLATES[template], font = FONTS[inputs.font.value];
    for (const [key, layer] of layers) layer.hidden = key === 'photo'
      ? !photoExcess(image, theme.photo[2], theme.photo[3]).some(extra => extra > 1) : !checks.get(key).checked;
    if (!layers.get('photo').hidden) put('photo', theme.photo);
    $('route-settings').disabled = !checks.get('route').checked;
    $('stroke').hidden = inputs.mode.value !== 'solid';
    inputs.marker.disabled = inputs.interval.value === '0';
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    paintBackground(ctx, template, image, crop);
    const shown = metrics.filter(([key]) => checks.get(key).checked);
    const [columns, startX, bottom, width, row, gap] = theme.metrics;
    const startY = bottom == null ? 226 : bottom - Math.ceil(shown.length / columns) * row;
    if (checks.get('route').checked) {
      const [x, y, w, h] = put('route', routeRect(theme, startY));
      const auto = stats.distance > 60000 ? 10 : stats.distance > 28000 ? 5 : stats.distance > 13000 ? 2 : 1;
      const style = { mode: inputs.mode.value, stroke: inputs.stroke.value, endpoints: inputs.endpoints.checked,
        marker: inputs.marker.value, step: 1000 * (inputs.interval.value === 'auto' ? auto : Number(inputs.interval.value)) };
      const key = JSON.stringify([template, w, h, style]);
      if (key !== mapKey) {
        map.width = Math.round(w * SCALE); map.height = Math.round(h * SCALE);
        mapCtx.setTransform(map.width / w, 0, 0, map.height / h, 0, 0);
        paintMap(mapCtx, w, h, geometry, stats, theme, style);
        mapKey = key;
      }
      ctx.drawImage(map, x, y, w, h);
    }
    ctx.textBaseline = 'top';
    const title = inputs.title.value.trim() || route.name;
    layers.get('title').setAttribute('aria-label', `标题 ${title}`);
    for (const [key, value] of [['date', date], ['location', route.location], ['title', title]]) {
      if (!checks.get(key)?.checked) continue;
      const box = put(key, theme[key]);
      const [x, y, w] = box;
      const onPhoto = overLightPhoto(theme, box);
      ctx.save();
      if (onPhoto || !theme.light) { ctx.shadowColor = '#10271a99'; ctx.shadowBlur = 6; }
      ctx.fillStyle = onPhoto ? '#fff9ea' : key === 'title' ? theme.ink : theme.accent;
      if (key === 'title') paintTitle(ctx, value, box, theme, font);
      else {
        ctx.font = key === 'date' ? `600 12px ${font.numbers}` : `13px ${SANS}`;
        ctx.fillText(ellipsis(ctx, value, w), x, y);
      }
      ctx.restore();
    }
    shown.forEach(([key, metric], i) => {
      const box = put(key, [startX + (i % columns) * (width + gap), startY + Math.floor(i / columns) * row, width, row - 4]);
      paintMetric(ctx, box, metric, theme, font);
    });
  }

  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = null;
      if (!signal.aborted && dialog.open) draw();
    });
  }
  function resetPositions() {
    positions.clear(); inputs.position.value = 'template'; crop = [.5, .5]; requestDraw();
  }
  function applyTemplate(key) {
    template = key;
    const theme = TEMPLATES[key];
    for (const button of presetButtons) button.setAttribute('aria-pressed', button.dataset.template === template);
    inputs.font.value = theme.font; inputs.mode.value = theme.mode; inputs.stroke.value = theme.accent; inputs.size.value = 100;
    resetPositions();
  }

  async function choosePhoto(button, source) {
    const version = ++photoVersion;
    const localFile = source instanceof File;
    loading = !!source; report(photoStatus, loading ? '正在读取照片…' : ''); updateDownload();
    const url = localFile ? URL.createObjectURL(source) : source;
    try {
      const next = url ? new Image() : null;
      if (next) { next.src = url; await next.decode(); }
      if (version !== photoVersion || signal.aborted || !dialog.open) return;
      image = next; crop = [.5, .5];
      for (const choice of picker.children) choice.setAttribute('aria-pressed', choice === button);
      requestDraw(); report(photoStatus, localFile ? source.name : '');
    } catch {
      if (version === photoVersion && !signal.aborted && dialog.open) report(photoStatus, '照片读取失败，请换一张。');
    } finally {
      if (localFile) URL.revokeObjectURL(url);
      if (version === photoVersion && !signal.aborted && dialog.open) { loading = false; updateDownload(); }
    }
  }
  function photoButton(name, url) {
    const button = document.createElement('button');
    button.type = 'button'; button.title = name; button.setAttribute('aria-pressed', 'false');
    if (url) {
      const img = document.createElement('img'); img.loading = 'lazy'; img.src = url; img.alt = name; button.append(img);
    } else button.textContent = name;
    on(button, 'click', () => choosePhoto(button, url)); picker.append(button);
    return button;
  }

  function origin(key) {
    if (key === 'photo') return crop;
    if (positions.has(key)) return positions.get(key);
    const { left, top } = layers.get(key).style;
    return [parseFloat(left) / 100 * WIDTH, parseFloat(top) / 100 * HEIGHT];
  }
  function move(key, [x, y], dx, dy) {
    if (key === 'photo') {
      const [, , w, h] = TEMPLATES[template].photo;
      const [extraX, extraY] = photoExcess(image, w, h);
      crop = [extraX > 1 ? clamp(x - dx / extraX) : x, extraY > 1 ? clamp(y - dy / extraY) : y];
    } else {
      const { width, height } = layers.get(key).style;
      const w = parseFloat(width) / 100 * WIDTH, h = parseFloat(height) / 100 * HEIGHT;
      positions.set(key, [12 + clamp(x + dx - 12, WIDTH - w - 24), 12 + clamp(y + dy - 12, HEIGHT - h - 24)]);
      if (key === 'route') inputs.position.value = 'custom';
    }
    requestDraw();
  }

  on(sheet, 'pointerdown', event => {
    const key = event.target.dataset.layer;
    if (!key || !event.isPrimary || event.button !== 0) return;
    event.preventDefault(); event.target.focus({ preventScroll: true });
    event.target.setPointerCapture(event.pointerId);
    drag = { key, at: origin(key), x: event.clientX, y: event.clientY, id: event.pointerId };
  });
  on(sheet, 'pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const bounds = sheet.getBoundingClientRect();
    move(drag.key, drag.at, (event.clientX - drag.x) * WIDTH / bounds.width, (event.clientY - drag.y) * HEIGHT / bounds.height);
  });
  on(sheet, 'lostpointercapture', event => { if (drag?.id === event.pointerId) drag = null; });
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  on(sheet, 'keydown', event => {
    const key = event.target.dataset.layer, direction = arrows[event.key];
    if (!key || !direction) return;
    event.preventDefault();
    const [dx, dy] = direction, step = event.shiftKey ? 10 : 2;
    move(key, origin(key), dx * step, dy * step);
  });

  on(settings, 'submit', event => event.preventDefault());
  on(settings, 'input', event => {
    if (event.target === inputs.position && inputs.position.value !== 'custom') positions.delete('route');
    requestDraw();
  });
  for (const button of presetButtons) on(button, 'click', () => applyTemplate(button.dataset.template));
  on($('reset'), 'click', resetPositions);
  on($('close'), 'click', () => dialog.close());
  on(dialog, 'close', () => {
    if (dialog.open) return;
    editor.abort(); cancelAnimationFrame(frame);
  });
  on(local, 'click', () => file.click());
  on(file, 'change', () => {
    if (file.files[0]) choosePhoto(local, file.files[0]);
    file.value = '';
  });
  on(download, 'click', async () => {
    exporting = true; updateDownload(); report(status);
    try {
      draw();
      const name = (inputs.title.value.trim() || route.name).replace(/[\\/:*?"<>|]/g, '-').slice(0, 80);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (signal.aborted || !dialog.open) return;
      if (!blob) throw new Error('海报生成失败');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${name} · 徒步海报.png`;
      dialog.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch {
      if (!signal.aborted && dialog.open) report(status, '海报生成失败，请重试。');
    } finally {
      if (!signal.aborted && dialog.open) { exporting = false; updateDownload(); }
    }
  });

  report(status); report(photoStatus, '正在加载沿途照片…'); updateDownload();
  const plain = photoButton('配色底图'); plain.setAttribute('aria-pressed', 'true');
  applyTemplate('editorial');
  dialog.showModal();
  settings.scrollTop = 0;
  photos.then(list => {
    if (signal.aborted || !dialog.open) return;
    for (const photo of list) photoButton(photo.filename, `/api/photos/${photo.id}?v=3`);
    if (!photoVersion) {
      if (list.length) choosePhoto(picker.children[1], `/api/photos/${list[0].id}?v=3`);
      else report(photoStatus, '这条记录还没有沿途照片');
    }
  });
}

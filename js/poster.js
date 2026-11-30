import { difficulty, routeDays } from './route.js';
import { fitRouteMap, loadMapBackdrop, projectRoute } from './poster-map.js';

const WIDTH = 480, SCALE = 2.5;
const SANS = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const MONO = '"SF Mono", Menlo, Consolas, monospace';
const FONTS = {
  serif: { title: '"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif', numbers: 'Georgia, serif', weight: 600 },
  sans: { title: SANS, numbers: SANS, weight: 700 },
  mono: { title: `${MONO}, ${SANS}`, numbers: MONO, weight: 600 }
};
const TEMPLATES = {
  editorial: {
    height: 600, font: 'serif', size: 46, background: '#1b2923', tint: '#527363', ink: '#fbf4e5', accent: '#f1c995', rule: '#e7ddc177',
    map: '#1b2b25ed', grid: '#bad0be25', mode: 'solid', basemap: 'grid',
    photo: [0, 0, 480, 600], title: [34, 59, 412, 96], date: [36, 37, 230, 17],
    location: [36, 160, 407, 18], route: [221, 237, 223, 233], metrics: [3, 36, 570, 126, 46, 15]
  },
  scenic: {
    height: 672, font: 'sans', size: 23, background: '#344d43', tint: '#d7b792', ink: '#172821', accent: '#394e42', rule: '#5f6d5a67',
    map: '#e7eadc', grid: '#69847432', mode: 'progress', basemap: 'transparent', light: true,
    photo: [0, 0, 480, 672], title: [194, 32, 253, 48], date: [355, 91, 95, 14], location: [355, 109, 96, 16],
    route: [23, 32, 159, 256], distance: [193, 83, 156, 60], metrics: [3, 192, null, 80, 44, 7]
  }
};
const clamp = (value, max = 1) => Math.max(0, Math.min(max, value));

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

function mapColor(fraction, light, scenic) {
  if (scenic) return `hsl(${136 - 126 * fraction} 74% ${light ? 39 : 62}%)`;
  const hue = fraction < .5 ? 180 - 112 * fraction : 124 - 176 * (fraction - .5);
  return `hsl(${hue} 63% ${light ? 32 : 70}%)`;
}

function paintMapCard(ctx, w, h, theme, satellite, contour) {
  const card = new Path2D();
  card.roundRect(.5, .5, w - 1, h - 1, 9);
  ctx.save();
  ctx.clip(card);
  ctx.fillStyle = satellite ? '#1b2826' : contour && theme.light ? '#f0eadb' : theme.map;
  ctx.fillRect(0, 0, w, h);
  if (satellite) {
    const { mosaic, x, y, scale } = satellite;
    ctx.drawImage(mosaic, x, y, mosaic.width * scale, mosaic.height * scale);
    ctx.fillStyle = '#10201a38'; ctx.fillRect(0, 0, w, h);
  } else if (contour) {
    ctx.lineCap = 'round'; ctx.lineWidth = .65;
    ctx.strokeStyle = theme.light ? '#63816c80' : '#c0dbbd61'; ctx.stroke(contour.minor);
    ctx.lineWidth = 1.1; ctx.strokeStyle = theme.light ? '#526b52a0' : '#c0dbbd9e'; ctx.stroke(contour.major);
  } else {
    ctx.strokeStyle = theme.grid; ctx.lineWidth = .65; ctx.beginPath();
    for (let x = w / 2 % 17; x < w; x += 17) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = h / 2 % 17; y < h; y += 17) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = satellite ? '#fff6' : theme.rule; ctx.lineWidth = .8; ctx.stroke(card);
}

function paintMap(ctx, view, geometry, stats, theme, style, backdrop) {
  const { w, h, left, top, scale } = view;
  const mapped = geometry.coordinates.map(([x, y]) => [(x - left) * scale, (y - top) * scale]);
  const transparent = style.basemap === 'transparent';
  const satellite = style.basemap === 'satellite' && backdrop;
  const contour = style.basemap === 'contour' && backdrop;
  const light = theme.light && !satellite;
  const scenic = !!theme.distance;
  const ink = satellite || transparent ? '#fff8e8' : theme.ink;
  const accent = satellite || transparent ? ink : theme.accent;
  if (!transparent) paintMapCard(ctx, w, h, theme, satellite, contour);

  const points = stats.points;
  const path = new Path2D();
  mapped.forEach(([x, y], i) => { if (points[i].start) path.moveTo(x, y); else path.lineTo(x, y); });
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.globalAlpha = transparent ? style.opacity : 1;
  ctx.lineWidth = 5.5; ctx.strokeStyle = light ? '#fbfcf3e6' : '#091811cf'; ctx.stroke(path);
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
    ctx.strokeStyle = accent; ctx.stroke(missing);
    buckets.forEach((line, i) => { ctx.strokeStyle = mapColor(i / (buckets.length - 1), light, scenic); ctx.stroke(line); });
  }
  ctx.globalAlpha = 1;

  ctx.save();
  if (satellite || transparent) { ctx.shadowColor = '#0b1a13'; ctx.shadowBlur = 4; }
  ctx.fillStyle = accent; ctx.font = `8px ${MONO}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  if (!transparent) {
    ctx.fillText('N', 12, 12);
    ctx.beginPath(); ctx.moveTo(9, 22); ctx.lineTo(12, 17); ctx.lineTo(15, 22); ctx.closePath(); ctx.fill();
  }
  if (style.mode !== 'solid') {
    const trackBottom = (geometry.center[1] + geometry.span[1] / 2 - top) * scale;
    const y = scenic && transparent ? Math.min(h - 10, trackBottom + 17) : h - (satellite || contour ? 22 : 10);
    const gradient = ctx.createLinearGradient(w / 2 - 22, 0, w / 2 + 22, 0);
    for (const stop of [0, .5, 1]) gradient.addColorStop(stop, mapColor(stop, light, scenic));
    ctx.fillStyle = gradient; ctx.fillRect(w / 2 - 22, y - 1, 44, 2);
    ctx.fillStyle = accent;
    ctx.textAlign = 'right'; ctx.fillText(style.mode === 'elevation' ? `${Math.round(stats.min)} m` : '起点', w / 2 - 27, y);
    ctx.textAlign = 'left'; ctx.fillText(style.mode === 'elevation' ? `${Math.round(stats.max)} m` : '终点', w / 2 + 27, y);
  }
  if (satellite || contour) {
    ctx.textAlign = 'right'; ctx.fillStyle = accent;
    ctx.fillText(satellite ? '© 天地图' : `Mapzen · 等高距 ${contour.interval} m`, w - 8, h - 9);
  }
  ctx.restore();

  ctx.font = `8px ${MONO}`; ctx.textBaseline = 'middle';
  const occupied = style.endpoints ? [mapped[0], mapped.at(-1)] : [];
  const roundMarkers = scenic && transparent;
  const gap = style.marker === 'dot' ? 7 : roundMarkers ? 15 : 21;
  for (const { index, fraction, km } of kilometers(points, style.step)) {
    const [ax, ay] = mapped[index - 1], [bx, by] = mapped[index];
    const x = ax + (bx - ax) * fraction, y = ay + (by - ay) * fraction;
    if (occupied.some(([ox, oy]) => Math.hypot(ox - x, oy - y) < gap)) continue;
    occupied.push([x, y]);
    ctx.fillStyle = ink;
    if (style.marker === 'dot') {
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 2 * Math.PI); ctx.fill();
    } else {
      const label = String(km);
      const wide = ctx.measureText(label).width + 6;
      ctx.beginPath();
      if (roundMarkers) {
        ctx.fillStyle = '#172821'; ctx.arc(x, y, Math.max(6, wide / 2), 0, 2 * Math.PI);
        ctx.strokeStyle = '#fff8e8c9'; ctx.lineWidth = .8; ctx.stroke();
      } else ctx.roundRect(x - wide / 2, y - 6, wide, 12, 4);
      ctx.fill();
      ctx.fillStyle = roundMarkers ? '#fff8e8' : satellite || transparent ? '#14231c' : theme.background;
      ctx.textAlign = 'center'; ctx.fillText(label, x, y + .4);
    }
  }
  if (style.endpoints) {
    ctx.fillStyle = ink; ctx.strokeStyle = ink; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(...mapped[0], 3, 0, 2 * Math.PI); ctx.fill();
    ctx.beginPath(); ctx.arc(...mapped.at(-1), 5, 0, 2 * Math.PI); ctx.stroke();
  }
}

function photoExcess(image, w, h) {
  if (!image) return [0, 0];
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  return [Math.max(0, image.naturalWidth * scale - w), Math.max(0, image.naturalHeight * scale - h)];
}

function paintBackground(ctx, template, image, crop, opacity) {
  const theme = TEMPLATES[template];
  const [x, y, w, h] = theme.photo;
  ctx.fillStyle = theme.background; ctx.fillRect(0, 0, WIDTH, theme.height);
  if (image) {
    const [extraX, extraY] = photoExcess(image, w, h);
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.drawImage(image, x - extraX * crop[0], y - extraY * crop[1], w + extraX, h + extraY);
    ctx.restore();
  } else {
    const fill = ctx.createLinearGradient(x, y, x + w, y + h);
    fill.addColorStop(0, theme.tint);
    if (theme.light) fill.addColorStop(.48, '#ac947a');
    fill.addColorStop(1, theme.background);
    ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
  }
  if (theme.light) {
    const wash = ctx.createLinearGradient(0, 0, 0, 354);
    wash.addColorStop(0, `rgba(249,240,222,${opacity})`);
    wash.addColorStop(.73, `rgba(249,240,222,${opacity * .92})`);
    wash.addColorStop(1, '#f9f0de00');
    ctx.fillStyle = wash; ctx.fillRect(0, 0, w, 354);
    return;
  }
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, `${theme.background}a6`); shade.addColorStop(.28, `${theme.background}64`);
  shade.addColorStop(.59, `${theme.background}24`);
  shade.addColorStop(1, `${theme.background}f0`);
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
  const minimum = theme.distance ? 15 : 24;
  let lines;
  for (; size >= minimum; size -= 2) {
    ctx.font = `${font.weight} ${size}px ${font.title}`;
    lines = [''];
    for (const char of text) {
      const last = lines.at(-1);
      if (last && ctx.measureText(last + char).width > w) lines.push(char.trimStart());
      else lines[lines.length - 1] += char;
    }
    if (lines.length <= 2 || size - 2 < minimum) break;
  }
  ctx.fillText(lines[0].trim(), x, y);
  if (lines.length > 1) ctx.fillText(ellipsis(ctx, lines.slice(1).join('').trim(), w), x, y + size * 1.04);
}

function onUnshadedPhoto(theme, [, y, , h]) {
  return theme.light && y + h / 2 > 294;
}

function paintMetric(ctx, key, box, [label, value, unit], theme, font) {
  const [x, y, w, h] = box, overPhoto = onUnshadedPhoto(theme, box);
  ctx.save();
  if (overPhoto) { ctx.shadowColor = '#10271a99'; ctx.shadowBlur = 6; }
  ctx.fillStyle = overPhoto ? '#fff9ea' : theme.ink;
  if (theme.distance) {
    if (key === 'distance') {
      ctx.textBaseline = 'alphabetic';
      ctx.font = `800 40px ${font.numbers}`;
      const width = Math.min(w - 27, ctx.measureText(value).width);
      ctx.fillText(value, x, y + 40, w - 27);
      ctx.font = `600 11px ${SANS}`; ctx.fillText('公里', x + width + 3, y + 39);
    } else {
      ctx.textAlign = 'center'; ctx.font = `700 16px ${font.numbers}`;
      ctx.fillText(value, x + w / 2, y + 4, w);
      ctx.font = `9px ${SANS}`; ctx.fillStyle = overPhoto ? '#fff9ea' : theme.accent;
      ctx.fillText(unit ? `${label} · ${unit}` : label, x + w / 2, y + 23, w);
    }
    ctx.restore();
    return;
  }
  ctx.strokeStyle = theme.rule; ctx.lineWidth = .8;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.stroke();
  ctx.fillStyle = theme.accent; ctx.font = `10px ${SANS}`; ctx.fillText(label, x, y + 4);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = theme.ink; ctx.font = `${font.weight} 26px ${font.numbers}`;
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
  const map = document.createElement('canvas'), mapCtx = map.getContext('2d');
  const sample = document.createElement('canvas'); sample.width = sample.height = 8;
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true });
  const picker = $('photos'), file = $('file'), photoStatus = $('photo-status'), download = $('download');
  const status = $('status'), local = $('local');
  const presetButtons = [...$('templates').querySelectorAll('button')];
  const geometry = projectRoute(stats.points), metrics = recordMetrics(route, stats);
  const distanceMetric = metrics.find(([key]) => key === 'distance')[1];
  const mapStatus = $('map-status'), mapRetry = $('map-retry'), backdrops = new Map();
  const firstTime = Math.min(...stats.points.map(p => p.time ?? Infinity));
  const date = Number.isFinite(firstTime) ? new Date(firstTime).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '';
  const content = [['title', '标题'], ['route', '路线图'], ['date', '日期', date || false], ['location', '地区', route.location || false],
    ...metrics.map(([key, [label, value, unit]]) => [key, label, `${value} ${unit}`.trim()])];
  const initial = new Set(['title', 'route', 'date', 'location', 'distance', 'ascent', 'duration']);
  const scenicContent = new Set([...initial, 'max', 'descent', 'speed', 'difficulty']);
  const layers = new Map(), checks = new Map(), positions = new Map();
  let template, height, image, crop = [.5, .5], photoVersion = 0;
  let mapKey, mapJob, frame, drag, customContent = false, loading = false, exporting = false;
  let sampledImage, sampledCrop, washOpacity;

  function photoWash(theme) {
    if (!theme.light || !image) return .72;
    if (image === sampledImage && crop === sampledCrop) return washOpacity;
    const scale = Math.max(WIDTH / image.naturalWidth, height / image.naturalHeight);
    const [extraX, extraY] = photoExcess(image, WIDTH, height);
    sampleCtx.clearRect(0, 0, 8, 8);
    sampleCtx.drawImage(image, (192 + extraX * crop[0]) / scale, (32 + extraY * crop[1]) / scale,
      250 / scale, 220 / scale, 0, 0, 8, 8);
    const pixels = sampleCtx.getImageData(0, 0, 8, 8).data;
    const light = [];
    for (let i = 0; i < pixels.length; i += 4) light.push((.2126 * pixels[i] + .7152 * pixels[i + 1] + .0722 * pixels[i + 2]) / 255);
    const darkArea = light.sort((a, b) => a - b)[12];
    sampledImage = image; sampledCrop = crop;
    washOpacity = Math.max(.1, clamp((.74 - darkArea) / Math.max(.01, 1 - darkArea), .74));
    return washOpacity;
  }

  function report(node, message = '') {
    if (node.textContent !== message) node.textContent = message;
    node.hidden = !message;
  }
  function updateDownload() { download.disabled = loading || exporting || !!mapJob; }
  function cancelMap() {
    if (!mapJob) return;
    clearTimeout(mapJob.timer); mapJob.controller.abort(); mapJob = null;
  }
  function mapBackdrop(kind, view) {
    const key = view ? `${kind}/${view.w}/${view.h}` : null;
    if (mapJob?.key !== key) cancelMap();
    const cached = backdrops.get(kind);
    if (!key || cached?.key === key) {
      report(mapStatus); mapRetry.hidden = true;
      return cached?.data;
    }
    if (!mapJob) {
      const job = { key, controller: new AbortController() };
      mapJob = job;
      job.timer = setTimeout(async () => {
        try {
          const data = await loadMapBackdrop(kind, view, AbortSignal.any([signal, job.controller.signal, AbortSignal.timeout(26000)]));
          if (signal.aborted || job !== mapJob) return;
          backdrops.set(kind, { key, data }); mapJob = null;
        } catch {
          if (signal.aborted || job !== mapJob) return;
          job.failed = true; job.controller.abort();
        }
        requestDraw();
      }, 140);
    }
    report(mapStatus, mapJob.failed
      ? (kind === 'satellite' ? '卫星影像加载失败，请检查天地图配置或重试。' : '地形高程加载失败，请重试。')
      : (kind === 'satellite' ? '正在加载卫星影像…' : '正在生成等高线图…'));
    mapRetry.hidden = !mapJob.failed;
    return null;
  }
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
    const y = corner.startsWith('bottom') ? height - h - 25 : 25;
      return [x, y, w, h];
    }
    const x = theme.distance ? left : left + width - w;
    const y = template === 'editorial' ? Math.min(top, statsTop - 14 - h) : top;
    return [x, y, w, h];
  }

  function put(key, [x, y, w, h]) {
    const layer = layers.get(key);
    if (key !== 'photo') {
      [x, y] = positions.get(key) || [x, y];
      x = 12 + clamp(x - 12, WIDTH - w - 24); y = 12 + clamp(y - 12, height - h - 24);
      if (positions.has(key)) positions.set(key, [x, y]);
    }
    Object.assign(layer.style, { left: `${x / WIDTH * 100}%`, top: `${y / height * 100}%`, width: `${w / WIDTH * 100}%`, height: `${h / height * 100}%` });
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
    $('opacity').hidden = inputs.basemap.value !== 'transparent';
    inputs.marker.disabled = inputs.interval.value === '0';
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    paintBackground(ctx, template, image, crop, photoWash(theme));
    const shown = metrics.filter(([key]) => checks.get(key).checked && (!theme.distance || key !== 'distance'));
    const [columns, startX, bottom, width, row, gap] = theme.metrics;
    const startY = bottom == null ? 158 : bottom - Math.ceil(shown.length / columns) * row;
    if (checks.get('route').checked) {
      const [x, y, w, h] = put('route', routeRect(theme, startY));
      const auto = stats.distance > 60000 ? 10 : stats.distance > 28000 ? 5 : stats.distance > 13000 ? 2 : 1;
      const style = { mode: inputs.mode.value, stroke: inputs.stroke.value, endpoints: inputs.endpoints.checked,
        basemap: inputs.basemap.value, opacity: inputs.opacity.valueAsNumber / 100,
        marker: inputs.marker.value, step: 1000 * (inputs.interval.value === 'auto' ? auto : Number(inputs.interval.value)) };
      const remote = style.basemap === 'satellite' || style.basemap === 'contour';
      const inset = remote || (style.marker === 'number' && style.step) ? 23 : 17;
      const lower = inset + (remote ? 21 : style.mode === 'solid' ? 0 : 12);
      const view = fitRouteMap(geometry, w, h, inset, lower);
      const backdrop = mapBackdrop(style.basemap, remote ? view : null);
      const key = JSON.stringify([template, w, h, style, !!backdrop]);
      if (key !== mapKey) {
        map.width = Math.round(w * SCALE); map.height = Math.round(h * SCALE);
        mapCtx.setTransform(map.width / w, 0, 0, map.height / h, 0, 0);
        paintMap(mapCtx, view, geometry, stats, theme, style, backdrop);
        mapKey = key;
      }
      ctx.drawImage(map, x, y, w, h);
    } else mapBackdrop(null, null);
    updateDownload();
    ctx.textBaseline = 'top';
    const title = inputs.title.value.trim() || route.name;
    layers.get('title').setAttribute('aria-label', `标题 ${title}`);
    for (const [key, value] of [['date', date], ['location', route.location], ['title', title]]) {
      if (!checks.get(key)?.checked) continue;
      const box = put(key, theme[key]);
      const [x, y, w] = box;
      const onPhoto = onUnshadedPhoto(theme, box);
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
    if (theme.distance && checks.get('distance').checked) {
      paintMetric(ctx, 'distance', put('distance', theme.distance), distanceMetric, theme, font);
    }
    if (theme.distance && shown.length) {
      ctx.strokeStyle = theme.rule; ctx.lineWidth = .7; ctx.beginPath();
      ctx.moveTo(startX, startY - 7); ctx.lineTo(startX + columns * (width + gap) - gap, startY - 7); ctx.stroke();
    }
    shown.forEach(([key, metric], i) => {
      const box = put(key, [startX + (i % columns) * (width + gap), startY + Math.floor(i / columns) * row, width, row - 4]);
      paintMetric(ctx, key, box, metric, theme, font);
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
    height = theme.height;
    if (canvas.height !== height * SCALE) canvas.height = height * SCALE;
    ctx.imageSmoothingQuality = 'high';
    sheet.style.setProperty('--poster-ratio', WIDTH / height);
    $('dimensions').textContent = `${canvas.width} × ${canvas.height} px`;
    for (const button of presetButtons) button.setAttribute('aria-pressed', button.dataset.template === template);
    inputs.font.value = theme.font; inputs.mode.value = theme.mode; inputs.stroke.value = theme.accent; inputs.size.value = 100;
    inputs.basemap.value = theme.basemap;
    if (!customContent) {
      const defaults = theme.distance ? scenicContent : initial;
      for (const [name, input] of checks) input.checked = defaults.has(name);
    }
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
    return [parseFloat(left) / 100 * WIDTH, parseFloat(top) / 100 * height];
  }
  function move(key, [x, y], dx, dy) {
    if (key === 'photo') {
      const [, , w, h] = TEMPLATES[template].photo;
      const [extraX, extraY] = photoExcess(image, w, h);
      crop = [extraX > 1 ? clamp(x - dx / extraX) : x, extraY > 1 ? clamp(y - dy / extraY) : y];
    } else {
      const { width, height: layerHeight } = layers.get(key).style;
      const w = parseFloat(width) / 100 * WIDTH, h = parseFloat(layerHeight) / 100 * height;
      positions.set(key, [12 + clamp(x + dx - 12, WIDTH - w - 24), 12 + clamp(y + dy - 12, height - h - 24)]);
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
    move(drag.key, drag.at, (event.clientX - drag.x) * WIDTH / bounds.width, (event.clientY - drag.y) * height / bounds.height);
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
    if (event.target.closest('#poster-content')) customContent = true;
    requestDraw();
  });
  for (const button of presetButtons) on(button, 'click', () => applyTemplate(button.dataset.template));
  on($('reset'), 'click', resetPositions);
  on(mapRetry, 'click', () => { cancelMap(); requestDraw(); });
  on($('close'), 'click', () => dialog.close());
  on(dialog, 'close', () => {
    if (dialog.open) return;
    cancelMap(); editor.abort(); cancelAnimationFrame(frame);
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
      if (mapJob) return;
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

  report(status); report(mapStatus); mapRetry.hidden = true;
  report(photoStatus, '正在加载沿途照片…'); updateDownload();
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

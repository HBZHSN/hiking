import { difficulty, routeDays } from './route.js';
import { fitRouteMap, loadMapBackdrop, projectRoute } from './poster-map.js';

const WIDTH = 480, SCALE = 2.5;
const MIN_MAP_WIDTH = 84, MIN_MAP_HEIGHT = 90;
const SANS = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const MONO = '"SF Mono", Menlo, Consolas, monospace';
const FONTS = {
  serif: { title: '"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif', numbers: 'Georgia, serif', weight: 600 },
  sans: { title: SANS, numbers: SANS, weight: 700 },
  mono: { title: `${MONO}, ${SANS}`, numbers: MONO, weight: 600 }
};
const LIGHT_DATA = { ink: '#fff8e8', accent: '#fff3df', rule: '#fff8e890', shadow: '#102018b0' };
const DARK_DATA = { ink: '#172821', accent: '#334b3d', rule: '#43584980', shadow: '#fffae9b0' };
const TEMPLATES = {
  editorial: {
    height: 600, font: 'serif', titleSize: 46, metricSize: 26, background: '#1b2923', tint: '#527363', ink: '#fbf4e5', accent: '#f1c995', rule: '#e7ddc177',
    map: '#1b2b25ed', grid: '#bad0be25', mode: 'solid', basemap: 'grid',
    photo: [0, 0, 480, 600], title: [34, 59, 412, 96], date: [36, 37, 230, 17],
    altitude: [36, 160, 205, 17], route: [221, 237, 223, 233], metrics: [3, 36, 570, 126, 46, 15]
  },
  scenic: {
    height: 672, font: 'sans', titleSize: 23, metricSize: 16, background: '#344d43', tint: '#d7b792', ink: '#172821', accent: '#394e42', rule: '#5f6d5a67',
    map: '#e7eadc', grid: '#69847432', mode: 'progress', basemap: 'transparent', light: true,
    photo: [0, 0, 480, 672], title: [194, 32, 253, 48], date: [355, 94, 95, 14], altitude: [193, 141, 253, 13],
    route: [23, 32, 159, 256], distance: [193, 83, 156, 58], metrics: [3, 192, null, 80, 44, 7], dataAnchor: [452, 83],
    order: ['duration', 'calories', 'moving', 'max', 'ascent', 'descent', 'steps', 'speed', 'min', 'hrMean', 'hrMax', 'cadence', 'days', 'difficulty']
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
  const font = FONTS[style.font];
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
  ctx.fillStyle = accent; ctx.font = `8px ${font.title}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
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

  ctx.font = `8px ${font.numbers}`; ctx.textBaseline = 'middle';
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

function paintBackground(ctx, theme, image, crop, opacity) {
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
  if (!opacity) return;
  ctx.save(); ctx.globalAlpha = opacity;
  if (theme.light) {
    const wash = ctx.createLinearGradient(0, 0, 0, 354);
    wash.addColorStop(0, '#f9f0de'); wash.addColorStop(.73, '#f9f0deeb');
    wash.addColorStop(1, '#f9f0de00');
    ctx.fillStyle = wash; ctx.fillRect(0, 0, w, 354);
  } else {
    const shade = ctx.createLinearGradient(0, 0, 0, h);
    shade.addColorStop(0, `${theme.background}a6`); shade.addColorStop(.28, `${theme.background}64`);
    shade.addColorStop(.59, `${theme.background}24`); shade.addColorStop(1, `${theme.background}f0`);
    ctx.fillStyle = shade; ctx.fillRect(x, y, w, h);
  }
  ctx.restore();
}

function ellipsis(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  const letters = Array.from(text);
  while (letters.length && ctx.measureText(`${letters.join('')}…`).width > width) letters.pop();
  return `${letters.join('').trimEnd()}…`;
}

function paintTitle(ctx, text, w, font) {
  ctx.font = `${font.weight} ${font.heading}px ${font.title}`;
  let line = '';
  for (const char of text) {
    if (line && ctx.measureText(line + char).width > w) break;
    line += char;
  }
  ctx.fillText(line.trim(), 0, 0);
  if (line.length < text.length) ctx.fillText(ellipsis(ctx, text.slice(line.length).trim(), w), 0, font.heading * 1.04);
}

function paintAltitude(ctx, w, h, stats, font, colors) {
  const low = `${Math.round(stats.min)} m`, high = `${Math.round(stats.max)} m`;
  ctx.font = `600 ${8 * font.factor}px ${font.numbers}`; ctx.textBaseline = 'middle'; ctx.fillStyle = colors.accent;
  ctx.fillText(low, 0, h / 2);
  ctx.textAlign = 'right'; ctx.fillText(high, w, h / 2);
  const start = ctx.measureText(low).width + 7, end = w - ctx.measureText(high).width - 7;
  const gradient = ctx.createLinearGradient(start, 0, end, 0);
  gradient.addColorStop(0, '#4c984a'); gradient.addColorStop(.5, '#c9983a'); gradient.addColorStop(1, '#c84b3e');
  ctx.fillStyle = gradient; ctx.fillRect(start, h / 2 - .75, end - start, 1.5);
}

function paintMetric(ctx, key, w, h, [label, value, unit], scenic, font, colors) {
  ctx.fillStyle = colors.ink;
  if (scenic) {
    if (key === 'distance') {
      const headline = font.size * 2.5;
      const unitFont = `600 ${11 * font.factor}px ${font.title}`;
      ctx.font = unitFont;
      const unitWidth = ctx.measureText('公里').width;
      ctx.textBaseline = 'alphabetic';
      ctx.font = `800 ${headline}px ${font.numbers}`;
      const number = ellipsis(ctx, value, w - unitWidth - 4);
      const width = ctx.measureText(number).width;
      ctx.fillText(number, 0, headline);
      ctx.font = unitFont; ctx.fillText('公里', width + 3, headline - 1);
    } else {
      ctx.textAlign = 'center'; ctx.font = `${font.weight} ${font.size}px ${font.numbers}`;
      ctx.fillText(ellipsis(ctx, value, w), w / 2, 4 * font.factor);
      ctx.font = `${9 * font.factor}px ${font.title}`; ctx.fillStyle = colors.accent;
      ctx.fillText(ellipsis(ctx, unit ? `${label} · ${unit}` : label, w), w / 2, 23 * font.factor);
    }
    return;
  }
  ctx.strokeStyle = colors.rule; ctx.lineWidth = .8;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(w, 0); ctx.stroke();
  const caption = `${10 * font.factor}px ${font.title}`;
  ctx.fillStyle = colors.accent; ctx.font = caption; ctx.fillText(ellipsis(ctx, label, w), 0, 4);
  const unitWidth = unit ? ctx.measureText(unit).width + 4 : 0;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = colors.ink; ctx.font = `${font.weight} ${font.size}px ${font.numbers}`;
  const number = ellipsis(ctx, value, w - unitWidth);
  ctx.fillText(number, 0, h - 1);
  if (unit) {
    const shift = ctx.measureText(number).width + 4;
    ctx.font = caption; ctx.fillText(unit, shift, h - 1);
  }
}

function durationClock(ms) {
  if (ms == null) return null;
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

function recordMetrics(route, stats) {
  const days = routeDays(route).days;
  const score = stats.partialElevation ? null : difficulty(stats.distance, stats.ascent, days);
  return Object.entries({
    distance: ['距离', (stats.distance / 1000).toFixed(2), 'km'], ascent: [stats.partialElevation ? '已知爬升' : '累计爬升', stats.ascent, 'm'],
    duration: ['记录时长', durationClock(stats.duration), ''], moving: ['移动时长', durationClock(stats.duration == null ? null : stats.moving), ''],
    max: ['最高海拔', stats.max, 'm'], descent: [stats.partialElevation ? '已知下降' : '累计下降', stats.descent, 'm'],
    speed: ['平均速度', stats.speed?.toFixed(1), 'km/h'], min: ['最低海拔', stats.min, 'm'],
    hrMean: ['平均心率', stats.hrMean, 'bpm'], hrMax: ['最高心率', stats.hrMax, 'bpm'], cadence: ['平均步频', stats.cadMean, '步/分'],
    days: ['天数', days, '天'], difficulty: ['难度分数', score, '']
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
  const sample = document.createElement('canvas'); sample.width = 12; sample.height = 16;
  const sampleCtx = sample.getContext('2d', { willReadFrequently: true, alpha: false });
  const picker = $('photos'), file = $('file'), photoStatus = $('photo-status'), download = $('download');
  const status = $('status'), local = $('local'), routeHandle = $('route-resize');
  const presetButtons = [...$('templates').querySelectorAll('button')];
  const geometry = projectRoute(stats.points), metrics = recordMetrics(route, stats);
  const distanceMetric = metrics.find(([key]) => key === 'distance')[1];
  const mapStatus = $('map-status'), mapRetry = $('map-retry'), backdrops = new Map();
  const firstTime = Math.min(...stats.points.map(p => p.time ?? Infinity));
  const date = Number.isFinite(firstTime) ? new Date(firstTime).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '';
  const altitude = stats.min == null ? false : `${Math.round(stats.min)}–${Math.round(stats.max)} m`;
  const content = [['title', '标题'], ['route', '路线图'], ['date', '日期', date || false], ['altitude', '海拔范围', altitude],
    ...metrics.map(([key, [label, value, unit]]) => [key, label, `${value} ${unit}`.trim()])];
  const manualMetrics = [['steps', '步数', '步'], ['calories', '消耗热量', '千卡']];
  const commonContent = ['route', 'date', 'distance', 'ascent', 'duration'];
  const initial = new Set(['title', ...commonContent]);
  const scenicContent = new Set([...commonContent, 'altitude', 'moving', 'max', 'descent', 'speed']);
  const layers = new Map(), checks = new Map(), positions = new Map(), bounds = new Map();
  const ranges = [[inputs.size, '%'], [inputs.dataSize, '%'], [inputs.shade, '%'],
    [inputs.routeWidth, ' px'], [inputs.routeHeight, ' px'], [inputs.titleSize, ''], [inputs.metricSize, '']].map(([input, unit]) =>
    [input, settings.querySelector(`output[for="${input.id}"]`), unit]);
  const typography = [inputs.font, inputs.titleSize, inputs.metricSize], editedTypography = new Set();
  let template, height, routeShape, image, crop = [.5, .5], photoVersion = 0;
  let mapKey, mapJob, frame, drag, customContent = false, loading = false, exporting = false;
  let sampled;

  function backgroundPixels(theme, opacity) {
    if (sampled?.theme === theme && sampled.image === image && sampled.crop === crop && sampled.opacity === opacity) return sampled.pixels;
    sampleCtx.setTransform(sample.width / WIDTH, 0, 0, sample.height / height, 0, 0);
    paintBackground(sampleCtx, theme, image, crop, opacity);
    const pixels = sampleCtx.getImageData(0, 0, sample.width, sample.height).data;
    sampled = { theme, image, crop, opacity, pixels };
    return pixels;
  }

  function colorsAt(pixels, [x, y, w, h]) {
    const row = clamp(Math.floor((y + h / 2) / height * sample.height), sample.height - 1);
    let lightness = 0;
    for (const fraction of [.15, .5, .85]) {
      const column = clamp(Math.floor((x + w * fraction) / WIDTH * sample.width), sample.width - 1);
      const i = (row * sample.width + column) * 4;
      lightness += .2126 * pixels[i] + .7152 * pixels[i + 1] + .0722 * pixels[i + 2];
    }
    return lightness / 3 >= 136 ? DARK_DATA : LIGHT_DATA;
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
  $('manual-metrics').open = false;
  inputs.title.value = route.name;
  inputs.mode.querySelector('[value="elevation"]').disabled = stats.min == null || stats.max === stats.min;
  $('content').replaceChildren(); picker.replaceChildren();
  sheet.replaceChildren(canvas, routeHandle);
  addLayer('photo', '照片构图');
  for (const [key, label, available = true] of content) {
    if (!available) continue;
    const wrapper = document.createElement('label'), input = document.createElement('input');
    wrapper.className = 'poster-check'; input.type = 'checkbox'; input.checked = initial.has(key);
    wrapper.append(input, label); $('content').append(wrapper);
    checks.set(key, input); addLayer(key, available === true ? label : `${label} ${available}`);
  }
  for (const [key, label] of manualMetrics) addLayer(key, label);

  function zoomRoute([w, h], zoom, maxWidth = WIDTH - 24, maxHeight = height - 24) {
    const min = Math.max(MIN_MAP_WIDTH / w, MIN_MAP_HEIGHT / h);
    const max = Math.min(maxWidth / w, maxHeight / h);
    const scale = Math.max(min, Math.min(max, zoom));
    return [w * scale, h * scale];
  }
  function routeRect(theme, statsTop) {
    const [left, top, width] = theme.route;
    const [w, h] = zoomRoute(routeShape, inputs.size.valueAsNumber / 100).map(value => Math.round(value * SCALE) / SCALE);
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

  function resizeRoute([w, h], dx, dy, anchor, lock = inputs.lockRatio.checked) {
    const maxW = WIDTH - 12 - (anchor?.[0] ?? 12), maxH = height - 12 - (anchor?.[1] ?? 12);
    if (lock) {
      const delta = Math.abs(dx / w) >= Math.abs(dy / h) ? dx / w : dy / h;
      routeShape = zoomRoute([w, h], 1 + delta, maxW, maxH);
    } else {
      routeShape = [Math.max(MIN_MAP_WIDTH, clamp(w + dx, maxW)), Math.max(MIN_MAP_HEIGHT, clamp(h + dy, maxH))];
    }
    if (anchor) {
      positions.set('route', anchor);
      inputs.position.value = 'custom';
    }
    inputs.size.value = 100;
    requestDraw();
  }

  function layerScale(key) {
    return TEMPLATES[template].dataAnchor && key !== 'photo' && key !== 'route' ? inputs.dataSize.valueAsNumber / 100 : 1;
  }
  function scalePoint([x, y], scale) {
    const [ax, ay] = TEMPLATES[template].dataAnchor || [0, 0];
    return [ax + (x - ax) * scale, ay + (y - ay) * scale];
  }
  function keepOnSheet([x, y], w, h) {
    return [12 + clamp(x - 12, WIDTH - w - 24), 12 + clamp(y - 12, height - h - 24)];
  }
  function put(key, [x, y, w, h]) {
    if (key !== 'photo') {
      const scale = layerScale(key);
      w *= scale; h *= scale;
      [x, y] = keepOnSheet(scalePoint(positions.get(key) || [x, y], scale), w, h);
    }
    const layer = layers.get(key), box = [x, y, w, h];
    Object.assign(layer.style, { left: `${x / WIDTH * 100}%`, top: `${y / height * 100}%`, width: `${w / WIDTH * 100}%`, height: `${h / height * 100}%` });
    layer.hidden = false;
    bounds.set(key, box);
    return box;
  }

  function paintData(pixels, key, rect, paint) {
    const box = put(key, rect), scale = layerScale(key);
    const colors = colorsAt(pixels, box);
    ctx.save(); ctx.translate(box[0], box[1]); ctx.scale(scale, scale);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.shadowColor = colors.shadow; ctx.shadowBlur = 2.5;
    paint(rect[2], rect[3], colors);
    ctx.restore();
  }

  function draw() {
    const theme = TEMPLATES[template], size = inputs.metricSize.valueAsNumber;
    const font = { ...FONTS[inputs.font.value], heading: inputs.titleSize.valueAsNumber, size, factor: size / theme.metricSize };
    const shade = inputs.shade.valueAsNumber / 100;
    const pixels = backgroundPixels(theme, shade);
    const routeVisible = checks.get('route').checked;
    for (const [key, layer] of layers) layer.hidden = key === 'photo'
      ? !photoExcess(image, theme.photo[2], theme.photo[3]).some(extra => extra > 1) : !checks.get(key)?.checked;
    if (!layers.get('photo').hidden) put('photo', theme.photo);
    routeHandle.hidden = !routeVisible;
    $('route-settings').disabled = inputs.size.disabled = !routeVisible;
    $('data-scale').hidden = !theme.dataAnchor;
    $('stroke').hidden = inputs.mode.value !== 'solid';
    $('opacity').hidden = inputs.basemap.value !== 'transparent';
    inputs.marker.disabled = inputs.interval.value === '0';
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    paintBackground(ctx, theme, image, crop, shade);
    const visible = new Map(metrics.filter(([key]) => checks.get(key).checked && (!theme.distance || key !== 'distance')));
    for (const [key, label, unit] of manualMetrics) {
      const input = inputs.namedItem(key), value = input.valueAsNumber;
      if (!input.validity.valid || !Number.isFinite(value)) continue;
      const formatted = value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
      visible.set(key, [label, formatted, unit]);
      layers.get(key).setAttribute('aria-label', `${label} ${formatted} ${unit}`);
    }
    const order = theme.order || [...visible.keys()];
    const shown = order.filter(key => visible.has(key));
    const [columns, startX, bottom, width, baseRow, gap] = theme.metrics;
    const row = Math.max(baseRow, Math.ceil(baseRow * font.factor));
    const headlineSpace = theme.distance ? Math.max(0, Math.ceil(theme.distance[3] * (font.factor - 1))) : 0;
    const startY = bottom == null ? 158 + headlineSpace : bottom - Math.ceil(shown.length / columns) * row;
    if (routeVisible) {
      const [x, y, w, h] = put('route', routeRect(theme, startY));
      routeHandle.style.left = `${(x + w) / WIDTH * 100}%`;
      routeHandle.style.top = `${(y + h) / height * 100}%`;
      inputs.routeWidth.value = Math.round(w * SCALE);
      inputs.routeHeight.value = Math.round(h * SCALE);
      const auto = stats.distance > 60000 ? 10 : stats.distance > 28000 ? 5 : stats.distance > 13000 ? 2 : 1;
      const style = { mode: inputs.mode.value, stroke: inputs.stroke.value, endpoints: inputs.endpoints.checked,
        basemap: inputs.basemap.value, opacity: inputs.opacity.valueAsNumber / 100, font: inputs.font.value,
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
    for (const [input, output, unit] of ranges) {
      const text = `${input.value}${unit}`;
      if (output.value !== text) output.value = text;
      input.setAttribute('aria-valuetext', text);
    }
    updateDownload();
    const title = inputs.title.value.trim() || route.name;
    layers.get('title').setAttribute('aria-label', `标题 ${title}`);
    for (const [key, value] of [['date', date], ['title', title]]) {
      if (!checks.get(key)?.checked) continue;
      const rect = [...theme[key]];
      rect[3] = Math.max(rect[3], Math.ceil(key === 'title' ? font.heading * 2.1 : 15 * font.factor));
      paintData(pixels, key, rect, (w, h, colors) => {
        ctx.fillStyle = key === 'title' ? colors.ink : colors.accent;
        if (key === 'title') paintTitle(ctx, value, w, font);
        else {
          ctx.font = `600 ${12 * font.factor}px ${font.numbers}`;
          ctx.fillText(ellipsis(ctx, value, w), 0, 0);
        }
      });
    }
    if (theme.distance && checks.get('distance').checked) {
      const rect = [...theme.distance]; rect[3] += headlineSpace;
      paintData(pixels, 'distance', rect,
        (w, h, colors) => paintMetric(ctx, 'distance', w, h, distanceMetric, true, font, colors));
    }
    if (checks.get('altitude')?.checked) {
      const rect = [...theme.altitude]; rect[1] += headlineSpace;
      paintData(pixels, 'altitude', rect, (w, h, colors) => paintAltitude(ctx, w, h, stats, font, colors));
    } else if (theme.distance && shown.length) {
      const scale = layerScale('distance');
      const [x, y] = scalePoint([startX, startY - 7], scale), length = (columns * (width + gap) - gap) * scale;
      ctx.strokeStyle = colorsAt(pixels, [x, y, length, 1]).rule;
      ctx.lineWidth = .7 * scale; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + length, y); ctx.stroke();
    }
    shown.forEach((key, i) => {
      const rect = [startX + (i % columns) * (width + gap), startY + Math.floor(i / columns) * row, width, row - 4];
      paintData(pixels, key, rect, (w, h, colors) => paintMetric(ctx, key, w, h, visible.get(key), !!theme.distance, font, colors));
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
    routeShape = theme.route.slice(2);
    inputs.routeHeight.max = (height - 24) * SCALE;
    if (canvas.height !== height * SCALE) canvas.height = height * SCALE;
    ctx.imageSmoothingQuality = 'high';
    sheet.style.setProperty('--poster-ratio', WIDTH / height);
    $('dimensions').textContent = `${canvas.width} × ${canvas.height} px`;
    for (const button of presetButtons) button.setAttribute('aria-pressed', button.dataset.template === template);
    for (const input of typography) if (!editedTypography.has(input)) input.value = theme[input.name];
    inputs.mode.value = theme.mode; inputs.stroke.value = theme.accent; inputs.size.value = 100;
    inputs.dataSize.value = 100;
    inputs.basemap.value = theme.basemap;
    if (!customContent) {
      const defaults = theme.distance ? scenicContent : initial;
      for (const [name, input] of checks) input.checked = defaults.has(name);
    }
    resetPositions();
  }

  let pendingImage;
  const photoPreview = photo => `/api/photos/${photo.id}?v=3`;
  async function choosePhoto(button, source) {
    const version = ++photoVersion;
    pendingImage?.removeAttribute('src');
    const localFile = source instanceof File;
    loading = !!source; report(photoStatus, loading ? '正在读取照片原图…' : ''); updateDownload();
    const localUrl = localFile ? URL.createObjectURL(source) : '';
    try {
      const next = source ? new Image() : null;
      let message = localFile ? source.name : '';
      pendingImage = next;
      if (next) {
        next.src = localFile ? localUrl : `/api/photos/${source.id}/original`;
        try { await next.decode(); }
        catch (error) {
          if (localFile || version !== photoVersion || signal.aborted || !dialog.open) throw error;
          next.src = photoPreview(source);
          await next.decode();
          message = '正在使用已保存版本，可从本地选择原图。';
        }
      }
      if (version !== photoVersion || signal.aborted || !dialog.open) return;
      image = next; crop = [.5, .5];
      for (const choice of picker.children) choice.setAttribute('aria-pressed', choice === button);
      requestDraw(); report(photoStatus, message);
    } catch {
      if (version === photoVersion && !signal.aborted && dialog.open) report(photoStatus, '照片读取失败，请换一张。');
    } finally {
      if (localUrl) URL.revokeObjectURL(localUrl);
      if (version === photoVersion) {
        pendingImage = null;
        if (!signal.aborted && dialog.open) { loading = false; updateDownload(); }
      }
    }
  }
  function photoButton(name, photo) {
    const button = document.createElement('button');
    button.type = 'button'; button.title = name; button.setAttribute('aria-pressed', 'false');
    if (photo) {
      const img = document.createElement('img'); img.loading = 'lazy'; img.src = photoPreview(photo); img.alt = name; button.append(img);
    } else button.textContent = name;
    on(button, 'click', () => choosePhoto(button, photo)); picker.append(button);
    return button;
  }

  function origin(key) {
    if (key === 'photo') return crop;
    const [x, y, w, h] = bounds.get(key);
    if (positions.has(key)) return keepOnSheet(scalePoint(positions.get(key), layerScale(key)), w, h);
    return [x, y];
  }
  function move(key, [x, y], dx, dy) {
    if (key === 'photo') {
      const [, , w, h] = TEMPLATES[template].photo;
      const [extraX, extraY] = photoExcess(image, w, h);
      crop = [extraX > 1 ? clamp(x - dx / extraX) : x, extraY > 1 ? clamp(y - dy / extraY) : y];
    } else {
      const [, , w, h] = bounds.get(key);
      positions.set(key, scalePoint(keepOnSheet([x + dx, y + dy], w, h), 1 / layerScale(key)));
      if (key === 'route') inputs.position.value = 'custom';
    }
    requestDraw();
  }

  on(sheet, 'pointerdown', event => {
    const resize = event.target === routeHandle;
    const key = resize ? 'route' : event.target.dataset.layer;
    if (!key || !event.isPrimary || event.button !== 0) return;
    event.preventDefault(); event.target.focus({ preventScroll: true });
    event.target.setPointerCapture(event.pointerId);
    drag = { key, at: origin(key), x: event.clientX, y: event.clientY, id: event.pointerId,
      size: resize ? bounds.get(key).slice(2) : null };
  });
  on(sheet, 'pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const box = sheet.getBoundingClientRect();
    const dx = (event.clientX - drag.x) * WIDTH / box.width, dy = (event.clientY - drag.y) * height / box.height;
    if (drag.size) resizeRoute(drag.size, dx, dy, drag.at, inputs.lockRatio.checked || event.shiftKey);
    else move(drag.key, drag.at, dx, dy);
  });
  on(sheet, 'lostpointercapture', event => { if (drag?.id === event.pointerId) drag = null; });
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  on(sheet, 'keydown', event => {
    const resize = event.target === routeHandle;
    const key = resize ? 'route' : event.target.dataset.layer, direction = arrows[event.key];
    if (!key || !direction) return;
    event.preventDefault();
    const [dx, dy] = direction, step = event.shiftKey ? 10 : 2;
    if (resize) resizeRoute(bounds.get(key).slice(2), dx * step, dy * step, origin(key));
    else move(key, origin(key), dx * step, dy * step);
  });

  on(settings, 'submit', event => event.preventDefault());
  on(settings, 'input', event => {
    if (typography.includes(event.target)) editedTypography.add(event.target);
    if (event.target === inputs.routeWidth || event.target === inputs.routeHeight) {
      const size = bounds.get('route').slice(2), [w, h] = size;
      const dx = event.target === inputs.routeWidth ? inputs.routeWidth.valueAsNumber / SCALE - w : 0;
      const dy = event.target === inputs.routeHeight ? inputs.routeHeight.valueAsNumber / SCALE - h : 0;
      resizeRoute(size, dx, dy);
    }
    if (event.target === inputs.position && inputs.position.value !== 'custom') positions.delete('route');
    if (event.target === inputs.title || event.target === inputs.titleSize) {
      checks.get('title').checked = event.target === inputs.titleSize || !!inputs.title.value.trim();
      customContent = true;
    }
    if (event.target.closest('#poster-content')) customContent = true;
    requestDraw();
  });
  for (const button of presetButtons) on(button, 'click', () => applyTemplate(button.dataset.template));
  on($('reset'), 'click', resetPositions);
  on(mapRetry, 'click', () => { cancelMap(); requestDraw(); });
  on($('close'), 'click', () => dialog.close());
  on(dialog, 'close', () => {
    if (dialog.open) return;
    pendingImage?.removeAttribute('src');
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
  applyTemplate('scenic');
  dialog.showModal();
  settings.scrollTop = 0;
  photos.then(list => {
    if (signal.aborted || !dialog.open) return;
    for (const photo of list) photoButton(photo.filename, photo);
    if (!photoVersion) {
      if (list.length) choosePhoto(picker.children[1], list[0]);
      else report(photoStatus, '这条记录还没有沿途照片');
    }
  });
}

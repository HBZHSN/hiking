import { DEM_TILES, decodeTerrarium, mercatorPoint } from './elevation.js';

const TILE_SIZE = 256;

export function projectRoute(points) {
  const origin = points[0].lng;
  const coordinates = points.map(p => mercatorPoint(origin + ((p.lng - origin + 540) % 360) - 180, p.lat));
  const xs = coordinates.map(p => p[0]), ys = coordinates.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  return { coordinates, center: [(minX + maxX) / 2, (minY + maxY) / 2], span: [maxX - minX, maxY - minY] };
}

export function fitRouteMap({ center, span }, w, h, inset, lower) {
  const scale = Math.min((w - 2 * inset) / Math.max(span[0], 1e-9), (h - inset - lower) / Math.max(span[1], 1e-9));
  return { w, h, scale, left: center[0] - w / 2 / scale, top: center[1] - (h + inset - lower) / 2 / scale };
}

function tileBounds({ w, h, left, top, scale }, zoom) {
  const size = 2 ** zoom;
  const west = Math.floor(left * size), north = Math.max(0, Math.floor(top * size));
  const east = Math.ceil((left + w / scale) * size), south = Math.min(size, Math.ceil((top + h / scale) * size));
  return { west, north, columns: east - west, rows: south - north };
}

export function* contourSegments(heights, columns, rows, level) {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < columns - 1; x++) {
      const i = y * columns + x;
      const a = heights[i], b = heights[i + 1], c = heights[i + columns + 1], d = heights[i + columns];
      if (!(Math.min(a, b, c, d) < level && Math.max(a, b, c, d) >= level)) continue;
      const cell = [a, b, c, d], crossings = [];
      for (let edge = 0; edge < 4; edge++) {
        const next = (edge + 1) % 4;
        if ((cell[edge] < level) === (cell[next] < level)) continue;
        const t = (level - cell[edge]) / (cell[next] - cell[edge]);
        const [ax, ay] = corners[edge], [bx, by] = corners[next];
        crossings.push([x + ax + (bx - ax) * t, y + ay + (by - ay) * t]);
      }
      const saddle = crossings.length === 4;
      const outside = saddle && ((a >= level) !== ((a + b + c + d) / 4 >= level));
      yield [crossings[0], crossings[outside ? 3 : 1]];
      if (saddle) yield [crossings[2], crossings[outside ? 1 : 3]];
    }
  }
}

function contourPaths(mosaic, x0, y0, scale, { w, h }) {
  const { width, height } = mosaic;
  const pixels = mosaic.getContext('2d').getImageData(0, 0, width, height).data;
  const columns = Math.ceil(w / 3) + 1, rows = Math.ceil(h / 3) + 1;
  const dx = w / (columns - 1), dy = h / (rows - 1);
  const heights = new Float32Array(columns * rows).fill(NaN);
  let low = Infinity, high = -Infinity;
  for (let row = 0; row < rows; row++) {
    const y = Math.floor((row * dy - y0) / scale);
    if (y < 0 || y >= height) continue;
    for (let column = 0; column < columns; column++) {
      const x = Math.floor((column * dx - x0) / scale);
      if (x < 0 || x >= width) continue;
      const i = (y * width + x) * 4;
      if (!pixels[i + 3]) continue;
      const elevation = decodeTerrarium(pixels[i], pixels[i + 1], pixels[i + 2]);
      heights[row * columns + column] = elevation;
      low = Math.min(low, elevation); high = Math.max(high, elevation);
    }
  }
  if (!Number.isFinite(low)) throw new Error('地图范围缺少地形高程');

  const target = Math.max(10, (high - low) / 14);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const interval = [1, 2, 5, 10].map(n => n * magnitude).find(n => n >= target);
  const minor = new Path2D(), major = new Path2D();
  for (let level = Math.ceil(low / interval) * interval; level <= high; level += interval) {
    const line = level % (5 * interval) === 0 ? major : minor;
    for (const [[ax, ay], [bx, by]] of contourSegments(heights, columns, rows, level)) {
      line.moveTo(ax * dx, ay * dy); line.lineTo(bx * dx, by * dy);
    }
  }
  return { interval, minor, major };
}

export async function loadMapBackdrop(kind, view, signal) {
  const terrain = kind === 'contour';
  const minZoom = terrain ? 0 : 1;
  const pixelsPerWorld = view.scale * (terrain ? 1 : 2.5);
  let zoom = Math.max(minZoom, Math.min(terrain ? 15 : 18, Math.floor(Math.log2(pixelsPerWorld / TILE_SIZE))));
  let bounds = tileBounds(view, zoom);
  while (bounds.columns * bounds.rows > 16 && zoom > minZoom) bounds = tileBounds(view, --zoom);
  const { west, north, columns, rows } = bounds, world = 2 ** zoom;
  const mosaic = document.createElement('canvas');
  mosaic.width = columns * TILE_SIZE; mosaic.height = rows * TILE_SIZE;
  const ctx = mosaic.getContext('2d');
  const tiles = new Map();
  const url = terrain ? DEM_TILES : '/api/tiles/tianditu/img_w/{z}/{x}/{y}';
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = ((west + col) % world + world) % world;
      const path = url.replace('{z}', zoom).replace('{x}', x).replace('{y}', north + row);
      if (!tiles.has(path)) tiles.set(path, []);
      tiles.get(path).push([col * TILE_SIZE, row * TILE_SIZE]);
    }
  }
  const queue = [...tiles];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      signal.throwIfAborted();
      const [path, placements] = queue.pop();
      const response = await fetch(path, { signal });
      if (!response.ok) throw new Error('瓦片加载失败');
      const image = await createImageBitmap(await response.blob(), terrain ? { colorSpaceConversion: 'none' } : {});
      try {
        if (terrain && (image.width !== TILE_SIZE || image.height !== TILE_SIZE)) throw new Error('高程瓦片尺寸无效');
        for (const [x, y] of placements) ctx.drawImage(image, x, y, TILE_SIZE, TILE_SIZE);
      } finally { image.close(); }
    }
  }));
  const x = (west / world - view.left) * view.scale, y = (north / world - view.top) * view.scale;
  const scale = view.scale / (world * TILE_SIZE);
  return terrain ? contourPaths(mosaic, x, y, scale, view) : { mosaic, x, y, scale };
}

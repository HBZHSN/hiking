import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contourSegments, fitRouteMap, projectRoute } from '../js/poster-map.js';

test('poster tiles and track share a north-up viewport across the antimeridian', () => {
  const route = projectRoute([{ lng: 179.8, lat: 30 }, { lng: -179.9, lat: 30.15 }]);
  const view = fitRouteMap(route, 200, 220, 23, 44);
  const [[x0, y0], [x1, y1]] = route.coordinates;
  assert.ok(x0 < 1 && x1 > 1 && x1 - x0 < .001);
  assert.ok(y0 > y1);
  for (const [x, y] of route.coordinates) {
    assert.ok(Math.abs((x - view.left) * view.scale - 100) <= 77 + 1e-8);
    assert.ok((y - view.top) * view.scale >= 23 && (y - view.top) * view.scale <= 176);
  }
});

test('poster contours interpolate terrain samples and skip missing terrain', () => {
  assert.deepEqual([...contourSegments([0, 20, 0, 20], 2, 2, 10)], [[[.5, 0], [.5, 1]]]);
  assert.deepEqual([...contourSegments([20, 0, 0, 20], 2, 2, 10)], [
    [[.5, 0], [1, .5]], [[.5, 1], [0, .5]]
  ]);
  assert.deepEqual([...contourSegments([0, 20, 0, NaN], 2, 2, 10)], []);
});

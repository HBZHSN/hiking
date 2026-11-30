"""Check the poster editor on an isolated server. Optionally pass a Chromium executable."""
import safety

from base64 import b64encode
from pathlib import Path
from struct import unpack_from
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from wsgiref.simple_server import make_server, WSGIRequestHandler

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from playwright.sync_api import expect, sync_playwright
from backend.server import App, Server
from backend.storage import connect, save
from test_photo_sync import png


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


def layer(page, name):
    return page.locator(f'[data-layer="{name}"]')


def poster(page):
    page.get_by_role('button', name='海报', exact=True).click()
    expect(page.get_by_role('dialog', name='制作海报')).to_be_visible()


def exercise_desktop(page, directory):
    expect(page.get_by_role('button', name='虚构山谷.png', exact=True)).to_have_attribute('aria-pressed', 'true')
    canvas = page.locator('#poster-canvas')
    download = page.get_by_role('button', name='下载 PNG')
    route = layer(page, 'route')
    field = page.get_by_label('摆放位置')
    first = route.evaluate('(el) => el.style.left')
    box = route.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] * .45
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 40, y, steps=4)
    assert route.evaluate('(el) => el.style.left') != first
    page.mouse.move(x, y, steps=4)
    page.mouse.up()
    page.wait_for_function('(left) => document.querySelector(\'[data-layer="route"]\').style.left === left', arg=first)
    expect(field).to_have_value('custom')
    field.select_option('bottom-left')
    page.wait_for_function('document.querySelector(\'[data-layer="route"]\').getBoundingClientRect().left < '
                           'document.querySelector("#poster-sheet").getBoundingClientRect().left + 40')
    page.get_by_role('button', name='重置位置').click()
    expect(field).to_have_value('template')

    page.get_by_role('button', name='留白图册').click()
    expect(page.get_by_label('字体')).to_have_value('sans')
    page.get_by_label('字体').select_option('serif')
    title = page.get_by_label('海报标题')
    title.fill('云间步道 · 测试海报')
    expect(layer(page, 'title')).to_have_accessible_name('标题 云间步道 · 测试海报')
    page.get_by_label('累计下降', exact=True).check()
    expect(layer(page, 'descent')).to_be_visible()
    metric = layer(page, 'distance')
    original = metric.evaluate('(el) => el.style.top')
    metric.press('Shift+ArrowUp')
    page.wait_for_function('(top) => document.querySelector(\'[data-layer="distance"]\').style.top !== top', arg=original)
    page.get_by_label('日期', exact=True).uncheck()
    expect(layer(page, 'date')).to_be_hidden()
    route_check = page.get_by_role('checkbox', name='路线图', exact=True)
    route_check.uncheck()
    expect(route).to_be_hidden()
    expect(page.get_by_label('路线着色')).to_be_disabled()
    route_check.check()
    expect(route).to_be_visible()
    solid = canvas.evaluate('(el) => el.toDataURL()')
    page.get_by_label('路线着色').select_option('elevation')
    expect(page.get_by_label('线条颜色')).to_be_hidden()
    assert canvas.evaluate('(el) => el.toDataURL()') != solid
    page.get_by_label('公里标记').select_option('2')
    page.get_by_label('标记样式').select_option('dot')
    page.get_by_label('标出起终点').uncheck()

    page.get_by_role('button', name='虚构山脊.png', exact=True).click()
    expect(page.get_by_role('button', name='虚构山脊.png', exact=True)).to_have_attribute('aria-pressed', 'true')
    file = page.locator('#poster-file')
    file.set_input_files({'name': 'bad.png', 'mimeType': 'image/png', 'buffer': b'invalid'})
    expect(page.locator('#poster-photo-status')).to_have_text('照片读取失败，请换一张。')
    expect(download).to_be_enabled()
    file.set_input_files({'name': '虚构本地图.png', 'mimeType': 'image/png', 'buffer': png(800, 200)})
    expect(page.locator('#poster-photo-status')).to_have_text('虚构本地图.png')
    expect(layer(page, 'photo')).to_be_visible()
    preview = canvas.evaluate('(el) => el.toDataURL()')
    with page.expect_download() as item:
        download.click()
    assert item.value.suggested_filename == '云间步道 · 测试海报 · 徒步海报.png'
    exported = directory / 'poster.png'
    item.value.save_as(exported)
    data = exported.read_bytes()
    assert unpack_from('>II', data, 16) == (1200, 1500)
    assert page.evaluate('''async sources => {
        async function pixels(source) {
            const image = new Image();
            image.src = source;
            await image.decode();
            const copy = document.createElement('canvas');
            copy.width = image.width; copy.height = image.height;
            const ctx = copy.getContext('2d');
            ctx.drawImage(image, 0, 0);
            return new Uint32Array(ctx.getImageData(0, 0, copy.width, copy.height).data.buffer);
        }
        const [a, b] = await Promise.all(sources.map(pixels));
        return a.every((pixel, i) => pixel === b[i]);
    }''', [preview, 'data:image/png;base64,' + b64encode(data).decode()])
    page.keyboard.press('Escape')
    expect(page.locator('#poster-dialog')).to_be_hidden()
    poster(page)
    expect(page.get_by_label('海报标题')).to_have_value('虚构云岭穿越')


def exercise_mobile(context, page):
    page.get_by_role('button', name='夜色图志').tap()
    expect(page.get_by_label('路线着色')).to_have_value('progress')
    sheet = page.locator('#poster-sheet').bounding_box()
    assert sheet['x'] >= 0 and sheet['x'] + sheet['width'] <= page.viewport_size['width']
    assert page.locator('#poster-settings').evaluate('(el) => el.scrollHeight > el.clientHeight')
    route = layer(page, 'route')
    box = route.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    cdp = context.new_cdp_session(page)
    for event, points in [('touchStart', [{'x': x, 'y': y}]), ('touchMove', [{'x': x + 35, 'y': y}]), ('touchEnd', [])]:
        cdp.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': points})
    cdp.detach()
    expect(page.get_by_label('摆放位置')).to_have_value('custom')
    assert route.bounding_box()['x'] > box['x'] + 25


with TemporaryDirectory() as temporary:
    directory = Path(temporary)
    password = 'poster-fixture-password'
    app = App(directory / 'test.sqlite3', password, photo_source=directory / 'missing-album')
    track = {'system': 'WGS84', 'segments': [[
        dict(lng=119 + i * .007, lat=30 + (i % 6) * .005, ele=210 + (i % 9) * 86,
             time=1760000000000 + i * 700000) for i in range(start, start + 12)] for start in (0, 15)]}
    with connect(app.database) as db:
        plan = save(db, {'name': '虚构计划路线', 'kind': 'route', 'track': track})
        record = save(db, {'name': '虚构云岭穿越', 'kind': 'record', 'track': track, 'route_id': plan})
        db.execute('INSERT INTO item_locations(item_id, location) VALUES(?,?)', (record, '虚构山地保护区'))
        empty = save(db, {'name': '无照片记录', 'kind': 'record', 'track': {'system': 'WGS84', 'segments': [[
            {'lng': 179.95, 'lat': 30}, {'lng': -179.95, 'lat': 30}]]}})
        for filename in ('虚构山谷.png', '虚构山脊.png'):
            photo = directory / filename
            photo.write_bytes(png(800, 500))
            db.execute('INSERT INTO photos(item_id, filename, file_path, size) VALUES(?, ?, ?, ?)',
                       (record, filename, str(photo), photo.stat().st_size))
    safety.BROWSER_PORT = 0
    http = make_server('127.0.0.1', 0, app, server_class=Server, handler_class=Quiet)
    safety.BROWSER_PORT = http.server_port
    thread = Thread(target=http.serve_forever, daemon=True)
    thread.start()
    origin = f'http://127.0.0.1:{http.server_port}'
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=sys.argv[1] if len(sys.argv) > 1 else None)
            for width, height in ((1440, 960), (390, 844)):
                print(f'Checking poster editor at {width}px', flush=True)
                context = browser.new_context(viewport={'width': width, 'height': height}, has_touch=width < 800)
                context.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
                context.route('**/api/items/*/thumbnail', lambda r: r.fulfill(content_type='image/png', body=png()))
                context.route('**/api/map-config', lambda r: r.fulfill(status=503, json={'error': '测试地图占位'}))
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(origin)
                page.locator('#password').fill(password)
                page.get_by_role('button', name='登录', exact=True).click()
                page.get_by_role('heading', name='路线库', exact=True).wait_for()
                page.goto(f'{origin}/?item={plan}')
                expect(page.locator('#route-name')).to_have_text('虚构计划路线')
                expect(page.locator('#open-poster')).to_be_hidden()
                page.goto(f'{origin}/?item={record}')
                poster(page)
                if width < 800:
                    exercise_mobile(context, page)
                else:
                    exercise_desktop(page, directory)
                page.goto(f'{origin}/?item={empty}')
                poster(page)
                expect(page.locator('#poster-photo-status')).to_have_text('这条记录还没有沿途照片')
                assert page.get_by_label('路线着色').locator('[value=elevation]').evaluate('(el) => el.disabled')
                expect(layer(page, 'route')).to_be_visible()
                assert not errors, errors
                context.close()
            browser.close()
    finally:
        http.shutdown()
        http.server_close()
        thread.join()

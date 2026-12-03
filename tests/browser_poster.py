"""Check the poster editor on an isolated server. Optionally pass a Chromium executable."""
import safety

from base64 import b64encode
from pathlib import Path
from struct import pack, unpack_from
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from wsgiref.simple_server import make_server, WSGIRequestHandler
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from playwright.sync_api import expect, sync_playwright
from backend.server import App, Server
from backend.photo_sync import original_file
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


def wait_for_photo_pixel(page, rgb):
    page.wait_for_function('color => [...document.querySelector("#poster-canvas").getContext("2d")'
                           '.getImageData(60, 60, 1, 1).data].every((value, i) => value === color[i])', arg=rgb)


def terrain_tile():
    def chunk(kind, data):
        return pack('>I', len(data)) + kind + data + pack('>I', zlib.crc32(kind + data))

    pixels = b''.join(b'\0' + b''.join(pack('>H', 32768 + 200 + x + 3 * y) + b'\0'
                                     for x in range(256)) for y in range(256))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', pack('>IIBBBBB', 256, 256, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b''))


def exercise_map_styles(page):
    basemap = page.get_by_label('地图样式')
    status = page.locator('#poster-map-status')
    download = page.get_by_role('button', name='下载 PNG')
    canvas = page.locator('#poster-canvas')
    expect(basemap).to_have_value('transparent')
    expect(page.get_by_label('线条不透明度')).to_be_visible()
    expect(page.get_by_label('线条不透明度')).to_have_value('100')
    page.evaluate('window.posterMapLabels.clear()')
    page.get_by_label('公里标记').select_option('1')
    page.wait_for_function("[...posterMapLabels].some(label => /^\\d+k?$/.test(label))")
    assert not page.evaluate("[...posterMapLabels].some(label => /^\\d+k$/.test(label))")
    transparent = canvas.evaluate('(el) => el.toDataURL()')
    page.get_by_label('线条不透明度').press('Home')
    page.wait_for_function("source => document.querySelector('#poster-canvas').toDataURL() !== source", arg=transparent)

    tiles = '**/api/tiles/tianditu/img_w/**'
    page.route(tiles, lambda r: r.fulfill(status=503, json={'error': '模拟瓦片暂不可用'}))
    basemap.select_option('satellite')
    expect(status).to_contain_text('卫星影像加载失败')
    expect(download).to_be_disabled()
    page.unroute(tiles)
    page.get_by_role('button', name='重试加载').click()
    page.wait_for_function("posterMapLabels.has('© 天地图')")
    expect(download).to_be_enabled()

    satellite = canvas.evaluate('(el) => el.toDataURL()')
    basemap.select_option('contour')
    page.wait_for_function("[...posterMapLabels].some(label => label.startsWith('Mapzen · 等高距 '))")
    expect(status).to_be_hidden()
    expect(download).to_be_enabled()
    assert canvas.evaluate('(el) => el.toDataURL()') != satellite


def exercise_default_layout(page):
    expect(page.locator('#poster-templates button')).to_have_text(['风景纪实', '山野杂志'])
    expect(page.get_by_role('button', name='风景纪实')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#poster-dimensions')).to_have_text('1200 × 1680 px')
    expect(page.get_by_label('字体')).to_have_value('sans')
    expect(layer(page, 'title')).to_be_hidden()
    expect(layer(page, 'difficulty')).to_be_hidden()
    expect(page.locator('#poster-content').get_by_text('地区', exact=True)).to_have_count(0)
    expect(layer(page, 'duration')).to_have_accessible_name('记录时长 04:16:40')
    expect(layer(page, 'altitude')).to_be_visible()
    for text in ('移动时长', '最低海拔', '平均心率', '最高心率', '平均步频'):
        expect(page.get_by_role('checkbox', name=text, exact=True)).to_be_visible()

    canvas = page.locator('#poster-canvas')
    shade = page.get_by_role('slider', name='底图遮罩')
    expect(shade).to_have_value('0')
    pixel = '(el) => [...el.getContext("2d").getImageData(60, 60, 1, 1).data]'
    original = [40, 120, 80, 255]
    wait_for_photo_pixel(page, original)
    shade.press('End')
    expect(shade).to_have_attribute('aria-valuetext', '100%')
    assert canvas.evaluate(pixel) != original
    shade.press('Home')
    expect(shade).to_have_attribute('aria-valuetext', '0%')
    assert canvas.evaluate(pixel) == original

    route = layer(page, 'route')
    route_size = page.get_by_role('slider', name='路线图大小')
    data_size = page.get_by_role('slider', name='整组数据大小')
    route_box = route.bounding_box()
    data = ['distance', 'date', 'altitude', 'duration', 'ascent']
    original_boxes = {key: layer(page, key).bounding_box() for key in data}
    data_size.press('Home')
    expect(data_size).to_have_attribute('aria-valuetext', '65%')
    resized = {key: layer(page, key).bounding_box() for key in data}
    for key in data:
        assert abs(resized[key]['width'] - original_boxes[key]['width'] * .65) < .15
        for axis in ('x', 'y'):
            assert abs((resized[key][axis] - resized['distance'][axis])
                       - (original_boxes[key][axis] - original_boxes['distance'][axis]) * .65) < .15
    assert route.bounding_box() == route_box
    route_size.press('End')
    expect(route_size).to_have_attribute('aria-valuetext', '135%')
    assert route.bounding_box()['width'] > route_box['width']
    assert layer(page, 'distance').bounding_box() == resized['distance']
    for field, value in [(route_size, 100), (data_size, 100)]:
        field.fill(str(value))
        expect(field).to_have_attribute('aria-valuetext', '100%')

    page.get_by_text('补充步数和热量', exact=True).click()
    page.get_by_role('spinbutton', name='步数', exact=True).fill('35616')
    page.get_by_role('spinbutton', name='消耗热量（千卡）').fill('5127.91')
    expect(layer(page, 'steps')).to_have_accessible_name('步数 35,616 步')
    expect(layer(page, 'calories')).to_have_accessible_name('消耗热量 5,127.91 千卡')
    page.get_by_role('spinbutton', name='消耗热量（千卡）').fill('')
    expect(layer(page, 'calories')).to_be_hidden()


def exercise_route_resize(page):
    route = layer(page, 'route')
    handle = page.get_by_role('button', name='调整路线图宽高')
    width = page.get_by_role('slider', name='路线图宽度')
    height = page.get_by_role('slider', name='路线图高度')
    before = route.bounding_box()
    corner = handle.bounding_box()
    x, y = corner['x'] + corner['width'] / 2, corner['y'] + corner['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 48, y + 16, steps=5)
    page.mouse.up()
    expect(width).not_to_have_value('398')
    after = route.bounding_box()
    assert abs(after['x'] - before['x']) < .5 and abs(after['y'] - before['y']) < .5
    assert abs(after['width'] - before['width'] - 48) < 1
    assert abs(after['height'] - before['height'] - 16) < 1

    lock = page.get_by_role('checkbox', name='锁定宽高比')
    lock.check()
    requested = str(int(width.input_value()) + 80)
    width.fill(requested)
    expect(width).to_have_attribute('aria-valuetext', requested + ' px')
    linked = route.bounding_box()
    assert abs(linked['width'] / linked['height'] - after['width'] / after['height']) < .003
    lock.uncheck()
    before_height = height.input_value()
    handle.press('ArrowDown')
    expect(height).not_to_have_value(before_height)
    expect(width).to_have_value(requested)
    page.get_by_role('button', name='风景纪实').click()
    expect(width).to_have_value('398')
    expect(height).to_have_value('640')


def exercise_typography(page):
    family = page.get_by_label('字体', exact=True)
    title_size = page.get_by_role('slider', name='标题字号')
    metric_size = page.get_by_role('slider', name='数据字号')
    title = page.get_by_label('海报标题')
    family.select_option('mono')
    title_size.fill('42')
    title.fill('字号测试')
    page.wait_for_function("posterText.get('字号测试')?.font.includes('42px')")
    page.evaluate('posterText.clear()')
    title.fill('长标题' + '峰谷松风云海' * 18)
    page.wait_for_function("[...posterText].some(([text]) => text.startsWith('长标题'))")
    assert page.evaluate('''() => {
        const lines = [...posterText].filter(([text]) => /^[长标题峰谷松风云海]+…?$/.test(text) && text.length > 3);
        return lines.length === 2 && lines[1][0].endsWith('…') && lines.every(([, draw]) =>
            draw.font.includes('42px') && draw.font.includes('monospace') && draw.arguments === 2);
    }''')
    metric_size.fill('19')
    page.wait_for_function("[...posterText].some(([text, draw]) => text.startsWith('04:16') && draw.font.includes('19px'))")

    page.get_by_role('button', name='山野杂志').click()
    expect(family).to_have_value('mono')
    expect(title_size).to_have_value('42')
    expect(metric_size).to_have_value('19')
    page.get_by_role('button', name='风景纪实').click()
    family.select_option('sans')
    title_size.fill('23')
    metric_size.fill('16')
    title.fill('虚构云岭穿越')


def exercise_desktop(page, directory):
    expect(page.get_by_role('button', name='虚构山谷.png', exact=True)).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#poster-photo-status')).to_be_hidden()
    exercise_default_layout(page)
    exercise_route_resize(page)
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

    page.get_by_role('button', name='山野杂志').click()
    expect(page.locator('#poster-dimensions')).to_have_text('1200 × 1500 px')
    expect(page.get_by_role('slider', name='整组数据大小')).to_be_hidden()
    page.get_by_role('button', name='风景纪实').click()
    expect(page.get_by_role('button', name='风景纪实')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#poster-dimensions')).to_have_text('1200 × 1680 px')
    expect(page.get_by_label('字体')).to_have_value('sans')
    exercise_typography(page)
    exercise_map_styles(page)
    page.get_by_label('字体').select_option('serif')
    title = page.get_by_label('海报标题')
    title.fill('云间步道 · 测试海报')
    expect(layer(page, 'title')).to_be_visible()
    expect(layer(page, 'title')).to_have_accessible_name('标题 云间步道 · 测试海报')
    page.get_by_role('checkbox', name='天数', exact=True).check()
    expect(layer(page, 'days')).to_be_visible()
    metric = layer(page, 'distance')
    original = metric.evaluate('(el) => el.style.top')
    metric.press('Shift+ArrowUp')
    page.wait_for_function('(top) => document.querySelector(\'[data-layer="distance"]\').style.top !== top', arg=original)
    page.get_by_label('日期', exact=True).uncheck()
    expect(layer(page, 'date')).to_be_hidden()
    route_check = page.get_by_role('checkbox', name='路线图', exact=True)
    route_check.uncheck()
    expect(route).to_be_hidden()
    expect(page.get_by_role('button', name='调整路线图宽高')).to_be_hidden()
    expect(page.get_by_label('路线着色')).to_be_disabled()
    route_check.check()
    expect(route).to_be_visible()
    page.get_by_label('路线着色').select_option('solid')
    expect(page.get_by_label('线条颜色')).to_be_visible()
    solid = canvas.evaluate('(el) => el.toDataURL()')
    page.get_by_label('路线着色').select_option('elevation')
    expect(page.get_by_label('线条颜色')).to_be_hidden()
    assert canvas.evaluate('(el) => el.toDataURL()') != solid
    page.get_by_label('公里标记').select_option('2')
    page.get_by_label('标记样式').select_option('dot')
    page.get_by_label('标出起终点').uncheck()

    page.get_by_role('button', name='虚构山脊.png', exact=True).click()
    expect(page.get_by_role('button', name='虚构山脊.png', exact=True)).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#poster-photo-status')).to_contain_text('正在使用已保存版本')
    wait_for_photo_pixel(page, [25, 44, 86, 255])
    file = page.locator('#poster-file')
    file.set_input_files({'name': 'bad.png', 'mimeType': 'image/png', 'buffer': b'invalid'})
    expect(page.locator('#poster-photo-status')).to_have_text('照片读取失败，请换一张。')
    expect(download).to_be_enabled()
    file.set_input_files({'name': '虚构本地图.png', 'mimeType': 'image/png', 'buffer': png(800, 200)})
    expect(page.locator('#poster-photo-status')).to_have_text('虚构本地图.png')
    expect(layer(page, 'photo')).to_be_visible()
    wait_for_photo_pixel(page, [40, 120, 80, 255])
    preview = canvas.evaluate('(el) => el.toDataURL()')
    with page.expect_download() as item:
        download.click()
    assert item.value.suggested_filename == '云间步道 · 测试海报 · 徒步海报.png'
    exported = directory / 'poster.png'
    item.value.save_as(exported)
    data = exported.read_bytes()
    assert unpack_from('>II', data, 16) == (1200, 1680)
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
    expect(page.locator('#poster-dimensions')).to_have_text('1200 × 1680 px')
    expect(layer(page, 'steps')).to_be_hidden()


def exercise_mobile(context, page):
    expect(page.get_by_role('button', name='风景纪实')).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_label('路线着色')).to_have_value('progress')
    sheet = page.locator('#poster-sheet').bounding_box()
    assert sheet['x'] >= 0 and sheet['x'] + sheet['width'] <= page.viewport_size['width']
    assert abs(sheet['width'] / sheet['height'] - 5 / 7) < .01
    assert page.locator('#poster-settings').evaluate('(el) => el.scrollHeight > el.clientHeight')
    route = layer(page, 'route')
    box = route.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    cdp = context.new_cdp_session(page)
    for event, points in [('touchStart', [{'x': x, 'y': y}]), ('touchMove', [{'x': x + 35, 'y': y}]), ('touchEnd', [])]:
        cdp.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': points})
    expect(page.get_by_label('摆放位置')).to_have_value('custom')
    assert route.bounding_box()['x'] > box['x'] + 25
    corner = page.get_by_role('button', name='调整路线图宽高').bounding_box()
    x, y = corner['x'] + corner['width'] / 2, corner['y'] + corner['height'] / 2
    for event, points in [('touchStart', [{'x': x, 'y': y}]), ('touchMove', [{'x': x + 20, 'y': y + 12}]), ('touchEnd', [])]:
        cdp.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': points})
    cdp.detach()
    expect(page.get_by_role('slider', name='路线图宽度')).not_to_have_value('398')
    assert route.bounding_box()['width'] > box['width'] + 15


with TemporaryDirectory() as temporary:
    directory = Path(temporary)
    password = 'poster-fixture-password'
    app = App(directory / 'test.sqlite3', password, photo_source=directory / 'missing-album')
    track = {'system': 'WGS84', 'segments': [[
        dict(lng=119 + i * .007, lat=30 + (i % 6) * .005, ele=210 + (i % 9) * 86, hr=100 + i, cad=90 + i,
             time=1760000000000 + i * 700000) for i in range(start, start + 12)] for start in (0, 15)]}
    with connect(app.database) as db:
        plan = save(db, {'name': '虚构计划路线', 'kind': 'route', 'track': track})
        record = save(db, {'name': '虚构云岭穿越', 'kind': 'record', 'track': track, 'route_id': plan})
        db.execute('INSERT INTO item_locations(item_id, location) VALUES(?,?)', (record, '虚构山地保护区'))
        empty = save(db, {'name': '无照片记录', 'kind': 'record', 'track': {'system': 'WGS84', 'segments': [[
            {'lng': 179.95, 'lat': 30}, {'lng': -179.95, 'lat': 30}]]}})
        for filename in ('虚构山谷.png', '虚构山脊.png'):
            photo = directory / filename
            photo.write_bytes(png(320, 200, b'\x19\x2c\x56'))
            if filename == '虚构山谷.png':
                original_file(photo).write_bytes(png(1600, 1000))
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
            terrain = terrain_tile()
            for width, height in ((1440, 960), (390, 844)):
                print(f'Checking poster editor at {width}px', flush=True)
                context = browser.new_context(viewport={'width': width, 'height': height}, has_touch=width < 800)
                context.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
                context.route('**/api/items/*/thumbnail', lambda r: r.fulfill(content_type='image/png', body=png()))
                context.route('**/api/map-config', lambda r: r.fulfill(status=503, json={'error': '测试地图占位'}))
                context.route('**/api/tiles/tianditu/img_w/**', lambda r: r.fulfill(content_type='image/png', body=png(256, 256)))
                context.route('**/api/tiles/dem/terrarium/**', lambda r: r.fulfill(content_type='image/png', body=terrain))
                context.add_init_script('''
                    window.posterMapLabels = new Set();
                    window.posterText = new Map();
                    const fillText = CanvasRenderingContext2D.prototype.fillText;
                    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
                        if (!this.canvas.id) posterMapLabels.add(String(text));
                        if (this.canvas.id === 'poster-canvas') posterText.set(String(text), {font: this.font, arguments: args.length});
                        fillText.call(this, text, ...args);
                    };
                ''')
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(origin)
                page.locator('#username').fill('hanxu')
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

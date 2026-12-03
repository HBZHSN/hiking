import safety  # Install protection before importing application code.
import base64
import copy
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from backend.server import App, config
from backend.photo_sync import original_file
from backend.storage import connect
from backend.import_gpx import import_file, parse_gpx

TRACK = {'system': 'WGS84', 'segments': [[
    {'lng':119.1, 'lat':30.1, 'ele':100, 'time':1760000000000, 'hr':108, 'cad':32},
    {'lng':119.2, 'lat':30.2, 'ele':150, 'time':1760000600000, 'hr':135, 'cad':40}]]}
GPX = b'''<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:t="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>test</name><trkseg><trkpt lat="30.1" lon="119.1"><ele>100</ele><time>2026-01-01T00:00:00Z</time><extensions><t:hr>100</t:hr><t:cad>32</t:cad></extensions></trkpt><trkpt lat="30.2" lon="119.2"><ele>150</ele></trkpt></trkseg></trk></gpx>'''


class ConfigTests(unittest.TestCase):
    def test_file_configuration_and_environment_override(self):
        with tempfile.TemporaryDirectory() as directory, patch('backend.server.ROOT', Path(directory)), patch.dict(os.environ, {}, clear=True):
            env = Path(directory) / '.env'
            env.write_text('HIKING_PASSWORD=file-test-password\nPHOTO_SOURCE=\n')
            self.assertEqual(config()['HIKING_PASSWORD'], 'file-test-password')
            self.assertEqual(config()['HIKING_ADMIN_PASSWORD'], '123456')
            self.assertEqual(config()['PHOTO_SOURCE'], str(Path(directory) / '.local/photo-source'))
            album = str(Path(directory) / 'album')
            env.write_text(f'HIKING_PASSWORD=file-test-password\nPHOTO_SOURCE={album}\n')
            self.assertEqual(config()['PHOTO_SOURCE'], album)
            override = str(Path(directory) / 'override')
            with patch.dict(os.environ, {'HIKING_ADMIN_PASSWORD': 'changed-password', 'PHOTO_SOURCE': override}):
                self.assertEqual(config()['HIKING_ADMIN_PASSWORD'], 'changed-password')
                self.assertEqual(config()['PHOTO_SOURCE'], override)

    def test_invalid_admin_password_overrides_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory, patch('backend.server.ROOT', Path(directory)), patch.dict(os.environ, {}, clear=True):
            self.assertEqual(config()['HIKING_ADMIN_PASSWORD'], '123456')
            for password in ('12345', 'replace-with-a-long-private-password'):
                with self.subTest(password=password):
                    (Path(directory) / '.env').write_text(f'HIKING_ADMIN_PASSWORD={password}\n')
                    with self.assertRaises(RuntimeError):
                        config()


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / 'test.sqlite3'
        self.app = App(self.db, 'correct-password')
        self.cookie = ''

    def tearDown(self):
        self.tmp.cleanup()

    def request(self, path, method='GET', body=None, origin=None, marker='1', **headers):
        raw = json.dumps(body).encode() if body is not None else b''
        env = {'PATH_INFO':path, 'REQUEST_METHOD':method, 'CONTENT_TYPE':'application/json',
               'CONTENT_LENGTH':str(len(raw)), 'wsgi.input':io.BytesIO(raw),
               'HTTP_COOKIE':self.cookie, 'HTTP_HOST':'localhost:8010', 'REMOTE_ADDR':'127.0.0.1',
               'HTTP_X_HIKING_REQUEST':marker, **headers}
        if origin:
            env['HTTP_ORIGIN'] = origin
        captured = {}
        def start(status, headers):
            captured.update(status=int(status.split()[0]), headers=dict(headers))
        result = b''.join(self.app(env, start))
        self.headers = captured['headers']
        if 'Set-Cookie' in captured['headers']:
            self.cookie = captured['headers']['Set-Cookie'].split(';')[0]
        if captured['headers'].get('Content-Type', '').startswith('application/json'):
            result = json.loads(result)
        return captured['status'], result

    def login(self, username='hanxu', password='correct-password'):
        self.assertEqual(self.request('/api/login', 'POST', {'username': username, 'password': password})[0], 200)

    def account(self, username, **permissions):
        status, account = self.request('/api/users', 'POST', {
            'username': username, 'password': 'user-test-password', **permissions,
        })
        self.assertEqual(status, 201, account)
        return account

    def test_admin_creates_accounts_and_delegates_user_management(self):
        data = {'username': 'member', 'password': 'user-test-password'}
        self.assertEqual(self.request('/api/users', 'POST', data)[0], 401)
        self.assertEqual(self.request('/api/register', 'POST', data)[0], 401)
        self.login()
        member = self.account('member')
        manager = self.account('manager', manage_users=True)
        self.assertEqual(self.request('/api/users', 'POST', {**data, 'username': 'MEMBER'})[0], 409)
        for bad in ([], [0], [False], [999]):
            self.assertEqual(self.request(f"/api/users/{member['id']}", 'PATCH',
                                          {'record_view': 'selected', 'record_owner_ids': bad})[0], 400)
        self.assertEqual(self.request('/api/users/1', 'PATCH', {'manage_users': False})[0], 403)
        accounts = self.request('/api/users')[1]
        self.assertNotIn('password', json.dumps(accounts))
        with connect(self.db) as db:
            passwords = db.execute('SELECT password_hash FROM users WHERE id!=1').fetchall()
            self.assertNotEqual(passwords[0][0], passwords[1][0])
        self.login('member', 'user-test-password')
        self.assertEqual(self.request('/api/session')[1]['user'], member)
        self.assertEqual(self.request('/api/users')[0], 403)
        self.assertEqual(self.request('/api/users', 'POST', {**data, 'username': 'extra'})[0], 403)
        self.assertEqual(self.create()[0], 403)
        self.assertEqual(self.create('record')[0], 403)
        self.login('manager', 'user-test-password')
        self.assertEqual(self.request('/api/users')[0], 200)
        self.assertEqual(self.request(f"/api/users/{manager['id']}", 'PATCH', {'add_record': True})[0], 403)
        self.assertEqual(self.request('/api/users', 'POST',
                                      {**data, 'username': 'extra', 'manage_users': True})[0], 403)
        added = self.account('extra', route_view='own', record_view='selected', record_owner_ids=['self', 1])
        self.assertEqual(added['record_owner_ids'], [1, added['id']])
        self.assertEqual(self.request(f"/api/users/{member['id']}", 'PATCH', {'record_view': 'own'})[0], 200)

    def test_item_visibility_and_owned_mutations_follow_current_permissions(self):
        self.login()
        admin_cookie = self.cookie
        route = self.create()[1]
        record = self.create('record', route['id'])[1]
        photo = self.request(f"/api/items/{record['id']}/photos", 'POST',
                             {'data': 'aGVsbG8=', 'width': 10, 'height': 10})[1]
        alice = self.account('alice', add_route=True, add_record=True, route_view='own', record_view='own')
        bob = self.account('bob', add_record=True, record_view='selected', record_owner_ids=['self', 1])

        self.login('alice', 'user-test-password')
        status, own = self.create('record', auto_route=True, owner_id=1)
        self.assertEqual(status, 201)
        self.assertEqual(own['owner_id'], alice['id'])
        self.assertEqual(own['owner'], 'alice')
        mine = self.request('/api/items')[1]
        self.assertEqual({entry['id'] for entry in mine}, {own['id'], own['route_id']})
        self.assertTrue(all(entry['owner_id'] == alice['id'] for entry in mine))
        self.assertNotEqual(own['route_id'], route['id'])
        self.assertEqual(self.create('record', route['id'])[0], 400)
        self.assertEqual(self.request(f"/api/items/{own['id']}/photo-sync/scan", 'POST', {})[0], 403)
        for path in (f"/api/items/{record['id']}", f"/api/items/{record['id']}/location",
                     f"/api/items/{record['id']}/thumbnail", f"/api/items/{record['id']}/photos",
                     *(f"/api/photos/{photo['id']}{suffix}" for suffix in ('', '/live', '/original'))):
            self.assertEqual(self.request(path)[0], 404, path)

        self.login('bob', 'user-test-password')
        bob_cookie = self.cookie
        self.assertEqual(self.create()[0], 403)
        status, own_bob = self.create('record', auto_route=True)
        self.assertEqual(status, 201)
        self.assertIsNone(own_bob['route_id'])
        record_path = f"/api/items/{record['id']}"
        self.assertEqual({entry['id'] for entry in self.request('/api/items')[1]}, {own_bob['id'], record['id']})
        self.assertIsNone(self.request(record_path)[1]['route_id'])
        self.assertEqual(self.request(f"/api/photos/{photo['id']}"), (200, b'hello'))
        for method, path in [('PATCH', record_path), ('DELETE', record_path),
                             ('DELETE', f"/api/photos/{photo['id']}"),
                             ('POST', f'{record_path}/photos'), ('POST', f'{record_path}/shares')]:
            self.assertEqual(self.request(path, method, {})[0], 403, path)
        own_path = f"/api/items/{own_bob['id']}"
        update = {'kind': 'record', 'name': 'Bob 的记录'}
        self.assertEqual(self.request(own_path, 'PATCH', update)[0], 200)
        self.assertEqual(self.request('/api/settings/storage')[0], 403)

        self.cookie = admin_cookie
        self.assertEqual(self.request(own_path, 'PATCH', {**update, 'route_id': route['id']})[0], 200)
        bob_path = f"/api/users/{bob['id']}"
        self.assertEqual(self.request(bob_path, 'PATCH', {'record_view': 'own'})[0], 200)
        self.cookie = bob_cookie
        self.assertEqual(self.request(record_path)[0], 404)
        self.assertEqual(self.request(f"/api/photos/{photo['id']}")[0], 404)
        self.assertEqual(self.request(own_path, 'PATCH', update)[0], 200)
        self.cookie = admin_cookie
        self.assertEqual(self.request(own_path)[1]['route_id'], route['id'])
        self.assertEqual(self.request(bob_path, 'PATCH', {'route_view': 'all', 'record_view': 'all',
                                                         'add_record': False})[0], 200)
        self.cookie = bob_cookie
        self.assertEqual(len(self.request('/api/items')[1]), 5)
        self.assertEqual(self.request(own_path, 'PATCH', update)[0], 403)

    def test_legacy_data_migrates_to_hanxu_with_live_shares_and_shortcuts(self):
        legacy = self.db.with_name('old.sqlite3')
        previous_password = 'legacy-test-password'
        cookie, share, credential = ('A' * 43, 'B' * 43, 'C' * 43)
        key = hashlib.sha256(previous_password.encode()).digest()
        def digest(token):
            return hmac.new(key, token.encode(), hashlib.sha256).hexdigest()
        with connect(legacy) as db:
            db.executescript("""
                CREATE TABLE items (
                    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
                    notes TEXT NOT NULL DEFAULT '', route_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
                    track TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT '2026-01-01'
                );
                CREATE TABLE sessions (token TEXT PRIMARY KEY, expires REAL NOT NULL);
                CREATE TABLE shares (token TEXT PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), expires REAL NOT NULL);
                CREATE TABLE shortcut_token (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL);
            """)
            db.execute("INSERT INTO items(id, kind, name, track) VALUES(1,'route','原路线',?)", (json.dumps(TRACK),))
            db.execute("INSERT INTO items(id, kind, name, route_id, track) VALUES(2,'record','原记录',1,?)", (json.dumps(TRACK),))
            db.execute('INSERT INTO sessions VALUES(?,4102444800)', (digest(cookie),))
            db.execute('INSERT INTO shares VALUES(?,2,4102444800)', (digest(share),))
            db.execute('INSERT INTO shortcut_token VALUES(1,?)', (digest(credential),))

        self.app = App(legacy, legacy_password=previous_password)
        self.cookie = f'hiking_session={cookie}'
        self.assertEqual(self.request('/api/items')[0], 401)
        self.assertEqual(self.request(f'/share/{share}/api/items/2')[1]['owner'], 'hanxu')
        self.assertEqual(self.request('/api/shortcut/gpx', HTTP_AUTHORIZATION=f'Bearer {credential}')[1]['error'],
                         '快捷指令仅可导入 GPX 和照片')
        self.assertEqual(self.request('/api/login', 'POST', {'username': 'hanxu', 'password': previous_password})[0], 401)
        self.login(password='123456')
        self.assertEqual([(entry['id'], entry['owner'], entry['route_id']) for entry in self.request('/api/items')[1]],
                         [(2, 'hanxu', 1), (1, 'hanxu', None)])
        uploader = self.account('new-uploader', add_route=True, route_view='own')
        self.login('new-uploader', 'user-test-password')
        new_item = self.create()[1]
        self.app = App(legacy, legacy_password=previous_password)
        self.assertEqual(self.request(f"/api/items/{new_item['id']}")[1]['owner_id'], uploader['id'])
        with connect(legacy) as db:
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_poster_original_is_retained_private_and_removed_with_photo(self):
        self.login()
        record = self.create(kind='record')[1]
        photos = f"/api/items/{record['id']}/photos"
        preview = b'\xff\xd8\xffpreview'
        original = b'\x89PNG\r\n\x1a\nfull-size'
        payload = {'name': 'summit.jpg', 'data': base64.b64encode(preview).decode(),
                   'original': base64.b64encode(original).decode(), 'width': 720, 'height': 480}
        status, photo = self.request(photos, 'POST', payload)
        self.assertEqual(status, 201, photo)
        url = f"/api/photos/{photo['id']}"
        self.assertEqual(self.request(url), (200, preview))
        self.assertEqual(self.request(url + '/original'), (200, original))
        self.assertEqual(self.headers['Content-Type'], 'image/png')
        self.assertEqual(self.headers['Cache-Control'], 'no-store')
        link = self.request(f"/api/items/{record['id']}/shares", 'POST', {'expires_in_days': 1})[1]['url'].rstrip('/')
        session, self.cookie = self.cookie, ''
        self.assertEqual(self.request(link + url + '/original')[0], 404)
        self.assertEqual(self.request(url + '/original')[0], 401)
        self.cookie = session
        with connect(self.db) as db:
            path = original_file(Path(db.execute('SELECT file_path FROM photos WHERE id=?', (photo['id'],)).fetchone()[0]))
        self.assertTrue(path.is_file())
        self.assertEqual(self.request(url, 'DELETE')[0], 200)
        self.assertFalse(path.is_file())

    def test_thumbnails_are_private_cached_and_deleted_with_item(self):
        self.assertEqual(self.request('/api/items/1/thumbnail')[0], 401)
        self.login()
        self.app.tianditu_key = 'test-key'
        route = self.create()[1]
        record = self.create(kind='record', route_id=route['id'])[1]
        for entry in (route, record):
            path = f"/api/items/{entry['id']}/thumbnail"
            with patch.object(self.app, 'remote_cache', return_value=(b'image', 'image/png')) as tile:
                status, image = self.request(path)
                self.assertEqual(status, 200)
                self.assertIn(b'<svg', image)
                calls = tile.call_count
                self.assertGreater(calls, 0)
                self.assertEqual(self.request(path)[1], image)
                self.assertEqual(tile.call_count, calls)
            cached = self.db.parent / 'remote-cache' / 'thumbnails' / f"{entry['id']}.svg"
            self.assertTrue(cached.exists())
            self.request(f"/api/items/{entry['id']}", 'DELETE')
            self.assertFalse(cached.exists())
            self.assertEqual(self.request(path)[0], 404)
        self.request('/api/logout', 'POST')
        self.assertEqual(self.request('/api/items/1/thumbnail')[0], 401)

    def test_storage_settings_are_private_and_count_actual_files(self):
        self.assertEqual(self.request('/api/settings/storage')[0], 401)
        self.assertEqual(self.request('/settings.html')[0], 401)
        self.login()
        self.assertEqual(self.request('/settings.html')[0], 200)
        self.assertEqual(self.request('/js/settings.js')[0], 200)
        data = self.request('/api/settings/storage')[1]
        self.assertEqual(data['cache'], {'bytes': 0, 'files': 0})
        self.assertEqual(data['photos'], {'bytes': 0, 'files': 0})
        for folder in ('remote-cache', 'photos/1'):
            path = self.db.parent / folder
            path.mkdir(parents=True)
            (path / 'sample').write_bytes(b'12345')
        (self.db.parent / 'photos/link').symlink_to(self.db)
        data = self.request('/api/settings/storage')[1]
        self.assertEqual(data['cache'], {'bytes': 5, 'files': 1})
        self.assertEqual(data['photos'], {'bytes': 5, 'files': 1})
        self.assertGreaterEqual(data['database_bytes'], self.db.stat().st_size)
        self.assertGreater(data['disk_total_bytes'], data['disk_free_bytes'])

    def test_initial_six_character_password_login(self):
        self.app = App(self.db)
        self.assertEqual(self.request('/api/login', 'POST', {'username': 'hanxu', 'password': 'wrong'})[0], 401)
        self.assertEqual(self.request('/api/login', 'POST', {'password': '123456'})[0], 401)
        self.login(password='123456')
        self.assertEqual(self.request('/api/items')[0], 200)

    def create(self, kind='route', route_id=None, **extra):
        payload = {'name':'示例山径', 'notes':'test', 'kind':kind, 'route_id':route_id, 'track':copy.deepcopy(TRACK)}
        payload.update(extra)
        return self.request('/api/items', 'POST', payload)

    def test_password_boundary_and_static_allowlist(self):
        for path in ['/api/items','/index.html','/js/app.js','/.env','/data/hiking.sqlite3']:
            self.assertEqual(self.request(path)[0], 401)
        self.assertIn(b'password', self.request('/')[1])
        self.assertEqual(self.request('/api/login','POST',{'username':'hanxu','password':'wrong'})[0],401)
        self.login()
        for path in ['/.env','/data/hiking.sqlite3','/../backend/server.py','/backend/server.py']:
            self.assertEqual(self.request(path)[0],404)
        self.assertEqual(self.request('/')[0],200)
        self.request('/api/logout','POST')
        self.assertEqual(self.request('/api/items')[0],401)

    def test_share_creation_requires_login_csrf_and_valid_expiry(self):
        self.assertEqual(self.request('/api/items/1/shares', 'POST', {})[0], 401)
        self.login()
        entry = self.create()[1]
        path = f"/api/items/{entry['id']}/shares"
        self.assertEqual(self.request(path, 'POST', {}, marker='')[0], 403)
        self.assertEqual(self.request(path, 'POST', {}, origin='https://evil.example')[0], 403)
        for days in (0, -1, 366, 1.5, True, None, '7'):
            with self.subTest(days=days):
                self.assertEqual(self.request(path, 'POST', {'expires_in_days': days})[0], 400)
        self.assertEqual(self.request('/api/items/999/shares', 'POST', {})[0], 404)
        with patch('backend.server.time.time', return_value=1760000000):
            status, default = self.request(path, 'POST', {})
            self.assertEqual(status, 201)
            self.assertEqual(default['expires_at'], 1760000000 + 7 * 86400)
            for days in (1, 30, 365):
                status, custom = self.request(path, 'POST', {'expires_in_days': days})
                self.assertEqual(status, 201)
                self.assertEqual(custom['expires_at'], 1760000000 + days * 86400)
                self.assertNotEqual(default['url'], custom['url'])
        token = default['url'].rsplit('/', 1)[1]
        self.assertEqual(len(token), 43)
        with connect(self.db) as db:
            rows = db.execute('SELECT token, item_id FROM shares').fetchall()
            self.assertEqual(len(rows), 4)
            self.assertTrue(all(row['token'] != token and row['item_id'] == entry['id'] for row in rows))
            self.assertIn(self.app.digest(token), [row['token'] for row in rows])

    def test_share_is_anonymous_read_only_and_scoped_to_one_item(self):
        self.login()
        route = self.create()[1]
        record = self.create('record', route['id'])[1]
        unrelated = self.create()[1]
        links = [self.request(f"/api/items/{entry['id']}/shares", 'POST', {})[1]['url']
                 for entry in (route, record)]
        self.cookie = ''
        for entry, link in zip((route, record), links):
            with self.subTest(kind=entry['kind']):
                status, html = self.request(link, marker='')
                self.assertEqual(status, 200)
                self.assertIn(f'<base href="{link}/">'.encode(), html)
                self.assertNotIn('Set-Cookie', self.headers)
                self.assertEqual(self.headers['Referrer-Policy'], 'no-referrer')
                self.assertEqual(self.headers['Cache-Control'], 'no-store')
                self.assertEqual(self.request(link + '/api/share')[1]['item_id'], entry['id'])
                self.assertEqual(self.request(link + f"/api/items/{entry['id']}")[1], entry)
                for suffix in ('/', '/index.html', '/style.css', '/js/app.js', '/js/route.js',
                               '/js/coordinates.js', '/js/elevation.js', '/js/exif.js', '/credits.html',
                               f"/api/items/{entry['id']}/photos", f"/api/items/{entry['id']}/thumbnail"):
                    self.assertEqual(self.request(link + suffix, marker='')[0], 200, suffix)
                for suffix in ('/api/items', f"/api/items/{unrelated['id']}",
                               f"/api/items/{unrelated['id']}/photos", f"/api/items/{unrelated['id']}/thumbnail",
                               '/api/session', '/api/settings/storage', '/api/settings/shortcut-token',
                               '/settings.html', '/js/settings.js', '/.env', '/backend/server.py',
                               '/api/shortcut/gpx', '/shortcuts/hiking-gpx.shortcut'):
                    self.assertEqual(self.request(link + suffix)[0], 404, suffix)
                other = record if entry['kind'] == 'route' else route
                self.assertEqual(self.request(link + f"/api/items/{other['id']}")[0], 404)
                for method, suffix in (('PATCH', f"/api/items/{entry['id']}"),
                                       ('DELETE', f"/api/items/{entry['id']}"),
                                       ('POST', f"/api/items/{entry['id']}/photos"),
                                       ('POST', f"/api/items/{entry['id']}/shares"),
                                       ('POST', '/api/login'), ('POST', '/api/logout')):
                    self.assertEqual(self.request(link + suffix, method, {})[0], 405)
        for path in ('/api/items', f"/api/items/{route['id']}", '/api/session', '/js/app.js'):
            self.assertEqual(self.request(path)[0], 401)
        self.login()
        self.assertEqual(self.request(links[0] + f"/api/items/{unrelated['id']}")[0], 404)
        self.assertEqual(self.request(links[0] + f"/api/items/{route['id']}", 'DELETE')[0], 405)
        self.assertEqual(len(self.request('/api/items')[1]), 3)

    def test_shared_photos_and_map_resources_require_a_valid_scoped_link(self):
        self.login()
        entry = self.create('record')[1]
        unrelated = self.create('record')[1]
        photo_data = {'name': 'test.jpg', 'data': 'aGVsbG8=', 'width': 10, 'height': 10}
        photo = self.request(f"/api/items/{entry['id']}/photos", 'POST', photo_data)[1]
        other_photo = self.request(f"/api/items/{unrelated['id']}/photos", 'POST', photo_data)[1]
        link = self.request(f"/api/items/{entry['id']}/shares", 'POST', {})[1]['url']
        self.cookie = ''
        self.app.tianditu_key = 'test-key'
        self.assertEqual(self.request(link + f"/api/photos/{photo['id']}")[1], b'hello')
        self.assertEqual(self.headers['Cache-Control'], 'no-store')
        self.assertEqual(self.request(link + f"/api/photos/{other_photo['id']}")[0], 404)
        self.assertEqual(self.request(link + f"/api/photos/{photo['id']}", 'DELETE')[0], 405)
        self.assertNotIn('file_path', self.request(link + f"/api/items/{entry['id']}/photos")[1][0])
        status, data = self.request(link + '/api/map-config')
        self.assertEqual(status, 200)
        self.assertTrue(all(source['tiles'][0].startswith(link + '/api/tiles/') for source in data['sources'].values()))
        with patch.object(self.app, 'remote_cache', return_value=(b'resource', 'application/octet-stream')):
            for suffix in ('/api/maplibre/maplibre-gl.js', '/api/maplibre/maplibre-gl.css',
                           '/api/tiles/dem/terrarium/12/3400/1700', '/api/tiles/tianditu/img_w/12/3400/1700'):
                self.assertEqual(self.request(link + suffix)[0], 200)
                self.assertEqual(self.headers['Cache-Control'], 'no-store')
            with connect(self.db) as db:
                db.execute('UPDATE shares SET expires=0')
            for suffix in ('/api/share', f"/api/items/{entry['id']}", f"/api/items/{entry['id']}/photos",
                           f"/api/photos/{photo['id']}", '/api/map-config', '/api/maplibre/maplibre-gl.js',
                           '/api/tiles/dem/terrarium/12/3400/1700'):
                self.assertEqual(self.request(link + suffix)[0], 404)

    def test_share_persistence_expiry_password_rotation_and_deletion(self):
        self.login()
        entry = self.create()[1]
        shared = self.request(f"/api/items/{entry['id']}/shares", 'POST', {})[1]
        link = shared['url']
        self.cookie = ''
        self.app = App(self.db, 'correct-password')
        self.assertEqual(self.request(link)[0], 200)
        for offset, status in ((-1, 200), (0, 404), (1, 404)):
            with patch('backend.server.time.time', return_value=shared['expires_at'] + offset):
                self.assertEqual(self.request(link)[0], status)
                self.assertEqual(self.request(link + '/api/share')[0], status)
        self.app = App(self.db, 'different-password')
        self.assertEqual(self.request(link)[0], 404)
        self.app = App(self.db, 'correct-password')
        self.assertEqual(self.request('/share/' + 'x' * 43)[0], 404)
        self.assertEqual(self.request('/share/invalid')[0], 404)
        self.login()
        self.assertEqual(self.request(f"/api/items/{entry['id']}", 'DELETE')[0], 200)
        self.cookie = ''
        status, html = self.request(link)
        self.assertEqual(status, 404)
        self.assertIn('分享链接已过期或失效'.encode(), html)
        self.assertNotIn('password'.encode(), html)
        with connect(self.db) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM shares').fetchone()[0], 0)

    def test_association_persistence_and_delete_preserves_records(self):
        self.login()
        status, route = self.create()
        self.assertEqual(status,201)
        status, record = self.create('record', route['id'])
        self.assertEqual(status,201)
        self.assertEqual(record['track']['segments'][0][0]['hr'],108)
        self.app = App(self.db, 'correct-password')
        self.assertEqual(len(self.request('/api/items')[1]),2)
        self.assertEqual(self.request(f"/api/items/{record['id']}",'PATCH',
            {'kind':'record','name':'new','notes':'saved','route_id':None})[0],200)
        self.assertEqual(self.request(f"/api/items/{record['id']}",'PATCH',
            {'kind':'record','name':'new','notes':'saved','route_id':route['id']})[0],200)
        self.assertEqual(self.request(f"/api/items/{route['id']}",'DELETE')[0],200)
        row = self.request(f"/api/items/{record['id']}")[1]
        self.assertEqual(row['name'],'new')
        self.assertIsNone(row['route_id'])
        self.assertEqual(self.request('/api/items/999')[0],404)

    def test_validation_and_csrf(self):
        self.login()
        self.assertEqual(self.request('/api/items','POST',{},origin='https://evil.example')[0],403)
        self.assertEqual(self.request('/api/items','POST',{},marker='')[0],403)
        self.assertEqual(self.create(name=' ')[0],400)
        self.assertEqual(self.create('record',999)[0],400)
        status, record = self.create('record')
        self.assertEqual(self.create('record',record['id'])[0],400)
        for key, value in [('lng',999), ('hr',-1), ('lat',True), ('time',float('inf'))]:
            invalid = copy.deepcopy(TRACK)
            invalid['segments'][0][0][key] = value
            self.assertEqual(self.create(track=invalid)[0],400)
        self.assertEqual(self.create(track={'system':'WGS84','segments':[]})[0],400)
        self.assertEqual(len(self.request('/api/items')[1]),1)

    def test_post_items_auto_route_for_record(self):
        self.login()
        track_data = copy.deepcopy(TRACK)
        # 1. auto_route=True without route_id -> auto creates route and associates
        status, rec = self.request('/api/items', 'POST', {
            'name': '西湖群山',
            'kind': 'record',
            'auto_route': True,
            'track': track_data
        })
        self.assertEqual(status, 201)
        self.assertIsNotNone(rec['route_id'])
        with connect(self.db) as db:
            route = db.execute("SELECT id, name, kind FROM items WHERE id=?", (rec['route_id'],)).fetchone()
            self.assertIsNotNone(route)
            self.assertEqual(route['name'], '西湖群山')
            self.assertEqual(route['kind'], 'route')

        # 2. auto_route=True when route already exists -> reuses existing route
        status, rec2 = self.request('/api/items', 'POST', {
            'name': '西湖群山',
            'kind': 'record',
            'auto_route': True,
            'track': track_data
        })
        self.assertEqual(status, 201)
        self.assertEqual(rec2['route_id'], rec['route_id'])
        with connect(self.db) as db:
            routes = db.execute("SELECT id FROM items WHERE kind='route' AND name='西湖群山'").fetchall()
            self.assertEqual(len(routes), 1)

        # 3. Explicit route_id provided -> respects explicit route_id without auto creating new route
        custom_route_id = rec['route_id']
        status, rec3 = self.request('/api/items', 'POST', {
            'name': '不同名字的记录',
            'kind': 'record',
            'route_id': custom_route_id,
            'auto_route': False,
            'track': track_data
        })
        self.assertEqual(status, 201)
        self.assertEqual(rec3['route_id'], custom_route_id)
        with connect(self.db) as db:
            route_none = db.execute("SELECT id FROM items WHERE kind='route' AND name='不同名字的记录'").fetchone()
            self.assertIsNone(route_none)

    def test_login_throttle_expiry_and_password_rotation(self):
        for _ in range(10):
            self.assertEqual(self.request('/api/login','POST',{'username':'hanxu','password':'wrong'})[0],401)
        self.assertEqual(self.request('/api/login','POST',{'username':'hanxu','password':'correct-password'})[0],429)
        with connect(self.db) as db:
            db.execute('UPDATE attempts SET reset=0')
        self.login()
        self.app = App(self.db, 'different-password')
        self.assertEqual(self.request('/api/items')[0],401)
        self.app = App(self.db, 'correct-password')
        with connect(self.db) as db:
            db.execute('UPDATE sessions SET expires=0')
        self.assertEqual(self.request('/api/items')[0],401)

    def test_import_idempotent_extensions_and_entities(self):
        path = Path(self.tmp.name) / 'sample.gpx'
        path.write_bytes(GPX)
        self.assertTrue(import_file(path,self.db))
        self.assertFalse(import_file(path,self.db))
        self.login()
        self.assertEqual(len(self.request('/api/items')[1]),2)
        parsed = parse_gpx(GPX)
        self.assertEqual(parsed['segments'][0][0]['hr'],100)
        self.assertEqual(parsed['segments'][0][0]['cad'],32)
        with self.assertRaises(ValueError):
            parse_gpx(b'<!DOCTYPE x>'+GPX)

    def test_photo_lifecycle_upload_fetch_delete(self):
        self.assertEqual(self.request('/api/items/1/photos')[0], 401)
        self.login()
        status, item = self.create('record')
        self.assertEqual(status, 201)
        item_id = item['id']

        # Empty photo list
        status, photos = self.request(f'/api/items/{item_id}/photos')
        self.assertEqual(status, 200)
        self.assertEqual(photos, [])

        # Upload a photo
        dummy_jpeg = b'\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xdb\x00'
        b64_data = 'data:image/jpeg;base64,' + io.BytesIO(dummy_jpeg).getvalue().hex() # wait, hex is not base64
        import base64
        b64_str = 'data:image/jpeg;base64,' + base64.b64encode(dummy_jpeg).decode()
        payload = {
            'name': 'summit.jpg',
            'data': b64_str,
            'width': 1920,
            'height': 1080,
            'taken_at': '2026-05-01T10:00:00Z',
            'lat': 30.2,
            'lng': 119.2,
            'match_type': 'time',
            'point_index': 1
        }
        status, photo = self.request(f'/api/items/{item_id}/photos', 'POST', payload)
        self.assertEqual(status, 201)
        self.assertEqual(photo['filename'], 'summit.jpg')
        self.assertEqual(photo['match_type'], 'time')
        self.assertEqual(photo['point_index'], 1)
        self.assertNotIn('file_path', photo)

        photo_id = photo['id']

        # Get photo file
        status, content = self.request(f'/api/photos/{photo_id}')
        self.assertEqual(status, 200)
        self.assertEqual(content, dummy_jpeg)

        # Get list
        status, photos = self.request(f'/api/items/{item_id}/photos')
        self.assertEqual(status, 200)
        self.assertEqual(len(photos), 1)

        # Delete photo
        status, resp = self.request(f'/api/photos/{photo_id}', 'DELETE')
        self.assertEqual(status, 200)
        self.assertEqual(self.request(f'/api/photos/{photo_id}')[0], 404)

        # Re-upload and test item cascade deletion
        status, photo2 = self.request(f'/api/items/{item_id}/photos', 'POST', payload)
        self.assertEqual(status, 201)
        self.assertEqual(self.request(f'/api/items/{item_id}', 'DELETE')[0], 200)
        self.assertEqual(self.request(f'/api/photos/{photo2["id"]}')[0], 404)


if __name__ == '__main__':
    unittest.main()

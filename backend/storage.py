"""Validated, private SQLite storage for planned routes and hiking records."""
import json
import math
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from backend.users import ADMIN_ID, initialize_admin

ELEVATION_SETTINGS = {'elevationWindow': '海拔平滑窗口', 'elevationThreshold': '高差门槛'}

OWNER_COLUMN = f'owner_id INTEGER NOT NULL DEFAULT {ADMIN_ID} REFERENCES users(id)'
SESSION_SCHEMA = '''
CREATE TABLE IF NOT EXISTS sessions (
 token TEXT PRIMARY KEY, expires REAL NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id)
);
'''
SHORTCUT_SCHEMA = '''
CREATE TABLE IF NOT EXISTS shortcut_token (
 user_id INTEGER PRIMARY KEY REFERENCES users(id), digest TEXT NOT NULL UNIQUE
);
'''
SCHEMA = f"""
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash BLOB NOT NULL,
 add_route INTEGER NOT NULL DEFAULT 0, add_record INTEGER NOT NULL DEFAULT 0,
 route_view TEXT NOT NULL DEFAULT 'none' CHECK(route_view IN ('none','own','all')),
 record_view TEXT NOT NULL DEFAULT 'none' CHECK(record_view IN ('none','own','all','selected')),
 manage_users INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS record_view_owners (
 user_id INTEGER NOT NULL REFERENCES users(id), owner_id INTEGER NOT NULL REFERENCES users(id),
 PRIMARY KEY(user_id, owner_id)
);
CREATE TABLE IF NOT EXISTS items (
 id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('route','record')),
 name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', route_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
 track TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
 {OWNER_COLUMN}
);
{SESSION_SCHEMA}
CREATE TABLE IF NOT EXISTS shares (
 token TEXT PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS attempts (address TEXT PRIMARY KEY, count INTEGER NOT NULL, reset REAL NOT NULL);
CREATE TABLE IF NOT EXISTS imports (digest TEXT PRIMARY KEY);
{SHORTCUT_SCHEMA}
CREATE TABLE IF NOT EXISTS shortcut_imports (
 digest TEXT PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS shortcut_photos (
 item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 digest TEXT NOT NULL, photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
 PRIMARY KEY(item_id, digest)
);
CREATE TABLE IF NOT EXISTS photos (
 id INTEGER PRIMARY KEY,
 item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 filename TEXT NOT NULL,
 file_path TEXT NOT NULL,
 size INTEGER NOT NULL,
 width INTEGER,
 height INTEGER,
 taken_at TEXT,
 lat REAL,
 lng REAL,
 match_type TEXT NOT NULL DEFAULT 'none',
 point_index INTEGER,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_photos_item_id ON photos(item_id);
CREATE TABLE IF NOT EXISTS album_metadata (
 source TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL, changed INTEGER NOT NULL,
 taken_at TEXT, PRIMARY KEY(source, path)
);
CREATE INDEX IF NOT EXISTS idx_album_time ON album_metadata(source, taken_at);
CREATE TABLE IF NOT EXISTS album_index (
 source TEXT PRIMARY KEY, scanned INTEGER NOT NULL, skipped INTEGER NOT NULL,
 cached INTEGER NOT NULL, updated INTEGER NOT NULL, completed_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS item_locations (
 item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
 location TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS geocache (
 key TEXT PRIMARY KEY,
 location TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
"""

@contextmanager
def connect(path):
    db = sqlite3.connect(path, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize(path, admin_password=None):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with connect(path) as db:
        db.execute('PRAGMA journal_mode=WAL')
        # SQLite requires foreign_keys off when adding a reference with a non-null default.
        db.execute('PRAGMA foreign_keys=OFF')
        db.executescript('BEGIN IMMEDIATE;\n' + SCHEMA)
        if 'owner_id' not in {row['name'] for row in db.execute('PRAGMA table_info(items)')}:
            db.execute(f'ALTER TABLE items ADD COLUMN {OWNER_COLUMN}')
        if 'user_id' not in {row['name'] for row in db.execute('PRAGMA table_info(sessions)')}:
            db.execute('DROP TABLE sessions')
            db.execute(SESSION_SCHEMA)
        if 'user_id' not in {row['name'] for row in db.execute('PRAGMA table_info(shortcut_token)')}:
            db.execute('ALTER TABLE shortcut_token RENAME TO legacy_shortcut_token')
            db.execute(SHORTCUT_SCHEMA)
            db.execute('INSERT INTO shortcut_token SELECT ?, digest FROM legacy_shortcut_token', (ADMIN_ID,))
            db.execute('DROP TABLE legacy_shortcut_token')
        if 'live_path' not in {row['name'] for row in db.execute('PRAGMA table_info(photos)')}:
            db.execute('ALTER TABLE photos ADD COLUMN live_path TEXT')
        db.execute('CREATE INDEX IF NOT EXISTS idx_items_owner ON items(owner_id, kind)')
        return initialize_admin(db, admin_password)


def numeric(value, low, high, optional=False):
    if optional and value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError('轨迹数值无效或超出范围')
    return value


def validate_track(track):
    if not isinstance(track, dict) or track.get('system') not in ('WGS84', 'GCJ02', 'BD09'):
        raise ValueError('轨迹必须声明原始坐标系，坐标值统一使用 WGS84')
    segments = track.get('segments')
    if not isinstance(segments, list) or not segments:
        raise ValueError('轨迹不能为空')
    count = 0
    clean = []
    for segment in segments:
        if not isinstance(segment, list) or len(segment) < 2:
            raise ValueError('每段至少需要两个点')
        count += len(segment)
        if count > 50000:
            raise ValueError('最多支持 50,000 个点')
        points = []
        for p in segment:
            if not isinstance(p, dict):
                raise ValueError('无效轨迹点')
            points.append({k: numeric(p.get(k), lo, hi, optional) for k, lo, hi, optional in (
                ('lng', -180, 180, False), ('lat', -85, 85, False), ('ele', -12000, 100000, True),
                ('time', -2208988800000, 4102444800000, True), ('hr', 1, 300, True), ('cad', 0, 400, True))})
        clean.append(points)
    days = track.get('days')
    if days is not None and (type(days) is not int or not 1 <= days <= 3650):
        raise ValueError('天数须为 1～3650 的整数')
    elevation = {key: track.get(key) for key in ELEVATION_SETTINGS}
    for key, value in elevation.items():
        if value is not None and (type(value) is not int or not 0 <= value < 2**53):
            raise ValueError(f'{ELEVATION_SETTINGS[key]}须为非负整数米')
    return {'days': days, **elevation, 'segments': clean, 'system': track['system'],
            'demFilled': bool(track.get('demFilled'))}


def fields(data):
    if not isinstance(data, dict):
        raise ValueError('请求必须为对象')
    name, notes = data.get('name'), data.get('notes', '')
    if not isinstance(name, str) or not name.strip() or len(name) > 160:
        raise ValueError('名称须为 1～160 字符')
    if not isinstance(notes, str) or len(notes) > 10000:
        raise ValueError('备注最多 10,000 字符')
    kind = data.get('kind')
    if kind not in ('route', 'record'):
        raise ValueError('请选择路线或记录')
    route_id = data.get('route_id')
    if route_id is not None:
        if kind != 'record':
            raise ValueError('只有徒步记录可以关联路线')
        if type(route_id) is not int or not 0 < route_id < 2**63:
            raise ValueError('无效的关联路线')
    return name.strip(), notes, kind, route_id


def save(db, data, item_id=None, *, owner_id=ADMIN_ID):
    if item_id is not None:
        old = db.execute('SELECT * FROM items WHERE id=?', (item_id,)).fetchone()
        if not old:
            raise LookupError('条目不存在')
        if 'route_id' not in data:
            data = {**data, 'route_id': old['route_id']}
    name, notes, kind, route_id = fields(data)
    if route_id is not None:
        parent = db.execute("SELECT id FROM items WHERE id=? AND kind='route'", (route_id,)).fetchone()
        if not parent:
            raise ValueError('关联路线不存在')
    if item_id is None:
        track = json.dumps(validate_track(data.get('track')), ensure_ascii=False, allow_nan=False)
        return db.execute('INSERT INTO items(name,notes,kind,route_id,track,owner_id) VALUES(?,?,?,?,?,?)',
                          (name, notes, kind, route_id, track, owner_id)).lastrowid
    if kind != old['kind']:
        raise ValueError('不能更改条目类型')
    track = old['track']
    if 'track' in data:
        updated = validate_track(data['track'])
        # Elevation filling may send points from an older copy of the track.
        previous = json.loads(track)
        updated.update({key: previous.get(key) for key in ELEVATION_SETTINGS})
        track = json.dumps(updated, ensure_ascii=False)
    settings = {key: data[key] for key in ('days', *ELEVATION_SETTINGS) if key in data}
    if settings:
        updated = json.loads(track)
        updated.update(settings)
        track = json.dumps(validate_track(updated), ensure_ascii=False)
    db.execute('UPDATE items SET name=?,notes=?,route_id=?,track=? WHERE id=?', (name, notes, route_id, track, item_id))
    return item_id


def item(row):
    result = dict(row)
    result['track'] = json.loads(result['track'])
    result['track']['name'] = result['name']
    loc = result.get('location') or ''
    result['location'] = loc
    result['track']['location'] = loc
    return result


def photo_item(row):
    result = dict(row)
    result.pop('file_path', None)
    result['live'] = bool(result.pop('live_path', None))
    return result


def ensure_route_for_record(db, name, track, owner_id):
    clean_name = name.strip() if isinstance(name, str) else ''
    route = db.execute("SELECT id FROM items WHERE kind='route' AND owner_id=? AND name=? ORDER BY id DESC LIMIT 1",
                       (owner_id, clean_name)).fetchone()
    if route:
        return route['id']
    return save(db, {'name': clean_name, 'kind': 'route', 'track': track}, owner_id=owner_id)

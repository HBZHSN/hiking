"""Account credentials and the permissions shared by browser and shortcut requests."""
import hashlib
import hmac
import re
import secrets
import sqlite3

ADMIN_ID = 1
ADMIN_USERNAME = 'hanxu'
DEFAULT_ADMIN_PASSWORD = '123456'
PERMISSION_FLAGS = ('add_route', 'add_record', 'manage_users')
VIEW_SCOPES = {'route_view': ('none', 'own', 'all'), 'record_view': ('none', 'own', 'all', 'selected')}


class AccessDenied(Exception):
    pass


def valid_password(password):
    return isinstance(password, str) and 6 <= len(password) <= 1024


def username(value):
    if not isinstance(value, str) or not re.fullmatch(r'[\w.-]{1,64}', value.strip()):
        raise ValueError('账号须为 1～64 位，可用字母、数字、汉字、点、下划线和连字符')
    return value.strip()


def password_hash(password, salt=None):
    salt = secrets.token_bytes(16) if salt is None else salt
    return salt + hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 600_000)


def password_matches(password, stored):
    return valid_password(password) and hmac.compare_digest(password_hash(password, stored[:16]), stored)


def initialize_admin(db, password):
    admin = db.execute('SELECT password_hash FROM users WHERE id=?', (ADMIN_ID,)).fetchone()
    if not admin:
        hashed = password_hash(password if password is not None else DEFAULT_ADMIN_PASSWORD)
        db.execute('''
            INSERT INTO users(id, username, password_hash, add_route, add_record, route_view, record_view, manage_users)
            VALUES(?, ?, ?, 1, 1, 'all', 'all', 1)
        ''', (ADMIN_ID, ADMIN_USERNAME, hashed))
        return hashed
    if password is None or password_matches(password, admin['password_hash']):
        return admin['password_hash']
    hashed = password_hash(password)
    db.execute('UPDATE users SET password_hash=? WHERE id=?', (hashed, ADMIN_ID))
    db.execute('DELETE FROM sessions')
    return hashed


def describe(db, user):
    return {
        'id': user['id'], 'username': user['username'], 'is_admin': user['id'] == ADMIN_ID,
        **{key: bool(user[key]) for key in PERMISSION_FLAGS},
        **{key: user[key] for key in VIEW_SCOPES},
        'record_owner_ids': [row[0] for row in db.execute(
            'SELECT owner_id FROM record_view_owners WHERE user_id=? ORDER BY owner_id', (user['id'],))],
    }


def update_permissions(db, user, data, actor):
    previous = describe(db, user)
    flags = {key: data.get(key, previous[key]) for key in PERMISSION_FLAGS}
    if any(type(value) is not bool for value in flags.values()):
        raise ValueError('新增和用户管理权限须为布尔值')
    if flags['manage_users'] and actor['id'] != ADMIN_ID:
        raise AccessDenied('只有 hanxu 可以授予用户管理权限')

    scopes = {key: data.get(key, previous[key]) for key in VIEW_SCOPES}
    if any(value not in VIEW_SCOPES[key] for key, value in scopes.items()):
        raise ValueError('无效的查看范围')
    owners = []
    if scopes['record_view'] == 'selected':
        selection = data.get('record_owner_ids', previous['record_owner_ids'])
        if not isinstance(selection, list) or not selection or any(
                owner != 'self' and (type(owner) is not int or not 0 < owner < 2**63) for owner in selection):
            raise ValueError('请选择至少一个有效的记录上传者')
        owners = sorted({user['id'] if owner == 'self' else owner for owner in selection})

    db.execute('''
        UPDATE users SET add_route=?, add_record=?, manage_users=?, route_view=?, record_view=? WHERE id=?
    ''', (*flags.values(), *scopes.values(), user['id']))
    db.execute('DELETE FROM record_view_owners WHERE user_id=?', (user['id'],))
    try:
        db.executemany('INSERT INTO record_view_owners VALUES(?,?)', ((user['id'], owner) for owner in owners))
    except sqlite3.IntegrityError as exc:
        raise ValueError('所选记录上传者不存在') from exc
    return describe(db, db.execute('SELECT * FROM users WHERE id=?', (user['id'],)).fetchone())


def item_visibility(user):
    conditions, parameters = [], []
    for kind in ('route', 'record'):
        scope = user[f'{kind}_view']
        if scope == 'none':
            continue
        condition = 'items.kind=?'
        parameters.append(kind)
        if scope == 'own':
            condition += ' AND items.owner_id=?'
            parameters.append(user['id'])
        elif scope == 'selected':
            condition += ' AND items.owner_id IN (SELECT owner_id FROM record_view_owners WHERE user_id=?)'
            parameters.append(user['id'])
        conditions.append(f'({condition})')
    return ('(' + ' OR '.join(conditions) + ')' if conditions else '0'), parameters


def can_edit(user, row):
    return user['id'] == ADMIN_ID or (row['owner_id'] == user['id'] and user[f"add_{row['kind']}"])

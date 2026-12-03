const $ = id => document.getElementById(id);

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options, headers: {'X-Hiking-Request': '1', 'Content-Type': 'application/json'},
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  if (response.status === 401) {
    location.replace('/login.html');
    throw new Error('登录已过期');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

const flags = {'add-route': 'add_route', 'add-record': 'add_record', 'manage-users': 'manage_users'};
let viewer, accounts = [];

function showAccount(id) {
  const user = accounts.find(account => String(account.id) === id);
  $('new-user-fields').hidden = !!user;
  for (const name of ['new-username', 'new-password']) {
    $(name).value = '';
    $(name).disabled = !!user;
  }
  for (const [id, permission] of Object.entries(flags)) $(id).checked = !!user?.[permission];
  $('route-view').value = user?.route_view ?? 'none';
  $('record-view').value = user?.record_view ?? 'none';
  $('record-owner-picker').hidden = $('record-view').value !== 'selected';
  const owners = [{id: 'self', username: '该账号自己'}, ...accounts.filter(account => account.id !== user?.id)];
  $('record-owner-options').replaceChildren(...owners.map(owner => {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = owner.id;
    checkbox.checked = !!user && user.record_owner_ids.includes(owner.id === 'self' ? user.id : owner.id);
    label.append(checkbox, owner.username);
    return label;
  }));
  $('save-user').textContent = user ? '保存权限' : '创建用户';
}

function showAccounts(selected = '') {
  accounts.sort((a, b) => a.username.localeCompare(b.username));
  const options = accounts.map(user => {
    const option = new Option(user.username, user.id);
    option.disabled = user.is_admin || viewer.id === user.id || (!viewer.is_admin && user.manage_users);
    return option;
  });
  $('managed-user').replaceChildren(new Option('新建用户', ''), ...options);
  $('managed-user').value = selected;
  showAccount($('managed-user').value);
}

$('managed-user').addEventListener('change', () => {
  $('user-status').textContent = '';
  showAccount($('managed-user').value);
});
$('record-view').addEventListener('change', () => {
  $('record-owner-picker').hidden = $('record-view').value !== 'selected';
});
$('user-form').addEventListener('submit', async event => {
  event.preventDefault();
  const id = $('managed-user').value;
  const data = Object.fromEntries(Object.entries(flags).map(([id, key]) => [key, $(id).checked]));
  data.route_view = $('route-view').value;
  data.record_view = $('record-view').value;
  if (data.record_view === 'selected') {
    data.record_owner_ids = [...$('record-owner-options').querySelectorAll('input:checked')]
      .map(input => input.value === 'self' ? 'self' : Number(input.value));
  }
  if (!id) {
    data.username = $('new-username').value;
    data.password = $('new-password').value;
  }
  for (const control of ['managed-user', 'user-fields', 'save-user']) $(control).disabled = true;
  try {
    const user = await request(id ? `/api/users/${id}` : '/api/users', {method: id ? 'PATCH' : 'POST', body: data});
    accounts = [...accounts.filter(account => account.id !== user.id), user];
    showAccounts(String(user.id));
    $('user-status').textContent = id ? `已更新 ${user.username} 的权限` : `已创建账号 ${user.username}`;
  } catch (error) {
    $('user-status').textContent = error.message;
  } finally {
    for (const control of ['managed-user', 'user-fields', 'save-user']) $(control).disabled = false;
  }
});

function bytes(value) {
  const unit = value >= 1024 ** 3 ? 3 : value >= 1024 ** 2 ? 2 : value >= 1024 ? 1 : 0;
  return `${(value / 1024 ** unit).toLocaleString('zh-CN', {maximumFractionDigits: 1})} ${['B', 'KiB', 'MiB', 'GiB'][unit]}`;
}

async function refreshStorage() {
  $('refresh-storage').disabled = true;
  $('settings-status').textContent = '正在统计存储占用…';
  try {
    const data = await request('/api/settings/storage');
    $('cache-bytes').textContent = bytes(data.cache.bytes);
    $('cache-files').textContent = `${data.cache.files} 个文件（含缓存元数据）`;
    $('photo-bytes').textContent = bytes(data.photos.bytes);
    $('photo-files').textContent = `${data.photos.files} 个文件`;
    $('database-bytes').textContent = bytes(data.database_bytes);
    $('disk-free').textContent = bytes(data.disk_free_bytes);
    $('disk-total').textContent = `磁盘总容量 ${bytes(data.disk_total_bytes)}`;
    $('settings-status').textContent = `已更新：${new Date().toLocaleTimeString('zh-CN')}`;
  } catch (error) {
    $('settings-status').textContent = error.message;
  } finally {
    $('refresh-storage').disabled = false;
  }
}

$('refresh-storage').addEventListener('click', refreshStorage);
$('shortcut-server').value = location.origin;

request('/api/session').then(async session => {
  viewer = session.user;
  $('settings-account').textContent = viewer?.username ?? '';
  if (!viewer || viewer.is_admin) {
    $('storage-settings').hidden = false;
    refreshStorage();
  }
  if (!viewer || viewer.add_route || viewer.add_record) {
    $('shortcut-settings').hidden = false;
    request('/api/settings/shortcut').then(data => {
      $('download-gpx-shortcut').hidden = !data.gpx_available;
      $('download-photos-shortcut').hidden = !data.photos_available;
      $('shortcut-availability').textContent = data.download_available
        ? '可下载已签名版本，添加后填写地址和凭证。'
        : '可下载未签名源文件，或在 iPhone 上按说明手动创建。';
    }).catch(error => { $('shortcut-availability').textContent = error.message; });
  }
  if (viewer?.manage_users) {
    accounts = await request('/api/users');
    $('manage-users-option').hidden = !viewer.is_admin;
    showAccounts();
    $('user-settings').hidden = false;
  } else if (viewer && !viewer.add_route && !viewer.add_record) {
    $('settings-status').textContent = '当前账号没有可管理的设置。';
  }
}).catch(error => { $('settings-status').textContent = error.message; });

async function updateCredential(method) {
  const creating = method === 'POST';
  if (!confirm(creating ? '生成新凭证后，所有使用旧凭证的快捷指令将停止上传。继续？' : '撤销后，现有快捷指令将无法上传。继续？')) return;
  $('create-shortcut-token').disabled = true;
  $('revoke-shortcut-token').disabled = true;
  $('shortcut-status').textContent = '正在更新上传凭证…';
  try {
    const data = await request('/api/settings/shortcut-token', {method});
    $('shortcut-token').value = data.token || '';
    $('shortcut-token-panel').hidden = !creating;
    $('shortcut-status').textContent = creating ? '新凭证已生成。复制后填写到快捷指令；刷新页面后不会再次显示。' : '上传凭证已撤销。';
  } catch (error) {
    $('shortcut-status').textContent = error.message;
  } finally {
    $('create-shortcut-token').disabled = false;
    $('revoke-shortcut-token').disabled = false;
  }
}

$('create-shortcut-token').addEventListener('click', () => updateCredential('POST'));
$('revoke-shortcut-token').addEventListener('click', () => updateCredential('DELETE'));
$('copy-shortcut-token').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('shortcut-token').value);
    $('shortcut-status').textContent = '凭证已复制。';
  } catch {
    $('shortcut-token').focus();
    $('shortcut-token').select();
    $('shortcut-status').textContent = '请长按选中的凭证并复制。';
  }
});

/**
 * ============================================================
 *  CDダビング工房 — Google Apps Script バックエンド (Code.gs)
 *  Version: 1.5.0
 * ------------------------------------------------------------
 *  ・スプレッドシートをDB代わりに使用（初回アクセスでシート自動作成）
 *  ・Google Driveへ音声/ジャケット/Earth Studio動画を保存
 *  ・会員登録（仮パスワード）/ログイン/初回パスワード変更/再発行
 *  ・プロジェクト（ダビング依頼）のCRUD・デフォルト非公開・指定会員限定公開
 *  ・Gemini API / Gemini TTS のプロキシ（APIキー 1→2→3 自動フォールバック）
 *
 *  【スクリプトプロパティ（任意）】
 *   SPREADSHEET_ID      : 使用するスプレッドシートID（未設定なら自動作成）
 *   DRIVE_FOLDER_ID     : 保存先フォルダID（未設定なら自動作成）
 *   GEMINI_API_KEY_1/2/3: Gemini APIキー（GAS経由でAIを使う場合）
 *   APP_NAME            : メール件名等に使うアプリ名
 *   APP_URL             : フロントのURL（メール本文に記載）
 *   SHOW_RESET_PW_ON_SCREEN : "true" でパスワード再発行時も画面に表示
 *   FILE_LINK_SHARING   : "true"（既定）でアップロードファイルを「リンクを知っている人が閲覧可」に
 * ============================================================
 */

const APP_VERSION = '1.5.0';
const SESSION_HOURS = 24 * 7;          // ログイン保持期間
const MAX_LOGIN_FAIL = 5;              // ロックまでの失敗回数
const LOCK_MINUTES = 15;               // ロック時間
const HASH_ROUNDS = 300;               // パスワードハッシュのストレッチ回数

const SHEETS = {
  Users:       ['id', 'email', 'name', 'salt', 'hash', 'mustChange', 'createdAt', 'lastLogin', 'failCount', 'lockedUntil'],
  Sessions:    ['token', 'userId', 'expiresAt', 'createdAt'],
  Projects:    ['id', 'ownerId', 'title', 'data', 'visibility', 'createdAt', 'updatedAt'],
  Permissions: ['projectId', 'userId', 'addedAt'],
  Logs:        ['at', 'userId', 'action', 'detail']
};

/* ============================================================
 *  エントリポイント
 * ============================================================ */
function doGet(e) {
  initSheets_();
  return json_({ ok: true, app: 'CD Dubbing Studio API', version: APP_VERSION, time: new Date().toISOString() });
}

function doPost(e) {
  try {
    initSheets_();
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = req.action;
    const handler = ACTIONS[action];
    if (!handler) return json_({ ok: false, error: '不明な操作です: ' + action });
    const result = handler(req);
    return json_(Object.assign({ ok: true, version: APP_VERSION }, result));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/** 手動実行用：シート初期化（GASエディタから一度実行すると権限承認もできます） */
function setup() {
  initSheets_();
  getFolder_();
  Logger.log('Spreadsheet: ' + getSS_().getUrl());
  Logger.log('Drive Folder: ' + getFolder_().getUrl());
}

/* ============================================================
 *  アクション一覧
 * ============================================================ */
const ACTIONS = {
  ping: () => ({ message: 'pong' }),

  /* ---------- 認証 ---------- */
  register: (r) => {
    const email = normEmail_(r.email);
    const name = String(r.name || '').trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('メールアドレスの形式が正しくありません');
    if (!name) throw new Error('お名前（ニックネーム）を入力してください');
    if (!r.agreed || !r.agreed.copyright || !r.agreed.selfResponsibility || !r.agreed.disclaimer || !r.agreed.parties) {
      throw new Error('すべての注意事項に同意してください');
    }
    return withLock_(() => {
      if (findRow_('Users', 'email', email)) throw new Error('このメールアドレスは既に登録されています');
      const temp = genTempPassword_();
      const salt = uuid_();
      const user = {
        id: 'U' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        email, name, salt, hash: hash_(temp, salt), mustChange: true,
        createdAt: now_(), lastLogin: '', failCount: 0, lockedUntil: ''
      };
      appendObj_('Users', user);
      const mailed = sendMail_(email, '【' + appName_() + '】仮パスワードのお知らせ',
        name + ' 様\n\nご登録ありがとうございます。\n仮パスワード: ' + temp +
        '\n\n初回ログイン時に新しいパスワードの設定をお願いします。\n' + (appUrl_() ? appUrl_() + '\n' : '') +
        '\n※本メールに心当たりがない場合は破棄してください。');
      log_(user.id, 'register', email);
      return { tempPassword: temp, mailed };
    });
  },

  login: (r) => {
    const email = normEmail_(r.email);
    const row = findRow_('Users', 'email', email);
    if (!row) throw new Error('メールアドレスまたはパスワードが違います');
    const u = row.obj;
    if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) {
      throw new Error('ログイン失敗が続いたため一時ロック中です。' + LOCK_MINUTES + '分ほどお待ちください');
    }
    if (hash_(String(r.password || ''), u.salt) !== u.hash) {
      const fc = Number(u.failCount || 0) + 1;
      updateRow_('Users', row.index, { failCount: fc, lockedUntil: fc >= MAX_LOGIN_FAIL ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : '' });
      throw new Error('メールアドレスまたはパスワードが違います（残り' + Math.max(0, MAX_LOGIN_FAIL - fc) + '回）');
    }
    updateRow_('Users', row.index, { failCount: 0, lockedUntil: '', lastLogin: now_() });
    const token = uuid_() + uuid_().replace(/-/g, '');
    appendObj_('Sessions', { token, userId: u.id, expiresAt: new Date(Date.now() + SESSION_HOURS * 3600000).toISOString(), createdAt: now_() });
    log_(u.id, 'login', '');
    return { token, user: publicUser_(u), mustChange: isTrue_(u.mustChange) };
  },

  logout: (r) => {
    const row = findRow_('Sessions', 'token', r.token);
    if (row) getSheet_('Sessions').deleteRow(row.index);
    return {};
  },

  me: (r) => {
    const u = auth_(r, true);
    return { user: publicUser_(u), mustChange: isTrue_(u.mustChange) };
  },

  changePassword: (r) => {
    const u = auth_(r, true);
    const np = String(r.newPassword || '');
    if (np.length < 8 || !/[A-Za-z]/.test(np) || !/[0-9]/.test(np)) throw new Error('パスワードは英字と数字を含む8文字以上にしてください');
    if (hash_(String(r.oldPassword || ''), u.salt) !== u.hash) throw new Error('現在の（仮）パスワードが違います');
    const row = findRow_('Users', 'id', u.id);
    const salt = uuid_();
    updateRow_('Users', row.index, { salt, hash: hash_(np, salt), mustChange: false });
    log_(u.id, 'changePassword', '');
    return { message: 'パスワードを変更しました' };
  },

  resetPassword: (r) => {
    const email = normEmail_(r.email);
    const name = String(r.name || '').trim();
    const row = findRow_('Users', 'email', email);
    // 存在有無を推測されないよう、一致しなくても同じメッセージを返す
    const generic = { message: '登録情報が一致した場合、新しい仮パスワードをメールで送信しました' };
    if (!row || String(row.obj.name).trim() !== name) return generic;
    const temp = genTempPassword_();
    const salt = uuid_();
    updateRow_('Users', row.index, { salt, hash: hash_(temp, salt), mustChange: true, failCount: 0, lockedUntil: '' });
    const mailed = sendMail_(email, '【' + appName_() + '】仮パスワード再発行のお知らせ',
      name + ' 様\n\n新しい仮パスワード: ' + temp + '\n\n次回ログイン時にパスワードの変更をお願いします。\n' + (appUrl_() ? appUrl_() : ''));
    log_(row.obj.id, 'resetPassword', '');
    const res = Object.assign({ mailed }, generic);
    if (prop_('SHOW_RESET_PW_ON_SCREEN') === 'true' || !mailed) res.tempPassword = temp;
    return res;
  },

  /* ---------- 会員検索 ---------- */
  searchUsers: (r) => {
    const me = auth_(r);
    const q = String(r.q || '').trim().toLowerCase();
    if (q.length < 2) return { users: [] };
    const users = readAll_('Users')
      .filter(u => u.id !== me.id)
      .filter(u => u.id.toLowerCase() === q || u.email.toLowerCase() === q || String(u.name).toLowerCase().indexOf(q) >= 0)
      .slice(0, 20)
      .map(u => ({ id: u.id, name: u.name, emailMasked: maskEmail_(u.email) }));
    return { users };
  },

  /* ---------- プロジェクト ---------- */
  listProjects: (r) => {
    const me = auth_(r);
    const perms = readAll_('Permissions');
    const users = userMap_();
    const all = readAll_('Projects');
    const mine = all.filter(p => p.ownerId === me.id).map(p => summary_(p, users, perms));
    const sharedIds = perms.filter(x => x.userId === me.id).map(x => x.projectId);
    const shared = all.filter(p => p.ownerId !== me.id && p.visibility === 'shared' && sharedIds.indexOf(p.id) >= 0)
      .map(p => summary_(p, users, perms));
    return { mine, shared };
  },

  getProject: (r) => {
    const me = auth_(r);
    const row = findRow_('Projects', 'id', r.id);
    if (!row) throw new Error('データが見つかりません');
    const p = row.obj;
    if (!canView_(p, me.id)) throw new Error('このデータを閲覧する権限がありません（非公開または未許可）');
    return { project: fullProject_(p, me.id) };
  },

  saveProject: (r) => {
    const me = auth_(r);
    const input = r.project || {};
    return withLock_(() => {
      const data = sanitizeData_(input.data || {});
      const title = String(input.title || data.title || '無題のCD').slice(0, 120);
      if (input.id) {
        const row = findRow_('Projects', 'id', input.id);
        if (!row) throw new Error('データが見つかりません');
        if (row.obj.ownerId !== me.id) throw new Error('編集できるのは作成者のみです');
        updateRow_('Projects', row.index, { title, data: JSON.stringify(data), updatedAt: now_() });
        log_(me.id, 'updateProject', input.id);
        return { project: fullProject_(findRow_('Projects', 'id', input.id).obj, me.id) };
      }
      const p = {
        id: 'P' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        ownerId: me.id, title, data: JSON.stringify(data),
        visibility: 'private',               // ★ 作成直後はデフォルト非公開
        createdAt: now_(), updatedAt: now_()
      };
      appendObj_('Projects', p);
      log_(me.id, 'createProject', p.id);
      return { project: fullProject_(p, me.id) };
    });
  },

  deleteProject: (r) => {
    const me = auth_(r);
    return withLock_(() => {
      const row = findRow_('Projects', 'id', r.id);
      if (!row) throw new Error('データが見つかりません');
      if (row.obj.ownerId !== me.id) throw new Error('削除できるのは作成者のみです');
      getSheet_('Projects').deleteRow(row.index);
      deleteWhere_('Permissions', p => p.projectId === r.id);
      log_(me.id, 'deleteProject', r.id);
      return {};
    });
  },

  setVisibility: (r) => {
    const me = auth_(r);
    const row = ownedRow_(r.id, me.id);
    const v = r.visibility === 'shared' ? 'shared' : 'private';
    updateRow_('Projects', row.index, { visibility: v, updatedAt: now_() });
    log_(me.id, 'setVisibility', r.id + ':' + v);
    return { visibility: v };
  },

  listPermissions: (r) => {
    const me = auth_(r);
    const row = ownedRow_(r.projectId, me.id);
    return { visibility: row.obj.visibility, members: membersOf_(r.projectId) };
  },

  addMember: (r) => {
    const me = auth_(r);
    ownedRow_(r.projectId, me.id);
    return withLock_(() => {
      const target = findRow_('Users', 'id', r.userId);
      if (!target) throw new Error('会員が見つかりません');
      if (target.obj.id === me.id) throw new Error('自分自身は追加不要です');
      const exists = readAll_('Permissions').some(p => p.projectId === r.projectId && p.userId === r.userId);
      if (!exists) appendObj_('Permissions', { projectId: r.projectId, userId: r.userId, addedAt: now_() });
      log_(me.id, 'addMember', r.projectId + ':' + r.userId);
      return { members: membersOf_(r.projectId) };
    });
  },

  removeMember: (r) => {
    const me = auth_(r);
    ownedRow_(r.projectId, me.id);
    return withLock_(() => {
      deleteWhere_('Permissions', p => p.projectId === r.projectId && p.userId === r.userId);
      log_(me.id, 'removeMember', r.projectId + ':' + r.userId);
      return { members: membersOf_(r.projectId) };
    });
  },

  /* ---------- Google Drive アップロード ---------- */
  uploadFile: (r) => {
    const me = auth_(r);
    ownedRow_(r.projectId, me.id);
    if (!r.base64) throw new Error('ファイルデータがありません');
    const kind = ['audio', 'jacket', 'video', 'label', 'other'].indexOf(r.kind) >= 0 ? r.kind : 'other';
    const bytes = Utilities.base64Decode(r.base64);
    const blob = Utilities.newBlob(bytes, r.mimeType || 'application/octet-stream', String(r.name || 'file').slice(0, 150));
    let folder;
    if (kind === 'label') {
      // ラベルは Drive で探しやすいよう「ラベル/CDタイトル_ID」にまとめる
      const prow = findRow_('Projects', 'id', r.projectId);
      const title = String(prow ? prow.obj.title : '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'CD';
      folder = getSubFolder_(getSubFolder_(getFolder_(), 'ラベル'), title + '_' + r.projectId);
    } else {
      folder = getSubFolder_(getSubFolder_(getFolder_(), r.projectId), kind);
    }
    const file = folder.createFile(blob);
    if (prop_('FILE_LINK_SHARING') !== 'false') {
      try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* 組織ポリシーで不可の場合 */ }
    }
    log_(me.id, 'uploadFile', r.projectId + ':' + file.getId());
    return { file: { fileId: file.getId(), name: file.getName(), mimeType: blob.getContentType(), url: file.getUrl(), kind } };
  },

  /* ---------- Drive上のファイル読み出し（CD作成・ラベル作成用） ----------
   * 閲覧権限のあるCDに「登録されている音源」だけを返す（任意ファイルの読み出しは不可） */
  getFileData: (r) => {
    const me = auth_(r);
    const row = findRow_('Projects', 'id', r.projectId);
    if (!row) throw new Error('データが見つかりません');
    if (!canView_(row.obj, me.id)) throw new Error('このCDを閲覧する権限がありません');
    let d = {};
    try { d = JSON.parse(row.obj.data || '{}'); } catch (e) {}
    const fid = String(r.fileId || '');
    if (!/^[\w-]{10,}$/.test(fid)) throw new Error('ファイルIDが不正です');
    // このCDのデータ（音源・ジャケット・ラベル用の元写真など）に登録されているファイルだけ許可
    const listed = String(row.obj.data || '').indexOf(fid) >= 0;
    if (!listed) throw new Error('このCDに登録されたファイルではありません');
    let file;
    try { file = DriveApp.getFileById(fid); }
    catch (e) { throw new Error('Driveのファイルを開けません（共有設定を確認してください）'); }
    if (file.getSize() > 30 * 1024 * 1024) throw new Error('ファイルが大きすぎます（30MBまで）。MP3で登録してください');
    const blob = file.getBlob();
    log_(me.id, 'getFileData', r.projectId + ':' + fid);
    return { name: file.getName(), mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
  },

  /* ---------- Driveに保存したラベルの一覧（自分のCD＋共有されたCD） ---------- */
  listLabels: (r) => {
    const me = auth_(r);
    const users = userMap_();
    const perms = readAll_('Permissions');
    const items = [];
    readAll_('Projects').forEach(p => {
      const mine = p.ownerId === me.id;
      const shared = !mine && p.visibility === 'shared' && perms.some(x => x.projectId === p.id && x.userId === me.id);
      if (!mine && !shared) return;
      let d = {};
      try { d = JSON.parse(p.data || '{}'); } catch (e) {}
      (d.labelFiles || []).forEach(f => items.push({
        projectId: p.id, projectTitle: p.title, isMine: mine,
        ownerName: users[p.ownerId] ? users[p.ownerId].name : '',
        name: f.name, url: f.url, fileId: f.fileId, kind: f.kind || '', savedAt: f.savedAt || ''
      }));
    });
    items.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
    return { labels: items };
  },

  /* ---------- Gemini プロキシ（キー自動フォールバック） ---------- */
  gemini: (r) => {
    auth_(r);
    return geminiCall_(r.model, r.body, r.fallbackModel);
  },

  geminiStatus: (r) => {
    auth_(r);
    const keys = geminiKeys_();
    return { configuredKeys: keys.map((k, i) => ({ index: i + 1, set: !!k })) };
  }
};

/* ============================================================
 *  Gemini 呼び出し（GAS側）
 * ============================================================ */
function geminiKeys_() {
  return [prop_('GEMINI_API_KEY_1'), prop_('GEMINI_API_KEY_2'), prop_('GEMINI_API_KEY_3')];
}

function geminiCall_(model, body, fallbackModel) {
  if (!model || !/^[a-z0-9.\-]+$/i.test(model)) throw new Error('モデル名が不正です');
  const keys = geminiKeys_();
  const tried = [];
  const models = [model];
  if (fallbackModel && fallbackModel !== model && /^[a-z0-9.\-]+$/i.test(fallbackModel)) models.push(fallbackModel);

  for (let mi = 0; mi < models.length; mi++) {
    let bodyToSend = body;
    for (let i = 0; i < keys.length; i++) {
      if (!keys[i]) continue;
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + models[mi] + ':generateContent?key=' + encodeURIComponent(keys[i]);
      let res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(bodyToSend), muteHttpExceptions: true });
      let code = res.getResponseCode();
      // thinkingConfig 非対応モデルの場合は外して再試行
      if (code === 400 && bodyToSend.generationConfig && bodyToSend.generationConfig.thinkingConfig &&
          /thinking/i.test(res.getContentText())) {
        bodyToSend = JSON.parse(JSON.stringify(bodyToSend));
        delete bodyToSend.generationConfig.thinkingConfig;
        res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(bodyToSend), muteHttpExceptions: true });
        code = res.getResponseCode();
      }
      if (code === 200) {
        return { data: JSON.parse(res.getContentText()), keyIndex: i + 1, model: models[mi], tried };
      }
      tried.push({ key: i + 1, model: models[mi], code });
      if (code === 404) break;                                  // モデルが無い → 次のモデルへ
      if ([429, 403, 401, 500, 502, 503, 504].indexOf(code) >= 0) continue; // 次のキーへ
      throw new Error('Gemini APIエラー(' + code + '): ' + res.getContentText().slice(0, 300));
    }
  }
  if (!keys.some(Boolean)) throw new Error('GAS側にGEMINI_API_KEYが設定されていません（スクリプトプロパティ）');
  throw new Error('すべてのAPIキー/モデルで失敗しました: ' + JSON.stringify(tried));
}

/* ============================================================
 *  ヘルパー（認証・権限）
 * ============================================================ */
function auth_(r, allowMustChange) {
  const s = findRow_('Sessions', 'token', r.token);
  if (!s) throw new Error('AUTH: ログインが必要です');
  if (new Date(s.obj.expiresAt) < new Date()) {
    getSheet_('Sessions').deleteRow(s.index);
    throw new Error('AUTH: ログインの有効期限が切れました');
  }
  const u = findRow_('Users', 'id', s.obj.userId);
  if (!u) throw new Error('AUTH: 会員情報が見つかりません');
  if (!allowMustChange && isTrue_(u.obj.mustChange)) throw new Error('MUST_CHANGE: 新しいパスワードの設定が必要です');
  return u.obj;
}

function canView_(p, userId) {
  if (p.ownerId === userId) return true;
  if (p.visibility !== 'shared') return false;
  return readAll_('Permissions').some(x => x.projectId === p.id && x.userId === userId);
}

function ownedRow_(projectId, userId) {
  const row = findRow_('Projects', 'id', projectId);
  if (!row) throw new Error('データが見つかりません');
  if (row.obj.ownerId !== userId) throw new Error('この操作は作成者のみ可能です');
  return row;
}

function membersOf_(projectId) {
  const users = userMap_();
  return readAll_('Permissions').filter(p => p.projectId === projectId).map(p => ({
    userId: p.userId,
    name: users[p.userId] ? users[p.userId].name : '(退会済み)',
    emailMasked: users[p.userId] ? maskEmail_(users[p.userId].email) : '',
    addedAt: p.addedAt
  }));
}

function summary_(p, users, perms) {
  let d = {};
  try { d = JSON.parse(p.data || '{}'); } catch (e) {}
  return {
    id: p.id, title: p.title, ownerId: p.ownerId,
    ownerName: users[p.ownerId] ? users[p.ownerId].name : '',
    visibility: p.visibility, updatedAt: p.updatedAt,
    trackCount: (d.tracks || []).length, artist: d.artist || '', status: d.status || '',
    memberCount: perms.filter(x => x.projectId === p.id).length
  };
}

function fullProject_(p, meId) {
  const users = userMap_();
  let d = {};
  try { d = JSON.parse(p.data || '{}'); } catch (e) {}
  return {
    id: p.id, title: p.title, ownerId: p.ownerId,
    ownerName: users[p.ownerId] ? users[p.ownerId].name : '',
    isOwner: p.ownerId === meId, visibility: p.visibility,
    createdAt: p.createdAt, updatedAt: p.updatedAt, data: d
  };
}

function sanitizeData_(d) {
  const s = JSON.stringify(d);
  if (s.length > 45000) throw new Error('データが大きすぎます（曲数やメモを減らしてください）');
  return d;
}

function publicUser_(u) { return { id: u.id, name: u.name, email: u.email }; }

function userMap_() {
  const m = {};
  readAll_('Users').forEach(u => { m[u.id] = u; });
  return m;
}

/* ============================================================
 *  ヘルパー（スプレッドシート）
 * ============================================================ */
function getSS_() {
  const id = prop_('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const ss = SpreadsheetApp.create('CDダビング工房_DB');
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  return ss;
}

function initSheets_() {
  const ss = getSS_();
  Object.keys(SHEETS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]).setFontWeight('bold').setBackground('#e8eaf6');
      sh.setFrozenRows(1);
    }
  });
  const def = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);
}

function getSheet_(name) { return getSS_().getSheetByName(name); }

function readAll_(name) {
  const sh = getSheet_(name);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const head = SHEETS[name];
  return sh.getRange(2, 1, last - 1, head.length).getValues().map(row => {
    const o = {};
    head.forEach((h, i) => { o[h] = row[i] instanceof Date ? row[i].toISOString() : row[i]; });
    return o;
  });
}

function findRow_(name, key, value) {
  if (value === undefined || value === null || value === '') return null;
  const list = readAll_(name);
  for (let i = 0; i < list.length; i++) {
    if (String(list[i][key]) === String(value)) return { index: i + 2, obj: list[i] };
  }
  return null;
}

function appendObj_(name, obj) {
  getSheet_(name).appendRow(SHEETS[name].map(h => obj[h] === undefined ? '' : obj[h]));
}

function updateRow_(name, rowIndex, patch) {
  const sh = getSheet_(name);
  const head = SHEETS[name];
  Object.keys(patch).forEach(k => {
    const c = head.indexOf(k);
    if (c >= 0) sh.getRange(rowIndex, c + 1).setValue(patch[k]);
  });
}

function deleteWhere_(name, fn) {
  const sh = getSheet_(name);
  const list = readAll_(name);
  for (let i = list.length - 1; i >= 0; i--) if (fn(list[i])) sh.deleteRow(i + 2);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ============================================================
 *  ヘルパー（Drive）
 * ============================================================ */
function getFolder_() {
  const id = prop_('DRIVE_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = DriveApp.createFolder('CDダビング工房_データ');
  PropertiesService.getScriptProperties().setProperty('DRIVE_FOLDER_ID', f.getId());
  return f;
}

function getSubFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/* ============================================================
 *  ヘルパー（汎用）
 * ============================================================ */
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function now_() { return new Date().toISOString(); }
function uuid_() { return Utilities.getUuid(); }
function isTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function normEmail_(e) { return String(e || '').trim().toLowerCase(); }
function appName_() { return prop_('APP_NAME') || 'CDダビング工房'; }
function appUrl_() { return prop_('APP_URL'); }

function hash_(pw, salt) {
  let h = salt + ':' + pw;
  for (let i = 0; i < HASH_ROUNDS; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + salt, Utilities.Charset.UTF_8));
  }
  return h;
}

function genTempPassword_() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 9; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s + Math.floor(Math.random() * 10); // 数字を必ず含める
}

function maskEmail_(e) {
  const p = String(e).split('@');
  if (p.length !== 2) return '';
  return p[0].slice(0, 2) + '***@' + p[1];
}

function sendMail_(to, subject, body) {
  try {
    if (MailApp.getRemainingDailyQuota() < 1) return false;
    MailApp.sendEmail({ to, subject, body, name: appName_() });
    return true;
  } catch (e) { return false; }
}

function log_(userId, action, detail) {
  try { appendObj_('Logs', { at: now_(), userId, action, detail: String(detail).slice(0, 300) }); } catch (e) {}
}
